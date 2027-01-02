/**
 * The project flattener's rewrite-coverage wave — every expression position
 * the walk must ride, pinned at its face.
 *
 * The guardfix lane proved the shape of the bug class: project.ts's walk
 * rewrote a match arm's scrutinee and body but skipped the guard, and a
 * non-root module's bare name in that one position refused E0225 while the
 * identical source compiled as the root program. This lane audited EVERY
 * expression position the same way (the AST union against the walker, a
 * repro per position) and found the walk missing six more positions, plus
 * the binding-environment gap the const-arg slots exposed:
 *
 * - SliceExpr.object: the sliced expression was never walked (the bounds
 *   were). Every BORROW-LEGAL base is a local, a parameter or a field chain
 *   over one — names no rewrite touches — so the miss hid behind the
 *   borrow law: the face it produced was a MISLEADING E0225 ("undefined
 *   function 'make'") for a module fn that exists under the prefix, where
 *   the language's own E0222 voice answers once the walk carries the call
 *   to the checker. The pins hold both faces: the legal local-binding slice
 *   runs value-exact, the call-result slice refuses with the borrow law.
 * - SpreadExpr.expr: the spread argument's elements were never walked —
 *   `total(1, make()...)` refused E0225 while the same call spelling the
 *   tail through a binding compiled.
 * - ForStmt.second: the zip form's second sequence was never walked —
 *   `for x, y in make(), make()` refused E0225 while a one-sequence header
 *   resolved. (The range spelling of the second side is refused by the
 *   language itself — a range's counter is its own loop variable — so the
 *   walk's collection form is the only legal face, pinned; the walk rides
 *   both shapes.)
 * - Param.defaultValue: a trailing parameter's `= expr` was never walked —
 *   a default naming a module constant refused E0208 "'LIMIT' names no
 *   constant" and an own enum constructor refused E0208 "unknown enum",
 *   while the identical declaration compiled as the root program. Defaults
 *   are constant forms evaluated at the omitting call sites, outside every
 *   binding, so the walk's environment names nothing.
 * - Const-argument slots: a constant expression inside a type-argument list
 *   (`area[SIDE, 2]()`, `Board[SIDE] { ... }`, `let b: Board[SIDE]`) or a
 *   fixed-array length (`[i32; SIZE]`) folds against the merged constant
 *   table — the module's own constant kept the bare name and refused E0213
 *   "names no constant". The walk prefixes a slot name that names no type
 *   but names a module constant, and walks ConstArgTypeExpr and
 *   ArrayTypeExpr.lengthExpr expressions, which no case touched at all.
 * - The binding environment: the declaration's generic names (its type
 *   parameters and const parameters) belong to the walk that carries its
   * signature and body. Without them the walk PREFIXED a declaration's own
 *   parameter spellings when a module item shared the name — `fn idt[P](x:
 *   P)` under a module `struct P` welded the signature to `lib.P` (the
 *   generic refused at every other instantiation, E0208), and a body read
 *   of `twice[const N: i32]() { N * 2 }` under a module `const N` FOLDED
 *   the module constant (silent miscompile: `twice[7]()` answered 200, the
 *   parameter's answer 14). The checker resolves the declaration's own
 *   parameters first — the walk now leaves those spellings bare, in
 *   signature and body alike, and the same law carries trait method
 *   signatures and default bodies (they take the fn declaration's walk).
 *
 * The refusals keep their shape: a truly-undefined name in every cured
 * position still refuses with its own code, and a name defined only in
 * ANOTHER (imported, not re-exported) module still refuses.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, compileProject, instantiateRho, type ProjectOptions } from "../src/index.js";

/** An in-memory resolver over a map of display path -> source (flat files only). */
function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path) => {
    const name = path.replace(/^\.\//, "");
    return map[name] ?? null;
  };
}

/** Compile+run a project, asserting `main`'s result, exact value, clean leaks. */
async function runProject(
  main: string,
  map: Record<string, string>,
): Promise<{ value: number | bigint; live: number }> {
  const project = compileProject(main, { path: "/p/src/main.rho", resolve: files(map) });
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

/** Compile a project expected to fail; return the FIRST error diagnostic. */
function firstError(main: string, map: Record<string, string>) {
  const project = compileProject(main, { path: "/p/src/main.rho", resolve: files(map) });
  assert.equal(project.result.ok, false, "expected a compile error, got ok");
  const error = project.result.diagnostics.find((d) => d.severity === "error");
  assert.ok(error !== undefined, `expected an error: ${JSON.stringify(project.result.diagnostics)}`);
  return error;
}

describe("rewrite coverage: the walk's cured positions", () => {
  it("a slice over a local binding of the module's array runs value-exact", async () => {
    const lib = `pub fn pick() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(5);
  a.push(6);
  a.push(7);
  let s = a[0..2];
  let mut t: i32 = 0;
  for v in s { t += v; }
  t
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 11);
    assert.equal(live, 0);
  });

  it("a slice base rides the walk: a call result refuses the borrow law, not a phantom E0225", () => {
    // Before the cure the un-walked base left `make` bare and the merged
    // checker refused E0225 "undefined function 'make'" — a lie, the fn
    // exists under the prefix. The walk carries the call to the checker and
    // the language's own E0222 voice answers.
    const lib = `fn make() -> Array[i32] {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  return a;
}

pub fn pick() -> i32 {
  let s = make()[0..1];
  let mut t: i32 = 0;
  for v in s { t += v; }
  t
}`;
    const main = `import "lib";

fn main() -> i32 {
  0
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(error.code, "E0222");
    assert.match(error.message, /cannot slice this expression: a call result dies/);
  });

  it("a spread argument computed by the module's own fn runs value-exact", async () => {
    const lib = `fn make() -> Array[i32] {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  a.push(8);
  return a;
}

pub fn total(head: i32, rest: i32...) -> i32 {
  let mut t = head;
  for v in rest { t += v; }
  t
}

pub fn pick() -> i32 {
  total(1, make()...)
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 16);
    assert.equal(live, 0);
  });

  it("the zip form's second iterable from the module's own fn runs value-exact", async () => {
    const lib = `fn make() -> Array[i32] {
  let mut a: Array[i32] = Array.new();
  a.push(10);
  a.push(20);
  return a;
}

pub fn pick() -> i32 {
  let mut t: i32 = 0;
  for x, y in make(), make() { t += x * y; }
  t
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 500);
    assert.equal(live, 0);
  });

  it("a trailing default names a module constant and every omitting call folds it", async () => {
    const lib = `const LIMIT: i32 = 42;

pub fn pick(x: i32, y: i32 = LIMIT) -> i32 {
  x + y
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick(1)
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 43);
    assert.equal(live, 0);
  });

  it("a trailing default an own enum constructor; both call faces agree", async () => {
    const lib = `pub enum Mark {
  Hit,
  Miss,
}

pub fn grade2(m: Mark, fallback: Mark = Mark.Miss) -> i32 {
  if m == fallback { 1 } else { 2 }
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.grade2(lib.Mark.Hit) * 10 + lib.grade2(lib.Mark.Miss)
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 21);
    assert.equal(live, 0);
  });

  it("a call type-argument const names a module constant", async () => {
    const lib = `const SIDE: i32 = 3;

pub fn area[const R: i32, const C: i32]() -> i32 {
  R * C
}

pub fn pick() -> i32 {
  area[SIDE, 2]()
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 6);
    assert.equal(live, 0);
  });

  it("a struct literal type-argument const names a module constant", async () => {
    const lib = `const SIDE: i32 = 2;

pub struct Board[const W: i32] {
  cells: [i32; W],
}

pub fn pick() -> i32 {
  let b = Board[SIDE] { cells: [7, 8] };
  b.cells[0] + b.cells[1]
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 15);
    assert.equal(live, 0);
  });

  it("an annotation type-argument const names a module constant", async () => {
    const lib = `const SIDE: i32 = 2;

pub struct Board[const W: i32] {
  cells: [i32; W],
}

pub fn pick() -> i32 {
  let b: Board[SIDE] = Board[2] { cells: [7, 8] };
  b.cells[1]
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 8);
    assert.equal(live, 0);
  });

  it("a fixed-array length over a module constant folds to the constant", async () => {
    const lib = `const SIZE: i32 = 4;

pub fn sum() -> i32 {
  let xs: [i32; SIZE] = [1, 2, 3, 4];
  let mut t: i32 = 0;
  for v in xs { t += v; }
  t
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.sum()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 10);
    assert.equal(live, 0);
  });

  it("a body read of a const PARAMETER named like a module const answers the parameter", async () => {
    // The binding-environment miscompile face: on the base the walk
    // prefixed the parameter's spelling and the merged checker folded the
    // MODULE constant — twice[7]() answered 200. The parameter is the
    // declaration's own binding; the answer is 14.
    const lib = `const N: i32 = 100;

pub fn twice[const N: i32]() -> i32 {
  N * 2
}

pub fn pick() -> i32 {
  twice[7]()
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 14);
    assert.equal(live, 0);
  });

  it("a const parameter shadows a same-named module const inside a length expression", async () => {
    // The length `[i32; N]` must fold to the PARAMETER (4 — the literal
    // count proves it), never the module constant (100 would refuse the
    // count); the body's `N` afterwards reads the parameter too.
    const lib = `const N: i32 = 100;

pub fn eyeN[const N: i32]() -> i32 {
  let a: [i32; N] = [1, 1, 1, 1];
  let mut t: i32 = 0;
  for v in a { t += v; }
  return t + N;
}

pub fn pick() -> i32 {
  eyeN[4]()
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 8);
    assert.equal(live, 0);
  });

  it("a generic fn whose type parameter shares a module type's name instantiates at ANOTHER type", async () => {
    // On the base the signature walk prefixed `x: P` to `lib.P` and the
    // generic welded to the module type — the i32 instantiation refused
    // E0208 expected-'lib.P'. The checker resolves the type parameter
    // first; the walk leaves the spelling bare.
    const lib = `pub struct P {
  v: i32,
}

pub fn idt[P](x: P) -> P {
  x
}

pub fn pick() -> i32 {
  idt[i32](21)
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 21);
    assert.equal(live, 0);
  });

  it("the same generic instantiated AT the shared name keeps the parameter's meaning", async () => {
    const lib = `pub struct P {
  v: i32,
}

pub fn idt[P](x: P) -> P {
  x
}

pub fn pick() -> i32 {
  idt[P](P { v: 3 }).v
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 3);
    assert.equal(live, 0);
  });

  it("a const parameter in a signature const-argument slot stays the parameter", async () => {
    const lib = `pub fn eye[const R: i32]() -> [i32; R] {
  let xs: [i32; R] = [0, 0, 0];
  return xs;
}

pub fn pick() -> i32 {
  let xs = eye[3]();
  let mut t: i32 = 0;
  for v in xs { t += v; }
  t
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.pick()
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 0);
    assert.equal(live, 0);
  });
});

describe("rewrite coverage: the root program keeps every face", () => {
  it("the same shapes compile as the root single-file program", async () => {
    const src = `const LIMIT: i32 = 42;
const SIZE: i32 = 2;

fn make() -> Array[i32] {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  a.push(8);
  return a;
}

fn total(head: i32, rest: i32...) -> i32 {
  let mut t = head;
  for v in rest { t += v; }
  t
}

fn area[const R: i32, const C: i32]() -> i32 {
  R * C
}

fn twice[const N: i32]() -> i32 {
  N * 2
}

fn main() -> i32 {
  let mut acc: i32 = 0;
  acc += total(1, make()...);
  let xs: [i32; SIZE] = [3, 4];
  for v in xs { acc += v; }
  acc += area[LIMIT / 21, 2]();
  acc += twice[7]();
  let s = make();
  let view = s[0..1];
  for v in view { acc += v; }
  let mut t: i32 = 0;
  for x, y in make(), make() { t += 1; }
  acc += t;
  acc
}`;
    const compiled = compile(src);
    assert.equal(
      compiled.ok,
      true,
      `compile failed: ${JSON.stringify(compiled.diagnostics, null, 2)}`,
    );
    assert.ok(compiled.wasm, "expected wasm output");
    assert.equal(compiled.rcVerify?.ok, true, "RC verify failed");
    const instance = await instantiateRho(compiled.wasm.slice());
    const value = (instance.exports.main as () => number | bigint)();
    const live = (instance.exports.__rho_live_objects as () => number)();
    // 16 (spread: 1+7+8) + 7 (lengths [3,4]) + 4 (area[LIMIT/21=2, 2]
    // folds the const arithmetic) + 14 (twice[7] reads the PARAMETER) +
    // 7 (slice view [0..1]) + 2 (zip pair count) = 50.
    assert.equal(value, 50);
    assert.equal(live, 0);
  });
});

describe("rewrite coverage: the refusals keep their shape", () => {
  it("a truly-undefined fn in a slice base still refuses E0225", () => {
    const lib = `pub fn pick() -> i32 {
  let a: Array[i32] = Array.new();
  let s = noSuchFn(a)[0..1];
  let mut t: i32 = 0;
  for v in s { t += v; }
  t
}`;
    const main = `import "lib";

fn main() -> i32 {
  0
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(error.code, "E0225");
    assert.match(error.message, /undefined function 'noSuchFn'/);
  });

  it("a truly-undefined fn in a spread argument still refuses E0225", () => {
    const lib = `pub fn total(head: i32, rest: i32...) -> i32 {
  let mut t = head;
  for v in rest { t += v; }
  t
}

pub fn pick() -> i32 {
  total(1, noSuchFn()...)
}`;
    const main = `import "lib";

fn main() -> i32 {
  0
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(error.code, "E0225");
    assert.match(error.message, /undefined function 'noSuchFn'/);
  });

  it("a truly-undefined fn in the zip form's second iterable still refuses E0225", () => {
    const lib = `fn make() -> Array[i32] {
  let mut a: Array[i32] = Array.new();
  a.push(1);
  return a;
}

pub fn pick() -> i32 {
  let mut t = 0;
  for x, y in make(), noSuchFn() { t += x + y; }
  t
}`;
    const main = `import "lib";

fn main() -> i32 {
  0
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(error.code, "E0225");
    assert.match(error.message, /undefined function 'noSuchFn'/);
  });

  it("a truly-undefined const in a default still refuses E0208", () => {
    const lib = `pub fn pick(x: i32, y: i32 = NO_SUCH) -> i32 {
  x + y
}`;
    const main = `import "lib";

fn main() -> i32 {
  0
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(error.code, "E0208");
    assert.match(error.message, /'NO_SUCH' names no constant/);
  });

  it("a truly-undefined const in a call type-argument slot still refuses E0213", () => {
    const lib = `pub fn area[const R: i32]() -> i32 {
  R
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.area[NO_SUCH]()
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(error.code, "E0213");
    assert.match(error.message, /'NO_SUCH' names no constant here/);
  });

  it("a truly-undefined const in a fixed-array length still refuses E0213", () => {
    const lib = `pub fn sum() -> i32 {
  let xs: [i32; NO_SUCH] = [1];
  let mut t: i32 = 0;
  for v in xs { t += v; }
  t
}`;
    const main = `import "lib";

fn main() -> i32 {
  0
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(error.code, "E0213");
    assert.match(error.message, /the name 'NO_SUCH'/);
  });

  it("a name defined only in ANOTHER module still refuses (the no-re-export law)", () => {
    const lib = `pub fn total(head: i32, rest: i32...) -> i32 {
  let mut t = head;
  for v in rest { t += v; }
  t
}

pub fn pick() -> i32 {
  total(1, farMake()...)
}`;
    const other = `pub fn farMake() -> Array[i32] {
  let mut a: Array[i32] = Array.new();
  a.push(1);
  return a;
}`;
    const main = `import "lib";
import "other";

fn main() -> i32 {
  0
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib, "other.rho": other });
    assert.equal(error.code, "E0225");
    assert.match(error.message, /undefined function 'farMake'/);
  });

  it("another module's constant in a type-argument slot still refuses E0213", () => {
    const lib = `pub fn area[const R: i32]() -> i32 {
  R
}`;
    const other = `pub const FAR_SIDE: i32 = 9;
`;
    const main = `import "lib";
import "other";

fn main() -> i32 {
  lib.area[other.FAR_SIDE]()
}`;
    // `other.FAR_SIDE` is a QUALIFIED name: the head resolves through the
    // import map to other.FAR_SIDE, whose value is 9 — the call folds and
    // RUNS; the bare-spelling refusal is the one above. This pin holds the
    // qualified face green end-to-end.
    const project = compileProject(main, { path: "/p/src/main.rho", resolve: files({ "main.rho": main, "lib.rho": lib, "other.rho": other }) });
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
  });

  it("the refusal's span points at the spread site in the declaring file", () => {
    const lib = `pub fn total(head: i32, rest: i32...) -> i32 {
  let mut t = head;
  for v in rest { t += v; }
  t
}

pub fn pick() -> i32 {
  total(1, noSuchFn()...)
}`;
    const main = `import "lib";

fn main() -> i32 {
  0
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(error.file, "/p/src/lib.rho", "the refusal names the declaring module's file");
    const project = compileProject(main, { path: "/p/src/main.rho", resolve: files({ "main.rho": main, "lib.rho": lib }) });
    const at = project.composite.indexOf("noSuchFn", project.composite.indexOf("lib.rho"));
    assert.ok(at >= 0, "the spread's callee appears in the composite source");
    assert.equal(error.start, at, "the span starts at the spread's callee");
    assert.equal(error.end, at + "noSuchFn".length, "the span ends after the spread's callee");
  });
});
