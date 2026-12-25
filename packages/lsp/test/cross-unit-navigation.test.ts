import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { checkProject } from "@play-rho/compiler";
import { declareStdDependency, STD_UNITS_ROOT } from "./std-fixture.js";
import {
  LspServer,
  type LspPosition,
  type LspRange,
  type LspTextEdit,
  type PrepareRenameResult,
  type WorkspaceEdit,
  type WorkspaceSymbolInfo,
} from "../src/handlers.js";

/**
 * Cross-unit navigation, the seams by user value: references and rename that
 * reach a declaring unit's OTHER importers — from a use site, not only from
 * the declaration (renaming `lib.helper` from main.rho must not leave
 * main.rho's sibling importer of lib.rho behind, and a std fn's references
 * must cross into the project's files) — the toolchain's std being read-only
 * to rename (vendored std renames like any project file), and workspace
 * symbols that find a std fn by name in a unit no open file imports yet.
 * Every claim compiles or runs through the real server over real files; the
 * rename proofs re-check the renamed project with the real compiler.
 */

interface Harness {
  server: LspServer;
  request: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
}

function createHarness(): Harness {
  let nextId = 1;
  const server = new LspServer({
    sendNotification: () => {},
  });
  return {
    server,
    request(method: string, params?: unknown): any {
      const resp = server.handleMessage({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        ...(params !== undefined ? { params } : {}),
      });
      assert.ok(resp !== undefined, `expected a response for ${method}`);
      if (resp.error !== undefined) {
        throw new Error(`${method} failed: ${resp.error.message}`);
      }
      return resp.result;
    },
    notify(method: string, params?: unknown): void {
      server.handleMessage({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      });
    },
    open(uri: string, text: string): void {
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text },
      });
    },
  };
}

/** The 0-based position of `needle`'s first occurrence, advanced `extra` chars. */
function positionOf(source: string, needle: string, extra = 0): LspPosition {
  const offset = source.indexOf(needle);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return {
    line: lines.length - 1,
    character: lines[lines.length - 1]!.length + extra,
  };
}

/** One TextEdit applied over its source, last first. */
function applyEdits(source: string, edits: LspTextEdit[]): string {
  const at = (p: LspPosition): number => {
    let offset = 0;
    for (let line = 0; line < p.line; line++) offset = source.indexOf("\n", offset) + 1;
    return offset + p.character;
  };
  const ordered = [...edits].sort((a, b) => at(b.range.start) - at(a.range.start));
  let result = source;
  for (const edit of ordered) {
    result = result.slice(0, at(edit.range.start)) + edit.newText + result.slice(at(edit.range.end));
  }
  return result;
}

/** The compiler's disk resolver: imports resolve relative to the importer. */
function diskResolver(): (path: string, importingFile: string) => string | null {
  return (path, importingFile) => {
    if (importingFile === "<root>") return null;
    try {
      return readFileSync(resolvePath(dirname(importingFile), path), "utf8");
    } catch {
      return null;
    }
  };
}

interface RefsProject {
  dir: string;
  libUri: string;
  mainUri: string;
  otherUri: string;
  lib: string;
  main: string;
  other: string;
}

/**
 * A unit with two importers: main.rho (open) imports lib.rho and other.rho
 * (disk only) imports it too. The reverse walk from main.rho must know
 * other.rho exists.
 */
function refsProject(): RefsProject {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-xunit-"));
  const lib = [
    "pub fn helper(x: i32) -> i32 {",
    "  x + 1",
    "}",
    "",
    "pub struct Cell {",
    "  value: i32,",
    "}",
    "",
  ].join("\n");
  const main = [
    'import "lib";',
    "",
    "fn main() -> i32 {",
    "  lib.helper(1) + lib.helper(3)",
    "}",
    "",
  ].join("\n");
  const other = [
    'import "lib";',
    "",
    "fn other() -> i32 {",
    "  lib.helper(2)",
    "}",
    "",
  ].join("\n");
  writeFileSync(join(dir, "lib.rho"), lib);
  writeFileSync(join(dir, "main.rho"), main);
  writeFileSync(join(dir, "other.rho"), other);
  return {
    dir,
    libUri: pathToFileURL(join(dir, "lib.rho")).href,
    mainUri: pathToFileURL(join(dir, "main.rho")).href,
    otherUri: pathToFileURL(join(dir, "other.rho")).href,
    lib,
    main,
    other,
  };
}

const show = (refs: Array<{ uri: string; range: LspRange }>): string =>
  JSON.stringify(refs.map((r) => `${r.uri}:${r.range.start.line + 1}:${r.range.start.character}`));

// ---------------------------------------------------------------------------
// References and rename reach the declaring unit's other importers
// ---------------------------------------------------------------------------

describe("references and rename across a unit's importers", () => {
  it("references from a use site reach a sibling importer of the same unit", () => {
    const p = refsProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      // The caret on the second `helper` use: the declaring unit is lib.rho,
      // and other.rho imports it too.
      const refs = h.request("textDocument/references", {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "lib.helper(3)", "lib.".length),
        context: { includeDeclaration: true },
      }) as Array<{ uri: string; range: LspRange }>;
      const uris = new Set(refs.map((r) => r.uri));
      assert.ok(uris.has(p.mainUri), `the open file's use: ${show(refs)}`);
      assert.ok(uris.has(p.libUri), "the declaration in the imported unit");
      assert.ok(uris.has(p.otherUri), `the sibling importer's use: ${show(refs)}`);
      assert.equal(refs.length, 4, "two uses in main, the declaration, one use in other.rho");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("references from a use site keep the declaration included by the context flag alone", () => {
    const p = refsProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const refs = h.request("textDocument/references", {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "lib.helper(3)", "lib.".length),
        context: { includeDeclaration: false },
      }) as Array<{ uri: string; range: LspRange }>;
      assert.equal(refs.length, 3, "two uses in main and one in other.rho, no declaration");
      assert.ok(refs.every((r) => r.uri !== p.libUri), "the declaration is left out");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("rename from a use site edits every importer, and the renamed project compiles", () => {
    const p = refsProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const edit = h.request("textDocument/rename", {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "lib.helper(3)", "lib.".length),
        newName: "transform",
      }) as WorkspaceEdit;
      const byUri = new Map(
        (edit.documentChanges ?? []).map((entry) => [entry.textDocument.uri, entry.edits]),
      );
      const mainEdits = byUri.get(p.mainUri);
      const libEdits = byUri.get(p.libUri);
      const otherEdits = byUri.get(p.otherUri);
      assert.ok(mainEdits !== undefined && mainEdits.length === 2, "both uses in main.rho");
      assert.ok(libEdits !== undefined, "the declaration renames");
      assert.ok(otherEdits !== undefined && otherEdits.length === 1, `the sibling importer renames: ${JSON.stringify([...byUri.keys()])}`);

      // The proof: write every edit back to disk and re-check the whole
      // project with the real compiler — the rename left nothing behind.
      writeFileSync(join(p.dir, "main.rho"), applyEdits(p.main, mainEdits));
      writeFileSync(join(p.dir, "lib.rho"), applyEdits(p.lib, libEdits));
      const renamedOther = applyEdits(p.other, otherEdits);
      writeFileSync(join(p.dir, "other.rho"), renamedOther);
      assert.match(renamedOther, /lib.transform\(2\)/, "the sibling's qualified use renames");
      for (const root of ["main.rho", "other.rho"]) {
        const checked = checkProject(readFileSync(join(p.dir, root), "utf8"), {
          path: join(p.dir, root),
          resolve: diskResolver(),
        });
        assert.ok(
          checked.diagnostics.every((d) => d.severity !== "error"),
          `${root} compiles after the rename: ${JSON.stringify(checked.diagnostics)}`,
        );
      }
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("renaming from the declaring file still reaches every importer and the open buffer", () => {
    const p = refsProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const hLib = createHarness();
      // lib.rho opened on its own: the reverse walk keys on the open
      // document itself, exactly the pre-existing shape.
      hLib.open(p.libUri, p.lib);
      const edit = hLib.request("textDocument/rename", {
        textDocument: { uri: p.libUri },
        position: positionOf(p.lib, "pub fn helper", "pub fn ".length),
        newName: "transform",
      }) as WorkspaceEdit;
      const byUri = new Map(
        (edit.documentChanges ?? []).map((entry) => [entry.textDocument.uri, entry.edits]),
      );
      assert.ok(byUri.has(p.libUri), "the declaring file");
      assert.ok(byUri.has(p.mainUri), "the open importer's qualified uses");
      assert.ok(byUri.has(p.otherUri), "the disk importer's qualified uses");
      assert.equal(byUri.get(p.mainUri)!.length, 2);
      assert.equal(byUri.get(p.otherUri)!.length, 1);
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Std units: references cross, rename refuses the toolchain's copy
// ---------------------------------------------------------------------------

describe("std units in references and rename", () => {
  function stdProject(): { dir: string; mainUri: string; main: string; otherUri: string } {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-xstd-"));
    declareStdDependency(dir);
    const main = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      '  let up = text.toUpper("hi");',
      "  0",
      "}",
      "",
    ].join("\n");
    const other = [
      'import "std/text";',
      "",
      "fn other() -> i32 {",
      '  text.toUpper("x");',
      "  0",
      "}",
      "",
    ].join("\n");
    writeFileSync(join(dir, "main.rho"), main);
    writeFileSync(join(dir, "other.rho"), other);
    return {
      dir,
      mainUri: pathToFileURL(join(dir, "main.rho")).href,
      main,
      otherUri: pathToFileURL(join(dir, "other.rho")).href,
    };
  }

  // The std unit's declaration file: the directory unit splits its surface
  // over files, and toUpper lives in the unit's case file.
  const stdTextUri = (): string => {
    return pathToFileURL(join(STD_UNITS_ROOT, "text", "case.rho")).href;
  };

  it("references to a std fn from the main file reach the declaration and the project's other importers", () => {
    const p = stdProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const refs = h.request("textDocument/references", {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "text.toUpper", "text.".length),
        context: { includeDeclaration: true },
      }) as Array<{ uri: string; range: LspRange }>;
      const uris = new Set(refs.map((r) => r.uri));
      assert.ok(uris.has(p.mainUri), `the open use: ${show(refs)}`);
      assert.ok(uris.has(stdTextUri()), "the declaration in the std unit");
      assert.ok(uris.has(p.otherUri), `the sibling importer's use: ${show(refs)}`);
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("references from a std unit's declaration reach the session's open importers", () => {
    const p = stdProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const textSrc = readFileSync(new URL(stdTextUri()).pathname, "utf8");
      const textUri = stdTextUri();
      h.open(textUri, textSrc);
      const refs = h.request("textDocument/references", {
        textDocument: { uri: textUri },
        position: positionOf(textSrc, "pub fn toUpper", "pub fn ".length),
        context: { includeDeclaration: true },
      }) as Array<{ uri: string; range: LspRange }>;
      const uris = new Set(refs.map((r) => r.uri));
      assert.ok(uris.has(textUri), `the declaration: ${show(refs)}`);
      assert.ok(uris.has(p.mainUri), `the open importer's use: ${show(refs)}`);
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("the toolchain's std is read-only to rename: declined on the box, refused with a reason", () => {
    const p = stdProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const caret = positionOf(p.main, "text.toUpper", "text.".length);
      const prep = h.request("textDocument/prepareRename", {
        textDocument: { uri: p.mainUri },
        position: caret,
      }) as PrepareRenameResult | null;
      assert.equal(prep, null, "no rename box for a std declaration");

      let refusal: unknown;
      try {
        refusal = h.request("textDocument/rename", {
          textDocument: { uri: p.mainUri },
          position: caret,
          newName: "shout",
        });
        assert.fail("the rename should have been refused");
      } catch (err) {
        refusal = (err as Error).message;
      }
      assert.match(String(refusal), /toolchain's std/, "the refusal names the law");

      // References still cross the boundary: read-only answers are untouched.
      const refs = h.request("textDocument/references", {
        textDocument: { uri: p.mainUri },
        position: caret,
        context: { includeDeclaration: true },
      }) as Array<{ uri: string; range: LspRange }>;
      assert.ok(refs.length >= 2, "uses and the declaration are still found");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a vendored std renames like any project file", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-xven-"));
    try {
      mkdirSync(join(dir, "vendor", "std"), { recursive: true });
      writeFileSync(join(dir, "rho.toml"), '[dependencies]\nstd = "vendor/std"\n');
      // The vendored route is a rho source package: its rho.toml opts it
      // into rho source consumption (the manifest-less shape refuses).
      writeFileSync(join(dir, "vendor", "std", "rho.toml"), '[package]\nname = "std"\nversion = "0.1.0"\nsource = "."\n');
      const text = ["pub fn toUpper(s: string) -> string {", "  s", "}", ""].join("\n");
      writeFileSync(join(dir, "vendor", "std", "text.rho"), text);
      const main = [
        'import "std/text";',
        "",
        "fn main() -> i32 {",
        '  let up = text.toUpper("hi");',
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(join(dir, "main.rho"), main);
      const mainUri = pathToFileURL(join(dir, "main.rho")).href;
      const h = createHarness();
      h.open(mainUri, main);
      const edit = h.request("textDocument/rename", {
        textDocument: { uri: mainUri },
        position: positionOf(main, "text.toUpper", "text.".length),
        newName: "shout",
      }) as WorkspaceEdit;
      const byUri = new Map(
        (edit.documentChanges ?? []).map((entry) => [entry.textDocument.uri, entry.edits]),
      );
      assert.ok(byUri.has(mainUri), "the open importer's use renames");
      const vendoredUri = pathToFileURL(join(dir, "vendor", "std", "text.rho")).href;
      assert.ok(byUri.has(vendoredUri), `the vendored declaration renames: ${JSON.stringify([...byUri.keys()])}`);

      // The proof: the renamed project still compiles under its manifest.
      const mainEdits = byUri.get(mainUri)!;
      const textEdits = byUri.get(vendoredUri)!;
      writeFileSync(join(dir, "main.rho"), applyEdits(main, mainEdits));
      writeFileSync(join(dir, "vendor", "std", "text.rho"), applyEdits(text, textEdits));
      const checked = checkProject(readFileSync(join(dir, "main.rho"), "utf8"), {
        path: join(dir, "main.rho"),
        resolve: diskResolver(),
        scopes: [
          {
            dir: dir.split("\\").join("/"),
            dependencies: [
              { name: "std", root: join(dir, "vendor", "std").split("\\").join("/") },
            ],
          },
        ],
      });
      assert.ok(
        checked.diagnostics.every((d) => d.severity !== "error"),
        `the vendored project compiles after the rename: ${JSON.stringify(checked.diagnostics)}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Workspace symbols over the dependency units
// ---------------------------------------------------------------------------

describe("workspace symbols over dependency units", () => {
  it("finds a std fn in a unit no open file imports", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-xsym-"));
    declareStdDependency(dir);
    try {
      // No file imports std/json: json's pub surface is still findable. The
      // free-fn half first: `obj` constructs a Json, a top-level pub fn in
      // the unit's mod.rho.
      const main = ["fn main() -> i32 {", "  0", "}", ""].join("\n");
      writeFileSync(join(dir, "main.rho"), main);
      const mainUri = pathToFileURL(join(dir, "main.rho")).href;
      const h = createHarness();
      h.open(mainUri, main);
      const symbols = h.request("workspace/symbol", { query: "obj" }) as WorkspaceSymbolInfo[];
      const obj = symbols.find((s) => s.name === "obj");
      assert.ok(obj !== undefined, JSON.stringify(symbols.map((s) => s.name)));
      assert.equal(obj.containerName, "json", "the unit stem is the container");
      assert.equal(obj.location.uri, pathToFileURL(join(STD_UNITS_ROOT, "json", "mod.rho")).href);
      // The range sits on the name in the unit's own file.
      const source = readFileSync(join(STD_UNITS_ROOT, "json", "mod.rho"), "utf8");
      const offset = source.indexOf("pub fn obj") + "pub fn ".length;
      const before = source.slice(0, offset).split("\n");
      assert.deepEqual(obj.location.range.start, {
        line: before.length - 1,
        character: before[before.length - 1]!.length,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finds a dependency unit's pub impl methods in a unit no open file imports", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-xsym4-"));
    declareStdDependency(dir);
    try {
      // The method half of the surface: json's getters and serializers live
      // in `impl Json` blocks across the unit's files, and a unit no file
      // imports still offers them — a method is what an imported Json
      // answers through the dot, so it is the unit's pub surface too. The
      // container stays the unit stem; the location is the method's own
      // file and position (json's access impl lives in access.rho).
      const main = ["fn main() -> i32 {", "  0", "}", ""].join("\n");
      writeFileSync(join(dir, "main.rho"), main);
      const mainUri = pathToFileURL(join(dir, "main.rho")).href;
      const h = createHarness();
      h.open(mainUri, main);
      const symbols = h.request("workspace/symbol", { query: "arrLen" }) as WorkspaceSymbolInfo[];
      const arrLen = symbols.find((s) => s.name === "arrLen" && s.containerName === "json");
      assert.ok(arrLen !== undefined, JSON.stringify(symbols.map((s) => `${s.name}:${s.containerName}`)));
      assert.equal(arrLen.kind, 6 /* Method */, "an impl method is a method, not a free fn");
      assert.equal(arrLen.location.uri, pathToFileURL(join(STD_UNITS_ROOT, "json", "access.rho")).href);
      const source = readFileSync(join(STD_UNITS_ROOT, "json", "access.rho"), "utf8");
      const offset = source.indexOf("pub fn arrLen") + "pub fn ".length;
      const before = source.slice(0, offset).split("\n");
      assert.deepEqual(arrLen.location.range.start, {
        line: before.length - 1,
        character: before[before.length - 1]!.length,
      });
      // Every impl method carries its own unit's stem: std/toml's access
      // impl has an arrLen of its own, and the two never blur.
      const tomlArrLen = symbols.find((s) => s.name === "arrLen" && s.containerName === "toml");
      assert.ok(tomlArrLen !== undefined, "another unit's same-named method surfaces under its own stem");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lists a loaded std unit's symbols once and keeps the project's match leading", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-xsym2-"));
    declareStdDependency(dir);
    try {
      const main = [
        'import "std/text";',
        "",
        "fn main() -> i32 {",
        '  let up = text.toUpper("hi");',
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(join(dir, "main.rho"), main);
      const mainUri = pathToFileURL(join(dir, "main.rho")).href;
      const h = createHarness();
      h.open(mainUri, main);
      const symbols = h.request("workspace/symbol", {
        query: "splitWhitespace",
      }) as WorkspaceSymbolInfo[];
      assert.equal(symbols.length, 1, `listed once: ${JSON.stringify(symbols)}`);
      assert.equal(symbols[0]!.containerName, "text");
      assert.equal(symbols[0]!.location.uri, pathToFileURL(join(STD_UNITS_ROOT, "text", "mod.rho")).href);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("offers only the pub surface of an unimported unit", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-xsym3-"));
    try {
      const main = ["fn main() -> i32 {", "  0", "}", ""].join("\n");
      writeFileSync(join(dir, "main.rho"), main);
      const mainUri = pathToFileURL(join(dir, "main.rho")).href;
      const h = createHarness();
      h.open(mainUri, main);
      // std/text's internal helpers are not pub: a unit no file imports
      // offers what an import could name, nothing else.
      const symbols = h.request("workspace/symbol", { query: "utf8ContLo" }) as WorkspaceSymbolInfo[];
      assert.deepEqual(symbols, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
