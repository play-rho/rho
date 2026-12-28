/**
 * Unit tests for the std-unit mapping's prepare step (src/assets/std-units.ts),
 * imported straight from the TypeScript source the way site.test.mjs imports
 * the copy layers: Node strips the types. `fetch` is stubbed, so the fetch
 * recursion, the cache and the failure reporting run without a browser or a
 * built site.
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  closeStdUnits,
  declaredImports,
  ensureStdImports,
  fetchStdUnit,
  planStdImports,
  STD_UNITS,
  stdImportsOf,
  stdUnitFileName,
} from "../src/assets/std-units.ts";

/** The fake `assets/std/` directory the stubbed fetch serves from, keyed by
 * the path under the assets root — `json.rho` (a std unit) and
 * `graphics/image.rho` (a @rho-libs module) alike. */
const UNITS = new Map([
  // A unit whose own import names a bare sibling (the in-std spelling).
  ["json.rho", 'import "parse";\n\npub fn peek() -> i32 {\n  1\n}\n'],
  ["parse.rho", "pub fn read() -> i32 {\n  2\n}\n"],
  // A unit whose own import names a sibling through the first-class spelling.
  ["text.rho", 'import "std/bits";\n\npub fn shout() -> i32 {\n  3\n}\n'],
  ["bits.rho", "pub fn flip() -> i32 {\n  4\n}\n"],
  // A leaf unit, for the plain one-import case.
  ["hex.rho", "pub fn digitVal(c: i32) -> i32 {\n  c\n}\n"],
  // A @rho-libs module: its bare sibling joins its package's directory, its
  // other-package import spells the dependency key, its std import the
  // builtin one.
  [
    "graphics/image.rho",
    'import "geom";\nimport "binary/inflate";\nimport "std/json";\n\npub fn dot() -> i32 {\n  5\n}\n',
  ],
  ["graphics/geom.rho", "pub fn area() -> i32 {\n  6\n}\n"],
  ["binary/inflate.rho", "pub fn inflate() -> i32 {\n  7\n}\n"],
  // A module whose own import names the compiler's reserved `core/raw`
  // spelling bare (kernels/shared's shape) — the fetch must answer it
  // inside the tier walk, never name `<pkg>/core/raw.rho`.
  ["kernels/shared.rho", 'import "core/raw";\n\npub fn park() -> i32 {\n  8\n}\n'],
]);

let requested = [];
const realFetch = globalThis.fetch;

globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  const name = url.pathname.includes("/std/")
    ? url.pathname.slice(url.pathname.lastIndexOf("/std/") + "/std/".length)
    : url.pathname.split("/").at(-1);
  requested.push(name);
  if (!UNITS.has(name)) return { ok: false, status: 404, text: async () => "" };
  return { ok: true, status: 200, text: async () => UNITS.get(name) };
};

afterEach(() => {
  requested = [];
});

describe("stdImportsOf", () => {
  it("answers nothing for a source without std imports", () => {
    assert.deepEqual(stdImportsOf("fn main() -> i32 {\n  0\n}\n"), []);
    assert.deepEqual(stdImportsOf(""), []);
  });

  it("answers the std imports in order, under the one std spelling", () => {
    const source = [
      'import "std/json";',
      'import "std/hex";',
      'import "std/sort";',
      "",
      "fn main() -> i32 {\n  0\n}",
    ].join("\n");
    assert.deepEqual(stdImportsOf(source), ["std/json", "std/hex", "std/sort"]);
  });

  it("ignores an import named in a comment or a string literal", () => {
    const source = [
      '// import "std/json";',
      "/// and the doc form: import \"std/hex\";",
      'let tale = "once upon a std/parse";',
      "",
      "fn main() -> i32 {\n  0\n}",
    ].join("\n");
    assert.deepEqual(stdImportsOf(source), []);
  });

  it("ignores project-relative and bare sibling imports", () => {
    const source = [
      'import "vec";',
      'import "geometry";',
      'import "std/json";',
      "",
      "fn main() -> i32 {\n  0\n}",
    ].join("\n");
    assert.deepEqual(stdImportsOf(source), ["std/json"]);
  });
});

describe("ensureStdImports", () => {
  it("fetches the named unit and registers it under its canonical key", async () => {
    const files = new Map([["main.rho", "fn main() -> i32 {\n  0\n}\n"]]);
    const failures = await ensureStdImports('import "std/hex";\n\nfn main() -> i32 {\n  0\n}\n', files);
    assert.deepEqual(failures, []);
    assert.deepEqual([...files.keys()].sort(), ["main.rho", "std/hex.rho"]);
    assert.deepEqual(requested, ["hex.rho"]);
  });

  it("fetches a unit's own imports transitively, bare siblings included", async () => {
    const files = new Map([["main.rho", ""]]);
    const failures = await ensureStdImports('import "std/json";\nfn main() -> i32 {\n  0\n}\n', files);
    assert.deepEqual(failures, []);
    for (const unit of ["json.rho", "parse.rho"]) {
      assert.ok(files.has(`std/${unit}`), `std/${unit} must be registered`);
    }
    assert.deepEqual(requested, ["json.rho", "parse.rho"]);
  });

  it("follows a first-class std spelling inside a fetched unit", async () => {
    const files = new Map([["main.rho", ""]]);
    const failures = await ensureStdImports('import "std/text";\n', files);
    assert.deepEqual(failures, []);
    assert.ok(files.has("std/text.rho") && files.has("std/bits.rho"));
    assert.deepEqual(requested, ["text.rho", "bits.rho"]);
  });

  it("is cached: a second pass over the same map fetches nothing", async () => {
    const files = new Map([["main.rho", ""]]);
    await ensureStdImports('import "std/json";', files);
    const afterFirst = requested.length;
    const failures = await ensureStdImports('import "std/json";', files);
    assert.deepEqual(failures, []);
    assert.equal(requested.length, afterFirst, "the second pass must be a scan, not a fetch");
  });

  it("reports a bogus unit as a failure entry, and still fetches the rest", async () => {
    const files = new Map([["main.rho", ""]]);
    const source = 'import "std/no-such-unit";\nimport "std/hex";\n';
    const failures = await ensureStdImports(source, files);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].unit, "std/no-such-unit");
    assert.match(failures[0].message, /std\/no-such-unit.*404/);
    assert.equal(failures[0].kind, "loadFailed", "the failure carries its structure");
    assert.equal(failures[0].status, 404);
    assert.deepEqual(failures[0].close, [], "a name far from every unit suggests none");
    assert.ok(files.has("std/hex.rho"), "the healthy import still fetched");
    assert.ok(!files.has("std/no-such-unit.rho"), "the bogus unit registered nothing");
  });

  it("a misspelled unit's failure names the close std units", async () => {
    const files = new Map([["main.rho", ""]]);
    const failures = await ensureStdImports('import "std/jsn";\n', files);
    assert.equal(failures.length, 1);
    assert.deepEqual(failures[0].close, ["std/json"]);
    assert.match(failures[0].message, /close std units: std\/json/);
  });

  it("reports an import that is neither std nor a project path as a failure", async () => {
    const files = new Map([["main.rho", ""]]);
    const failures = await ensureStdImports('import "std/../../escape";\n', files);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].unit, "std/../../escape");
    assert.match(failures[0].message, /neither a std unit nor a project file/);
    assert.equal(failures[0].kind, "notStd", "the refusal carries its structure too");
    assert.equal(requested.length, 0, "the hostile path must not reach fetch");
  });

  it("leaves a comment-shaped import unfetched", async () => {
    const files = new Map([["main.rho", ' // import "std/json";']]);
    const failures = await ensureStdImports(files.get("main.rho"), files);
    assert.deepEqual(failures, []);
    assert.equal(requested.length, 0);
    assert.equal(files.size, 1);
  });

  it("ignores a project-relative import in the active source", async () => {
    const files = new Map([
      ["main.rho", 'import "vec";\nimport "std/hex";\n'],
      ["vec.rho", "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n"],
    ]);
    const failures = await ensureStdImports(files.get("main.rho"), files);
    assert.deepEqual(failures, []);
    assert.deepEqual(requested, ["hex.rho"], "only the std import fetches");
    assert.equal(files.get("vec.rho"), "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n");
  });

  it("keeps a project tab's precedence over a same-named unit", async () => {
    const files = new Map([
      ["main.rho", 'import "std/hex";'],
      // A visitor's own tab named like the unit: registration must not overwrite.
      ["std/hex.rho", "pub fn mine() -> i32 {\n  9\n}\n"],
    ]);
    const failures = await ensureStdImports(files.get("main.rho"), files);
    assert.deepEqual(failures, []);
    assert.equal(requested.length, 0, "the unit is already in the map, under any spelling");
    assert.equal(files.get("std/hex.rho"), "pub fn mine() -> i32 {\n  9\n}\n");
  });
});


/**
 * The embedded-sources planner's own fixtures: the unit sources a page's
 * generated module carries, keyed by stem — the shape loadStdSources hands
 * planStdImports.
 */
const EMBEDDED = {
  json: 'import "parse";\n\npub fn peek() -> i32 {\n  1\n}\n',
  parse: "pub fn read() -> i32 {\n  2\n}\n",
  bits: "pub fn flip() -> i32 {\n  4\n}\n",
  text: 'import "std/bits";\n\npub fn shout() -> i32 {\n  3\n}\n',
  hex: "pub fn digitVal(c: i32) -> i32 {\n  c\n}\n",
};

describe("fetchStdUnit: the @rho-libs tier", () => {
  it("fetches a library module under its package path and walks its package tier", async () => {
    const files = new Map([["main.rho", ""]]);
    await fetchStdUnit("graphics/image", files);
    assert.ok(files.has("graphics/image.rho"), "the module registers under its package path");
    assert.ok(files.has("graphics/geom.rho"), "a bare sibling joins the package's directory");
    assert.ok(files.has("binary/inflate.rho"), "another package's import spells its key");
    assert.ok(files.has("std/json.rho"), "a std import joins the std root");
    assert.deepEqual(requested, [
      "graphics/image.rho",
      "graphics/geom.rho",
      "binary/inflate.rho",
      "json.rho",
      "parse.rho",
    ]);
  });

  it("a bare core/raw reached through a package tier fetches nothing (the compiler carries it)", async () => {
    const files = new Map([["main.rho", ""]]);
    await fetchStdUnit("kernels/shared", files);
    assert.ok(files.has("kernels/shared.rho"), "the module registers under its package path");
    assert.deepEqual(
      requested,
      ["kernels/shared.rho"],
      "core/raw rides the compiler's own build — the walk names no `<pkg>/core/raw.rho`",
    );
  });

  it("a library misspelling reports a plain failure, no std suggestions", async () => {
    const files = new Map([["main.rho", ""]]);
    await assert.rejects(
      fetchStdUnit("graphics/images", files),
      (error) => error.kind === "loadFailed" && error.close.length === 0,
    );
  });

  it("an unknown package's spelling refuses as notStd", async () => {
    const files = new Map([["main.rho", ""]]);
    await assert.rejects(
      fetchStdUnit("no-such-pkg/widget", files),
      (error) => error.kind === "notStd",
    );
  });
});

describe("declaredImports", () => {
  it("answers every import path as written, in order", () => {
    assert.deepEqual(declaredImports('import "a";\nimport "std/b";\nimport "std/c";\n'), [
      "a",
      "std/b",
      "std/c",
    ]);
    assert.deepEqual(declaredImports("fn main() -> i32 {\n  0\n}\n"), []);
    assert.deepEqual(declaredImports('// import "std/json";\n'), []);
  });
});

describe("planStdImports", () => {
  it("reaches a unit and its own siblings transitively, any spelling", () => {
    const plan = planStdImports([{ file: "main.rho", unit: "std/json" }], EMBEDDED);
    assert.deepEqual(plan.failures, []);
    assert.deepEqual(plan.units, ["json", "parse"], "the unit, then the sibling its import names");
    const text = planStdImports([{ file: "main.rho", unit: "std/text" }], EMBEDDED);
    assert.deepEqual(text.failures, []);
    assert.deepEqual(text.units, ["text", "bits"], "a first-class sibling spelling closes too");
  });

  it("reports a misspelled unit as a failure naming the close spellings", () => {
    const plan = planStdImports([{ file: "main.rho", unit: "std/jsn" }], EMBEDDED);
    assert.equal(plan.failures.length, 1);
    assert.equal(plan.failures[0].file, "main.rho");
    assert.equal(plan.failures[0].failure.kind, "loadFailed");
    assert.equal(plan.failures[0].failure.status, undefined, "no fetch, no HTTP status");
    assert.deepEqual(plan.failures[0].failure.close, ["std/json"]);
    assert.match(plan.failures[0].failure.message, /does not exist/);
    assert.match(plan.failures[0].failure.message, /close std units: std\/json/);
    assert.deepEqual(plan.units, [], "a misspelled unit reaches nothing");
  });

  it("reports a hostile path as neither std nor a project file", () => {
    const plan = planStdImports([{ file: "main.rho", unit: "std/../../escape.rho" }], EMBEDDED);
    assert.equal(plan.failures.length, 1);
    assert.equal(plan.failures[0].failure.kind, "notStd");
    assert.match(plan.failures[0].failure.message, /neither a std unit nor a project file/);
  });

  it("keeps the healthy imports of a mixed request, like the fetch did", () => {
    const plan = planStdImports(
      [
        { file: "main.rho", unit: "std/no-such-unit" },
        { file: "main.rho", unit: "std/hex" },
      ],
      EMBEDDED,
    );
    assert.equal(plan.failures.length, 1);
    assert.equal(plan.failures[0].failure.unit, "std/no-such-unit");
    assert.deepEqual(plan.units, ["hex"], "the healthy import still reaches its unit");
  });

  it("plans nothing for no requests, and never mutates its inputs", () => {
    const plan = planStdImports([], EMBEDDED);
    assert.deepEqual(plan.failures, []);
    assert.deepEqual(plan.units, []);
    const sources = { hex: EMBEDDED.hex };
    planStdImports([{ file: "main.rho", unit: "std/hex" }], sources);
    assert.deepEqual(sources, { hex: EMBEDDED.hex }, "the sources record is read, never written");
  });
});

describe("closeStdUnits", () => {
  it("names the close spelling of a misspelled unit", () => {
    assert.deepEqual(closeStdUnits("std/jsn"), ["std/json"]);
    assert.deepEqual(closeStdUnits("std/jsn.rho"), ["std/json"]);
    assert.deepEqual(closeStdUnits("std/heks"), ["std/hex"]);
  });

  it("matches by prefix in either direction, best distance first", () => {
    // "js" sits at distance 1 from two units since fs joined std (the IO
    // landing): the tie answers in the list's own order, fs first.
    assert.deepEqual(closeStdUnits("std/js"), ["std/fs", "std/json"]);
    assert.ok(closeStdUnits("std/jsonx").includes("std/json"));
    // Two candidates at the same distance arrive in the list's own order.
    const close = closeStdUnits("std/txt");
    assert.ok(close.includes("std/text"));
  });

  it("answers nothing for a name far from every unit", () => {
    assert.deepEqual(closeStdUnits("std/no-such-unit"), []);
    assert.deepEqual(closeStdUnits("std/qqqqqqqq"), []);
  });

  it("accepts the bare stem, and the retired climb suggests nothing", () => {
    assert.deepEqual(closeStdUnits("jsn"), ["std/json"]);
    assert.deepEqual(closeStdUnits("../std/jsn.rho"), []);
  });
});

describe("STD_UNITS", () => {
  it("is the lawed list: non-empty, unique, no .rho suffixes", () => {
    assert.ok(STD_UNITS.length >= 29, "the library's units are all listed");
    assert.deepEqual([...new Set(STD_UNITS)], [...STD_UNITS], "no duplicates");
    for (const unit of STD_UNITS) {
      assert.match(unit, /^[\w-]+$/, `${unit} must be a bare stem`);
    }
  });

  it("drives the suggestions: every close match is a listed unit", async () => {
    for (const name of ["std/jsn", "std/heks", "std/srt", "std/textx"]) {
      for (const suggestion of closeStdUnits(name)) {
        assert.ok(STD_UNITS.includes(suggestion.slice(4)), `${suggestion} must be a listed unit`);
      }
    }
  });
});

describe("stdUnitFileName", () => {
  it("normalizes the std spellings and answers undefined for project files", () => {
    assert.equal(stdUnitFileName("std/json"), "json.rho");
    assert.equal(stdUnitFileName("std/json.rho"), "json.rho");
    assert.equal(stdUnitFileName("../std/json.rho"), undefined, "the retired climb names nothing");
    assert.equal(stdUnitFileName("vec.rho"), "vec.rho");
    assert.equal(stdUnitFileName("vec"), undefined);
    assert.equal(stdUnitFileName("std/../../escape.rho"), undefined);
  });
});

describe("STD_UNITS", () => {
  it("names exactly the units the build ships under assets/std/", () => {
    const shipped = join("dist", "assets", "std");
    if (!existsSync(shipped)) {
      // The unit tests run without a build too; the built-site leg of
      // site.test.mjs walks the same list against dist for real.
      return;
    }
    const files = new Set(readdirSync(shipped).filter((name) => name.endsWith(".rho")));
    const listed = new Set(STD_UNITS.map((unit) => `${unit}.rho`));
    assert.deepEqual(
      [...files].sort(),
      [...listed].sort(),
      "STD_UNITS and assets/std/*.rho must agree exactly",
    );
  });
});
