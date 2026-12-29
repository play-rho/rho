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

  it("E0206 module-path-error: a path that resolves through a real namespace never raises it", () => {
    raises("fn main() -> i32 { let x = a.b.c.d; 0 }", "E0206");
    // The two-segment path through an imported module's pub fn resolves;
    // the deep four-segment path beside it refuses.
    missesInProject(
      'import "util";\nfn main() -> i32 { let v = util.sum(1); 0 }',
      "E0206",
      { "util.rho": "pub fn sum(x: i32) -> i32 { x }" },
    );
  });

  it("E0223 collection-type-info: the typed spellings beside the type-less construction never raise it", () => {
    raises("fn main() -> i32 { let xs = Array.new(); return 0; }", "E0223");
    misses("fn main() -> i32 { let xs: Array[i32] = Array.new(); return 0; }", "E0223");
    // The explicit type-argument spelling answers the same law.
    misses("fn main() -> i32 { let xs = Array.new[i32](); return 0; }", "E0223");
    misses("fn main() -> i32 { let m: Map[string, i32] = Map.new(); return 0; }", "E0223");
  });

  it("E0235 impl-ownership-error: an impl in the type's own module, and an impl of a local type, never raise it", () => {
    // The trigger: an impl for another module's struct, written outside it.
    const trigger = checkProject(
      'import "pair";\nimpl pair.Pair { fn sum(self) -> i32 { return self.a + self.b; } }\nfn main() -> i32 { let p = pair.Pair { a: 1, b: 2 }; return p.sum(); }',
      {
        resolve: (candidate: string) =>
          ({ "pair.rho": "pub struct Pair { a: i32, b: i32 }" })[candidate] ?? null,
      },
    );
    assert.ok(
      trigger.diagnostics.some((d) => d.code === "E0235"),
      `expected E0235 in: ${JSON.stringify(trigger.diagnostics.map((d) => [d.code, d.message]))}`,
    );
    // Near-miss one: the same impl written where the struct lives.
    missesInProject(
      'import "pair";\nfn main() -> i32 { let p = pair.Pair { a: 1, b: 2 }; let v = p.sum(); 0 }',
      "E0235",
      { "pair.rho": "pub struct Pair { a: i32, b: i32 }\nimpl Pair { fn sum(self) -> i32 { return self.a + self.b; } }" },
    );
    // Near-miss two: an impl of a type this file owns.
    misses("struct P { a: i32 }\nimpl P { fn get(self) -> i32 { return self.a; } }\nfn main() -> i32 { let p = P { a: 3 }; let v = p.get(); 0 }", "E0235");
  });

  it("E0245 throws-result-wrap: a throws extern answering a plain value never raises it", () => {
    // The trigger: the boundary already builds the Err arm — a Result
    // return would wrap twice.
    raises('extern "dom" throws fn parse(s: string) -> Result[i32, string];\nfn main() -> i32 { 0 }', "E0245");
    misses('extern "dom" throws fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }', "E0245");
    misses('extern "dom" throws fn parse(s: string) -> string;\nfn main() -> i32 { 0 }', "E0245");
    // The Result return WITHOUT the throws mark is not the near-miss but
    // the boundary's own refusal — the same declaration raises E0237
    // (a Result is not a legal extern return type at all), never E0245.
    const bare = run('extern "dom" fn parse(s: string) -> Result[i32, string];\nfn main() -> i32 { 0 }');
    assert.ok(
      bare.diagnostics.some((d) => d.code === "E0237"),
      `expected E0237 in: ${JSON.stringify(bare.diagnostics.map((d) => d.code))}`,
    );
    assert.ok(
      !bare.diagnostics.some((d) => d.code === "E0245"),
      "the un-wrapped Result must not raise E0245",
    );
  });

  it("E0246 throws-optional-extern: each mark alone compiles, only the pair refuses", () => {
    raises('extern "dom" optional throws fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }', "E0246");
    misses('extern "dom" optional fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }', "E0246");
    misses('extern "dom" throws fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }', "E0246");
    misses('extern "dom" fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }', "E0246");
  });

  it("E0247 throws-unit-return: the unit return needs no boundary arm, and the throws extern needs a value", () => {
    raises('extern "dom" throws fn ping();\nfn main() -> i32 { 0 }', "E0247");
    // The value-returning throws extern is the legal pair.
    misses('extern "dom" throws fn ping() -> i32;\nfn main() -> i32 { 0 }', "E0247");
    // The unit-returning extern WITHOUT throws is the other legal shape.
    misses('extern "dom" fn ping();\nfn main() -> i32 { 0 }', "E0247");
  });

  it("E0301 panic-hook-intrinsic-only: the same registration resolves where core/raw rides along", () => {
    raises(
      "fn main() -> i32 {\n  setPanicHook(fn(t: TrapInfo) -> unit { let _ = t.kind; });\n  0\n}",
      "E0301",
    );
    // The documented fix: the lone file that imports "core/raw".
    misses(
      'import "core/raw";\nfn main() -> i32 {\n  setPanicHook(fn(t: TrapInfo) -> unit { let _ = t.kind; });\n  0\n}',
      "E0301",
    );
  });

  it("W0206 future-never-awaited: the awaited binding never warns, under the same lint voice", () => {
    const lints = { all: true };
    const trigger = run(
      'async fn source() -> string {\n  "x"\n}\nasync fn load() -> string {\n  let fut = source();\n  "done"\n}\nfn main() -> i32 { 0 }',
      { lints },
    );
    assert.ok(
      trigger.diagnostics.some((d) => d.code === "W0206"),
      `expected W0206 in: ${JSON.stringify(trigger.diagnostics.map((d) => d.code))}`,
    );
    // The await consumes the frame: no warning, same lint voice on.
    misses(
      'async fn source() -> string {\n  "x"\n}\nasync fn load() -> string {\n  let fut = source();\n  let got = await fut;\n  got\n}\nfn main() -> i32 { 0 }',
      "W0206",
      { lints },
    );
  });
});
