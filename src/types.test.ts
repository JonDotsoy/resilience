/**
 * Pruebas de tipos. `expectTypeOf` no hace nada en runtime: lo que se valida
 * aquí lo revisa `tsc` (`bun run typecheck`). Las líneas con
 * `@ts-expect-error` deben dar error de tipos; si dejan de darlo, `tsc` falla.
 */
import { describe, expectTypeOf, test } from "bun:test";
import resilience, {
  BulkheadRejectedError,
  CircuitOpenError,
  DEFAULT_MAX_ATTEMPTS,
  ThrottleError,
  bulkhead,
  cache,
  circuitBreaker,
  dedupe,
  defaultDelay,
  exponentialBackoff,
  fibonacciBackoff,
  fixedBackoff,
  linearBackoff,
  resilience as namedResilience,
  type AttemptEvent,
  type Bulkhead,
  type Cache,
  type CircuitBreaker,
  type CircuitState,
  type Control,
  type DelayContext,
  type DelayFn,
  type Dedupe,
  type ErrorContext,
  type Fallback,
  type FallbackContext,
  type LifecycleContext,
  type Resilience,
  type ResilienceOptions,
  type RetryEvent,
  type RetryableContext,
  type SettledEvent,
  type Throttle,
  type TimeoutEvent,
} from "./index.js";

interface User {
  id: number;
  name: string;
}

const user: User = { id: 1, name: "Ada" };

/**
 * Para los casos que deben dar error de tipos: `tsc` revisa el cuerpo, pero
 * nunca se ejecuta en runtime.
 */
const compileOnly = (_fn: () => unknown): void => {};

describe("tipos de attempt", () => {
  test("const r: R = await resilience().attempt((): R => ...)", async () => {
    const r: User = await resilience().attempt((): User => user);
    expectTypeOf(r).toEqualTypeOf<User>();
  });

  test("el resultado es el tipo que devuelve la función", () => {
    const res = resilience();
    expectTypeOf(res).toEqualTypeOf<Resilience>();
    expectTypeOf(res.attempt((): User => user)).toEqualTypeOf<Promise<User>>();
    expectTypeOf(res.attempt(() => 1)).toEqualTypeOf<Promise<number>>();
    expectTypeOf(res.attempt(() => "x" as const)).toEqualTypeOf<Promise<"x">>();
  });

  test("una función async no anida la promesa", () => {
    const pending = resilience({ maxAttempts: 3 }).attempt(
      async (): Promise<User> => user,
    );
    expectTypeOf(pending).toEqualTypeOf<Promise<User>>();
  });

  test("la función recibe Control", () => {
    resilience().attempt((control) => {
      expectTypeOf(control).toEqualTypeOf<Control>();
      expectTypeOf(control.signal).toEqualTypeOf<AbortSignal>();
      expectTypeOf(control.attempt).toEqualTypeOf<number>();
      expectTypeOf(control.maxAttempts).toEqualTypeOf<number>();
      expectTypeOf(control.lastError).toEqualTypeOf<unknown>();
      return null;
    });
  });

  test("no se puede asignar a un tipo distinto", () => {
    compileOnly(async () => {
      // @ts-expect-error el resultado es User, no string
      const _s: string = await resilience().attempt((): User => user);
    });
  });
});

interface Cached {
  cached: true;
}

const cached: Cached = { cached: true };

describe("tipos de fallback", () => {
  test("fallback es (lastError, context) => F | Promise<F>", () => {
    type OptionFallback = NonNullable<ResilienceOptions<Cached>["fallback"]>;
    expectTypeOf<OptionFallback>().toEqualTypeOf<Fallback<Cached>>();
    expectTypeOf<Fallback<Cached>>().parameters.toEqualTypeOf<
      [lastError: unknown, context: FallbackContext]
    >();
    expectTypeOf<Fallback<Cached>>().returns.toEqualTypeOf<
      Cached | Promise<Cached>
    >();
  });

  test("FallbackContext tiene failures, attempt y maxAttempts", () => {
    expectTypeOf<FallbackContext>().toEqualTypeOf<{
      readonly failures: number;
      readonly attempt: number;
      readonly maxAttempts: number;
    }>();
  });

  test("el fallback de las opciones recibe el último error y el contexto", () => {
    resilience({
      fallback: (lastError, context) => {
        expectTypeOf(lastError).toEqualTypeOf<unknown>();
        expectTypeOf(context).toEqualTypeOf<FallbackContext>();
        expectTypeOf(context.failures).toEqualTypeOf<number>();
        expectTypeOf(context.attempt).toEqualTypeOf<number>();
        expectTypeOf(context.maxAttempts).toEqualTypeOf<number>();
        return cached;
      },
    });
  });

  test("el fallback de attempt recibe el último error y el contexto", () => {
    resilience().attempt(
      () => user,
      (lastError, { failures, attempt, maxAttempts }) => {
        expectTypeOf(lastError).toEqualTypeOf<unknown>();
        expectTypeOf(failures).toEqualTypeOf<number>();
        expectTypeOf(attempt).toEqualTypeOf<number>();
        expectTypeOf(maxAttempts).toEqualTypeOf<number>();
        return cached;
      },
    );
  });

  test("los argumentos son opcionales de usar", () => {
    expectTypeOf(resilience({ fallback: () => cached }).attempt(() => user))
      .toEqualTypeOf<Promise<User | Cached>>();
    expectTypeOf(resilience().attempt(() => user, () => cached)).toEqualTypeOf<
      Promise<User | Cached>
    >();
  });

  test("resilience({ fallback: () => R }).attempt(() => T): Promise<R | T>", () => {
    const res = resilience({ fallback: (): Cached => cached });
    expectTypeOf(res).toEqualTypeOf<Resilience<Cached>>();
    expectTypeOf(res.attempt((): User => user)).toEqualTypeOf<
      Promise<User | Cached>
    >();
  });

  test("resilience().attempt(() => T, () => R): Promise<R | T>", () => {
    expectTypeOf(
      resilience().attempt((): User => user, (): Cached => cached),
    ).toEqualTypeOf<Promise<User | Cached>>();
  });

  test("los fallbacks pueden ser async", () => {
    expectTypeOf(
      resilience({ fallback: async (): Promise<Cached> => cached }).attempt(
        async (): Promise<User> => user,
      ),
    ).toEqualTypeOf<Promise<User | Cached>>();
    expectTypeOf(
      resilience().attempt(
        async (): Promise<User> => user,
        async (): Promise<Cached> => cached,
      ),
    ).toEqualTypeOf<Promise<User | Cached>>();
  });

  test("el fallback de attempt reemplaza al de las opciones", () => {
    const res = resilience({ fallback: (): Cached => cached });
    expectTypeOf(res.attempt((): User => user, () => null)).toEqualTypeOf<
      Promise<User | null>
    >();
  });

  test("con el mismo tipo el resultado no es una unión", async () => {
    const r: User = await resilience({ fallback: (): User => user }).attempt(
      (): User => user,
    );
    expectTypeOf(r).toEqualTypeOf<User>();
    const r2: User = await resilience().attempt(
      (): User => user,
      (): User => user,
    );
    expectTypeOf(r2).toEqualTypeOf<User>();
  });

  test("el resultado con fallback no se puede asignar solo a T", () => {
    compileOnly(async () => {
      // @ts-expect-error el resultado es User | Cached
      const _u: User = await resilience({ fallback: () => cached }).attempt(
        (): User => user,
      );
    });
    compileOnly(async () => {
      // @ts-expect-error el resultado es User | Cached
      const _u: User = await resilience().attempt((): User => user, () => cached);
    });
  });

  test("resilience().attempt(() => T).catch(() => R): Promise<T | R>", () => {
    expectTypeOf(
      resilience().attempt((): User => user).catch((): Cached => cached),
    ).toEqualTypeOf<Promise<User | Cached>>();
    expectTypeOf(
      resilience()
        .attempt(async (): Promise<User> => user)
        .catch(async (error): Promise<Cached> => {
          expectTypeOf(error).toEqualTypeOf<any>();
          return cached;
        }),
    ).toEqualTypeOf<Promise<User | Cached>>();
  });

  test(".catch da el mismo tipo que el fallback", () => {
    const withCatch = resilience().attempt((): User => user).catch(() => cached);
    const withFallback = resilience().attempt(
      (): User => user,
      () => cached,
    );
    expectTypeOf(withCatch).toEqualTypeOf(withFallback);
    expectTypeOf(
      resilience({ fallback: () => cached }).attempt((): User => user),
    ).toEqualTypeOf(withCatch);
  });

  test("rechaza argumentos con otros tipos", () => {
    resilience({
      // @ts-expect-error lastError es unknown, no Error
      fallback: (_lastError: Error) => cached,
    });
    resilience({
      // @ts-expect-error el contexto no tiene la propiedad retries
      fallback: (_e: unknown, _ctx: { retries: number }) => cached,
    });
    compileOnly(() => {
      resilience().attempt(
        () => user,
        // @ts-expect-error failures es un número
        (_e: unknown, _ctx: { failures: string }) => cached,
      );
    });
    compileOnly(() => {
      resilience().attempt(
        () => user,
        // @ts-expect-error no hay un tercer argumento
        (_e: unknown, _ctx: FallbackContext, _extra: number) => cached,
      );
    });
  });

  test("el fallback debe devolver el F declarado", () => {
    compileOnly(() => {
      // @ts-expect-error null no es User
      resilience<User>({ fallback: () => null });
    });
  });
});

describe("tipos de las exportaciones", () => {
  test("default y named son la misma función", () => {
    expectTypeOf(resilience).toEqualTypeOf(namedResilience);
  });

  test("las utilidades también cuelgan de resilience", () => {
    expectTypeOf(resilience.fixedBackoff).toEqualTypeOf(fixedBackoff);
    expectTypeOf(resilience.linearBackoff).toEqualTypeOf(linearBackoff);
    expectTypeOf(resilience.exponentialBackoff).toEqualTypeOf(exponentialBackoff);
    expectTypeOf(resilience.fibonacciBackoff).toEqualTypeOf(fibonacciBackoff);
    expectTypeOf(resilience.circuitBreaker).toEqualTypeOf(circuitBreaker);
    expectTypeOf(resilience.bulkhead).toEqualTypeOf(bulkhead);
    expectTypeOf(resilience.throttle).toEqualTypeOf<
      typeof import("./index.js").throttle
    >();
    expectTypeOf(resilience.cache).toEqualTypeOf(cache);
    expectTypeOf(resilience.dedupe).toEqualTypeOf(dedupe);
    expectTypeOf(resilience.CircuitOpenError).toEqualTypeOf(CircuitOpenError);
    expectTypeOf(resilience.BulkheadRejectedError).toEqualTypeOf(
      BulkheadRejectedError,
    );
    expectTypeOf(resilience.ThrottleError).toEqualTypeOf(ThrottleError);
  });
});

describe("tipos de las opciones", () => {
  test("todas las opciones son opcionales", () => {
    expectTypeOf(resilience).toBeCallableWith();
    expectTypeOf(resilience).toBeCallableWith({});
  });

  test("maxAttempts, signal, timeout y waitForTask", () => {
    expectTypeOf<ResilienceOptions["maxAttempts"]>().toEqualTypeOf<
      number | undefined
    >();
    expectTypeOf<ResilienceOptions["signal"]>().toEqualTypeOf<
      AbortSignal | undefined
    >();
    expectTypeOf<ResilienceOptions["timeout"]>().toEqualTypeOf<
      number | undefined
    >();
    expectTypeOf<ResilienceOptions["waitForTask"]>().toEqualTypeOf<
      boolean | undefined
    >();
    compileOnly(() => {
      // @ts-expect-error maxAttempts es un número
      resilience({ maxAttempts: "3" });
    });
    compileOnly(() => {
      // @ts-expect-error signal es un AbortSignal
      resilience({ signal: new AbortController() });
    });
    compileOnly(() => {
      // @ts-expect-error opción desconocida
      resilience({ retries: 3 });
    });
  });

  test("delay acepta un número o una función con DelayContext", () => {
    resilience({ delay: 100 });
    resilience({
      delay: (context) => {
        expectTypeOf(context).toEqualTypeOf<DelayContext>();
        expectTypeOf(context.attempt).toEqualTypeOf<number>();
        expectTypeOf(context.maxAttempts).toEqualTypeOf<number>();
        expectTypeOf(context.error).toEqualTypeOf<unknown>();
        return 100;
      },
    });
    resilience({ delay: exponentialBackoff(100) });
    compileOnly(() => {
      // @ts-expect-error la función debe devolver un número
      resilience({ delay: () => "100" });
    });
    compileOnly(() => {
      // @ts-expect-error delay no es un string
      resilience({ delay: "100ms" });
    });
  });

  test("onRetry recibe RetryEvent", () => {
    resilience({
      onRetry: (event) => {
        expectTypeOf(event).toEqualTypeOf<RetryEvent>();
        expectTypeOf(event.delay).toEqualTypeOf<number>();
        expectTypeOf(event.error).toEqualTypeOf<unknown>();
      },
    });
    resilience({ onRetry: async () => {} });
  });

  test("retryable devuelve boolean o Promise<boolean>", () => {
    resilience({
      retryable: (error, context) => {
        expectTypeOf(error).toEqualTypeOf<unknown>();
        expectTypeOf(context).toEqualTypeOf<RetryableContext>();
        return true;
      },
    });
    resilience({ retryable: async () => false });
    compileOnly(() => {
      // @ts-expect-error debe devolver boolean
      resilience({ retryable: () => "yes" });
    });
  });
});

describe("tipos de los hooks", () => {
  test("cada hook recibe su evento", () => {
    resilience({
      onStart: (context) => {
        expectTypeOf(context).toEqualTypeOf<LifecycleContext>();
      },
      onAttempt: (event) => {
        expectTypeOf(event).toEqualTypeOf<AttemptEvent>();
        expectTypeOf(event.lastError).toEqualTypeOf<unknown>();
      },
      onTimeout: (event) => {
        expectTypeOf(event).toEqualTypeOf<TimeoutEvent>();
        expectTypeOf(event.timeout).toEqualTypeOf<number>();
      },
      onError: (error, context) => {
        expectTypeOf(error).toEqualTypeOf<unknown>();
        expectTypeOf(context).toEqualTypeOf<ErrorContext>();
        expectTypeOf(context.willRetry).toEqualTypeOf<boolean>();
      },
      onSuccess: (value, context) => {
        expectTypeOf(value).toEqualTypeOf<unknown>();
        expectTypeOf(context).toEqualTypeOf<LifecycleContext>();
      },
      onFailure: (error, context) => {
        expectTypeOf(error).toEqualTypeOf<unknown>();
        expectTypeOf(context).toEqualTypeOf<LifecycleContext>();
      },
      onAbort: (reason, context) => {
        expectTypeOf(reason).toEqualTypeOf<unknown>();
        expectTypeOf(context).toEqualTypeOf<LifecycleContext>();
      },
      onSettled: (event) => {
        expectTypeOf(event.status).toEqualTypeOf<
          "success" | "fallback" | "failure" | "aborted"
        >();
      },
    });
  });

  test("los hooks pueden ser async", () => {
    resilience({ onStart: async () => {}, onSettled: async () => {} });
  });

  test("onSettled discrimina por status", () => {
    resilience({
      fallback: (): User => user,
      onSettled: (event) => {
        if (event.status === "success") {
          expectTypeOf(event.value).toEqualTypeOf<unknown>();
          compileOnly(() => {
            // @ts-expect-error success no tiene error
            event.error;
          });
        }
        if (event.status === "fallback") {
          // puede venir del fallback de las opciones o del de attempt
          expectTypeOf(event.value).toEqualTypeOf<unknown>();
          expectTypeOf(event.error).toEqualTypeOf<unknown>();
        }
        if (event.status === "failure" || event.status === "aborted") {
          expectTypeOf(event.error).toEqualTypeOf<unknown>();
          compileOnly(() => {
            // @ts-expect-error failure y aborted no tienen value
            event.value;
          });
        }
      },
    });
  });

  test("SettledEvent es una unión discriminada", () => {
    expectTypeOf<SettledEvent<number, string>["status"]>().toEqualTypeOf<
      "success" | "fallback" | "failure" | "aborted"
    >();
    expectTypeOf<
      Extract<SettledEvent<number, string>, { status: "success" }>["value"]
    >().toEqualTypeOf<number>();
    expectTypeOf<
      Extract<SettledEvent<number, string>, { status: "fallback" }>["value"]
    >().toEqualTypeOf<string>();
  });
});

describe("tipos de backoff", () => {
  test("todas devuelven DelayFn", () => {
    expectTypeOf(fixedBackoff(100)).toEqualTypeOf<DelayFn>();
    expectTypeOf(linearBackoff(100, { maxDelay: 1000 })).toEqualTypeOf<DelayFn>();
    expectTypeOf(
      exponentialBackoff(100, { factor: 3, jitter: "full" }),
    ).toEqualTypeOf<DelayFn>();
    expectTypeOf(fibonacciBackoff(100, { jitter: "equal" })).toEqualTypeOf<DelayFn>();
    expectTypeOf<DelayFn>().parameters.toEqualTypeOf<[DelayContext]>();
    expectTypeOf<DelayFn>().returns.toEqualTypeOf<number>();
  });

  test("jitter solo acepta full o equal", () => {
    compileOnly(() => {
      // @ts-expect-error jitter desconocido
      fixedBackoff(100, { jitter: "random" });
    });
    compileOnly(() => {
      // @ts-expect-error factor solo existe en exponentialBackoff
      linearBackoff(100, { factor: 2 });
    });
  });
});

describe("tipos de las políticas", () => {
  test("circuitBreaker", async () => {
    const breaker = circuitBreaker({
      failureThreshold: 3,
      isFailure: (error) => {
        expectTypeOf(error).toEqualTypeOf<unknown>();
        return true;
      },
      onStateChange: (state, previous) => {
        expectTypeOf(state).toEqualTypeOf<CircuitState>();
        expectTypeOf(previous).toEqualTypeOf<CircuitState>();
      },
    });
    expectTypeOf(breaker).toEqualTypeOf<CircuitBreaker>();
    expectTypeOf(breaker.state).toEqualTypeOf<"closed" | "open" | "half-open">();
    expectTypeOf(breaker.execute(() => user)).toEqualTypeOf<Promise<User>>();
    expectTypeOf(breaker.execute(async () => 1)).toEqualTypeOf<Promise<number>>();
    expectTypeOf(breaker.reset).returns.toBeVoid();
    expectTypeOf(circuitBreaker).toBeCallableWith();
    compileOnly(() => {
      // @ts-expect-error state es de solo lectura
      breaker.state = "open";
    });
  });

  test("bulkhead", () => {
    const pool = bulkhead({ maxConcurrent: 2, maxQueue: 10 });
    expectTypeOf(pool).toEqualTypeOf<Bulkhead>();
    expectTypeOf(pool.running).toEqualTypeOf<number>();
    expectTypeOf(pool.queued).toEqualTypeOf<number>();
    expectTypeOf(pool.execute(() => user)).toEqualTypeOf<Promise<User>>();
    expectTypeOf(
      pool.execute(async () => "x", { signal: new AbortController().signal }),
    ).toEqualTypeOf<Promise<string>>();
    compileOnly(() => {
      // @ts-expect-error maxConcurrent es obligatorio
      bulkhead({});
    });
    compileOnly(() => {
      // @ts-expect-error running es de solo lectura
      pool.running = 1;
    });
  });

  test("throttle", () => {
    const limiter = resilience.throttle({ limit: 5, interval: 1000 });
    expectTypeOf(limiter).toEqualTypeOf<Throttle>();
    expectTypeOf(limiter.remaining).toEqualTypeOf<number>();
    expectTypeOf(limiter.execute(() => user)).toEqualTypeOf<Promise<User>>();
    compileOnly(() => {
      // @ts-expect-error interval es obligatorio
      resilience.throttle({ limit: 5 });
    });
  });

  test("cache", () => {
    const store = cache({ ttl: 1000, maxSize: 10 });
    expectTypeOf(store).toEqualTypeOf<Cache>();
    expectTypeOf(store.size).toEqualTypeOf<number>();
    expectTypeOf(store.execute("user:1", async () => user)).toEqualTypeOf<
      Promise<User>
    >();
    expectTypeOf(store.delete("user:1")).toEqualTypeOf<boolean>();
    expectTypeOf(store.clear).returns.toBeVoid();
    compileOnly(() => {
      // @ts-expect-error la key es un string
      store.execute(1, () => user);
    });
    compileOnly(() => {
      // @ts-expect-error ttl es obligatorio
      cache({});
    });
  });

  test("dedupe", () => {
    const once = dedupe();
    expectTypeOf(once).toEqualTypeOf<Dedupe>();
    expectTypeOf(once.pending).toEqualTypeOf<number>();
    expectTypeOf(once.execute("k", () => user)).toEqualTypeOf<Promise<User>>();
    compileOnly(() => {
      // @ts-expect-error falta la key
      once.execute(() => user);
    });
  });

  test("las políticas se combinan con attempt", () => {
    const breaker = circuitBreaker();
    const r = resilience({ maxAttempts: 3 }).attempt(({ signal }) =>
      breaker.execute(async (): Promise<User> => {
        expectTypeOf(signal).toEqualTypeOf<AbortSignal>();
        return user;
      }),
    );
    expectTypeOf(r).toEqualTypeOf<Promise<User>>();
  });
});

describe("tipos de los errores", () => {
  test("extienden Error y tienen name", () => {
    expectTypeOf<CircuitOpenError>().toMatchTypeOf<Error>();
    expectTypeOf<BulkheadRejectedError>().toMatchTypeOf<Error>();
    expectTypeOf<ThrottleError>().toMatchTypeOf<Error>();
    expectTypeOf(new CircuitOpenError().name).toEqualTypeOf<string>();
  });

  test("los constructores aceptan un mensaje opcional", () => {
    expectTypeOf(CircuitOpenError).constructorParameters.toEqualTypeOf<
      [message?: string]
    >();
    expectTypeOf(BulkheadRejectedError).constructorParameters.toEqualTypeOf<
      [message?: string]
    >();
    expectTypeOf(ThrottleError).constructorParameters.toEqualTypeOf<
      [retryAfter: number, message?: string]
    >();
  });

  test("ThrottleError expone retryAfter de solo lectura", () => {
    const error = new ThrottleError(100);
    expectTypeOf(error.retryAfter).toEqualTypeOf<number>();
    compileOnly(() => {
      // @ts-expect-error retryAfter es de solo lectura
      error.retryAfter = 1;
    });
  });

  test("instanceof estrecha el tipo", () => {
    const error: unknown = new ThrottleError(100);
    if (error instanceof ThrottleError) {
      expectTypeOf(error).toEqualTypeOf<ThrottleError>();
    }
  });
});

describe("valores por defecto", () => {
  test("DEFAULT_MAX_ATTEMPTS es number y defaultDelay es un DelayFn", () => {
    expectTypeOf(DEFAULT_MAX_ATTEMPTS).toEqualTypeOf<number>();
    expectTypeOf(defaultDelay).toEqualTypeOf<DelayFn>();
  });

  test("defaultDelay se puede pasar o componer en la opción delay", () => {
    resilience({ delay: defaultDelay });
    resilience({ delay: (ctx) => Math.min(defaultDelay(ctx), 1_000) });
  });
});
