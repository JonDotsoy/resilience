import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  DEFAULT_MAX_ATTEMPTS,
  MAX_RECOMMENDED_ATTEMPTS,
  defaultDelay,
  exponentialBackoff,
  resilience,
  type FallbackContext,
  type RetryEvent,
} from "./index.js";

// El backoff por defecto usa jitter "full" (Math.random() * delay). Con
// Math.random() en 0 los reintentos no esperan y los tests siguen rápidos.
let random: ReturnType<typeof spyOn<Math, "random">>;
beforeEach(() => {
  random = spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => {
  random.mockRestore();
});

describe("resilience", () => {
  describe("máximo de intentos recomendado", () => {
    let warn: ReturnType<typeof spyOn<Console, "warn">>;
    beforeEach(() => {
      warn = spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
      warn.mockRestore();
    });

    test("MAX_RECOMMENDED_ATTEMPTS es 100", () => {
      expect(MAX_RECOMMENDED_ATTEMPTS).toBe(100);
    });

    test("no avisa con valores hasta el máximo recomendado", () => {
      resilience();
      resilience({ maxAttempts: 1 });
      resilience({ maxAttempts: MAX_RECOMMENDED_ATTEMPTS });
      expect(warn).not.toHaveBeenCalled();
    });

    test("avisa cuando maxAttempts supera el máximo y sugiere jitter", () => {
      resilience({ maxAttempts: MAX_RECOMMENDED_ATTEMPTS + 1 });
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0]![0]);
      expect(message).toContain("maxAttempts is 101");
      expect(message).toContain("recommended maximum of 100");
      expect(message).toContain("jitter");
      expect(message).toContain("configuration more appropriate");
    });

    test("también avisa con el alias deprecado attempts", () => {
      resilience({ attempts: 500 });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain("maxAttempts is 500");
    });

    test("acepta Infinity y avisa", async () => {
      const r = resilience({ maxAttempts: Infinity, delay: 0 });
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0]![0]);
      expect(message).toContain("maxAttempts is Infinity");
      expect(message).toContain("jitter");

      let calls = 0;
      expect(
        await r.attempt(() => {
          if (++calls < 250) throw new Error("boom");
          return "ok";
        }),
      ).toBe("ok");
      expect(calls).toBe(250);
    });

    test("con Infinity se detiene si retryable devuelve false", async () => {
      let calls = 0;
      await expect(
        resilience({
          maxAttempts: Infinity,
          delay: 0,
          retryable: () => calls < 10,
        }).attempt(() => {
          calls++;
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(calls).toBe(10);
    });

    test("sigue rechazando valores no válidos", () => {
      expect(() => resilience({ maxAttempts: 0 })).toThrow(RangeError);
      expect(() => resilience({ maxAttempts: 1.5 })).toThrow(RangeError);
      expect(() => resilience({ maxAttempts: -Infinity })).toThrow(RangeError);
      expect(() => resilience({ maxAttempts: NaN })).toThrow(RangeError);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  test("devuelve el valor de la función", async () => {
    expect(await resilience().attempt(() => 42)).toBe(42);
    expect(await resilience().attempt(async () => "ok")).toBe("ok");
  });

  describe("valores por defecto", () => {
    test("sin opciones hace 4 intentos", async () => {
      const fn = mock(() => {
        throw new Error("boom");
      });
      await expect(resilience().attempt(fn)).rejects.toThrow("boom");
      expect(fn).toHaveBeenCalledTimes(4);
      expect(DEFAULT_MAX_ATTEMPTS).toBe(4);
    });

    test("sin opciones espera con backoff exponencial de 200 ms y jitter full", async () => {
      // Con jitter "full" el delay es Math.random() * (200 · 2^(n-1)).
      random.mockReturnValue(0.001);
      const delays: number[] = [];
      await expect(
        resilience({ onRetry: ({ delay }) => void delays.push(delay) }).attempt(() => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(delays.map((d) => Math.round(d * 1000))).toEqual([200, 400, 800]);
    });

    test("defaultDelay va de 0 a 200, 400, 800 ms", () => {
      const delayOf = (attempt: number) =>
        defaultDelay({ attempt, maxAttempts: 4, attempts: 4, error: undefined });
      random.mockReturnValue(0);
      expect([2, 3, 4].map(delayOf)).toEqual([0, 0, 0]);
      random.mockReturnValue(0.5);
      expect([2, 3, 4].map(delayOf)).toEqual([100, 200, 400]);
    });

    test("maxAttempts: 1 desactiva los reintentos", async () => {
      const fn = mock(() => {
        throw new Error("boom");
      });
      await expect(resilience({ maxAttempts: 1 }).attempt(fn)).rejects.toThrow("boom");
      expect(fn).toHaveBeenCalledTimes(1);
    });

    test("un delay explícito reemplaza al backoff por defecto", async () => {
      const delays: number[] = [];
      await resilience({ delay: 0, onRetry: ({ delay }) => void delays.push(delay) }).attempt(
        ({ attempt }) => {
          if (attempt < 4) throw new Error("x");
        },
      );
      expect(delays).toEqual([0, 0, 0]);
    });

    test("solo maxAttempts mantiene el backoff por defecto", async () => {
      random.mockReturnValue(0.001);
      const delays: number[] = [];
      await resilience({
        maxAttempts: 2,
        onRetry: ({ delay }) => void delays.push(delay),
      }).attempt(({ attempt }) => {
        if (attempt < 2) throw new Error("x");
      });
      expect(delays.map((d) => Math.round(d * 1000))).toEqual([200]);
    });
  });

  test("reintenta hasta `maxAttempts` y rechaza con el último error", async () => {
    let n = 0;
    const fn = mock(() => {
      n++;
      throw new Error(`fallo ${n}`);
    });
    await expect(resilience({ maxAttempts: 3 }).attempt(fn)).rejects.toThrow("fallo 3");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  test("se detiene en el primer intento exitoso", async () => {
    const fn = mock(async ({ attempt }: { attempt: number }) => {
      if (attempt < 2) throw new Error("todavía no");
      return attempt;
    });
    expect(await resilience({ maxAttempts: 5 }).attempt(fn)).toBe(2);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  test("control expone attempt, maxAttempts, signal y lastError", async () => {
    const seen: Array<{ attempt: number; maxAttempts: number; lastError: unknown }> = [];
    const err = new Error("x");
    await resilience({ maxAttempts: 2 }).attempt((control) => {
      expect(control.signal).toBeInstanceOf(AbortSignal);
      seen.push({
        attempt: control.attempt,
        maxAttempts: control.maxAttempts,
        lastError: control.lastError,
      });
      if (control.attempt === 1) throw err;
    });
    expect(seen).toEqual([
      { attempt: 1, maxAttempts: 2, lastError: undefined },
      { attempt: 2, maxAttempts: 2, lastError: err },
    ]);
  });

  test("onRetry se llama antes de cada reejecución", async () => {
    const events: RetryEvent[] = [];
    const errors = [new Error("a"), new Error("b")];
    await resilience({ maxAttempts: 3, delay: 0, onRetry: (e) => void events.push(e) }).attempt(
      ({ attempt }) => {
        if (attempt <= 2) throw errors[attempt - 1];
        return "ok";
      },
    );
    expect(events as unknown[]).toEqual([
      { attempt: 2, maxAttempts: 3, error: errors[0], delay: 0 },
      { attempt: 3, maxAttempts: 3, error: errors[1], delay: 0 },
    ]);
  });

  test("onRetry no se llama si el primer intento funciona", async () => {
    const onRetry = mock(() => {});
    await resilience({ maxAttempts: 3, onRetry }).attempt(() => 1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  test("onRetry asíncrono se espera antes de reintentar", async () => {
    const order: string[] = [];
    await resilience({
      maxAttempts: 2,
      onRetry: async () => {
        await Bun.sleep(5);
        order.push("onRetry");
      },
    }).attempt(({ attempt }) => {
      order.push(`run ${attempt}`);
      if (attempt === 1) throw new Error();
    });
    expect(order).toEqual(["run 1", "onRetry", "run 2"]);
  });

  test("rechaza sin ejecutar si el signal ya está abortado", async () => {
    const ac = new AbortController();
    ac.abort(new Error("cancelado"));
    const fn = mock(() => 1);
    await expect(resilience({ signal: ac.signal }).attempt(fn)).rejects.toThrow("cancelado");
    expect(fn).not.toHaveBeenCalled();
  });

  test("abortar propaga al signal del control y no reintenta", async () => {
    const ac = new AbortController();
    const fn = mock(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
          setTimeout(() => ac.abort(new Error("cancelado")), 5);
        }),
    );
    await expect(
      resilience({ maxAttempts: 5, signal: ac.signal }).attempt(fn),
    ).rejects.toThrow("cancelado");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("abortar durante onRetry evita el siguiente intento", async () => {
    const ac = new AbortController();
    const fn = mock(() => {
      throw new Error("falla");
    });
    await expect(
      resilience({
        maxAttempts: 3,
        signal: ac.signal,
        onRetry: () => ac.abort(new Error("cancelado")),
      }).attempt(fn),
    ).rejects.toThrow("cancelado");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("funciona con fetch pasando el signal", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("hola") });
    try {
      let calls = 0;
      const text = await resilience({ maxAttempts: 2 }).attempt(async ({ signal }) => {
        calls++;
        if (calls === 1) throw new Error("red caída");
        const res = await fetch(server.url, { signal });
        return res.text();
      });
      expect(text).toBe("hola");
    } finally {
      server.stop(true);
    }
  });

  test("delay espera los ms indicados entre intentos", async () => {
    const times: number[] = [];
    await resilience({ maxAttempts: 3, delay: 30 }).attempt(({ attempt }) => {
      times.push(performance.now());
      if (attempt < 3) throw new Error();
    });
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(25);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(25);
  });

  test("delay no espera antes del primer intento", async () => {
    const start = performance.now();
    await resilience({ maxAttempts: 3, delay: 200 }).attempt(() => 1);
    expect(performance.now() - start).toBeLessThan(100);
  });

  test("delay como función recibe el contexto y onRetry recibe el valor", async () => {
    const delay = mock(({ attempt }: { attempt: number }) => attempt * 5);
    const events: RetryEvent[] = [];
    await resilience({
      maxAttempts: 3,
      delay,
      onRetry: (e) => void events.push(e),
    }).attempt(({ attempt }) => {
      if (attempt < 3) throw new Error(`e${attempt}`);
    });
    expect(delay).toHaveBeenCalledTimes(2);
    expect(events.map((e) => [e.attempt, e.delay])).toEqual([
      [2, 10],
      [3, 15],
    ]);
  });

  test("abortar durante el delay rechaza de inmediato", async () => {
    const ac = new AbortController();
    const fn = mock(() => {
      throw new Error("falla");
    });
    setTimeout(() => ac.abort(new Error("cancelado")), 10);
    const start = performance.now();
    await expect(
      resilience({ maxAttempts: 3, delay: 5_000, signal: ac.signal }).attempt(fn),
    ).rejects.toThrow("cancelado");
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("valida delay", async () => {
    expect(() => resilience({ delay: -1 })).toThrow(RangeError);
    expect(() => resilience({ delay: Number.NaN })).toThrow(RangeError);
    await expect(
      resilience({ maxAttempts: 2, delay: () => -5 }).attempt(() => {
        throw new Error("x");
      }),
    ).rejects.toThrow(RangeError);
  });

  test("retryable false rechaza sin reintentar", async () => {
    const fatal = new Error("401");
    const fn = mock(() => {
      throw fatal;
    });
    const retryable = mock((error: unknown) => error !== fatal);
    await expect(
      resilience({ maxAttempts: 5, retryable }).attempt(fn),
    ).rejects.toBe(fatal);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(retryable).toHaveBeenCalledWith(fatal, { attempt: 1, maxAttempts: 5 });
  });

  test("retryable false: el error de attempt se captura con try/catch", async () => {
    class HttpError extends Error {
      constructor(public status: number) {
        super(`HTTP ${status}`);
      }
    }
    const original = new HttpError(401);
    const fn = mock(() => {
      throw original;
    });

    let caught: unknown;
    try {
      await resilience({ maxAttempts: 3, retryable: () => false }).attempt(fn);
      throw new Error("no debería llegar aquí");
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(original);
    expect(caught).toBeInstanceOf(HttpError);
    expect((caught as HttpError).status).toBe(401);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("retryable true sigue reintentando y puede ser async", async () => {
    const fn = mock(({ attempt }: { attempt: number }) => {
      if (attempt < 3) throw new Error("503");
      return "ok";
    });
    const result = await resilience({
      maxAttempts: 3,
      retryable: async () => true,
    }).attempt(fn);
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  test("retryable no se llama en el último intento", async () => {
    const retryable = mock(() => true);
    await expect(
      resilience({ maxAttempts: 2, retryable }).attempt(() => {
        throw new Error("x");
      }),
    ).rejects.toThrow("x");
    expect(retryable).toHaveBeenCalledTimes(1);
  });

  test("timeout aborta el signal del intento y falla con TimeoutError", async () => {
    let signal: AbortSignal | undefined;
    const error = await resilience({ waitForTask: false, timeout: 20 })
      .attempt((control) => {
        signal = control.signal;
        return new Promise(() => {});
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("TimeoutError");
    expect(signal?.aborted).toBe(true);
  });

  test("timeout dispara el evento abort en control.signal", async () => {
    const onAbort = mock((_event: Event) => {});
    let reason: unknown;
    await expect(
      resilience({ maxAttempts: 1, waitForTask: false, timeout: 20 }).attempt(({ signal }) => {
        signal.addEventListener("abort", (event) => {
          reason = signal.reason;
          onAbort(event);
        });
        return new Promise(() => {});
      }),
    ).rejects.toThrow();
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(onAbort.mock.calls[0]![0].type).toBe("abort");
    expect(reason).toBeInstanceOf(DOMException);
    expect((reason as DOMException).name).toBe("TimeoutError");
  });

  test("timeout aborta un fetch lento mediante control.signal", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: async () => {
        await Bun.sleep(500);
        return new Response("tarde");
      },
    });
    try {
      const signals: AbortSignal[] = [];
      const start = performance.now();
      const error = await resilience({ maxAttempts: 2, timeout: 50 })
        .attempt(async ({ signal }) => {
          signals.push(signal);
          const res = await fetch(server.url, { signal });
          return res.text();
        })
        .catch((e: unknown) => e);
      expect((error as DOMException).name).toBe("TimeoutError");
      expect(signals).toHaveLength(2);
      expect(signals.every((s) => s.aborted)).toBe(true);
      expect(performance.now() - start).toBeLessThan(400);
    } finally {
      server.stop(true);
    }
  });

  test("timeout se reintenta como cualquier otro fallo", async () => {
    const fn = mock(async ({ attempt }: { attempt: number }) => {
      if (attempt === 1) await Bun.sleep(100);
      return attempt;
    });
    expect(await resilience({ waitForTask: false, maxAttempts: 2, timeout: 20 }).attempt(fn)).toBe(2);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  test("timeout no afecta a un intento que termina a tiempo", async () => {
    let signal: AbortSignal | undefined;
    await resilience({ timeout: 20 }).attempt((control) => {
      signal = control.signal;
      return 1;
    });
    await Bun.sleep(40);
    expect(signal?.aborted).toBe(false);
  });

  test("delay acepta helpers de backoff", async () => {
    const events: RetryEvent[] = [];
    await resilience({
      maxAttempts: 4,
      delay: exponentialBackoff(1),
      onRetry: (e) => void events.push(e),
    }).attempt(({ attempt }) => {
      if (attempt < 4) throw new Error();
    });
    expect(events.map((e) => e.delay)).toEqual([1, 2, 4]);
  });

  test("valida timeout", () => {
    expect(() => resilience({ timeout: 0 })).toThrow(RangeError);
    expect(() => resilience({ timeout: -1 })).toThrow(RangeError);
  });

  test("valida maxAttempts", () => {
    expect(() => resilience({ maxAttempts: 0 })).toThrow(RangeError);
    expect(() => resilience({ maxAttempts: 1.5 })).toThrow(RangeError);
    expect(() => resilience({ attempts: 0 })).toThrow(RangeError);
  });

  test("attempts sigue funcionando como alias deprecado de maxAttempts", async () => {
    const fn = mock(() => {
      throw new Error("x");
    });
    const seen: number[] = [];
    await expect(
      resilience({
        attempts: 3,
        onRetry: (e) => void seen.push(e.attempts),
      }).attempt((control) => {
        seen.push(control.attempts);
        return fn();
      }),
    ).rejects.toThrow("x");
    expect(fn).toHaveBeenCalledTimes(3);
    expect(seen).toEqual([3, 3, 3, 3, 3]);
  });

  test("execute es un alias de attempt", async () => {
    const fn = mock(({ attempt }: { attempt: number }) => {
      if (attempt < 2) throw new Error("todavía no");
      return attempt;
    });
    expect(await resilience({ maxAttempts: 3 }).execute(fn)).toBe(2);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(await resilience().execute(() => Promise.reject(new Error("x")), () => "fb")).toBe("fb");
  });

  test("maxAttempts tiene prioridad sobre attempts", async () => {
    const fn = mock(() => {
      throw new Error("x");
    });
    await expect(resilience({ maxAttempts: 2, attempts: 5 }).attempt(fn)).rejects.toThrow("x");
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe("fallback", () => {
  test("no se llama si la función funciona", async () => {
    const fallback = mock(() => 0);
    expect(await resilience({ fallback }).attempt(() => 1)).toBe(1);
    expect(fallback).not.toHaveBeenCalled();
  });

  test("recibe el último error, los fallos y los intentos; su valor es el resultado", async () => {
    const errors = [new Error("e1"), new Error("e2"), new Error("e3")];
    const fallback = mock(async (_e: unknown, _ctx: FallbackContext) => null);
    const result = await resilience({ maxAttempts: 3, fallback }).attempt(
      ({ attempt }): string => {
        throw errors[attempt - 1];
      },
    );
    expect(result).toBeNull();
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fallback.mock.calls[0]).toEqual([
      errors[2],
      { failures: 3, attempt: 3, maxAttempts: 3 },
    ]);
  });

  test("si retryable corta antes, informa los intentos que se ejecutaron", async () => {
    const fallback = mock((_e: unknown, _ctx: FallbackContext) => "x");
    const error = new Error("401");
    await resilience({
      maxAttempts: 5,
      retryable: (_e, { attempt }) => attempt < 2,
      fallback,
    }).attempt(() => {
      throw error;
    });
    expect(fallback.mock.calls[0]).toEqual([
      error,
      { failures: 2, attempt: 2, maxAttempts: 5 },
    ]);
  });

  test("el último error se puede leer en onFailure", async () => {
    const original = new Error("x");
    const onFailure = mock((_error: unknown) => {});
    const result = await resilience({
      onFailure,
      fallback: () => "default",
    }).attempt((): string => {
      throw original;
    });
    expect(result).toBe("default");
    expect(onFailure.mock.calls[0]![0]).toBe(original);
  });

  test("si el fallback lanza, attempt rechaza con ese error", async () => {
    await expect(
      resilience({
        fallback: (): string => {
          throw new Error("desde fallback");
        },
      }).attempt(() => {
        throw new Error("original");
      }),
    ).rejects.toThrow("desde fallback");
  });

  test("se usa cuando retryable devuelve false", async () => {
    const fn = mock((): string => {
      throw new Error("401");
    });
    const result = await resilience({
      maxAttempts: 3,
      retryable: () => false,
      fallback: () => "fallback",
    }).attempt(fn);
    expect(result).toBe("fallback");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("se usa cuando vence el timeout de todos los intentos", async () => {
    const result = await resilience({
      maxAttempts: 2,
      timeout: 10,
      waitForTask: false,
      fallback: () => "TimeoutError",
    }).attempt(() => new Promise<string>(() => {}));
    expect(result).toBe("TimeoutError");
  });

  test("no se llama cuando se aborta el signal", async () => {
    const ac = new AbortController();
    const fallback = mock(() => null);
    setTimeout(() => ac.abort(new Error("cancelado")), 5);
    await expect(
      resilience({ signal: ac.signal, fallback }).attempt(
        ({ signal }) =>
          new Promise<null>((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason)),
          ),
      ),
    ).rejects.toThrow("cancelado");
    expect(fallback).not.toHaveBeenCalled();
  });
});

describe("fallback como segundo argumento de attempt", () => {
  test("se usa cuando la ejecución falla y recibe los mismos argumentos", async () => {
    const error = new Error("x");
    const fallback = mock((_e: unknown, _ctx: FallbackContext) => "respaldo");
    const result = await resilience({ maxAttempts: 2 }).attempt((): number => {
      throw error;
    }, fallback);
    expect(result).toBe("respaldo");
    expect(fallback.mock.calls[0]).toEqual([
      error,
      { failures: 2, attempt: 2, maxAttempts: 2 },
    ]);
  });

  test("no se llama si la función funciona", async () => {
    const fallback = mock(() => "respaldo");
    expect(await resilience().attempt(() => 1, fallback)).toBe(1);
    expect(fallback).not.toHaveBeenCalled();
  });

  test("tiene prioridad sobre el fallback de las opciones", async () => {
    const optionsFallback = mock(() => "opciones");
    const result = await resilience({ fallback: optionsFallback }).attempt(
      (): string => {
        throw new Error("x");
      },
      async () => "attempt",
    );
    expect(result).toBe("attempt");
    expect(optionsFallback).not.toHaveBeenCalled();
  });

  test("onSettled recibe status fallback con su valor", async () => {
    const onSettled = mock((_e: unknown) => {});
    await resilience({ onSettled }).attempt(
      () => {
        throw new Error("x");
      },
      () => "respaldo",
    );
    expect(onSettled.mock.calls[0]![0]).toMatchObject({
      status: "fallback",
      value: "respaldo",
    });
  });

  test("no se llama cuando se aborta el signal", async () => {
    const ac = new AbortController();
    ac.abort(new Error("cancelado"));
    const fallback = mock(() => null);
    await expect(
      resilience({ signal: ac.signal }).attempt(() => 1, fallback),
    ).rejects.toThrow("cancelado");
    expect(fallback).not.toHaveBeenCalled();
  });
});

describe("waitForTask", () => {
  test("por defecto, si la tarea resuelve con un valor al recibir abort, attempt entrega ese valor", async () => {
    const ac = new AbortController();
    const { promise: listening, resolve: ready } = Promise.withResolvers<void>();
    const pending = resilience({ signal: ac.signal }).attempt(
      ({ signal }) =>
        new Promise<string>((resolve) => {
          signal.addEventListener("abort", () => resolve("resultado parcial"));
          ready();
        }),
    );
    await listening;
    ac.abort();
    expect(await pending).toBe("resultado parcial");
  });

  // Tarea que ignora el signal y termina sola después de `ms`.
  const stubborn = (ms: number, value = "terminó") => async () => {
    await Bun.sleep(ms);
    return value;
  };

  test("waitForTask: false, timeout rechaza en el momento con TimeoutError", async () => {
    const start = performance.now();
    const error = await resilience({ maxAttempts: 1, waitForTask: false, timeout: 20 })
      .attempt(stubborn(200))
      .catch((e: unknown) => e);
    expect((error as DOMException).name).toBe("TimeoutError");
    expect(performance.now() - start).toBeLessThan(150);
  });

  test("waitForTask: false, abortar signal rechaza en el momento aunque la tarea ignore el signal", async () => {
    const start = performance.now();
    const error = await resilience({ waitForTask: false, signal: AbortSignal.timeout(20) })
      .attempt(stubborn(200))
      .catch((e: unknown) => e);
    expect((error as DOMException).name).toBe("TimeoutError");
    expect(performance.now() - start).toBeLessThan(150);
  });

  test("waitForTask: false, un abort manual rechaza con su reason", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error("cancelado")), 10);
    await expect(
      resilience({ waitForTask: false, signal: ac.signal }).attempt(stubborn(200)),
    ).rejects.toThrow("cancelado");
  });

  test("waitForTask con timeout: aborta control.signal pero entrega el resultado de la tarea", async () => {
    let signal: AbortSignal | undefined;
    const result = await resilience({ timeout: 20, waitForTask: true }).attempt(
      async (control) => {
        signal = control.signal;
        await Bun.sleep(60);
        return "terminó";
      },
    );
    expect(result).toBe("terminó");
    expect(signal?.aborted).toBe(true);
    expect((signal?.reason as DOMException).name).toBe("TimeoutError");
  });

  test("waitForTask con signal: espera a la tarea y entrega su resultado", async () => {
    const result = await resilience({
      signal: AbortSignal.timeout(20),
      waitForTask: true,
    }).attempt(stubborn(60));
    expect(result).toBe("terminó");
  });

  test("waitForTask: si la tarea lanza al abortar, attempt rechaza con ese error", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 10);
    await expect(
      resilience({ signal: ac.signal, waitForTask: true }).attempt(
        ({ signal }) =>
          new Promise((_, reject) =>
            signal.addEventListener("abort", () =>
              reject(new Error("la tarea se detuvo")),
            ),
          ),
      ),
    ).rejects.toThrow("la tarea se detuvo");
  });

  test("waitForTask con timeout: si la tarea lanza, se reintenta", async () => {
    const onTimeout = mock(() => {});
    const fn = mock(({ signal, attempt }: { signal: AbortSignal; attempt: number }) => {
      if (attempt === 2) return "ok";
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    });
    const result = await resilience({
      maxAttempts: 2,
      timeout: 10,
      waitForTask: true,
      onTimeout,
    }).attempt(fn);
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });
});

describe("escenarios timeout / signal / waitForTask", () => {
  // Escala: 1 s → 20 ms, 5 s → 100 ms.
  const ONE_SECOND = 20;
  const FIVE_SECONDS = 100;

  // Tarea de "5 s" que ignora el signal y devuelve un valor al terminar.
  const task5s = () => {
    const state = { runs: 0, finished: 0 };
    const fn = mock(async ({ attempt }: { attempt: number }) => {
      state.runs++;
      await Bun.sleep(FIVE_SECONDS);
      state.finished++;
      return `valor del intento ${attempt}`;
    });
    return { fn, state };
  };

  test("maxAttempts 5 + timeout 1s + waitForTask: false: TimeoutError y la tarea se ejecuta 5 veces", async () => {
    const { fn } = task5s();
    const error = await resilience({ waitForTask: false, maxAttempts: 5, timeout: ONE_SECOND })
      .attempt(fn)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("TimeoutError");
    expect(fn).toHaveBeenCalledTimes(5);
  });

  test("maxAttempts 5 + timeout 1s + waitForTask: false: cada intento recibe un signal abortado con reason TimeoutError", async () => {
    const signals: AbortSignal[] = [];
    const reasons: unknown[] = [];
    await resilience({ waitForTask: false, maxAttempts: 5, timeout: ONE_SECOND })
      .attempt(async ({ signal }) => {
        signals.push(signal);
        signal.addEventListener("abort", () => reasons.push(signal.reason));
        await Bun.sleep(FIVE_SECONDS);
      })
      .catch(() => {});

    // Referencia: el reason que produce AbortSignal.timeout(1s).
    const native = AbortSignal.timeout(ONE_SECOND);
    await new Promise((r) => native.addEventListener("abort", r, { once: true }));
    const expected = native.reason as DOMException;

    expect(signals).toHaveLength(5);
    expect(new Set(signals).size).toBe(5); // un signal nuevo por intento
    expect(reasons).toHaveLength(5);
    for (const [i, signal] of signals.entries()) {
      expect(signal.aborted).toBe(true);
      expect(signal.reason).toBe(reasons[i]);
      // Equivalente a AbortSignal.timeout(): mismo tipo, name y code.
      // (El message no se compara: cada runtime usa un texto distinto.)
      const reason = signal.reason as DOMException;
      expect(reason).toBeInstanceOf(DOMException);
      expect(reason.constructor).toBe(expected.constructor);
      expect(reason.name).toBe(expected.name); // "TimeoutError"
      expect(reason.code).toBe(expected.code); // 23
    }
  });

  test("signal AbortSignal.timeout(1s) + waitForTask: false: rechaza con signal.reason y la tarea sigue ejecutándose", async () => {
    const { fn, state } = task5s();
    const signal = AbortSignal.timeout(ONE_SECOND);
    const start = performance.now();
    const error = await resilience({ waitForTask: false, signal })
      .attempt(fn)
      .catch((e: unknown) => e);

    expect(error).toBe(signal.reason);
    expect((error as DOMException).name).toBe("TimeoutError");
    expect(performance.now() - start).toBeLessThan(FIVE_SECONDS);
    // La tarea sigue corriendo después de que attempt rechazó...
    expect(state.finished).toBe(0);
    // ...y termina por su cuenta.
    await Bun.sleep(FIVE_SECONDS);
    expect(state.finished).toBe(1);
  });

  test("signal AbortSignal.timeout(1s) + waitForTask: devuelve el valor de la tarea tras 5s", async () => {
    const { fn } = task5s();
    const start = performance.now();
    const result = await resilience({
      signal: AbortSignal.timeout(ONE_SECOND),
      waitForTask: true,
    }).attempt(fn);
    expect(result).toBe("valor del intento 1");
    expect(performance.now() - start).toBeGreaterThanOrEqual(FIVE_SECONDS - 5);
  });

  test("signal + waitForTask: si la tarea lanza, rechaza con ese error sin reintentar ni fallback", async () => {
    const fallback = mock(() => "fallback");
    const settled = mock((_e: { status: string }) => {});
    const fn = mock(async () => {
      await Bun.sleep(FIVE_SECONDS);
      throw new Error("error de la tarea");
    });
    await expect(
      resilience({
        maxAttempts: 5,
        signal: AbortSignal.timeout(ONE_SECOND),
        waitForTask: true,
        fallback,
        onSettled: settled,
      }).attempt(fn),
    ).rejects.toThrow("error de la tarea");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
    expect(settled.mock.calls[0]![0].status).toBe("aborted");
  });

  test("signal + waitForTask: si vence durante el delay, rechaza en el momento con signal.reason", async () => {
    const signal = AbortSignal.timeout(ONE_SECOND);
    const fn = mock(() => {
      throw new Error("falla rápido");
    });
    const start = performance.now();
    const error = await resilience({
      maxAttempts: 5,
      delay: FIVE_SECONDS * 10,
      signal,
      waitForTask: true,
    })
      .attempt(fn)
      .catch((e: unknown) => e);
    expect(error).toBe(signal.reason);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(performance.now() - start).toBeLessThan(FIVE_SECONDS);
  });

  test("maxAttempts 5 + timeout 1s + waitForTask: devuelve el valor del primer intento si no falla", async () => {
    // Con waitForTask, el primer intento termina bien aunque venció su
    // timeout, así que cuenta como éxito y no se reintenta.
    const { fn } = task5s();
    const result = await resilience({
      maxAttempts: 5,
      timeout: ONE_SECOND,
      waitForTask: true,
    }).attempt(fn);
    expect(result).toBe("valor del intento 1");
    expect(fn).toHaveBeenCalledTimes(1);
  });
  test("maxAttempts 5 + timeout 1s + waitForTask: si el primer intento falla, se reintenta", async () => {
    const fn = mock(async ({ attempt }: { attempt: number }) => {
      await Bun.sleep(FIVE_SECONDS);
      if (attempt === 1) throw new Error("falló el intento 1");
      return `valor del intento ${attempt}`;
    });
    const result = await resilience({
      maxAttempts: 5,
      timeout: ONE_SECOND,
      waitForTask: true,
    }).attempt(fn);
    expect(result).toBe("valor del intento 2");
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe("hooks del ciclo de vida", () => {
  const recorder = () => {
    const log: string[] = [];
    const hooks = {
      onStart: ({ attempt, maxAttempts }: { attempt: number; maxAttempts: number }) =>
        void log.push(`start ${attempt}/${maxAttempts}`),
      onAttempt: ({ attempt }: { attempt: number }) => void log.push(`attempt ${attempt}`),
      onTimeout: ({ attempt, timeout }: { attempt: number; timeout: number }) =>
        void log.push(`timeout ${attempt} ${timeout}ms`),
      onError: (e: unknown, { attempt, willRetry }: { attempt: number; willRetry: boolean }) =>
        void log.push(`error ${attempt} ${(e as Error).message} retry=${willRetry}`),
      onRetry: ({ attempt }: { attempt: number }) => void log.push(`retry ${attempt}`),
      onSuccess: (v: unknown, { attempt }: { attempt: number }) =>
        void log.push(`success ${attempt} ${v}`),
      onFailure: (e: unknown, { attempt }: { attempt: number }) =>
        void log.push(`failure ${attempt} ${(e as Error).message}`),
      onAbort: (r: unknown) => void log.push(`abort ${(r as Error).message}`),
      onSettled: (e: { status: string; attempt: number }) =>
        void log.push(`settled ${e.status} ${e.attempt}`),
    };
    return { log, hooks };
  };

  test("orden en un éxito tras un reintento", async () => {
    const { log, hooks } = recorder();
    await resilience({ maxAttempts: 3, ...hooks }).attempt(({ attempt }) => {
      if (attempt === 1) throw new Error("e1");
      return "ok";
    });
    expect(log).toEqual([
      "start 0/3",
      "attempt 1",
      "error 1 e1 retry=true",
      "retry 2",
      "attempt 2",
      "success 2 ok",
      "settled success 2",
    ]);
  });

  test("orden en un fallo definitivo", async () => {
    const { log, hooks } = recorder();
    await expect(
      resilience({ maxAttempts: 2, ...hooks }).attempt(({ attempt }) => {
        throw new Error(`e${attempt}`);
      }),
    ).rejects.toThrow("e2");
    expect(log).toEqual([
      "start 0/2",
      "attempt 1",
      "error 1 e1 retry=true",
      "retry 2",
      "attempt 2",
      "error 2 e2 retry=false",
      "failure 2 e2",
      "settled failure 2",
    ]);
  });

  test("retryable false marca willRetry=false", async () => {
    const { log, hooks } = recorder();
    await expect(
      resilience({ maxAttempts: 3, retryable: () => false, ...hooks }).attempt(() => {
        throw new Error("401");
      }),
    ).rejects.toThrow("401");
    expect(log).toContain("error 1 401 retry=false");
    expect(log).toContain("failure 1 401");
  });

  test("onTimeout se llama antes de onError", async () => {
    const { log, hooks } = recorder();
    await expect(
      resilience({ maxAttempts: 1, waitForTask: false, timeout: 10, ...hooks }).attempt(() => new Promise(() => {})),
    ).rejects.toThrow();
    expect(log.slice(1, 4)).toEqual([
      "attempt 1",
      "timeout 1 10ms",
      "error 1 The attempt timed out after 10 ms retry=false",
    ]);
  });

  test("con fallback, onSettled recibe status fallback y el valor", async () => {
    const settled = mock((_e: unknown) => {});
    const onFailure = mock(() => {});
    const result = await resilience({
      maxAttempts: 1,
      fallback: () => "default",
      onFailure,
      onSettled: settled,
    }).attempt(() => {
      throw new Error("x");
    });
    expect(result).toBe("default");
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(settled.mock.calls[0]![0]).toMatchObject({
      status: "fallback",
      value: "default",
      attempt: 1,
      maxAttempts: 1,
    });
  });

  test("al abortar se llama onAbort y onSettled aborted, no onFailure", async () => {
    const { log, hooks } = recorder();
    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error("cancelado")), 5);
    await expect(
      resilience({ signal: ac.signal, ...hooks }).attempt(
        ({ signal }) =>
          new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason)),
          ),
      ),
    ).rejects.toThrow("cancelado");
    expect(log).toEqual([
      "start 0/4",
      "attempt 1",
      "abort cancelado",
      "settled aborted 1",
    ]);
  });

  test("los hooks async se esperan", async () => {
    const log: string[] = [];
    await resilience({
      onStart: async () => {
        await Bun.sleep(5);
        log.push("start");
      },
      onSuccess: async () => {
        await Bun.sleep(5);
        log.push("success");
      },
    }).attempt(() => void log.push("run"));
    expect(log).toEqual(["start", "run", "success"]);
  });

  test("si un hook lanza, attempt rechaza con ese error", async () => {
    await expect(
      resilience({
        onStart: () => {
          throw new Error("hook");
        },
      }).attempt(() => 1),
    ).rejects.toThrow("hook");
  });
});

describe("utilidades en resilience.*", () => {
  test("los helpers están disponibles como propiedades", () => {
    expect(resilience.exponentialBackoff).toBe(exponentialBackoff);
    for (const name of [
      "fixedBackoff",
      "linearBackoff",
      "exponentialBackoff",
      "fibonacciBackoff",
      "circuitBreaker",
      "bulkhead",
      "throttle",
      "cache",
      "dedupe",
      "CircuitOpenError",
      "BulkheadRejectedError",
      "ThrottleError",
    ] as const) {
      expect(typeof resilience[name]).toBe("function");
    }
  });

  test("resilience.exponentialBackoff se usa en delay", async () => {
    const delays: number[] = [];
    await resilience({
      maxAttempts: 3,
      delay: resilience.exponentialBackoff(1),
      onRetry: ({ delay }) => void delays.push(delay),
    }).attempt(({ attempt }) => {
      if (attempt < 3) throw new Error();
    });
    expect(delays).toEqual([1, 2]);
  });
});
