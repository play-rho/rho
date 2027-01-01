import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, checkProject } from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

/**
 * The near-miss pins for the diagnostics whose raise side only the registry
 * census compiles: for each of the ten codes whose suites name them
 * thinnest, one program that raises the code and the programs BESIDE it
 * that must not — the same one-token-off shape whose absence no other leg
 * asserts. A trigger re-pin keeps each pair honest (if the raise site moves
 * or the near-miss drifts into the refusal, this suite reds), and every
 * near-miss asserts both directions of its law: the target code is absent,
 * and (for the E codes) the program still compiles — a near-miss that
 * fails for an unrelated reason is not a near-miss.
 */

/** Compile (or project-check) a source, passing the lint voice through. */
function run(
  source: string,
  opts?: { lints?: { all: boolean }; files?: Record<string, string> },
): { ok: boolean; diagnostics: Diagnostic[] } {
  if (opts?.files !== undefined) {
    return checkProject(source, {
      resolve: (candidate: string) => opts.files![candidate] ?? null,
    });
  }
  return check(source, opts?.lints !== undefined ? { lints: opts.lints } : undefined);
}

/** The source must raise `code` — the trigger half of the pair. */
function raises(source: string, code: string, opts?: { lints?: { all: boolean } }): void {
  const result = run(source, opts);
  const hit = result.diagnostics.some((d) => d.code === code);
  assert.ok(
    hit,
    `expected ${code} in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
}

/** The source must compile clean AND raise nothing named `code`. */
function misses(source: string, code: string, opts?: { lints?: { all: boolean } }): void {
  const result = run(source, opts);
  const hit = result.diagnostics.find((d) => d.code === code);
  assert.ok(
    hit === undefined,
    `expected no ${code}, found: ${hit?.message}`,
  );
  assert.equal(
    result.ok,
    true,
    `the near-miss must compile, it refused: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
}

/** The project-shaped source must compile clean AND raise nothing named `code`. */
function missesInProject(
  source: string,
  code: string,
  files: Record<string, string>,
): void {
  const result = run(source, { files });
  const hit = result.diagnostics.find((d) => d.code === code);
  assert.ok(hit === undefined, `expected no ${code}, found: ${hit?.message}`);
  assert.equal(
    result.ok,
    true,
    `the near-miss must compile, it refused: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
}

describe("diagnostics near-miss: the one-token-off shapes beside each raise", () => {
  it("E0004 unknown-literal-suffix: the suffix table is exact — every named suffix compiles, the unnamed u8 next to its named i8 refuses", () => {
    raises("fn main() -> i32 { let x = 5u128; 0 }", "E0004");
    // Every suffix the refusal message names is a legal spelling.
    for (const suffix of ["i32", "i64", "u32", "u64", "u16", "i8", "i16", "f32", "f64", "byte"]) {
      misses(`fn main() -> i32 { let x = 5${suffix}; 0 }`, "E0004");
    }
    // The table's asymmetry, pinned at its pair: i8 is a suffix, u8 is
    // not — the unsigned byte rides `byte` instead.
    raises("fn main() -> i32 { let x = 5u8; 0 }", "E0004");
    misses("fn main() -> i32 { let x = 5i8; 0 }", "E0004");
    misses("fn main() -> i32 { let x = 5byte; 0 }", "E0004");
    // A bare unsuffixed literal never raises the code.
    misses("fn main() -> i32 { let x = 5; 0 }", "E0004");
  });

  it("E0202 ambiguous-import: one candidate answers cleanly at each shape the pair would collide at", () => {
    // The trigger: the file module and the directory module both answer.
    const ambiguous = checkProject('import "util";\nfn main() -> i32 { 0 }', {
      resolve: (candidate: string) =>
        ({
          "util.rho": "pub fn sum(xs: Array[i32]) -> i32 { 0 }",
          "util/mod.rho": "pub fn total(xs: Array[i32]) -> i32 { 0 }",
        })[candidate] ?? null,
    });
    assert.ok(
      ambiguous.diagnostics.some((d) => d.code === "E0202"),
      `expected E0202 in: ${JSON.stringify(ambiguous.diagnostics.map((d) => d.code))}`,
    );
    // Near-miss one: only the file module exists.
    missesInProject(
      'import "util";\nfn main() -> i32 { let v = util.sum(1); 0 }',
      "E0202",
      { "util.rho": "pub fn sum(x: i32) -> i32 { x }" },
    );
    // Near-miss two: only the directory module exists.
    missesInProject(
      'import "util";\nfn main() -> i32 { let v = util.total(1); 0 }',
      "E0202",
      { "util/mod.rho": "pub fn total(x: i32) -> i32 { x }" },
    );
  });

  it("E0207 module-path-error: a path that resolves through a real namespace never raises it", () => {
    raises("fn main() -> i32 { let x = a.b.c.d; 0 }", "E0207");
    // The two-segment path through an imported module's pub fn resolves;
    // the deep four-segment path beside it refuses.
    missesInProject(
      'import "util";\nfn main() -> i32 { let v = util.sum(1); 0 }',
      "E0207",
      { "util.rho": "pub fn sum(x: i32) -> i32 { x }" },
    );
  });

  it("E0224 collection-type-info: the typed spellings beside the type-less construction never raise it", () => {
    raises("fn main() -> i32 { let xs = Array.new(); return 0; }", "E0224");
    misses("fn main() -> i32 { let xs: Array[i32] = Array.new(); return 0; }", "E0224");
    // The explicit type-argument spelling answers the same law.
    misses("fn main() -> i32 { let xs = Array.new[i32](); return 0; }", "E0224");
    misses("fn main() -> i32 { let m: Map[string, i32] = Map.new(); return 0; }", "E0224");
  });

  it("E0236 impl-ownership-error: an impl in the type's own module, and an impl of a local type, never raise it", () => {
    // The trigger: an impl for another module's struct, written outside it.
    const trigger = checkProject(
      'import "pair";\nimpl pair.Pair { fn sum(self) -> i32 { return self.a + self.b; } }\nfn main() -> i32 { let p = pair.Pair { a: 1, b: 2 }; return p.sum(); }',
      {
        resolve: (candidate: string) =>
          ({ "pair.rho": "pub struct Pair { a: i32, b: i32 }" })[candidate] ?? null,
      },
    );
    assert.ok(
      trigger.diagnostics.some((d) => d.code === "E0236"),
      `expected E0236 in: ${JSON.stringify(trigger.diagnostics.map((d) => [d.code, d.message]))}`,
    );
    // Near-miss one: the same impl written where the struct lives.
    missesInProject(
      'import "pair";\nfn main() -> i32 { let p = pair.Pair { a: 1, b: 2 }; let v = p.sum(); 0 }',
      "E0236",
      { "pair.rho": "pub struct Pair { a: i32, b: i32 }\nimpl Pair { fn sum(self) -> i32 { return self.a + self.b; } }" },
    );
    // Near-miss two: an impl of a type this file owns.
    misses("struct P { a: i32 }\nimpl P { fn get(self) -> i32 { return self.a; } }\nfn main() -> i32 { let p = P { a: 3 }; let v = p.get(); 0 }", "E0236");
  });

  it("E0309 throws-result-wrap: a throws extern answering a plain value never raises it", () => {
    // The trigger: the boundary already builds the Err arm — a Result
    // return would wrap twice.
    raises('extern "dom" throws fn parse(s: string) -> Result[i32, string];\nfn main() -> i32 { 0 }', "E0309");
    misses('extern "dom" throws fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }', "E0309");
    misses('extern "dom" throws fn parse(s: string) -> string;\nfn main() -> i32 { 0 }', "E0309");
    // The Result return WITHOUT the throws mark is not the near-miss but
    // the boundary's own refusal — the same declaration raises E0301
    // (a Result is not a legal extern return type at all), never E0309.
    const bare = run('extern "dom" fn parse(s: string) -> Result[i32, string];\nfn main() -> i32 { 0 }');
    assert.ok(
      bare.diagnostics.some((d) => d.code === "E0301"),
      `expected E0301 in: ${JSON.stringify(bare.diagnostics.map((d) => d.code))}`,
    );
    assert.ok(
      !bare.diagnostics.some((d) => d.code === "E0309"),
      "the un-wrapped Result must not raise E0309",
    );
  });

  it("E0310 throws-optional-extern: each mark alone compiles, only the pair refuses", () => {
    raises('extern "dom" optional throws fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }', "E0310");
    misses('extern "dom" optional fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }', "E0310");
    misses('extern "dom" throws fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }', "E0310");
    misses('extern "dom" fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }', "E0310");
  });

  it("E0311 throws-unit-return: the unit return needs no boundary arm, and the throws extern needs a value", () => {
    raises('extern "dom" throws fn ping();\nfn main() -> i32 { 0 }', "E0311");
    // The value-returning throws extern is the legal pair.
    misses('extern "dom" throws fn ping() -> i32;\nfn main() -> i32 { 0 }', "E0311");
    // The unit-returning extern WITHOUT throws is the other legal shape.
    misses('extern "dom" fn ping();\nfn main() -> i32 { 0 }', "E0311");
  });

  it("E0319 panic-hook-intrinsic-only: the same registration resolves where core/raw rides along", () => {
    raises(
      "fn main() -> i32 {\n  setPanicHook(fn(t: TrapInfo) -> unit { let _ = t.kind; });\n  0\n}",
      "E0319",
    );
    // The documented fix: the lone file that imports "core/raw".
    misses(
      'import "core/raw";\nfn main() -> i32 {\n  setPanicHook(fn(t: TrapInfo) -> unit { let _ = t.kind; });\n  0\n}',
      "E0319",
    );
  });

  it("W0007 future-never-awaited: the awaited binding never warns, under the same lint voice", () => {
    const lints = { all: true };
    const trigger = run(
      'async fn source() -> string {\n  "x"\n}\nasync fn load() -> string {\n  let fut = source();\n  "done"\n}\nfn main() -> i32 { 0 }',
      { lints },
    );
    assert.ok(
      trigger.diagnostics.some((d) => d.code === "W0007"),
      `expected W0007 in: ${JSON.stringify(trigger.diagnostics.map((d) => d.code))}`,
    );
    // The await consumes the frame: no warning, same lint voice on.
    misses(
      'async fn source() -> string {\n  "x"\n}\nasync fn load() -> string {\n  let fut = source();\n  let got = await fut;\n  got\n}\nfn main() -> i32 { 0 }',
      "W0007",
      { lints },
    );
  });
});

/**
 * The 2027 audit's round: the user-facing rows the first ten left out — the
 * import families, the float literal fit, the comptime and const-generic
 * laws, and the mutability/capture/drop trio — each with its trigger and the
 * legal shapes beside it. The near-miss here is the same law as above: the
 * one-token-off program compiles and the code stays silent.
 */
describe("diagnostics near-miss, round two: the 2027 audit's thin rows", () => {
  it("E0201 unresolved-import: the same path answers at every candidate-law shape beside the refusal", () => {
    // The trigger: no location the candidate law searches holds the module
    // (beside the importing file, and under the named dependency's root).
    const trigger = checkProject('import "geom/vec";\nfn main() -> i32 { 0 }', {
      path: "/proj/src/main.rho",
      scopes: [{ dir: "/proj", dependencies: [{ name: "geom", root: "/proj/vendor/geom" }] }],
      resolve: () => null,
    });
    assert.ok(
      trigger.diagnostics.some((d) => d.code === "E0201"),
      `expected E0201 in: ${JSON.stringify(trigger.diagnostics.map((d) => [d.code, d.message]))}`,
    );
    // Near-miss one: the file module beside the importing file answers.
    missesInProject(
      'import "util";\nfn main() -> i32 { let v = util.sum(1); 0 }',
      "E0201",
      { "util.rho": "pub fn sum(x: i32) -> i32 { x }" },
    );
    // Near-miss two: the directory module answers.
    missesInProject(
      'import "util";\nfn main() -> i32 { let v = util.total(1); 0 }',
      "E0201",
      { "util/mod.rho": "pub fn total(x: i32) -> i32 { x }" },
    );
    // Near-miss three: the named dependency's root answers.
    const viaDep = checkProject('import "geom/vec";\nfn main() -> i32 { let v = vec.sum(1); 0 }', {
      path: "/proj/src/main.rho",
      scopes: [{ dir: "/proj", dependencies: [{ name: "geom", root: "/proj/vendor/geom" }] }],
      resolve: (candidate: string) =>
        candidate === "/proj/vendor/geom/vec.rho" ? "pub fn sum(x: i32) -> i32 { x }" : null,
    });
    const hit = viaDep.diagnostics.find((d) => d.code === "E0201");
    assert.ok(hit === undefined, `expected no E0201, found: ${hit?.message}`);
    assert.equal(
      viaDep.ok,
      true,
      `the near-miss must compile, it refused: ${JSON.stringify(viaDep.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
    );
  });

  it("E0206 ambiguous-imported-trait: one owner, and the qualified spelling, each name one trait", () => {
    // The trigger: two imported modules each declare a pub trait 'Tr', and
    // the impl header spells it bare.
    const files = {
      "a.rho": "pub trait Tr { fn a(self) -> i32; }",
      "b.rho": "pub trait Tr { fn b(self) -> i32; }",
    };
    const trigger = checkProject(
      'import "a";\nimport "b";\nstruct Local { v: i32 }\nimpl Tr for Local { fn a(self) -> i32 { return self.v; } }\nfn main() -> i32 { return 0; }',
      { resolve: (candidate: string) => (files as Record<string, string>)[candidate] ?? null },
    );
    assert.ok(
      trigger.diagnostics.some((d) => d.code === "E0206"),
      `expected E0206 in: ${JSON.stringify(trigger.diagnostics.map((d) => [d.code, d.message]))}`,
    );
    // Near-miss one: a single owner declares the name — the bare spelling
    // names one trait and the impl registers.
    missesInProject(
      'import "a";\nstruct Local { v: i32 }\nimpl Tr for Local { fn a(self) -> i32 { return self.v; } }\nfn main() -> i32 { return 0; }',
      "E0206",
      { "a.rho": files["a.rho"]! },
    );
    // Near-miss two: the same two imports, the qualified spelling — the cure
    // the refusal itself names.
    missesInProject(
      'import "a";\nimport "b";\nstruct Local { v: i32 }\nimpl a.Tr for Local { fn a(self) -> i32 { return self.v; } }\nfn main() -> i32 { return 0; }',
      "E0206",
      files,
    );
  });

  it("E0209 float-literal-fit: the boundary values each width holds never raise it", () => {
    raises("fn main() -> i64 { let x: f64 = 1e999; 0 }", "E0209");
    // The f32 face: a literal that fits f64 but not its own width.
    raises("fn main() -> i64 { let x: f32 = 1e60f32; 0 }", "E0209");
    // Near-misses: f64's largest finite value and smallest non-zero
    // magnitude compile, and the f32 ceiling holds.
    misses("fn main() -> i64 { let x: f64 = 1.7976931348623157e308; 0 }", "E0209");
    misses("fn main() -> i64 { let x: f64 = 5e-324; 0 }", "E0209");
    misses("fn main() -> i64 { let x: f32 = 3.4e38f32; 0 }", "E0209");
  });

  it("E0212 comptime-eval: the pure source callee the compile holds evaluates clean", () => {
    // The trigger: an extern — a body the compile does not hold.
    raises('extern "rho_clock" fn now() -> f64;\nconst T: f64 = comptime now();\nfn main() -> i32 { 0 }', "E0212");
    // Near-miss: the same prefix over a pure source function folds.
    misses("fn sq(x: i32) -> i32 { x * x }\nconst T: i32 = comptime sq(7);\nfn main() -> i32 { T }", "E0212");
  });

  it("E0213 const-generic-argument: the literal and the const item fill the slot, the runtime binding refuses", () => {
    const decl = "struct Row[const N: i32] { xs: [f64; N] }\n";
    raises(
      decl + "fn main() -> i32 {\n  let n = 4;\n  let r: Row[n] = Row { xs: [0.0; 4] };\n  return 0;\n}",
      "E0213",
    );
    misses(decl + "fn main() -> i32 {\n  let r: Row[3] = Row { xs: [0.0; 3] };\n  return 0;\n}", "E0213");
    misses(
      decl + "const W: i32 = 2;\nfn main() -> i32 {\n  let r: Row[W] = Row { xs: [0.0; 2] };\n  return 0;\n}",
      "E0213",
    );
  });

  it("E0217 mut-self-law: the same push over a 'let mut' binding rides", () => {
    raises("fn main() -> i32 { let xs = Array.new[i32](); xs.push(1); 0 }", "E0217");
    misses("fn main() -> i32 { let mut xs = Array.new[i32](); xs.push(1); 0 }", "E0217");
  });

  it("E0218 unboxed-twin-write: the round-trip place is the supported mutation", () => {
    const decl = "struct Point { x: i32, y: i32 }\n";
    raises(
      decl +
        "fn main() -> i32 {\n  let mut a: Array[Point] = Array.new();\n  a.push(Point { x: 1, y: 2 });\n  let mut p = a[0];\n  p.x = 5;\n  return 0;\n}",
      "E0218",
    );
    misses(
      decl +
        "fn main() -> i32 {\n  let mut a: Array[Point] = Array.new();\n  a.push(Point { x: 1, y: 2 });\n  a[0].x = 5;\n  return a[0].x;\n}",
      "E0218",
    );
  });

  it("E0230 closure-capture-error: the per-iteration copy is the legal shape", () => {
    const decl = "struct Point { x: i32 }\n";
    raises(
      decl +
        "fn main() -> i32 {\n  let xs = Point { x: 1 };\n  let mut total = 0;\n  for i in 0..3 {\n    let f = fn() -> i32 { return xs.x; };\n    total += f();\n  }\n  return total;\n}",
      "E0230",
    );
    misses(
      decl +
        "fn main() -> i32 {\n  let xs = Point { x: 1 };\n  let mut total = 0;\n  for i in 0..3 {\n    let snap = xs;\n    let f = fn() -> i32 { return snap.x; };\n    total += f();\n  }\n  return total;\n}",
      "E0230",
    );
  });

  it("E0233 drop-impl-law: the heap struct carries the hook, the value struct refuses it", () => {
    const hook = "impl Drop for Point {\n  fn drop(mut self) {\n    println(\"gone\");\n  }\n}\n";
    raises("value struct Point { x: i32 }\n" + hook + "fn main() -> i32 { 0 }", "E0233");
    misses("struct Point { x: i32 }\n" + hook + "fn main() -> i32 { 0 }", "E0233");
  });

  it("E0001/E0006: the closed comment and the closed string are the ordinary shapes", () => {
    raises("fn main() -> i32 { /* } 0", "E0001");
    misses("fn main() -> i32 { /* closed */ 0 }", "E0001");
    raises('fn main() -> i32 { let s = "abc; 0 }', "E0006");
    misses('fn main() -> i32 { let s = "abc"; 0 }', "E0006");
  });
});
