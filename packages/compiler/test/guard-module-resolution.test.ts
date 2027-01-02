/**
 * Match-guard name resolution across modules — the flattener's walk pins.
 *
 * A project's modules flatten into ONE AST: a module's own top-level items
 * gain the `module.` prefix, and every expression position inside the
 * module's bodies is rewritten so the merged checker resolves the bare
 * written name. The flattener's expression walk skipped the guard position —
 * a match arm's `pat if cond` rewrote the scrutinee and the body but left
 * `cond`'s identifiers untouched — so a guard calling the module's own
 * private fn refused E0225 ("undefined function") while the same call in a
 * plain `if` condition in the same file resolved, and the identical guard
 * compiled when the file was the root program (the root's prefix is empty,
 * so the walk's miss is invisible there). Six such refusals stood at
 * webcodecs' stride/plane dispatch sites. The cure rides the guard through
 * the same walk, over the arm's binding set — the guard is checked with the
 * arm's bindings in scope, so an arm binding of the same name shadows the
 * module item exactly as it does in the body.
 *
 * The pins speak the whole face, checker-level and end-to-end:
 * - the bug face: a guard in a NON-ROOT module calling the module's own
 *   private fn compiles and runs (project import);
 * - a guard calling a trait method, a generic fn, and reading a module
 *   constant — every callable or readable module-scope name the walk must
 *   qualify;
 * - the arm-binding shadow: a pattern binding named like the module's fn
 *   keeps the LOCAL meaning inside the guard;
 * - the root face: the identical guard in the root program stays green;
 * - the negatives: a truly-undefined name in a guard still refuses E0225,
 *   a name defined only in ANOTHER (not imported) module still refuses,
 *   and the E0225's span still points at the guard site in the declaring
 *   file.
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

/** Compile+run a project, asserting `main`'s result and a clean leak check. */
async function runProject(
  main: string,
  map: Record<string, string>,
): Promise<{ value: number | bigint; live: number; composite: string }> {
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
  return { value, live: live(), composite: project.composite };
}

/** Compile a project expected to fail; return the FIRST error diagnostic. */
function firstError(main: string, map: Record<string, string>) {
  const project = compileProject(main, { path: "/p/src/main.rho", resolve: files(map) });
  assert.equal(project.result.ok, false, "expected a compile error, got ok");
  const error = project.result.diagnostics.find((d) => d.severity === "error");
  assert.ok(error !== undefined, `expected an error: ${JSON.stringify(project.result.diagnostics)}`);
  return error;
}

describe("guard module resolution: the non-root module's own names", () => {
  it("a guard calls the module's own private fn — the bug face (project import)", async () => {
    const lib = `fn isBig(v: i32) -> bool {
  v > 100
}

pub struct Box2 {
  v: i32,
}

impl Box2 {
  pub fn pick(self, plane: i32) -> i32 {
    match plane {
      0 => self.v,
      1 if isBig(self.v) => 2,
      _ => 3,
    }
  }
}`;
    const main = `import "lib";

fn main() -> i32 {
  let b = lib.Box2 { v: 500 };
  print("\${b.pick(0)} \${b.pick(1)} \${b.pick(9)}");
  0
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("a guard reads a module constant", async () => {
    const lib = `const LIMIT: i32 = 100;

pub struct Box2 {
  v: i32,
}

impl Box2 {
  pub fn pick(self, plane: i32) -> i32 {
    match plane {
      0 => self.v,
      1 if self.v > LIMIT => 2,
      _ => 3,
    }
  }
}`;
    const main = `import "lib";

fn main() -> i32 {
  let b = lib.Box2 { v: 500 };
  b.pick(1)
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 2);
    assert.equal(live, 0);
  });

  it("a guard calls a generic fn", async () => {
    const lib = `fn bigger[T: Cmp](a: T, b: T) -> T {
  if a > b { a } else { b }
}

pub struct Box2 {
  v: i32,
}

impl Box2 {
  pub fn pick(self, plane: i32) -> i32 {
    match plane {
      0 => self.v,
      1 if self.v == bigger(self.v, 100) => 2,
      _ => 3,
    }
  }
}`;
    const main = `import "lib";

fn main() -> i32 {
  let b = lib.Box2 { v: 500 };
  b.pick(1)
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 2);
    assert.equal(live, 0);
  });

  it("a guard calls a trait method through the receiver", async () => {
    const lib = `pub trait Tell {
  fn isBig(self) -> bool;
}

pub struct Box2 {
  v: i32,
}

impl Tell for Box2 {
  fn isBig(self) -> bool {
    self.v > 100
  }
}

impl Box2 {
  pub fn pick(self, plane: i32) -> i32 {
    match plane {
      0 => self.v,
      1 if self.isBig() => 2,
      _ => 3,
    }
  }
}`;
    const main = `import "lib";

fn main() -> i32 {
  let b = lib.Box2 { v: 500 };
  b.pick(1)
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 2);
    assert.equal(live, 0);
  });

  it("an arm binding named like the module's fn shadows it inside the guard", async () => {
    // The guard is checked with the arm's bindings in scope, so the
    // flattener's rewrite must read the arm's binding set: `isBig` inside
    // this guard is the bound BOOL, not the module's fn — the rewrite would
    // qualify it and the guard would read a fn value where a bool belongs.
    const lib = `fn isBig(v: i32) -> bool {
  v > 100
}

pub enum Mark {
  Hit(bool),
  Miss,
}

pub fn grade(m: Mark) -> i32 {
  match m {
    Mark.Hit(isBig) if isBig => 1,
    Mark.Hit(_) => 2,
    Mark.Miss => 3,
  }
}`;
    const main = `import "lib";

fn main() -> i32 {
  lib.grade(lib.Mark.Hit(true)) + lib.grade(lib.Mark.Hit(false)) * 10 + lib.grade(lib.Mark.Miss) * 100
}`;
    const { value, live } = await runProject(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(value, 321);
    assert.equal(live, 0);
  });

  it("the same guard in the ROOT program keeps resolving (the empty prefix face)", async () => {
    // The root's prefix is empty, so the flattener's rewrite is a no-op
    // there — the walk's miss was invisible to every single-file compile.
    // The root face stays green under the cure.
    const { value, liveObjects } = await (async () => {
      const compiled = compile(`fn isBig(v: i32) -> bool {
  v > 100
}

struct Box2 {
  v: i32,
}

impl Box2 {
  fn pick(self, plane: i32) -> i32 {
    match plane {
      0 => self.v,
      1 if isBig(self.v) => 2,
      _ => 3,
    }
  }
}

fn main() -> i32 {
  let b = Box2 { v: 500 };
  b.pick(1)
}`);
      assert.equal(
        compiled.ok,
        true,
        `compile failed: ${JSON.stringify(compiled.diagnostics, null, 2)}`,
      );
      assert.ok(compiled.wasm, "expected wasm output");
      const instance = await instantiateRho(compiled.wasm.slice());
      const mainFn = instance.exports.main as () => number;
      const live = instance.exports.__rho_live_objects as () => number;
      return { value: mainFn(), liveObjects: live() };
    })();
    assert.equal(value, 2);
    assert.equal(liveObjects, 0);
  });
});

describe("guard module resolution: the refusals keep their shape", () => {
  it("a truly-undefined name in a guard still refuses E0225", () => {
    const lib = `pub struct Box2 {
  v: i32,
}

impl Box2 {
  pub fn pick(self, plane: i32) -> i32 {
    match plane {
      0 => self.v,
      1 if noSuchFn(self.v) => 2,
      _ => 3,
    }
  }
}`;
    const main = `import "lib";

fn main() -> i32 {
  0
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(error.code, "E0225");
    assert.match(error.message, /undefined function 'noSuchFn'/);
  });

  it("a name defined only in ANOTHER module (not imported) still refuses", () => {
    // Nothing is re-exported across the flatten: module b's pub fn answers
    // `b.f()` in the root, never lib's bare `f(...)` — the guard included.
    const lib = `pub struct Box2 {
  v: i32,
}

impl Box2 {
  pub fn pick(self, plane: i32) -> i32 {
    match plane {
      0 => self.v,
      1 if farFn(self.v) => 2,
      _ => 3,
    }
  }
}`;
    const other = `pub fn farFn(v: i32) -> bool {
  v > 0
}`;
    const main = `import "lib";
import "other";

fn main() -> i32 {
  0
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib, "other.rho": other });
    assert.equal(error.code, "E0225");
    assert.match(error.message, /undefined function 'farFn'/);
  });

  it("the E0225's span points at the guard site in the declaring file", () => {
    const lib = `pub struct Box2 {
  v: i32,
}

impl Box2 {
  pub fn pick(self, plane: i32) -> i32 {
    match plane {
      0 => self.v,
      1 if noSuchFn(self.v) => 2,
      _ => 3,
    }
  }
}`;
    const main = `import "lib";

fn main() -> i32 {
  0
}`;
    const error = firstError(main, { "main.rho": main, "lib.rho": lib });
    assert.equal(error.file, "/p/src/lib.rho", "the refusal names the declaring module's file");
    const project = compileProject(main, { path: "/p/src/main.rho", resolve: files({ "main.rho": main, "lib.rho": lib }) });
    const at = project.composite.indexOf("noSuchFn", project.composite.indexOf("lib.rho"));
    assert.ok(at >= 0, "the guard's callee appears in the composite source");
    assert.equal(error.start, at, "the span starts at the guard's callee");
    assert.equal(error.end, at + "noSuchFn".length, "the span ends after the guard's callee");
  });
});
