/**
 * Method-call sugar over imported units: `recv.name(args)` where the
 * receiver's own surface has no `name` resolves to an imported unit's free
 * function whose first parameter takes the receiver —
 * `import "std/text"; s.contains(needle)` is `text.contains(s, needle)`.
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
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
  type ProjectOptions,
} from "../src/index.js";

// dist/test/ → dist → the compiler package → packages → the repo root
const REPO_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "..");

/**
 * The toolchain's own std units: the sugar works over the shipped std. A
 * directory unit reads as its composite — the entry first, then its sibling
 * units sorted, the `*.test.rho` drivers excluded — the one text carrying
 * the module's whole merged namespace.
 */
function unitComposite(root: string, unit: string): string {
  const dir = join(root, unit);
  const entry = join(dir, "mod.rho");
  if (existsSync(entry)) {
    const parts = [readFileSync(entry, "utf8")];
    for (const name of readdirSync(dir).sort()) {
      if (name.endsWith(".rho") && name !== "mod.rho" && !name.endsWith(".test.rho")) {
        parts.push(readFileSync(join(dir, name), "utf8"));
      }
    }
    return parts.join("\n");
  }
  return readFileSync(join(root, `${unit}.rho`), "utf8");
}

const STD_SRC = join(REPO_ROOT, "packages", "std", "src");
const STD_TEXT = unitComposite(STD_SRC, "text");
const STD_ITER = unitComposite(STD_SRC, "iter");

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
      import "util";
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
      { "std/text.rho": STD_TEXT },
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
      { "std/iter.rho": STD_ITER },
    );
    // (2+4+6) * 10 + 3
    assert.equal(value, 123);
    assert.equal(live, 0);
  });

  it("scalar receivers sugar: a string literal, an int and a float", async () => {
    const { value, live } = await runProject(
      `
      import "num";
      import "flt";
      import "txt";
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
      import "num";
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
      import "util";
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
      import "arr";
      fn main() -> i32 {
        let mut xs = [1];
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
      import "scale";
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
      import "view";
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
      import "a";
      import "b";
      fn main() -> i32 {
        let n = 10;
        return n.twice();
      }
      `,
      { "a.rho": TWICE_A, "b.rho": TWICE_B },
      ["ambiguous between", "'a.twice(i32) -> i32'", "'b.twice(i32) -> i32'", "E0224"],
    );
  });

  it("two units' trait impls resolve deterministically: each method name is unique per type", async () => {
    const greetA = `pub trait Alpha {
  fn greet(self) -> i32;
}
impl Alpha for i32 {
  fn greet(self) -> i32 {
    return self + 100;
  }
}`;
    const doubleB = `pub trait Beta {
  fn doubleUp(self) -> i32;
}
impl Beta for i32 {
  fn doubleUp(self) -> i32 {
    return self * 2;
  }
}`;
    const main = (imports: string) => `
      ${imports}
      fn main() -> i32 {
        let x: i32 = 5;
        return x.greet() + x.doubleUp();
      }
    `;
    // The method name is unique per type, so each call answers exactly one
    // impl — whatever order the imports come in.
    const ab = await runProject(main(`import "a";\nimport "b";`), {
      "a.rho": greetA,
      "b.rho": doubleB,
    });
    assert.equal(ab.value, 115);
    assert.equal(ab.live, 0);
    const ba = await runProject(main(`import "b";\nimport "a";`), {
      "a.rho": greetA,
      "b.rho": doubleB,
    });
    assert.equal(ba.value, 115);
    assert.equal(ba.live, 0);
  });

  it("two units claiming the same method name on one type refuse — impl methods are not overloadable across units", () => {
    const greetA = `pub trait Alpha {
  fn greet(self) -> i32;
}
impl Alpha for i32 {
  fn greet(self) -> i32 {
    return self + 100;
  }
}`;
    const greetB = `pub trait Beta {
  fn greet(self) -> i32;
}
impl Beta for i32 {
  fn greet(self) -> i32 {
    return self * 2;
  }
}`;
    expectProjectError(
      `
      import "a";
      import "b";
      fn main() -> i32 {
        let x: i32 = 5;
        return x.greet();
      }
      `,
      { "a.rho": greetA, "b.rho": greetB },
      ["E0230", "method 'greet' is already defined on 'i32'", "impl methods are not overloadable"],
    );
  });

  it("the no-candidate error names the qualified call of the unit that provides it", () => {
    expectProjectError(
      `
      import "util";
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
        "'util.substring' is a free function of an imported unit",
        "call it qualified with the receiver first: 'util.substring(n, ...)'",
        "E0230",
      ],
    );
  });

  it("a receiver shape the sugar cannot take keeps the error and the hint", () => {
    expectProjectError(
      `
      import "view";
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
      ["has no method 'headSum'", "'view.headSum' is a free function of an imported unit", "call it qualified"],
    );
  });

  it("a name no imported unit offers keeps the plain no-method error", () => {
    expectProjectError(
      `
      import "util";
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
      import "opt";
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
      import "opt";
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
      import "util";
      fn main() -> i32 {
        let n = 10;
        return n.thrice("x");
      }
      `,
      { "util.rho": `pub fn thrice(x: i32, y: i32) -> i32 { return x * 3 + y; }` },
      ["argument 2 of 'util.thrice'"],
    );
  });
});

describe("method sugar on a generic call's result", () => {
  /**
   * The receiver here is a GENERIC call whose argument is a closure literal
   * (`iter.map(xs, fn(s) => ...)`): the receiver's instantiated element type
   * enters the same sugar resolution as any other call result. The closure
   * argument was what refused the sugar — the receiver's replay re-checks it,
   * so only a closure whose own check added no ERROR may replay (its capture
   * moves attribute to it, keeping the replayed capture record intact; its
   * warnings are one-per-site, so a style lint inside the closure never
   * blocks the sugar and never doubles on the replay).
   */

  it("sugars with a light closure argument and runs end to end", async () => {
    const { value, live } = await runProject(
      `
      import "std/iter";
      import "std/text";
      fn main() -> i32 {
        let xs: Array[string] = ["a", "b"];
        let line = iter.map(xs, fn(s) => "\${s}!").join(" ");
        if line == "a! b!" { return line.len(); }
        return 0;
      }
      `,
      { "std/iter.rho": STD_ITER, "std/text.rho": STD_TEXT },
    );
    assert.equal(value, 5);
    assert.equal(live, 0);
  });

  it("sugars on a generic call whose type arguments are explicitly written", async () => {
    const { value, live } = await runProject(
      `
      import "std/iter";
      import "std/text";
      fn main() -> i32 {
        let xs: Array[string] = ["x", "y"];
        let line = iter.map[string, string](xs, fn(s) => "\${s}?").join("-");
        if line == "x?-y?" { return line.len(); }
        return 0;
      }
      `,
      { "std/iter.rho": STD_ITER, "std/text.rho": STD_TEXT },
    );
    assert.equal(value, 5);
    assert.equal(live, 0);
  });

  it("sugars with a typed block closure argument", async () => {
    const { value, live } = await runProject(
      `
      import "std/iter";
      import "std/text";
      fn main() -> i32 {
        let xs: Array[string] = ["m", "n"];
        let line = iter.map(xs, fn(s: string) -> string { "\${s}#" }).join(".");
        if line == "m#.n#" { return line.len(); }
        return 0;
      }
      `,
      { "std/iter.rho": STD_ITER, "std/text.rho": STD_TEXT },
    );
    assert.equal(value, 5);
    assert.equal(live, 0);
  });

  it("sugars over a non-generic call with a closure argument too (the law is the replay, not genericity)", async () => {
    const { value, live } = await runProject(
      `
      import "num";
      fn apply(f: () -> i32) -> i32 { return f(); }
      fn main() -> i32 {
        return apply(fn() => 5).twice();
      }
      `,
      { "num.rho": `pub fn twice(x: i32) -> i32 { return x * 2; }` },
    );
    assert.equal(value, 10);
    assert.equal(live, 0);
  });

  it("a scalar captured by the receiver call's closure survives the sugar", async () => {
    const { value, live } = await runProject(
      `
      import "std/iter";
      import "std/text";
      fn main() -> i32 {
        let base = 100;
        let xs: Array[string] = ["a", "b"];
        let line = iter.map(xs, fn(s) => "\${base}\${s}").join(",");
        if line == "100a,100b" { return line.len(); }
        return 0;
      }
      `,
      { "std/iter.rho": STD_ITER, "std/text.rho": STD_TEXT },
    );
    assert.equal(value, 9);
    assert.equal(live, 0);
  });

  it("a struct captured by the receiver call's closure keeps its env slot through the replay", async () => {
    // The aggregate capture MOVES `p` at the first check; the sugar's replay
    // re-records the capture into its own environment (the move attributes to
    // this closure), so the lowered env keeps the slot and the answer is the
    // captured value's — a wiped record would read an empty env instead.
    const { value, live } = await runProject(
      `
      import "std/iter";
      import "std/text";
      struct P { n: i32 }
      fn main() -> i32 {
        let p = P { n: 7 };
        let xs: Array[string] = ["a", "b"];
        let line = iter.map(xs, fn(s) => "\${p.n + 1}\${s}").join("-");
        if line == "8a-8b" { return line.len() * 10 + 1; }
        return 0;
      }
      `,
      { "std/iter.rho": STD_ITER, "std/text.rho": STD_TEXT },
    );
    assert.equal(value, 51);
    assert.equal(live, 0);
  });

  it("the capture move is real: a later use of the moved binding refuses, exactly once", () => {
    const project = compileProject(
      `
      import "std/iter";
      import "std/text";
      struct P { n: i32 }
      fn main() -> i32 {
        let p = P { n: 7 };
        let xs: Array[string] = ["a"];
        let line = iter.map(xs, fn(s) => "\${p.n}\${s}").join(" ");
        println(line);
        println("\${p.n}");
        0
      }
      `,
      { resolve: files({ "std/iter.rho": STD_ITER, "std/text.rho": STD_TEXT }) },
    );
    assert.equal(project.result.ok, false, "the later use of the moved binding must refuse");
    const moved = project.result.diagnostics.filter(
      (d) => d.severity === "error" && d.message.includes("it was moved into a closure"),
    );
    assert.equal(moved.length, 1, `the move reports once, got ${JSON.stringify(moved)}`);
    const noMethod = project.result.diagnostics.filter((d) => d.message.includes("has no method 'join'"));
    assert.equal(noMethod.length, 0, "the sugar must have resolved the call");
  });

  it("a dirty closure argument keeps the hint and fires its own error once", () => {
    // The closure's check refused (capturing `self` inside a mut method,
    // E0216) but the receiver's type is still Array[string]: the replay is
    // refused, so the E0216 fires once and the E0230 keeps the qualified
    // hint — one diagnostic per root cause on each carrier.
    const project = compileProject(
      `
      import "std/iter";
      import "std/text";
      struct Ctx { tag: string }
      impl Ctx {
        fn build(mut self) -> i32 {
          let xs: Array[string] = ["a", "b"];
          return iter.map(xs, fn(s) => self.tag).join(" ").len();
        }
      }
      fn main() -> i32 {
        let mut c = Ctx { tag: "t" };
        return c.build();
      }
      `,
      { resolve: files({ "std/iter.rho": STD_ITER, "std/text.rho": STD_TEXT }) },
    );
    assert.equal(project.result.ok, false, "the self capture must refuse");
    const selfCapture = project.result.diagnostics.filter(
      (d) => d.severity === "error" && d.code === "E0216" && d.message.includes("cannot capture 'self'"),
    );
    assert.equal(selfCapture.length, 1, `E0216 fires once, got ${JSON.stringify(selfCapture)}`);
    const hints = project.result.diagnostics.filter(
      (d) => d.severity === "error" && d.message.includes("'text.join' is a free function"),
    );
    assert.equal(hints.length, 1, `the E0230 hint keeps the qualified spelling, got ${JSON.stringify(hints)}`);
  });

  it("two units fitting the generic result are an ambiguity naming both", () => {
    expectProjectError(
      `
      import "std/iter";
      import "std/text";
      import "dup";
      fn main() -> i32 {
        let xs: Array[string] = ["a", "b"];
        return iter.map(xs, fn(s) => s).join(" ").len();
      }
      `,
      {
        "std/iter.rho": STD_ITER,
        "std/text.rho": STD_TEXT,
        "dup.rho": `pub fn join(parts: Array[string], sep: string) -> string {
          return parts.get(0);
        }`,
      },
      ["ambiguous between", "'text.join(Array[string], string) -> string'", "'dup.join(Array[string], string) -> string'", "E0224"],
    );
  });

  it("a name no unit ships keeps the plain no-method error on a generic result", () => {
    expectProjectError(
      `
      import "std/iter";
      fn main() -> i32 {
        let xs: Array[string] = ["a"];
        return iter.map(xs, fn(s) => s).nosuch().len();
      }
      `,
      { "std/iter.rho": STD_ITER },
      ["type 'Array[string]' has no method 'nosuch'"],
    );
  });

  it("a unit shipping the name but taking no receiver keeps the hint", () => {
    expectProjectError(
      `
      import "std/iter";
      import "weird";
      fn main() -> i32 {
        let xs: Array[string] = ["a"];
        return iter.map(xs, fn(s) => s).join(",").len();
      }
      `,
      {
        "std/iter.rho": STD_ITER,
        "weird.rho": `pub fn join(sep: string, parts: Array[string]) -> string {
          return parts.get(0);
        }`,
      },
      ["has no method 'join'", "'weird.join' is a free function of an imported unit", "call it qualified"],
    );
  });
});

describe("method sugar when the receiver call's closure carries only a warning", () => {
  /**
   * The replay-refusal gate reads the closure's check by its ERROR delta:
   * errors push unconditionally and a replay would fire any of them a second
   * time, but every warning a closure body can emit is one-per-site (the
   * naming lint keys its parameter sites; the unreachable-arm lint keys its
   * arms the same way), so a body whose only mark is a style lint
   * replays silently. Counting warnings here refused well-typed programs —
   * `iter.map(xs, fn(snake_x) => snake_x * 2).sum()` failed with E0230
   * while `iter.sum(iter.map(xs, fn(snake_x) => snake_x * 2))` compiled.
   */

  /** Compile a project and return its diagnostics; asserts on nothing. */
  function diagnosticsOf(main: string, map: Record<string, string>) {
    const project = compileProject(main, { resolve: files(map) });
    return project.result;
  }

  it("a naming-lint parameter sugars on a generic result and runs end to end", async () => {
    const result = diagnosticsOf(
      `
      import "std/iter";
      fn main() -> i32 {
        let xs: Array[i32] = [1, 2, 3];
        return iter.map(xs, fn(snake_x) => snake_x * 2).sum();
      }
      `,
      { "std/iter.rho": STD_ITER },
    );
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    const warnings = result.diagnostics.filter((d) => d.code === "W0201");
    assert.equal(warnings.length, 1, `exactly one W0201, got ${JSON.stringify(warnings)}`);
    assert.equal(result.diagnostics.filter((d) => d.severity === "error").length, 0);
    const { value, live } = await runProject(
      `
      import "std/iter";
      fn main() -> i32 {
        let xs: Array[i32] = [1, 2, 3];
        let total = iter.map(xs, fn(snake_x) => snake_x * 2).sum();
        println(total);
        return total;
      }
      `,
      { "std/iter.rho": STD_ITER },
    );
    assert.equal(value, 12);
    assert.equal(live, 0);
  });

  it("the same law on a NON-generic call result (the gate never read genericity)", async () => {
    const { value, live } = await runProject(
      `
      import "num";
      fn apply(f: (i32) -> i32, v: i32) -> i32 { return f(v); }
      fn main() -> i32 {
        return apply(fn(snake_x) => snake_x + 1, 3).twice();
      }
      `,
      { "num.rho": `pub fn twice(x: i32) -> i32 { return x * 2; }` },
    );
    assert.equal(value, 8);
    assert.equal(live, 0);
  });

  it("an unreachable arm inside the closure warns once, not once per replay", async () => {
    const result = diagnosticsOf(
      `
      import "std/iter";
      import "std/text";
      fn main() -> i32 {
        let xs: Array[i32] = [1, 2];
        let line = iter.map(xs, fn(v: i32) -> string {
          match v {
            _ => "rest",
            1 => "one",
          }
        }).join("|");
        if line == "rest|rest" { return line.len(); }
        return 0;
      }
      `,
      { "std/iter.rho": STD_ITER, "std/text.rho": STD_TEXT },
    );
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    const unreachable = result.diagnostics.filter(
      (d) => d.severity === "warning" && d.message.includes("unreachable match arm"),
    );
    assert.equal(
      unreachable.length,
      1,
      `the replay must stay silent: one unreachable-arm warning, got ${JSON.stringify(unreachable)}`,
    );
    assert.equal(result.diagnostics.filter((d) => d.severity === "error").length, 0);
  });

  it("a genuinely mismatched receiver keeps the E0230 hint (the banked repro's spelling)", () => {
    // `iter.map` over i32 yields Array[i32]; text.join's first parameter is
    // Array[string], so nothing takes the receiver — the no-method error and
    // its qualified-call hint are the designed carriers, warning or not.
    expectProjectError(
      `
      import "std/iter";
      import "std/text";
      fn main() -> i32 {
        let xs: Array[i32] = [1, 2, 3];
        let s = iter.map(xs, fn(x) => x * 2).join(" ");
        return s.len();
      }
      `,
      { "std/iter.rho": STD_ITER, "std/text.rho": STD_TEXT },
      ["type 'Array[i32]' has no method 'join'", "'text.join' is a free function of an imported unit", "call it qualified"],
    );
  });

  it("a closure whose check adds an ERROR still refuses the replay (its error fires once)", () => {
    // The E0207 mismatch inside the closure makes the replay unsafe: the
    // closure's error must fire exactly once and the sugar keeps its hint.
    const result = diagnosticsOf(
      `
      import "std/iter";
      import "std/text";
      fn main() -> i32 {
        let xs: Array[i32] = [1, 2, 3];
        let line = iter.map(xs, fn(x: i32) -> string { x }).join(" ");
        return line.len();
      }
      `,
      { "std/iter.rho": STD_ITER, "std/text.rho": STD_TEXT },
    );
    assert.equal(result.ok, false, "the mismatched closure body must refuse");
    const mismatches = result.diagnostics.filter(
      (d) => d.severity === "error" && d.message.includes("expected 'string', found 'i32'"),
    );
    assert.equal(mismatches.length, 1, `exactly one E0207, got ${JSON.stringify(mismatches)}`);
    const hints = result.diagnostics.filter(
      (d) => d.severity === "error" && d.message.includes("'text.join' is a free function"),
    );
    assert.equal(hints.length, 1, `the E0230 hint survives, got ${JSON.stringify(hints)}`);
  });
});
