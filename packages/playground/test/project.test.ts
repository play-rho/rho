import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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
const MAIN = 'import "vec";\n\nfn main() -> i32 {\n  vec.triple(14)\n}\n';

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

  it("accepts a *.test.rho name with an identifier stem, and no other dotted shape", () => {
    // A test suite is never imported, and as a project's root its dotted
    // stem compiles — the `rho test` convention, valid as a tab name.
    assert.equal(invalidFileNameReason("main.test.rho"), undefined);
    assert.equal(invalidFileNameReason("odds.test.rho"), undefined);
    assert.ok(invalidFileNameReason("9bad.test.rho")?.includes("must be an identifier"));
    assert.ok(invalidFileNameReason(".test.rho")?.includes("must be an identifier"));
    // Any other dotted stem is still refused: only the test convention
    // bends the law.
    assert.ok(invalidFileNameReason("a.b.rho")?.includes("not a usable module name"));
  });

  it("compiles and runs a *.test.rho file as the project's root", async () => {
    // The shape the Tests tab drives: a std/test suite as `main`, its
    // sibling import resolving across the map. The exit value carries the
    // pass/fail law — the text "0" when every check passed, "1" with the
    // failure line printed when one did not (report() lists only the
    // failures, so a passing suite prints an empty report).
    const unit = readFileSync(
      fileURLToPath(new URL("../../../std/src/test.rho", import.meta.url)),
      "utf8",
    );
    const std = new Map([["std/test.rho", unit]]);
    const suiteOf = (want: number) =>
      `import "comb";\nimport "std/test";\n\nfn main() -> i32 {\n  let mut s = test.suite();\n  s.eqI32("triple", ${want}, comb.triple(2));\n  println(s.report());\n  s.exitCode()\n}\n`;
    const filesOf = (suite: string) =>
      new Map([
        ["comb.rho", VEC],
        ["main.test.rho", suite],
      ]);
    const passing = await runProjectProgram(api, {
      files: filesOf(suiteOf(6)),
      main: "main.test.rho",
      declaredPackages: std,
    });
    assert.equal(passing.ok, true, passing.diagnostics.map((d) => d.message).join("\n"));
    assert.equal(passing.value, "0");
    const failing = await runProjectProgram(api, {
      files: filesOf(suiteOf(7)),
      main: "main.test.rho",
      declaredPackages: std,
    });
    assert.equal(failing.ok, true);
    assert.equal(failing.value, "1");
    assert.match(failing.printed ?? "", /triple: want 7, got 6/);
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
    const main = 'import "ghost";\n\nfn main() -> i32 {\n  0\n}\n';
    const outcome = checkProjectProgram(api, project({ "main.rho": main, "vec.rho": VEC }));
    assert.equal(outcome.ok, false);
    assert.equal(outcome.main.length, 1);
    assert.equal(outcome.main[0]!.line, 1);
    assert.match(outcome.main[0]!.message, /cannot resolve import 'ghost'/);
    // The untouched tab is no part of the project and owns no view.
    assert.equal(outcome.modules.has("vec.rho"), false);
  });

  it("keeps a module's main out of the program and says so on the import line", () => {
    const main = 'import "vec";\n\nfn main() -> i32 {\n  vec.triple(1)\n}\n';
    const withMain = 'pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n\nfn main() -> i32 {\n  0\n}\n';
    const outcome = checkProjectProgram(api, project({ "main.rho": main, "vec.rho": withMain }));
    assert.equal(outcome.main.length, 1);
    assert.match(outcome.main[0]!.message, /main is only valid in the program's root file/);
  });

  it("checks a single-file project exactly like the single-file path", () => {
    const outcome = checkProjectProgram(api, project({ "main.rho": MAIN.replace('import "vec";\n\n', "").replaceAll("vec.", "") }));
    // The import is gone, but vec.triple became triple, which is undefined.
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
    // The composite text is the root first, then the import after a
    // newline — and the embedded modules ride every compile appended last
    // (core.builtins, then the core/raw intrinsic module its eager import
    // pulls behind it), so the import is a middle file, not the tail: the
    // composite ends with the intrinsic module's own source.
    assert.ok(outcome.composite.startsWith(MAIN));
    assert.ok(outcome.composite.includes(`\n${VEC}`));
    assert.ok(outcome.composite.includes(api.CORE_BUILTINS_MOD_RHO));
    assert.ok(outcome.composite.endsWith(api.CORE_RAW_MOD_RHO));
  });

  it("a compile error in the root file compiles nothing and reports locally", () => {
    const broken = 'import "vec";\n\nfn main() -> i32 {\n  vec.triple("fourteen")\n}\n';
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
    const mid = 'import "leaf";\n\npub fn twice(n: i32) -> i32 {\n  leaf.one() + n\n}\n';
    const leaf = "pub fn one() -> i32 {\n  1\n}\n";
    const main = 'import "mid";\n\nfn main() -> i32 {\n  mid.twice(41)\n}\n';
    const result = await runProjectProgram(
      api,
      project({ "main.rho": main, "mid.rho": mid, "leaf.rho": leaf }),
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.value, "42");
  });

  it("locates a trap in the root program against the composite source", async () => {
    const main = 'import "vec";\n\nfn main() -> i32 {\n  let zero = 0;\n  7 / zero\n}\n';
    const result = await runProjectProgram(api, project({ "main.rho": main, "vec.rho": VEC }));
    assert.equal(result.ok, false);
    // The root is the composite's first file, so its line numbers are its own.
    assert.match(result.runtimeError ?? "", /integer division fault \(divisor 0\) at 5:3/);
  });

  it("does not run when the project does not compile", async () => {
    const result = await runProjectProgram(
      api,
      project({ "main.rho": 'import "ghost";\n\nfn main() -> i32 {\n  0\n}\n' }),
    );
    assert.equal(result.ok, false);
    assert.equal(result.wasmBytes, undefined);
    assert.equal(result.runtimeError, undefined);
  });
});

/**
 * The std layer: the toolchain's units resolve UNDER the project's files, so
 * an `import "std/<name>";` compiles without the unit being an open tab. The
 * law mirrors the site's stdLayerOf (src/assets/playground.ts): every unit
 * sits under its one canonical key, the first-class `std/<stem>.rho` (a
 * unit's own sibling imports probe bare spellings, which the resolver joins
 * against the importing unit's directory onto the same key), and a project
 * file of the same name keeps precedence.
 */
function stdLayer(units: Record<string, string>): Map<string, string> {
  const layer = new Map<string, string>();
  for (const [stem, source] of Object.entries(units)) {
    const key = `std/${stem}.rho`;
    if (!layer.has(key)) layer.set(key, source);
  }
  return layer;
}

const UNIT = 'pub fn answer() -> i32 {\n  42\n}\n';
const STD_MAIN = 'import "std/unit";\n\nfn main() -> i32 {\n  unit.answer()\n}\n';

describe("the std layer", () => {
  it("resolves a first-class std import without the unit being a tab", () => {
    const outcome = checkProjectProgram(api, {
      files: new Map([["main.rho", STD_MAIN]]),
      main: "main.rho",
      declaredPackages: stdLayer({ unit: UNIT }),
    });
    assert.equal(outcome.ok, true, JSON.stringify(outcome.main));
    assert.deepEqual(outcome.main, []);
    // The unit loaded (its name rides the module infos) without joining the
    // project's file map. Three non-root modules ride the infos: the unit,
    // core.builtins, and the core/raw intrinsic module core.builtins'
    // eager import pulls behind it — the embedded pair every compile carries.
    assert.equal(outcome.infos.some((info) => info.path === "std/unit.rho"), true);
    assert.equal(
      [
        ...outcome.infos.filter(
          (info) =>
            info.path !== "main.rho" &&
            info.path !== api.CORE_BUILTINS_ENTRY &&
            info.path !== api.CORE_RAW_ENTRY,
        ),
      ].length,
      1,
    );
  });

  it("walks a unit's own sibling imports through the layer", async () => {
    const outer = 'import "inner";\n\npub fn answer() -> i32 {\n  inner.one() + 41\n}\n';
    const inner = 'pub fn one() -> i32 {\n  1\n}\n';
    const result = await runProjectProgram(api, {
      files: new Map([["main.rho", 'import "std/outer";\n\nfn main() -> i32 {\n  outer.answer()\n}\n']]),
      main: "main.rho",
      declaredPackages: stdLayer({ outer, inner }),
    });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.value, "42");
  });

  it("lets a project file keep precedence over a same-named unit", async () => {
    const mine = 'pub fn answer() -> i32 {\n  7\n}\n';
    // The tab `std/unit.rho` answers the import, not the layer's unit: the
    // program returns the tab's 7, not the unit's 42.
    const result = await runProjectProgram(api, {
      files: new Map([
        ["main.rho", STD_MAIN],
        ["std/unit.rho", mine],
      ]),
      main: "main.rho",
      declaredPackages: stdLayer({ unit: UNIT }),
    });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.value, "7");
  });

  it("surfaces a std unit's own error on the import line, the LSP shape", () => {
    const broken = 'pub fn answer() -> i32 {\n  let bad: i32 = "forty-two";\n  42\n}\n';
    const outcome = checkProjectProgram(api, {
      files: new Map([["main.rho", STD_MAIN]]),
      main: "main.rho",
      declaredPackages: stdLayer({ unit: broken }),
    });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.main.length, 1);
    assert.equal(outcome.main[0]!.line, 1, "the problem lands on the import that pulled the unit in");
    assert.match(outcome.main[0]!.message, /std\/unit\.rho/);
  });

  it("leaves an unknown std unit unresolved, for the page to hint at", () => {
    const outcome = checkProjectProgram(api, {
      files: new Map([["main.rho", 'import "std/jsn";\n\nfn main() -> i32 {\n  0\n}\n']]),
      main: "main.rho",
      declaredPackages: stdLayer({ unit: UNIT }),
    });
    assert.equal(outcome.ok, false);
    assert.match(outcome.main[0]!.message, /cannot resolve import/);
  });

  it("offers a @rho-libs module as a dependency: a project importing web/webgl compiles", async () => {
    // The placement's playground face: the embedded layer keys
    // the library modules by their import routes (`web/webgl.rho`), so a
    // program importing `web/webgl` resolves, checks and COMPILES without
    // the module becoming a tab — exactly like a std import does. The
    // source here is the package's own file, byte for byte what the site's
    // barrel embeds. The module declares the rho_webgl group, so a RUN
    // answers per the run path's own binding set (the browser playground
    // binds no webgl group) — this pin holds the compile, which is what
    // the libs pages' door needs from it.
    // The compiled test runs from dist/test/, so the repo root is three
    // levels up from this module's directory at runtime.
    const webglSource = readFileSync(
      fileURLToPath(new URL("../../../rho-libs/web/src/webgl.rho", import.meta.url)),
      "utf8",
    );
    const layer = new Map<string, string>([["web/webgl.rho", webglSource]]);
    const project: PlaygroundProject = {
      files: new Map([["main.rho", 'import "web/webgl";\n\nfn main() -> i32 {\n  0\n}\n']]),
      main: "main.rho",
      declaredPackages: layer,
    };
    const checked = checkProjectProgram(api, project);
    assert.equal(checked.ok, true, JSON.stringify(checked.main));
    assert.equal(
      checked.infos.some((info) => info.path === "web/webgl.rho"),
      true,
      "the module must load under its route path without becoming a tab",
    );
    const compiled = compileProjectProgram(api, project);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.main));
    assert.ok(compiled.outcome.ok && compiled.outcome.wasm !== undefined, "the project compiles to a module");
  });
});
