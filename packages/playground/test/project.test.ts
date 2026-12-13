import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import {
  checkProjectProgram,
  compileProjectProgram,
  invalidFileNameReason,
  runProjectProgram,
  type PlaygroundProject,
} from "../src/project.js";

/**
 * The playground's multi-file project: imports resolved across the file map
 * the way the CLI resolves a project, diagnostics split into per-file views
 * (each file its own coordinates; the root sees an imported problem on the
 * import line that pulled it in), and the merged program compiled and run.
 */

const VEC = "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n";
const MAIN = 'import "vec.rho";\n\nfn main() -> i32 {\n  vec::triple(14)\n}\n';

function project(files: Record<string, string>, main = "main.rho"): PlaygroundProject {
  return { files: new Map(Object.entries(files)), main };
}

describe("invalidFileNameReason", () => {
  it("accepts a flat identifier-stem .rho name and refuses everything else", () => {
    assert.equal(invalidFileNameReason("vec.rho"), undefined);
    assert.equal(invalidFileNameReason("_private2.rho"), undefined);
    assert.ok(invalidFileNameReason("vec")?.includes(".rho"));
    assert.ok(invalidFileNameReason("a/b.rho")?.includes("not a usable module name"));
    assert.ok(invalidFileNameReason("9bad.rho")?.includes("not a usable module name"));
    // A keyword stem passes here on purpose: the compiler's project driver
    // refuses it with its own diagnostic when a file imports it.
    assert.equal(invalidFileNameReason("let.rho"), undefined);
  });
});

describe("checkProjectProgram", () => {
  it("checks a clean two-file project quietly, both files", () => {
    const outcome = checkProjectProgram(api, project({ "main.rho": MAIN, "vec.rho": VEC }));
    assert.equal(outcome.ok, true);
    assert.deepEqual(outcome.main, []);
    assert.deepEqual(outcome.modules.get("vec.rho") ?? null, []);
    assert.equal(outcome.infos[0]?.path, "main.rho");
    assert.equal(outcome.infos[1]?.path, "vec.rho");
  });

  it("locates a type error inside the imported file, in its own coordinates", () => {
    const broken = "pub fn triple(n: i32) -> i32 {\n  let bad: i32 = \"three\";\n  n * 3\n}\n";
    const outcome = checkProjectProgram(api, project({ "main.rho": MAIN, "vec.rho": broken }));
    assert.equal(outcome.ok, false);
    // The module view names the offending literal at its own 2:16.
    const view = outcome.modules.get("vec.rho") ?? [];
    assert.equal(view.length, 1);
    assert.match(view[0]!.message, /expected 'i32', found 'string'/);
    assert.equal(view[0]!.line, 2);
    // The root view carries the same problem on the import line, named.
    assert.equal(outcome.main.length, 1);
    assert.equal(outcome.main[0]!.line, 1);
    assert.equal(outcome.main[0]!.col, 1);
    assert.match(outcome.main[0]!.message, /^vec\.rho: /);
    assert.match(outcome.main[0]!.message, /expected 'i32', found 'string'/);
  });

  it("reports an unresolvable import on its line in the root file", () => {
    const main = 'import "ghost.rho";\n\nfn main() -> i32 {\n  0\n}\n';
    const outcome = checkProjectProgram(api, project({ "main.rho": main, "vec.rho": VEC }));
    assert.equal(outcome.ok, false);
    assert.equal(outcome.main.length, 1);
    assert.equal(outcome.main[0]!.line, 1);
    assert.match(outcome.main[0]!.message, /cannot resolve import 'ghost\.rho'/);
    // The untouched tab is no part of the project and owns no view.
    assert.equal(outcome.modules.has("vec.rho"), false);
  });

  it("keeps a module's main out of the program and says so on the import line", () => {
    const main = 'import "vec.rho";\n\nfn main() -> i32 {\n  vec::triple(1)\n}\n';
    const withMain = 'pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n\nfn main() -> i32 {\n  0\n}\n';
    const outcome = checkProjectProgram(api, project({ "main.rho": main, "vec.rho": withMain }));
    assert.equal(outcome.main.length, 1);
    assert.match(outcome.main[0]!.message, /main is only valid in the program's root file/);
  });

  it("checks a single-file project exactly like the single-file path", () => {
    const outcome = checkProjectProgram(api, project({ "main.rho": MAIN.replace('import "vec.rho";\n\n', "").replaceAll("vec::", "") }));
    // The import is gone, but vec::triple became triple, which is undefined.
    assert.equal(outcome.ok, false);
    assert.match(outcome.main[0]!.message, /undefined function 'triple'/);
  });
});

describe("compileProjectProgram", () => {
  it("compiles the whole project into one module with the root's diagnostics", () => {
    const outcome = compileProjectProgram(api, project({ "main.rho": MAIN, "vec.rho": VEC }));
    assert.equal(outcome.ok, true);
    assert.equal(outcome.outcome.ok, true);
    assert.ok((outcome.outcome.wasm?.length ?? 0) > 0);
    assert.deepEqual(outcome.outcome.diagnostics, []);
    // The composite text is the root first, then the import after a newline.
    assert.ok(outcome.composite.startsWith(MAIN));
    assert.ok(outcome.composite.endsWith(VEC));
  });

  it("a compile error in the root file compiles nothing and reports locally", () => {
    const broken = 'import "vec.rho";\n\nfn main() -> i32 {\n  vec::triple("fourteen")\n}\n';
    const outcome = compileProjectProgram(api, project({ "main.rho": broken, "vec.rho": VEC }));
    assert.equal(outcome.ok, false);
    assert.equal(outcome.outcome.ok, false);
    assert.equal(outcome.main.length, 1);
    assert.equal(outcome.main[0]!.line, 4);
    assert.match(outcome.main[0]!.message, /expected 'i32', found 'string'/);
  });
});

describe("runProjectProgram", () => {
  it("runs the merged program: the import crosses tabs and main returns", async () => {
    const result = await runProjectProgram(api, project({ "main.rho": MAIN, "vec.rho": VEC }));
    assert.equal(result.ok, true);
    assert.equal(result.value, "42");
    assert.equal(result.liveObjects, 0);
    assert.deepEqual(result.diagnostics, []);
  });

  it("runs a three-file chain where the root imports through an import", async () => {
    const mid = 'import "leaf.rho";\n\npub fn twice(n: i32) -> i32 {\n  leaf::one() + n\n}\n';
    const leaf = "pub fn one() -> i32 {\n  1\n}\n";
    const main = 'import "mid.rho";\n\nfn main() -> i32 {\n  mid::twice(41)\n}\n';
    const result = await runProjectProgram(
      api,
      project({ "main.rho": main, "mid.rho": mid, "leaf.rho": leaf }),
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.value, "42");
  });

  it("locates a trap in the root program against the composite source", async () => {
    const main = 'import "vec.rho";\n\nfn main() -> i32 {\n  let zero = 0;\n  7 / zero\n}\n';
    const result = await runProjectProgram(api, project({ "main.rho": main, "vec.rho": VEC }));
    assert.equal(result.ok, false);
    // The root is the composite's first file, so its line numbers are its own.
    assert.match(result.runtimeError ?? "", /integer division fault \(divisor 0\) at 5:3/);
  });

  it("does not run when the project does not compile", async () => {
    const result = await runProjectProgram(
      api,
      project({ "main.rho": 'import "ghost.rho";\n\nfn main() -> i32 {\n  0\n}\n' }),
    );
    assert.equal(result.ok, false);
    assert.equal(result.wasmBytes, undefined);
    assert.equal(result.runtimeError, undefined);
  });
});
