/**
 * Pruebas de tipos. `expectTypeOf` no hace nada en runtime: lo que se valida
 * aquí lo revisa `tsc` (`bun run typecheck`). Las líneas con
 * `@ts-expect-error` deben dar error de tipos; si dejan de darlo, `tsc` falla.
 */
import { describe, expectTypeOf, test } from "bun:test";
import resilience, {
  type Control,
  type Resilience,
  type ResilienceOptions,
  type ResilienceWithFallback,
} from "./index.js";

interface User {
  id: number;
  name: string;
}

const user: User = { id: 1, name: "Ada" };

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
    const pending = resilience({ attempts: 3 }).attempt(
      async (): Promise<User> => user,
    );
    expectTypeOf(pending).toEqualTypeOf<Promise<User>>();
  });

  test("la función recibe Control", () => {
    resilience().attempt((control) => {
      expectTypeOf(control).toEqualTypeOf<Control>();
      expectTypeOf(control.signal).toEqualTypeOf<AbortSignal>();
      expectTypeOf(control.attempt).toEqualTypeOf<number>();
      expectTypeOf(control.attempts).toEqualTypeOf<number>();
      expectTypeOf(control.lastError).toEqualTypeOf<unknown>();
      return null;
    });
  });

  test("no se puede asignar a un tipo distinto", async () => {
    // @ts-expect-error el resultado es User, no string
    const _s: string = await resilience().attempt((): User => user);
  });
});

describe("tipos de fallback", () => {
  test("fallback es () => R | Promise<R>", () => {
    type Fallback = NonNullable<ResilienceOptions<User>["fallback"]>;
    expectTypeOf<Fallback>().toEqualTypeOf<() => User | Promise<User>>();
    expectTypeOf<Fallback>().parameters.toEqualTypeOf<[]>();
  });

  test("con fallback el resultado es R, no una unión", async () => {
    const res = resilience({ fallback: (): User => user });
    expectTypeOf(res).toEqualTypeOf<ResilienceWithFallback<User>>();
    const r: User = await res.attempt((): User => user);
    expectTypeOf(r).toEqualTypeOf<User>();
  });

  test("acepta un fallback async", () => {
    const res = resilience({ fallback: async (): Promise<User> => user });
    expectTypeOf(res.attempt(() => user)).toEqualTypeOf<Promise<User>>();
  });

  test("para devolver null hay que declararlo en R", () => {
    const res = resilience<User | null>({ fallback: () => null });
    expectTypeOf(res.attempt(async () => user)).toEqualTypeOf<
      Promise<User | null>
    >();
  });

  test("no acepta un fallback con argumentos", () => {
    resilience({
      // @ts-expect-error fallback no recibe el último error
      fallback: (_lastError: unknown) => user,
    });
    resilience({
      // @ts-expect-error fallback no recibe contexto
      fallback: (_lastError: unknown, _ctx: { attempt: number }) => user,
    });
  });

  test("la función de attempt debe devolver el mismo R que el fallback", () => {
    const res = resilience({ fallback: (): User => user });
    // @ts-expect-error devuelve string y el fallback devuelve User
    res.attempt(() => "x");
    // @ts-expect-error devuelve Promise<string> y el fallback devuelve User
    res.attempt(async () => "x");
  });

  test("el fallback debe devolver el R declarado", () => {
    // @ts-expect-error null no es User
    resilience<User>({ fallback: () => null });
  });
});
