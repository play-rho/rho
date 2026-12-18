/**
 * Method-call sugar over imported units: `recv.name(args)` where the
 * receiver's own surface has no `name` resolves to an imported unit's free
 * function whose first parameter takes the receiver —
 * `import "std/text"; s.contains(needle)` is `text::contains(s, needle)`.
 *
 * The law under test:
 * - the sugar resolves through the ordinary call machinery (plain fn,
 *   overload set, generic inference with light closures) and the program
 *   RUNS end to end with a clean leak check — including over the toolchain's
 *   own std units, read here from the repo's std directory;
 * - a local method always wins: the receiver's built-in, impl and enum
 *   surfaces are consulted first, and a root-file free fn is never a
 *   candidate (its bare name is not reachable qualified);
 * - no candidate names the qualified call in the no-method hint; no unit
 *   offering the name keeps the plain error;
 * - two units offering the same name are an ambiguity naming both;
 * - the receiver shapes the sugar replays safely (bindings, literals,
 *   field/index chains, call results, collection literals) resolve; a slice
 *   view's creation does not (its replay would report the move against the
 *   call's own receiver) — the hint names the qualified spelling instead.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
  type ProjectOptions,
} from "../src/index.js";

// dist/test/ → dist → the compiler package → packages → the repo root
const REPO_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "..");

/** The toolchain's own std units: the sugar works over TODAY's std. */
const STD_TEXT = readFileSync(join(REPO_ROOT, "std", "text.rho"), "utf8");
const STD_ITER = readFileSync(join(REPO_ROOT, "std", "iter.rho"), "utf8");

/** An in-memory resolver over a map of file name -> source. */
function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path) => map[path.replace(/^\.\//, "")] ?? null;
}

/** Compile+run a project, asserting `main`'s result and a clean leak check. */
async function runProject(
  main: string,
  map: Record<string, string>,
): Promise<{ value: number | bigint; live: number }> {
  const project = compileProject(main, { resolve: files(map) });
  assert.equal(
    project.result.ok,
    true,
    `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
  );
  assert.ok(project.result.wasm, "expected wasm output");
  assert.ok(project.result.rcVerify?.ok, "RC verify failed");
  const instance = await instantiateRho(project.result.wasm.slice());
  const mainFn = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = mainFn();
  return { value, live: live() };
}

/** Assert a project fails to compile with errors containing every needle. */
function expectProjectError(
  main: string,
  map: Record<string, string>,
  needles: string[],
): void {
  const project = compileProject(main, { resolve: files(map) });
  assert.equal(project.result.ok, false, "expected a compile error, got ok");
  const messages = project.result.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code} ${d.message}`);
  for (const needle of needles) {
    assert.ok(
      messages.some((m) => m.includes(needle)),
      `expected an error containing '${needle}', got: ${JSON.stringify(messages)}`,
    );
  }
}

const TWICE_A = `pub fn twice(x: i32) -> i32 { return x * 2; }`;
const TWICE_B = `pub fn twice(x: i32) -> i32 { return x + x; }`;

describe("method sugar over imported units", () => {
  it("resolves to the imported unit's fn and runs end to end", async () => {
    const { value, live } = await runProject(
      `
      import "util.rho";
      fn main() -> i32 {
        let n = 10;
        return n.twice();
      }
      `,
      { "util.rho": TWICE_A },
    );
    assert.equal(value, 20);
    assert.equal(live, 0);
  });

  it("works over the toolchain's std: s.contains over std/text", async () => {
    const { value, live } = await runProject(
      `
      import "std/text";
      fn main() -> i32 {
        let s = "hello";
        if s.contains("ell") { return 7; }
        return 0;
      }
      `,
      { "std/text": STD_TEXT },
    );
    assert.equal(value, 7);
    assert.equal(live, 0);
  });

  it("works over std: xs.map with a light closure infers the generic instance", async () => {
    const { value, live } = await runProject(
      `
      import "std/iter";
      fn main() -> i32 {
        let xs = [1, 2, 3];
        let ys = xs.map(fn(x) => x * 2);
        let total = ys.fold(0, fn(acc: i32, v: i32) -> i32 { return acc + v; });
        return total * 10 + ys.len();
      }
      `,
      { "std/iter": STD_ITER },
    );
    // (2+4+6) * 10 + 3
    assert.equal(value, 123);
    assert.equal(live, 0);
  });

  it("scalar receivers sugar: a string literal, an int and a float", async () => {
    const { value, live } = await runProject(
      `
      import "num.rho";
      import "flt.rho";
      import "txt.rho";
      fn main() -> i32 {
        let a = 5.squared();
        let b = 2.5.doubled();
        if "ab".startsWith2("a") { return a + b as i32; }
        return 0;
      }
      `,
      {
        "num.rho": `pub fn squared(x: i32) -> i32 { return x * x; }`,
        "flt.rho": `pub fn doubled(x: f64) -> f64 { return x * 2.0; }`,
        "txt.rho": `pub fn startsWith2(s: string, prefix: string) -> bool {
          let sc = s.chars();
          let pc = prefix.chars();
          if pc.len() > sc.len() { return false; }
          let mut i = 0;
          while i < pc.len() {
            if sc.get(i) != pc.get(i) { return false; }
            i = i + 1;
          }
          return true;
        }`,
      },
    );
    // 25 + 5
    assert.equal(value, 30);
    assert.equal(live, 0);
  });

  it("field and index chains, call results and collection literals all sugar", async () => {
    const { value, live } = await runProject(
      `
      import "num.rho";
      struct P { n: i32 }
      fn make() -> P { return P { n: 6 }; }
      fn main() -> i32 {
        let p = make();
        let doubled = [1, 2].len().twice();
        return p.n.squared() + doubled + make().n.twice();
      }
      `,
      { "num.rho": `pub fn squared(x: i32) -> i32 { return x * x; }\npub fn twice(x: i32) -> i32 { return x * 2; }` },
    );
    // 36 + 4 + 12
    assert.equal(value, 52);
    assert.equal(live, 0);
  });

  it("a local method wins over the imported unit's fn of the same name", async () => {
    const { value, live } = await runProject(
      `
      import "util.rho";
      struct Box { v: i32 }
      impl Box {
        fn twice(self) -> i32 { return self.v * 100; }
      }
      fn main() -> i32 {
        let b = Box { v: 3 };
        let n = 10;
        return b.twice() + n.twice();
      }
      `,
      { "util.rho": TWICE_A },
    );
    // the method answers 300; the sugar on the int answers 20
    assert.equal(value, 320);
    assert.equal(live, 0);
  });

  it("the built-in method surface wins: Array.push stays the builtin", async () => {
    const { value, live } = await runProject(
      `
      import "arr.rho";
      fn main() -> i32 {
        let xs = [1];
        xs.push(2);
        return xs.len().twice();
      }
      `,
      { "arr.rho": `pub fn twice(x: i32) -> i32 { return x * 2; }` },
    );
    assert.equal(value, 4);
    assert.equal(live, 0);
  });

  it("an overload set sugars and the machinery picks the member per call site", async () => {
    const { value, live } = await runProject(
      `
      import "scale.rho";
      fn main() -> i64 {
        let n = 10;
        let a = n.scale(3);
        let m = 10i64;
        let b = m.scale(2i64);
        return a as i64 + b;
      }
      `,
      {
        "scale.rho": `
        fn scale(x: i32, by: i32) -> i32 { return x * by; }
        fn scale(x: i64, by: i64) -> i64 { return x * by; }
        `,
      },
    );
    assert.equal(value, 50n);
    assert.equal(live, 0);
  });

  it("a bound slice view sugars (the receiver replays exactly)", async () => {
    const { value, live } = await runProject(
      `
      import "view.rho";
      fn main() -> i32 {
        let xs = [1, 2, 3];
        let view = xs[0..2];
        return view.headSum();
      }
      `,
      {
        "view.rho": `pub fn headSum(xs: Slice[i32]) -> i32 {
          let mut t = 0;
          for v in xs { t = t + v; }
          return t;
        }`,
      },
    );
    assert.equal(value, 3);
    assert.equal(live, 0);
  });

  it("two units offering the same name are an ambiguity naming both candidates", () => {
    expectProjectError(
      `
      import "a.rho";
      import "b.rho";
      fn main() -> i32 {
        let n = 10;
        return n.twice();
      }
      `,
      { "a.rho": TWICE_A, "b.rho": TWICE_B },
      ["ambiguous between", "'a::twice(i32) -> i32'", "'b::twice(i32) -> i32'", "E0205"],
    );
  });

  it("the no-candidate error names the qualified call of the unit that provides it", () => {
    expectProjectError(
      `
      import "util.rho";
      fn main() -> i32 {
        let n = 10;
        return n.substring(1);
      }
      `,
      { "util.rho": `pub fn substring(s: string, start: i32, end: i32) -> string {
        return s;
      }` },
      [
        "has no method 'substring'",
        "'util::substring' is a free function of an imported unit",
        "call it qualified with the receiver first: 'util::substring(n, ...)'",
        "E0206",
      ],
    );
  });

  it("a receiver shape the sugar cannot take keeps the error and the hint", () => {
    expectProjectError(
      `
      import "view.rho";
      fn main() -> i32 {
        let xs = [1, 2, 3];
        return xs[0..2].headSum();
      }
      `,
      {
        "view.rho": `pub fn headSum(xs: Slice[i32]) -> i32 {
          let mut t = 0;
          for v in xs { t = t + v; }
          return t;
        }`,
      },
      ["has no method 'headSum'", "'view::headSum' is a free function of an imported unit", "call it qualified"],
    );
  });

  it("a name no imported unit offers keeps the plain no-method error", () => {
    expectProjectError(
      `
      import "util.rho";
      fn main() -> i32 {
        let n = 10;
        return n.nosuch();
      }
      `,
      { "util.rho": TWICE_A },
      ["type 'i32' has no method 'nosuch'"],
    );
  });

  it("a root-file free fn is never a sugar candidate (its name is not qualified)", () => {
    expectProjectError(
      `
      fn twice(x: i32) -> i32 { return x * 2; }
      fn main() -> i32 {
        let n = 10;
        return n.twice();
      }
      `,
      {},
      ["type 'i32' has no method 'twice'"],
    );
  });

  it("an Option receiver past the builtin vocabulary sugars over a unit fn", async () => {
    const { value, live } = await runProject(
      `
      import "opt.rho";
      fn main() -> i32 {
        let o = Some(21);
        return o.orZero();
      }
      `,
      { "opt.rho": `pub fn orZero(o: Option[i32]) -> i32 {
        match o {
          Some(v) => v,
          None => 0,
        }
      }` },
    );
    assert.equal(value, 21);
    assert.equal(live, 0);
  });

  it("the builtin enum vocabulary still wins on an Option receiver", async () => {
    const { value, live } = await runProject(
      `
      import "opt.rho";
      fn main() -> i32 {
        let o = Some(5);
        if o.isSome() { return o.unwrapOr(0) + 1; }
        return 0;
      }
      `,
      { "opt.rho": `pub fn isSome(o: Option[i32]) -> bool { return true; }` },
    );
    // isSome stays the builtin (the unit's fn of the same name is never consulted)
    assert.equal(value, 6);
    assert.equal(live, 0);
  });

  it("sugar arguments check under the unit fn's parameters (type errors name the qualified fn)", () => {
    expectProjectError(
      `
      import "util.rho";
      fn main() -> i32 {
        let n = 10;
        return n.thrice("x");
      }
      `,
      { "util.rho": `pub fn thrice(x: i32, y: i32) -> i32 { return x * 3 + y; }` },
      ["argument 2 of 'util::thrice'"],
    );
  });
});
