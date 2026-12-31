import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, checkProject, run } from "../src/index.js";
import type { ProjectOptions } from "../src/project.js";
import type { Diagnostic } from "../src/span.js";

/**
 * The both-faces pins for the checker codes whose suites name them
 * thinnest — the second near-miss file, beside diagnostics-near-miss.test.ts
 * (its ten codes) and the registry census (whose reproducer compiles each
 * row's own example exactly once). Every case here pins a code on BOTH
 * faces:
 *
 * - the trigger re-pin: a program that raises the code, compiled through
 *   the real checker and NOT the registry row's reproducer — the refusal
 *   must fire from the language law, not from the census's one shape, and
 *   the load-bearing voices carry a stable message fragment;
 * - the near-miss: the program beside the refusal that must compile clean
 *   with the code absent — the over-fire that rejects a legal program is
 *   the same usability bug as a dropped refusal, and this face is the one
 *   the feature suites leave implicit (they compile legal programs, but
 *   never name the code that must stay silent).
 *
 * A near-miss whose `main` answers a deterministic value runs through the
 * one-call host and pins that value, so the legal shape is held to its
 * behavior, not merely to its silence. Every expectation lives in code —
 * the node:test tally judges it — and never in a comment.
 */

/** The check (or project-check, when `files` rides) a case compiles through. */
function compile(
  source: string,
  opts?: { build?: ProjectOptions["build"]; files?: Record<string, string>; path?: string },
): { ok: boolean; diagnostics: Diagnostic[] } {
  if (opts?.files !== undefined) {
    const files = opts.files;
    return checkProject(source, {
      ...(opts.path !== undefined ? { path: opts.path } : {}),
      ...(opts.build !== undefined ? { build: opts.build } : {}),
      resolve: (candidate: string) => files[candidate] ?? null,
    });
  }
  return check(source, opts?.build !== undefined ? { build: opts.build } : undefined);
}

/** The trigger half: the code fires (with its fragment, when given) and the compile refuses. */
function raises(
  source: string,
  code: string,
  fragment?: string,
  opts?: { build?: ProjectOptions["build"] },
): void {
  const result = compile(source, opts);
  const hit = result.diagnostics.find((d) => d.code === code);
  assert.ok(
    hit !== undefined,
    `expected ${code} in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  if (fragment !== undefined) {
    assert.ok(
      hit.message.includes(fragment),
      `expected ${code}'s message to carry '${fragment}', got: ${hit.message}`,
    );
  }
  assert.equal(
    result.ok,
    false,
    `${code} is an E code: the trigger must refuse, it answered ok — ${JSON.stringify(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
}

/** The trigger half inside a multi-file project. */
function raisesInProject(
  source: string,
  code: string,
  fragment: string,
  files: Record<string, string>,
): void {
  const result = compile(source, { files, path: "main.rho" });
  const hit = result.diagnostics.find((d) => d.code === code);
  assert.ok(
    hit !== undefined,
    `expected ${code} in: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  assert.ok(
    hit.message.includes(fragment),
    `expected ${code}'s message to carry '${fragment}', got: ${hit.message}`,
  );
  assert.equal(result.ok, false, `${code}: the trigger must refuse the project`);
}

/** The near-miss half: the program compiles clean AND the code stays silent. */
function misses(
  source: string,
  code: string,
  opts?: { build?: ProjectOptions["build"] },
): void {
  const result = compile(source, opts);
  const hit = result.diagnostics.find((d) => d.code === code);
  assert.ok(hit === undefined, `expected no ${code}, found: ${hit?.message}`);
  assert.equal(
    result.ok,
    true,
    `the near-miss must compile, it refused: ${JSON.stringify(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
}

/** The near-miss half inside a multi-file project. */
function missesInProject(source: string, code: string, files: Record<string, string>): void {
  const result = compile(source, { files, path: "main.rho" });
  const hit = result.diagnostics.find((d) => d.code === code);
  assert.ok(hit === undefined, `expected no ${code}, found: ${hit?.message}`);
  assert.equal(
    result.ok,
    true,
    `the near-miss must compile, it refused: ${JSON.stringify(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
}

/**
 * The near-miss with a `main` runs through the one-call host: the code
 * stays silent AND the program answers its value (or writes its text).
 */
async function runsClean(
  source: string,
  code: string,
  expected: { value?: number | bigint; stdout?: string },
  opts?: { build?: ProjectOptions["build"] },
): Promise<void> {
  const ran = await run(source, opts?.build !== undefined ? { build: opts.build } : undefined);
  const hit = ran.diagnostics.find((d) => d.code === code);
  assert.ok(hit === undefined, `expected no ${code}, found: ${hit?.message}`);
  assert.ok(
    ran.ok,
    `the near-miss must run clean: ${ran.error ?? JSON.stringify(ran.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
  );
  if (expected.value !== undefined) {
    assert.equal(ran.value, expected.value, "the near-miss must answer its value");
  }
  if (expected.stdout !== undefined) {
    assert.equal(ran.stdout, expected.stdout, "the near-miss must write its text");
  }
}

describe("diagnostics both faces: the thin codes' triggers and near-misses", () => {
  describe("the checker's core type laws", () => {
    it("E0214 layout-constant-shape: the legal sizeOf/alignOf/offsetOf spellings answer their constants", async () => {
      raises("struct V { x: i32 }\nfn main() -> i32 { println(offsetOf(V, x)); 0 }", "E0214", "takes a type and a field name in quotes");
      await runsClean(
        'struct V { x: i32, y: i64 }\nfn main() -> i32 { println(sizeOf(V)); println(alignOf(V)); println(offsetOf(V, "x")); println(offsetOf(V, "y")); 0 }',
        "E0214",
        { stdout: "24\n4\n12\n16\n" },
      );
    });

    it("E0214 layout-constant-shape: the other struct's field, and the scalar shapes, never raise it", () => {
      misses('struct W { y: i64 }\nfn main() -> i32 { println(offsetOf(W, "y")); 0 }', "E0214");
      misses("struct W { y: i64 }\nfn main() -> i32 { println(sizeOf(i32)); println(alignOf(f64)); 0 }", "E0214");
    });

    it("E0215 use-before-init: the read after the first assignment compiles and answers", async () => {
      raises("fn main() -> i32 { let x: i32; let y = x + 1; y }", "E0215", "not assigned yet");
      await runsClean("fn main() -> i32 { let x: i32; x = 3; let y = x + 1; return y; }", "E0215", { value: 4 });
    });

    it("E0215 use-before-init: the init at the declaration is the ordinary shape", async () => {
      await runsClean("fn main() -> i32 { let x = 3; let y = x + 1; return y; }", "E0215", { value: 4 });
    });

    it("E0219 key-type-law: a struct of scalars keys a table and the read answers", async () => {
      raises("fn main() -> i32 {\n  let m: Map[f64, i32] = Map.new();\n  return 0;\n}", "E0219", "cannot be hashed");
      await runsClean(
        'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  return m.get("a").unwrapOr(0);\n}',
        "E0219",
        { value: 1 },
      );
      await runsClean(
        "struct Key { a: i32, b: i32 }\nfn main() -> i32 {\n  let mut m: Map[Key, i32] = Map.new();\n  m.set(Key { a: 1, b: 2 }, 41);\n  return m.get(Key { a: 1, b: 2 }).unwrapOr(0);\n}",
        "E0219",
        { value: 41 },
      );
    });

    it("E0221 fixed-array-index: the literal in range rides the compile-time law's other side", async () => {
      raises("fn main() -> i32 { let a: [i32; 3] = [1, 2, 3]; a[3] }", "E0221", "out of range");
      await runsClean("fn main() -> i32 { let a: [i32; 3] = [1, 2, 3]; return a[2]; }", "E0221", { value: 3 });
    });

    it("E0223 inline-enum-placement: the local, the array slot and the struct field carry the inline group", () => {
      raises("fn main() -> i32 {\n  let m: Map[i32, Option[i32]] = Map.new();\n  return 0;\n}", "E0223", "collections cannot hold");
      misses("fn main() -> i32 {\n  let o: Option[i32] = Some(3);\n  return o.unwrapOr(0);\n}", "E0223");
      misses("fn main() -> i32 {\n  let mut a: Array[Option[i32]] = Array.new[Option[i32]](3);\n  a.push(Some(3));\n  return a[0].unwrapOr(7);\n}", "E0223");
      misses("struct Holder { o: Option[i32] }\nfn main() -> i32 {\n  let h = Holder { o: Some(3) };\n  return h.o.unwrapOr(0);\n}", "E0223");
    });

    it("E0223 inline-enum-placement: the array slot's and the struct field's values ride the group and answer", async () => {
      await runsClean(
        "fn main() -> i32 {\n  let mut a: Array[Option[i32]] = Array.new[Option[i32]](3);\n  a.push(Some(3));\n  return a[0].unwrapOr(7);\n}",
        "E0223",
        { value: 3 },
      );
      await runsClean(
        "struct Holder { o: Option[i32] }\nfn main() -> i32 {\n  let h = Holder { o: Some(3) };\n  return h.o.unwrapOr(0);\n}",
        "E0223",
        { value: 3 },
      );
    });
  });

  describe("the generic and closure machinery", () => {
    it("E0226 inference-failure: the explicit argument and the argument-carried inference both compile", async () => {
      raises("fn make[T]() -> T { return 0; }\nfn main() -> i32 { return make(); }", "E0226", "cannot infer type parameter");
      await runsClean("fn make[T]() -> T { return 0; }\nfn main() -> i32 { return make[i32](); }", "E0226", { value: 0 });
      await runsClean("fn pick[T](a: T) -> T { return a; }\nfn main() -> i32 { return pick(7); }", "E0226", { value: 7 });
    });

    it("E0227 explicit-type-arguments: the right count on a generic callee and the index spelling both compile", async () => {
      raises("fn make[T]() -> T { return 0; }\nfn main() -> i32 { return make[i32, i64](); }", "E0227", "type argument(s)");
      raises("fn make() -> i32 { return 0; }\nfn main() -> i32 { return make[i32](); }", "E0227", "not generic");
      await runsClean("fn make[T]() -> T { return 0; }\nfn main() -> i32 { return make[i32](); }", "E0227", { value: 0 });
      await runsClean("fn main() -> i32 { let mut a: [i32; 3] = [1, 2, 3]; a[1] = 6; return a[1]; }", "E0227", { value: 6 });
    });

    it("E0228 generic-declaration-error: the method using its impl's parameter, and a fn's own unshadowing parameter, compile", async () => {
      raises(
        "struct P[T] { v: T }\nimpl P[T] { fn get[T](self) -> T { return self.v; } }\nfn main() -> i32 { let p: P[i32] = P { v: 1 }; return p.get(); }",
        "E0228",
        "shadowing",
      );
      await runsClean(
        "struct P[T] { v: T }\nimpl P[T] { fn get(self) -> T { return self.v; } }\nfn main() -> i32 { let p: P[i32] = P { v: 1 }; return p.get(); }",
        "E0228",
        { value: 1 },
      );
      await runsClean("fn lift[U](v: U) -> U { return v; }\nfn main() -> i32 { return lift(3); }", "E0228", { value: 3 });
    });

    it("E0229 closure-inference: the typed form and the expectation-pinned bare form both compile", async () => {
      raises("fn main() -> i32 {\n  let f = fn(x) => x;\n  return f(1);\n}", "E0229", "nothing to pin its type");
      await runsClean("fn main() -> i32 {\n  let f = fn(x: i32) -> i32 { return x + 1; };\n  return f(1);\n}", "E0229", { value: 2 });
      await runsClean("fn apply(f: (i32) -> i32) -> i32 { return f(4); }\nfn main() -> i32 { return apply(fn(x) => x + 1); }", "E0229", { value: 5 });
    });
  });

  describe("traits and impls", () => {
    it("E0232 from-conversion-impl: the header law's own spellings refuse, the legal impl converts", async () => {
      raises(
        "struct A { v: i32 }\nstruct B { v: i32 }\nimpl From[A] for B { fn from(self, a: A) -> B { return B { v: a.v }; } }\nfn main() -> i32 { 0 }",
        "E0232",
        "exactly one non-self parameter",
      );
      raises(
        "struct A { v: i32 }\nstruct B { v: i32 }\nimpl From for B { fn from(a: A) -> B { return B { v: a.v }; } }\nfn main() -> i32 { 0 }",
        "E0232",
        "names the source type on the trait's header",
      );
      await runsClean(
        "struct A { v: i32 }\nstruct B { v: i32 }\nimpl From[A] for B { fn from(a: A) -> B { return B { v: a.v * 2 }; } }\nfn main() -> i32 { let b = A { v: 3 } as B; return b.v; }",
        "E0232",
        { value: 6 },
      );
    });

    it("E0234 trait-impl-extra-method: exactly the requirements compiles, and the inherent impl keeps its methods", () => {
      raises(
        'trait Named { fn name(self) -> string; }\nstruct Cat { w: i32 }\nimpl Named for Cat { fn name(self) -> string { return "cat"; } fn spare(self) -> i32 { return self.w; } }\nfn main() -> i32 { 0 }',
        "E0234",
        "not a requirement",
      );
      misses(
        'trait Named { fn name(self) -> string; }\nstruct Cat { w: i32 }\nimpl Named for Cat { fn name(self) -> string { return "cat"; } }\nfn main() -> i32 { 0 }',
        "E0234",
      );
      misses(
        "struct Cat { w: i32 }\nimpl Cat { fn spare(self) -> i32 { return self.w; } }\nfn main() -> i32 { 0 }",
        "E0234",
      );
    });

    it("E0235 unbound-associated-member: the impl that binds the member compiles and answers", async () => {
      raises(
        "trait Iter { type Item; fn next(self) -> Option[Self.Item]; }\nstruct Counter { start: i32 }\nimpl Iter for Counter { fn next(self) -> Option[i32] { return None; } }\nfn main() -> i32 { 0 }",
        "E0235",
        "unbound associated type",
      );
      await runsClean(
        "trait Iter { type Item; fn next(self) -> Option[Self.Item]; }\nstruct Counter { start: i32 }\nimpl Iter for Counter { type Item = i32; fn next(self) -> Option[i32] { return Some(self.start); } }\nfn main() -> i32 { let c = Counter { start: 9 }; return c.next().unwrapOr(0); }",
        "E0235",
        { value: 9 },
      );
    });

    it("E0237 impl-bound-not-carried: the carrying instance and the unbounded sibling block both serve the call", () => {
      raises(
        "trait Dtype {}\nstruct Cell { v: i32 }\nstruct NdArray[T] { v: T }\nimpl[T: Dtype] NdArray[T] {\n  fn loadWindow(self) -> i32 { return 0; }\n}\nfn main() -> i32 {\n  let a = NdArray[Cell] { v: Cell { v: 9 } };\n  return a.loadWindow();\n}",
        "E0237",
        "does not implement",
      );
      misses(
        "trait Dtype {}\nstruct Cell { v: i32 }\nimpl Dtype for Cell {}\nstruct NdArray[T] { v: T }\nimpl[T: Dtype] NdArray[T] {\n  fn loadWindow(self) -> i32 { return 0; }\n}\nfn main() -> i32 {\n  let a = NdArray[Cell] { v: Cell { v: 9 } };\n  return a.loadWindow();\n}",
        "E0237",
      );
      misses(
        "trait Dtype {}\nstruct Cell { v: i32 }\nstruct NdArray[T] { v: T }\nimpl NdArray[T] {\n  fn width(self) -> i32 { return 0; }\n}\nfn main() -> i32 {\n  let a = NdArray[Cell] { v: Cell { v: 9 } };\n  return a.width();\n}",
        "E0237",
      );
    });

    it("E0238 index-overload-trap-answer: the i32 overload beside the required pair compiles", () => {
      raises(
        "struct Grid { cells: Array[i32] }\nimpl Index for Grid {\n  type Item = i32;\n  fn get(self, i: i32) -> i32 { return self.cells[i]; }\n  fn set(mut self, i: i32, v: i32) { self.cells[i] = v; }\n  fn get(self, i: i32, j: i32) -> Option[i32] { return None; }\n}\nfn main() -> i32 { 0 }",
        "E0238",
        "cannot answer 'Option[i32]'",
      );
      misses(
        "struct Grid { cells: Array[i32] }\nimpl Index for Grid {\n  type Item = i32;\n  fn get(self, i: i32) -> i32 { return self.cells[i]; }\n  fn set(mut self, i: i32, v: i32) { self.cells[i] = v; }\n  fn get(self, i: i32, j: i32) -> i32 { return self.cells[i]; }\n}\nfn main() -> i32 { 0 }",
        "E0238",
      );
    });
  });

  describe("the export and extern boundary", () => {
    it("E0314 worker-export-required-extern: the worker mark rides only where no required extern stands", () => {
      raises(
        'extern "env" fn fetch(s: string) -> i32;\n#[export(worker)]\npub fn crunch(n: i32) -> i32 {\n  n * 2\n}\nfn main() -> i32 { 0 }',
        "E0314",
        "binds no host function",
      );
      misses("#[export(worker)]\npub fn crunch(n: i32) -> i32 {\n  n * 2\n}\nfn main() -> i32 { 0 }", "E0314");
      misses('extern "env" fn fetch(s: string) -> i32;\npub fn crunch(n: i32) -> i32 {\n  n * 2\n}\nfn main() -> i32 { 0 }', "E0314");
      misses('extern "env" optional fn fetch(s: string) -> i32;\n#[export(worker)]\npub fn crunch(n: i32) -> i32 {\n  n * 2\n}\nfn main() -> i32 { 0 }', "E0314");
    });

    it("E0312 fn-value-position: the extern's callback parameter and the local fn value both compile", async () => {
      raises(
        'extern "env" fn fire(cb: (i32) -> unit);\npub fn make() -> (i32) -> unit {\n  fn(cb: i32) -> unit {}\n}\nfn main() -> i32 { 0 }',
        "E0312",
        "returns an 'fn' value",
      );
      misses('extern "env" fn fire(cb: (i32) -> i32);\nfn main() -> i32 { 0 }', "E0312");
      await runsClean("fn make() -> (i32) -> i32 {\n  fn(x: i32) -> i32 { x + 1 }\n}\nfn main() -> i32 { let f = make(); return f(1); }", "E0312", { value: 2 });
    });

    it("E0313 fn-invoke-set: the boundary scalars, string, Bytes and Array[byte] all ride the callback", () => {
      raises(
        'struct Point { x: i32, y: i32 }\nextern "env" fn fire(cb: (Point) -> i32);\nfn main() -> i32 { 0 }',
        "E0313",
        "invoke set",
      );
      misses('extern "env" fn fire(cb: (i32) -> i32);\nfn main() -> i32 { 0 }', "E0313");
      misses('extern "env" fn fire(cb: (string, Bytes, Array[byte]) -> i32);\nfn main() -> i32 { 0 }', "E0313");
    });

    it("E0303 export-name-collision: distinct renames, and the plain pub pair, answer one name each", () => {
      raises(
        '#[export("run")]\npub fn f() -> i32 { 0 }\n#[export("run")]\npub fn g() -> i32 { 1 }\nfn main() -> i32 { 0 }',
        "E0303",
        "both export as",
      );
      misses('#[export("first")]\npub fn f() -> i32 { 0 }\n#[export("second")]\npub fn g() -> i32 { 1 }\nfn main() -> i32 { 0 }', "E0303");
      misses("pub fn f() -> i32 { 0 }\npub fn g() -> i32 { 1 }\nfn main() -> i32 { 0 }", "E0303");
    });

    it("E0304 export-closure-privacy: the pub type the signature reaches closes the law", () => {
      raises(
        "struct Inner { v: i32 }\npub fn make() -> Inner { Inner { v: 1 } }\nfn main() -> i32 { 0 }",
        "E0304",
        "is not pub",
      );
      misses("pub struct Inner { v: i32 }\npub fn make() -> Inner { Inner { v: 1 } }\nfn main() -> i32 { 0 }", "E0304");
    });

    it("E0317 trap-entry-surface: the direct call is the sanctioned spelling, and a non-trap shape takes a value", () => {
      raises(
        "fn myRaise(kind: TrapKind, a: i32, b: i32, c: i32) {}\nfn main() -> i32 {\n  let f = myRaise;\n  0\n}",
        "E0317",
        "has no first-class value",
      );
      misses("fn myRaise(kind: TrapKind, a: i32, b: i32, c: i32) {}\nfn main() -> i32 {\n  myRaise(TrapKind.InvariantFailed, 0, 0, 0);\n  0\n}", "E0317");
      misses("fn log(kind: i32, a: i32, b: i32, c: i32) {}\nfn main() -> i32 {\n  let f = log;\n  0\n}", "E0317");
    });
  });

  describe("the project driver and the build gates", () => {
    it("E0203 import-file-spelling: the module spelling resolves and compiles", () => {
      raisesInProject(
        'import "json.rho";\nfn main() -> i32 { 0 }',
        "E0203",
        "names a module, not a file",
        {},
      );
      missesInProject(
        'import "json";\nfn main() -> i32 { 0 }',
        "E0203",
        { "json.rho": "pub fn parse(s: string) -> i32 { return 0; }" },
      );
    });

    it("E0205 visibility-boundary: the pub mark the import surface asks for answers the use", () => {
      raisesInProject(
        'import "helper";\nfn main() -> i32 { return helper.secret(); }',
        "E0205",
        "is not pub",
        { "helper.rho": "fn secret() -> i32 { return 7; }" },
      );
      missesInProject(
        'import "helper";\nfn main() -> i32 { return helper.secret(); }',
        "E0205",
        { "helper.rho": "pub fn secret() -> i32 { return 7; }" },
      );
    });

    it("E0306 lib-instantiate-key: the well-spelled key compiles clean beside its ship door", () => {
      raises("fn main() -> i32 { 0 }", "E0306", "names no generic function", {
        build: { libInstantiate: ["map[i32]"] },
      });
      misses("fn make[T](v: T) -> T { return v; }\nfn main() -> i32 { 0 }", "E0306", {
        build: { libInstantiate: ["make[i32]"] },
      });
    });

    it("E0211 build-define-mismatch: the fitting override compiles and rides the constant", async () => {
      raises("const RELEASE: i32 = 0;\nfn main() -> i32 { RELEASE + 10 }", "E0211", "does not fit the declared type", {
        build: { define: { RELEASE: "true" } },
      });
      await runsClean("const RELEASE: i32 = 0;\nfn main() -> i32 { RELEASE + 10 }", "E0211", { value: 17 }, {
        build: { define: { RELEASE: "7" } },
      });
    });

    it("E0320 host-surface: the default host and the streams tier both carry print", async () => {
      raises('fn main() {\n  print("hello");\n}', "E0320", "streams tier", {
        build: { host: { wasi: "none" } },
      });
      await runsClean('fn main() {\n  print("hello");\n}', "E0320", { stdout: "hello" });
      misses('fn main() {\n  print("hello");\n}', "E0320", { build: { host: { wasi: "streams" } } });
    });

    it("E0323 shared-region-contract: the region under the threads tier compiles clean", () => {
      raises("fn main() -> i32 { 0 }", "E0323", "without the threads tier", {
        build: { sharedRegionBytes: 4096 },
      });
      misses("fn main() -> i32 { 0 }", "E0323", {
        build: { sharedRegionBytes: 4096, features: ["threads"] },
      });
    });

    it("E0308 real-time-allocation: the pure body rides the mark", () => {
      raises(
        "#[real_time]\nfn build(n: i32) -> i32 {\n  let xs = Array.new[i32](n);\n  return xs.len();\n}\nfn main() -> i32 { 0 }",
        "E0308",
        "must allocate nothing",
      );
      misses("#[real_time]\nfn compute(n: i32) -> i32 {\n  return n * 2 + 1;\n}\nfn main() -> i32 { 0 }", "E0308");
    });
  });
});
