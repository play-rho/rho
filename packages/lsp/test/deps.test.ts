import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CodeAction, LspTextEdit, PublishDiagnosticsParams } from "../src/handlers.js";
import { LspServer } from "../src/handlers.js";
import { declareStdDependency } from "./std-fixture.js";
import {
  encodeMessage,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcResponse,
} from "../src/transport.js";

/**
 * Path dependencies through the language server: a rho.toml `[dependencies]`
 * table joins the import search, so diagnostics, hover and go-to-definition
 * cross the dependency boundary exactly as the build resolves them — a
 * definition inside vendor/ resolves, on the import line and on qualified
 * references alike. The missing-import suggestion obeys the same boundary:
 * when the document's own directory offers no exporter, the dependency roots
 * of the document's project answer in manifest order, spelled the way the
 * build routes them ("geom/vec.rho").
 */

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  request: (method: string, params?: unknown) => JsonRpcResponse;
  notify: (method: string, params?: unknown) => void;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => {
      notifications.push({ method, params });
    },
    onExit: () => {},
  });
  return {
    server,
    notifications,
    request(method, params) {
      const msg: JsonRpcMessage =
        params !== undefined
          ? { jsonrpc: "2.0", id: nextId++, method, params }
          : { jsonrpc: "2.0", id: nextId++, method };
      const resp = server.handleMessage(msg);
      assert.ok(resp !== undefined, `expected a response for ${method}`);
      return resp;
    },
    notify(method, params) {
      const msg: JsonRpcNotification = { jsonrpc: "2.0", method, params };
      assert.equal(server.handleMessage(msg), undefined);
    },
    lastDiagnostics(uri) {
      for (let i = notifications.length - 1; i >= 0; i--) {
        const n = notifications[i]!;
        if (n.method === "textDocument/publishDiagnostics") {
          const p = n.params as PublishDiagnosticsParams;
          if (p.uri === uri) return p;
        }
      }
      return undefined;
    },
  };
}

/** The position of `needle`'s first occurrence, as line/character. */
function positionOf(source: string, needle: string, from?: string): { line: number; character: number } {
  const base = from !== undefined ? source.indexOf(from) : 0;
  const offset = source.indexOf(needle, base);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

function put(dir: string, relPath: string, text: string): string {
  const full = join(dir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

const VEC_SOURCE = [
  "pub struct Point { x: i32, y: i32 }",
  "",
  "pub fn sum(p: Point) -> i32 {",
  "  return p.x + p.y;",
  "}",
].join("\n");

interface DepProject {
  dir: string;
  main: string;
  mainUri: string;
  vecPath: string;
  close: () => void;
}

/**
 * A project with `[dependencies] geom = "vendor/geom"` on disk, main.rho not
 * yet written (the caller varies it).
 */
function depProject(): DepProject {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-deps-"));
  put(
    dir,
    "rho.toml",
    ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"'].join("\n"),
  );
  // The vendored route is a rho source package: its rho.toml opts it into
  // rho source consumption (the manifest-less shape refuses).
  put(dir, "vendor/geom/rho.toml", '[package]\nname = "geom"\nversion = "0.1.0"\nsource = "."\n');
  put(dir, "vendor/geom/vec.rho", `${VEC_SOURCE}\n`);
  return {
    dir,
    main: "",
    mainUri: "",
    vecPath: join(dir, "vendor", "geom", "vec.rho"),
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("LSP path dependencies", () => {
  it("resolves a dependency import with no false diagnostics", () => {
    const project = depProject();
    try {
      const main = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  let p = vec.Point { x: 20, y: 22 };",
        "  vec.sum(p)",
        "}",
      ].join("\n");
      put(project.dir, "src/main.rho", `${main}\n`);
      project.main = main;
      project.mainUri = pathToFileURL(join(project.dir, "src", "main.rho")).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: project.mainUri, languageId: "rho", version: 1, text: main },
      });
      const published = h.lastDiagnostics(project.mainUri);
      assert.ok(published !== undefined);
      assert.deepEqual(published.diagnostics, []);
    } finally {
      project.close();
    }
  });

  it("go-to-definition on the import line and on qualified names lands in vendor/", () => {
    const project = depProject();
    try {
      const main = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  let p = vec.Point { x: 20, y: 22 };",
        "  vec.sum(p)",
        "}",
      ].join("\n");
      put(project.dir, "src/main.rho", `${main}\n`);
      const mainUri = pathToFileURL(join(project.dir, "src", "main.rho")).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });

      const definitionAt = (position: { line: number; character: number }) =>
        h.request("textDocument/definition", {
          textDocument: { uri: mainUri },
          position,
        }).result;

      // On the import line: the dependency file itself.
      const onImport = definitionAt(positionOf(main, 'import "geom/vec";'));
      assert.ok(onImport !== null && typeof onImport === "object");
      assert.equal(
        (onImport as { uri: string }).uri,
        pathToFileURL(project.vecPath).href,
      );

      // On the module segment of `vec.Point`: the dependency file.
      const onModule = definitionAt(positionOf(main, "vec.Point"));
      assert.ok(onModule !== null && typeof onModule === "object");
      assert.equal((onModule as { uri: string }).uri, pathToFileURL(project.vecPath).href);

      // On the item segment: the declaration inside the dependency file.
      const onItem = definitionAt(positionOf(main, ".Point", "vec.Point"));
      assert.ok(onItem !== null && typeof onItem === "object");
      const loc = onItem as { uri: string; range: { start: { line: number } } };
      assert.equal(loc.uri, pathToFileURL(project.vecPath).href);
      const vecSource = readFileSync(project.vecPath, "utf8");
      const structLine = vecSource.split("\n").findIndex((l) => l.startsWith("pub struct Point"));
      assert.ok(structLine >= 0);
      assert.equal(loc.range.start.line, structLine);
    } finally {
      project.close();
    }
  });

  it("hover on a qualified dependency function shows its signature", () => {
    const project = depProject();
    try {
      const main = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  let p = vec.Point { x: 20, y: 22 };",
        "  vec.sum(p)",
        "}",
      ].join("\n");
      put(project.dir, "src/main.rho", `${main}\n`);
      const mainUri = pathToFileURL(join(project.dir, "src", "main.rho")).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const resp = h.request("textDocument/hover", {
        textDocument: { uri: mainUri },
        position: positionOf(main, "sum", "vec.sum"),
      });
      const hover = resp.result as { contents: { value: string } } | null;
      assert.ok(hover !== null);
      assert.match(hover.contents.value, /fn geom.vec.sum|fn vec.sum/);
      assert.match(hover.contents.value, /p: geom.vec.Point|p: vec.Point|p: Point/);
    } finally {
      project.close();
    }
  });

  it("surfaces a dependency file's error on the importing line, naming the file", () => {
    const project = depProject();
    try {
      put(project.dir, "vendor/geom/vec.rho", "fn broken() -> i32 { return ghost; }\n");
      const main = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
      ].join("\n");
      put(project.dir, "src/main.rho", `${main}\n`);
      const mainUri = pathToFileURL(join(project.dir, "src", "main.rho")).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const published = h.lastDiagnostics(mainUri);
      assert.ok(published !== undefined);
      assert.ok(published.diagnostics.length >= 1);
      const diag = published.diagnostics[0]!;
      assert.equal(diag.range.start.line, 0, "the import line carries the dependency's error");
      assert.match(diag.message, /vec\.rho/);
      assert.match(diag.message, /undefined variable 'ghost'/);
    } finally {
      project.close();
    }
  });

  it("keeps serving a manifest with a shape-broken dependency: imports fail loudly, no crash", () => {
    const project = depProject();
    try {
      // An inline table without the npm key breaks the dependency's shape
      // law; the CLI reports it, the server just loses resolution for that
      // dependency (the entry is dropped, the rest keeps resolving).
      put(
        project.dir,
        "rho.toml",
        ['[package]', 'name = "app"', "", "[dependencies]", "geom = { path = \"vendor/geom\" }"].join("\n"),
      );
      const main = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
      ].join("\n");
      put(project.dir, "src/main.rho", `${main}\n`);
      const mainUri = pathToFileURL(join(project.dir, "src", "main.rho")).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const published = h.lastDiagnostics(mainUri);
      assert.ok(published !== undefined);
      assert.ok(
        published.diagnostics.some((d) => /cannot resolve import 'geom\/vec'/.test(d.message)),
      );
    } finally {
      project.close();
    }
  });

  it("go-to-definition crosses a transitive dependency into the dep-of-dep file", () => {
    const project = depProject();
    try {
      // root -> geom -> b: the dependency's own manifest declares b, and the
      // dependency file's own import reaches b/util.rho against ITS table.
      // (The overwrite keeps depProject's `source = "."`: the units sit at
      // the package root. b is a rho source package too — its rho.toml opts
      // it into rho source consumption.)
      put(
        project.dir,
        join("vendor", "geom", "rho.toml"),
        ['[package]', 'name = "geom"', 'version = "0.1.0"', 'source = "."', "", "[dependencies]", 'b = "vendor/b"'].join("\n"),
      );
      const utilPath = join(project.dir, "vendor", "geom", "vendor", "b", "util.rho");
      put(project.dir, join("vendor", "geom", "vendor", "b", "rho.toml"), '[package]\nname = "b"\nversion = "0.1.0"\nsource = "."\n');
      put(project.dir, join("vendor", "geom", "vendor", "b", "util.rho"), "pub fn answer() -> i32 { return 99; }\n");
      put(
        project.dir,
        join("vendor", "geom", "x.rho"),
        ['import "b/util";', "", "pub fn pick() -> i32 { return util.answer(); }", ""].join("\n"),
      );
      const main = ['import "geom/x";', "", "fn main() -> i32 {", "  x.pick()", "}"].join("\n");
      put(project.dir, "src/main.rho", `${main}\n`);
      const mainUri = pathToFileURL(join(project.dir, "src", "main.rho")).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const published = h.lastDiagnostics(mainUri);
      assert.ok(published !== undefined, "a transitive project produces diagnostics");
      assert.deepEqual(published.diagnostics, [], "no false diagnostics across two hops");

      const resp = h.request("textDocument/definition", {
        textDocument: { uri: mainUri },
        position: positionOf(main, ".pick", "x.pick"),
      });
      const loc = resp.result as { uri: string } | null;
      assert.ok(loc !== null, "the transitive function resolves");
      assert.equal(loc.uri, pathToFileURL(join(project.dir, "vendor", "geom", "x.rho")).href);
      // And from inside the dependency (opened as its own document), its own
      // import lands in b/ against the dependency's own table.
      const xUri = pathToFileURL(join(project.dir, "vendor", "geom", "x.rho")).href;
      const xSource = readFileSync(join(project.dir, "vendor", "geom", "x.rho"), "utf8");
      h.notify("textDocument/didOpen", {
        textDocument: { uri: xUri, languageId: "rho", version: 1, text: xSource },
      });
      const inner = h.request("textDocument/definition", {
        textDocument: { uri: xUri },
        position: positionOf(xSource, ".answer", "util.answer"),
      });
      const innerLoc = inner.result as { uri: string } | null;
      assert.ok(innerLoc !== null, "the dep-of-dep function resolves from its importer");
      assert.equal(innerLoc.uri, pathToFileURL(utilPath).href);
    } finally {
      project.close();
    }
  });

  it("an npm dependency that was never installed drops out quietly, no crash, the import unresolved", () => {
    // The npm spelling with no node_modules on disk (a fresh clone before
    // `npm install`): the manifest reader drops the entry, the server keeps
    // analyzing, and the import is unresolved — never a thrown failure.
    const project = depProject();
    try {
      put(
        project.dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'geom = { npm = "^1.0.0" }'].join("\n"),
      );
      const main = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
      ].join("\n");
      put(project.dir, "src/main.rho", `${main}\n`);
      const mainUri = pathToFileURL(join(project.dir, "src", "main.rho")).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const published = h.lastDiagnostics(mainUri);
      assert.ok(published !== undefined);
      assert.ok(
        published.diagnostics.some((d) => /cannot resolve import 'geom\/vec'/.test(d.message)),
        "the import is unresolved with the package never installed",
      );
      // The server still answers the other features on the same document.
      const hover = h.request("textDocument/hover", {
        textDocument: { uri: mainUri },
        position: { line: 3, character: 2 },
      });
      assert.ok(hover !== undefined);
    } finally {
      project.close();
    }
  });

  it("a project file deleted after being cached keeps the server answering", () => {
    // The disk race: a dependency file the reader cached is deleted before
    // the next analysis re-reads it. The read failure drops the cache entry
    // (and the resolution) instead of throwing out of the analysis —
    // diagnostics still publish, now with the import unresolved.
    const project = depProject();
    try {
      const main = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
      ].join("\n");
      put(project.dir, "src/main.rho", `${main}\n`);
      const mainUri = pathToFileURL(join(project.dir, "src", "main.rho")).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const first = h.lastDiagnostics(mainUri);
      assert.ok(first !== undefined);
      assert.equal(first.diagnostics.length, 0, "the dependency resolves before the deletion");

      rmSync(project.vecPath);
      h.notify("textDocument/didChange", {
        textDocument: { uri: mainUri, version: 2 },
        contentChanges: [{ text: `${main}\n` }],
      });
      const second = h.lastDiagnostics(mainUri);
      assert.ok(second !== undefined, "diagnostics still publish after the deletion");
      assert.ok(
        second.diagnostics.some((d) => /cannot resolve import 'geom\/vec'/.test(d.message)),
        "the deleted dependency file now leaves the import unresolved",
      );
    } finally {
      project.close();
    }
  });

  it("a dependency directory that does not exist drops out quietly, no crash, the import unresolved", () => {
    const project = depProject();
    try {
      // The manifest names the dependency but the directory is absent: the
      // build reports it; the server must keep analyzing without it.
      put(
        project.dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/ghost"'].join("\n"),
      );
      const main = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
      ].join("\n");
      put(project.dir, "src/main.rho", `${main}\n`);
      const mainUri = pathToFileURL(join(project.dir, "src", "main.rho")).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const published = h.lastDiagnostics(mainUri);
      assert.ok(published !== undefined);
      assert.ok(
        published.diagnostics.some((d) => /cannot resolve import 'geom\/vec'/.test(d.message)),
        "the import is unresolved with its dependency missing",
      );
    } finally {
      project.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Missing-import suggestions through dependency roots
// ---------------------------------------------------------------------------

/**
 * A project with `[dependencies] mydep = "vendor/mydep"` on disk and the
 * dependency's rho.toml spelling its own source root as `mod` — the units
 * live under vendor/mydep/mod/, not the default src.
 */
function customRootDepProject(): { dir: string; unitPath: string; close: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-srcroot-"));
  put(
    dir,
    "rho.toml",
    ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'mydep = "vendor/mydep"'].join("\n"),
  );
  put(dir, "vendor/mydep/rho.toml", '[package]\nname = "mydep"\nversion = "0.1.0"\nsource = "mod"\n');
  const unitPath = put(dir, "vendor/mydep/mod/unit.rho", "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n");
  return { dir, unitPath, close: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("configured source roots in the analysis walk", () => {
  it("a dependency's configured source root routes its imports: diagnostics clean, definition lands under it", () => {
    const project = customRootDepProject();
    try {
      const main = [
        'import "mydep/unit";',
        "",
        "fn main() -> i32 {",
        "  println(unit.triple(3));",
        "  0",
        "}",
      ].join("\n");
      const mainPath = put(project.dir, "src/main.rho", `${main}\n`);
      const mainUri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const published = h.lastDiagnostics(mainUri);
      assert.ok(published !== undefined);
      assert.deepEqual(published.diagnostics, [], JSON.stringify(published.diagnostics));

      const resp = h.request("textDocument/definition", {
        textDocument: { uri: mainUri },
        position: positionOf(main, 'import "mydep/unit";'),
      });
      const target = resp.result as { uri: string } | null;
      assert.ok(target !== null && typeof target === "object");
      assert.equal(target.uri, pathToFileURL(project.unitPath).href);
    } finally {
      project.close();
    }
  });

  it("the root project's configured source root answers its own files' imports", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-rootsrc-"));
    try {
      put(dir, "rho.toml", '[package]\nname = "app"\nversion = "0.1.0"\nsource = "lib"\n');
      const utilPath = put(dir, "lib/util.rho", "pub fn twice(n: i32) -> i32 {\n  n * 2\n}\n");
      const main = [
        'import "util";',
        "",
        "fn main() -> i32 {",
        "  println(util.twice(21));",
        "  0",
        "}",
      ].join("\n");
      const mainPath = put(dir, "lib/main.rho", `${main}\n`);
      const mainUri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const published = h.lastDiagnostics(mainUri);
      assert.ok(published !== undefined);
      assert.deepEqual(published.diagnostics, [], JSON.stringify(published.diagnostics));

      const resp = h.request("textDocument/definition", {
        textDocument: { uri: mainUri },
        position: positionOf(main, 'import "util";'),
      });
      const target = resp.result as { uri: string } | null;
      assert.ok(target !== null && typeof target === "object");
      assert.equal(target.uri, pathToFileURL(utilPath).href);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a dependency whose units sit outside the src default resolves as the build refuses: the import stays unresolved", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-nosrc-"));
    try {
      put(
        dir,
        "rho.toml",
        ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'mydep = "vendor/mydep"'].join("\n"),
      );
      // The dependency declares rho.toml but its units sit at the package
      // root with no `source` spelled and no src/: the build routes under
      // vendor/mydep/src (absent) and refuses the import — the analysis
      // answers the same refusal, never the package root.
      put(dir, "vendor/mydep/rho.toml", '[package]\nname = "mydep"\nversion = "0.1.0"\n');
      const main = [
        'import "mydep/unit";',
        "",
        "fn main() -> i32 {",
        "  println(unit.triple(3));",
        "  0",
        "}",
      ].join("\n");
      const mainPath = put(dir, "src/main.rho", `${main}\n`);
      put(dir, "vendor/mydep/unit.rho", "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n");
      const mainUri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const published = h.lastDiagnostics(mainUri);
      assert.ok(published !== undefined);
      assert.ok(
        published.diagnostics.some((d) => /cannot resolve import 'mydep\/unit'/.test(d.message)),
        JSON.stringify(published.diagnostics),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("missing-import suggestions through dependency roots", () => {
  const DOT_SOURCE = [
    "pub struct Vec2 { x: i32, y: i32 }",
    "",
    "pub fn dot(ax: i32, ay: i32, bx: i32, by: i32) -> i32 {",
    "  return ax * bx + ay * by;",
    "}",
    "",
  ].join("\n");

  /** The dependency the missing name is written against, in the tests below. */
  const MAIN_USES_DOT = ["fn main() -> i32 {", "  dot(3, 4, 5, 6)", "}", ""].join("\n");

  /**
   * A project mirroring examples/projects/geometry's layout: rho.toml with
   * `[dependencies] geom = "vendor/geom"`, the dependency file under
   * vendor/geom, and the open document at src/main.rho. Tests vary main.rho's
   * text (and anything else) with `put`.
   */
  function depSuggestionProject(): { dir: string; close: () => void } {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-import-dep-"));
    put(
      dir,
      "rho.toml",
      ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"'].join("\n") +
        "\n",
    );
    // The vendored route is a rho source package: its rho.toml opts it into
    // rho source consumption (the manifest-less shape refuses).
    put(dir, "vendor/geom/rho.toml", '[package]\nname = "geom"\nversion = "0.1.0"\nsource = "."\n');
    put(dir, "vendor/geom/vec.rho", DOT_SOURCE);
    return { dir, close: () => rmSync(dir, { recursive: true, force: true }) };
  }

  /** The code actions the client would ask for over `needle`'s line. */
  function importActionsOver(h: Harness, uri: string, source: string, needle: string): CodeAction[] {
    const line = source.split("\n").findIndex((text) => text.includes(needle));
    assert.ok(line >= 0, `fixture must contain '${needle}'`);
    const published = h.lastDiagnostics(uri);
    assert.ok(published !== undefined, "the document was analyzed before the code action");
    const lineDiagnostics = published.diagnostics.filter((d) => d.range.start.line === line);
    assert.ok(
      lineDiagnostics.some((d) => d.message.includes(`'${needle}'`)),
      `the unknown-name diagnostic for '${needle}' fires on its line`,
    );
    return h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: { line, character: 0 }, end: { line, character: 200 } },
      context: { diagnostics: lineDiagnostics },
    }).result as CodeAction[];
  }

  /** Every edit of a fix applied over the source (spliced from the end). */
  function applyEdits(source: string, edits: LspTextEdit[]): string {
    const at = (p: { line: number; character: number }): number => {
      let offset = 0;
      for (let line = 0; line < p.line; line++) offset = source.indexOf("\n", offset) + 1;
      return offset + p.character;
    };
    let result = source;
    for (const edit of [...edits].sort((a, b) => at(b.range.start) - at(a.range.start))) {
      result = result.slice(0, at(edit.range.start)) + edit.newText + result.slice(at(edit.range.end));
    }
    return result;
  }

  /** Open `main.rho` with `text` and return the harness plus its URI. */
  function openMain(h: Harness, dir: string, text: string): string {
    const uri = pathToFileURL(join(dir, "src", "main.rho")).href;
    put(dir, "src/main.rho", `${text}\n`);
    h.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text },
    });
    return uri;
  }

  it("offers the dependency-routed import when only the dependency pub-exports the name", () => {
    const project = depSuggestionProject();
    try {
      const h = createHarness();
      const uri = openMain(h, project.dir, MAIN_USES_DOT);

      const actions = importActionsOver(h, uri, MAIN_USES_DOT, "dot");
      const fix = actions.find((action) => action.title === 'Import "geom/vec"');
      assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
      assert.equal(fix.kind, "quickfix");
      const edits = fix.edit!.changes[uri]!;
      // Two edits: the import line, and the use spelled the way rho's imports
      // resolve it (`vec.dot`) — the import alone leaves the name
      // unreachable, so the fix qualifies the call site too.
      assert.equal(edits.length, 2);
      const fixed = applyEdits(MAIN_USES_DOT, edits);
      assert.equal(
        fixed,
        'import "geom/vec";\nfn main() -> i32 {\n  vec.dot(3, 4, 5, 6)\n}\n',
        "the routed import is inserted at the top and the use is qualified",
      );

      // The repaired document analyzes clean through the same manifest
      // machinery the build resolves the dependency with.
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: fixed }],
      });
      const published = h.lastDiagnostics(uri);
      assert.ok(published !== undefined);
      assert.deepEqual(published.diagnostics, [], "the routed import resolves, no diagnostics remain");
    } finally {
      project.close();
    }
  });

  it("inserts the routed import after the existing imports, nested dependency files included", () => {
    const project = depSuggestionProject();
    try {
      put(project.dir, "vendor/geom/ops/norm.rho", "pub fn normalize(x: i32) -> i32 {\n  return x;\n}\n");
      const main = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  normalize(8)",
        "}",
        "",
      ].join("\n");
      const h = createHarness();
      const uri = openMain(h, project.dir, main);

      const actions = importActionsOver(h, uri, main, "normalize");
      const fix = actions.find((action) => action.title === 'Import "geom/ops/norm"');
      assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
      const spliced = applyEdits(main, fix.edit!.changes[uri]!);
      assert.match(
        spliced,
        /^import "geom\/vec\";\nimport "geom\/ops\/norm\";\n\nfn main/,
        "inserted after the last existing import, like the sibling form",
      );
    } finally {
      project.close();
    }
  });

  it("two dependency roots exporting the name refuse the suggestion", () => {
    const project = depSuggestionProject();
    try {
      put(project.dir, "vendor/math/rho.toml", '[package]\nname = "math"\nversion = "0.1.0"\nsource = "."\n');
      put(project.dir, "vendor/math/ops.rho", "pub fn dot(ax: i32, ay: i32, bx: i32, by: i32) -> i32 {\n  return 1;\n}\n");
      put(
        project.dir,
        "rho.toml",
        [
          "[package]",
          'name = "app"',
          'version = "0.1.0"',
          "",
          "[dependencies]",
          'geom = "vendor/geom"',
          'math = "vendor/math"',
        ].join("\n") + "\n",
      );
      const h = createHarness();
      const uri = openMain(h, project.dir, MAIN_USES_DOT);

      const actions = importActionsOver(h, uri, MAIN_USES_DOT, "dot");
      assert.deepEqual(
        actions.filter((action) => action.title.startsWith("Import")),
        [],
        "two roots export it: the offer would be a guess",
      );
    } finally {
      project.close();
    }
  });

  it("the builtin std dependency is not a suggestion root", () => {
    // audio/audio.rho pub-exports `normalize` and the builtin std rides in
    // every project automatically; if the suggestion walk consulted it, a
    // project dependency exporting the same name would always refuse as
    // ambiguous (the routed-import test above pins that offer). Here the
    // name exists ONLY in std: the walk skips the builtin, so the offer is
    // the empty set rather than a `import "audio/audio"` guess the
    // project's build never asked for. A project declaring its own `std`
    // replaces the builtin and participates in full.
    const project = depSuggestionProject();
    try {
      const h = createHarness();
      const source = ["fn main() {", "  normalize(8)", "}", ""].join("\n");
      const uri = openMain(h, project.dir, source);

      const actions = importActionsOver(h, uri, source, "normalize");
      assert.deepEqual(
        actions.filter((action) => action.title.startsWith("Import")),
        [],
        "only std exports it: the builtin is not a suggestion root",
      );
    } finally {
      project.close();
    }
  });

  it("a dependency file that does not pub-export the name offers nothing", () => {
    const project = depSuggestionProject();
    try {
      put(project.dir, "vendor/geom/vec.rho", "fn dot(ax: i32, ay: i32, bx: i32, by: i32) -> i32 {\n  return 0;\n}\n");
      const h = createHarness();
      const uri = openMain(h, project.dir, MAIN_USES_DOT);

      const actions = importActionsOver(h, uri, MAIN_USES_DOT, "dot");
      assert.deepEqual(
        actions.filter((action) => action.title.startsWith("Import")),
        [],
        "a private declaration is nobody's import",
      );
    } finally {
      project.close();
    }
  });

  it("without a rho.toml the suggestion stays directory-only", () => {
    const project = depSuggestionProject();
    try {
      rmSync(join(project.dir, "rho.toml"));
      const h = createHarness();
      const uri = openMain(h, project.dir, MAIN_USES_DOT);

      const actions = importActionsOver(h, uri, MAIN_USES_DOT, "dot");
      assert.deepEqual(
        actions.filter((action) => action.title.startsWith("Import")),
        [],
        "outside any project, the dependency file is unreachable and unsuggested",
      );
    } finally {
      project.close();
    }
  });

  it("the document's own directory answers before the dependency roots", () => {
    const project = depSuggestionProject();
    try {
      put(project.dir, "src/util.rho", "pub fn dot(ax: i32, ay: i32, bx: i32, by: i32) -> i32 {\n  return 7;\n}\n");
      const h = createHarness();
      const uri = openMain(h, project.dir, MAIN_USES_DOT);

      const actions = importActionsOver(h, uri, MAIN_USES_DOT, "dot");
      const fix = actions.find((action) => action.title === 'Import "util"');
      assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
      assert.deepEqual(
        actions.filter((action) => action.title === 'Import "geom/vec"'),
        [],
        "the sibling answer stands; the dependency is not offered beside it",
      );
    } finally {
      project.close();
    }
  });

  it("a routed import the document already carries is not offered again", () => {
    const project = depSuggestionProject();
    try {
      const main = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  dot(3, 4, 5, 6)",
        "}",
        "",
      ].join("\n");
      const h = createHarness();
      const uri = openMain(h, project.dir, main);

      const actions = importActionsOver(h, uri, main, "dot");
      assert.deepEqual(
        actions.filter((action) => action.title.startsWith("Import")),
        [],
        "an already-imported dependency file is never offered again",
      );
    } finally {
      project.close();
    }
  });
});

describe("the LSP's declared std dependency", () => {
  it("resolves a declared std import with no false diagnostics, like the build does", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-std-"));
    declareStdDependency(dir);
    try {
      const main = [
        'import "std/fmt";',
        "",
        "fn main() -> i32 {",
        '  println(fmt.str("hello", fmt.spec()));',
        "  0",
        "}",
      ].join("\n");
      const mainPath = put(dir, "src/main.rho", `${main}\n`);
      const mainUri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: main },
      });
      const published = h.lastDiagnostics(mainUri);
      assert.ok(published !== undefined);
      assert.deepEqual(published.diagnostics, [], JSON.stringify(published.diagnostics));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * The per-file diagnostic publish: a problem inside an imported file surfaces
 * on the import line of the open document (the pinned law above) AND, in the
 * imported file's own coordinates, under that file's own URI — an editor's
 * problem panel lists the broken file under itself. The publishes obey the
 * open-document ownership law: a file that is itself open is never written
 * by the root's project walk (its own analysis owns the panel entry), and
 * every URI the root published goes dark when the finding disappears — the
 * fix lands, the import is removed, or the document closes.
 */
describe("LSP per-file diagnostics for imported files", () => {
  interface BrokenProject {
    dir: string;
    mainUri: string;
    libUri: string;
    writeLib: (text: string) => void;
    close: () => void;
  }

  /** A project whose imported lib.rho carries one type error on line 1. */
  function brokenProject(): BrokenProject {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-perfile-"));
    const libPath = put(
      dir,
      "lib.rho",
      ['pub fn greet(name: string) -> string {', '  let x: i32 = name;', '  "hi"', "}", ""].join("\n"),
    );
    const main = [
      'import "lib";',
      "",
      "fn main() -> i32 {",
      '  let v = greet("x");',
      "  println(v);",
      "  0",
      "}",
    ].join("\n");
    const mainPath = put(dir, "main.rho", `${main}\n`);
    return {
      dir,
      mainUri: pathToFileURL(mainPath).href,
      libUri: pathToFileURL(libPath).href,
      writeLib: (text: string) => writeFileSync(libPath, text),
      close: () => rmSync(dir, { recursive: true, force: true }),
    };
  }

  it("publishes an imported file's error under the file's own URI, at its own position", () => {
    const project = brokenProject();
    try {
      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: {
          uri: project.mainUri,
          languageId: "rho",
          version: 1,
          text: readFileSync(project.mainUri.replace("file://", ""), "utf8"),
        },
      });
      const published = h.lastDiagnostics(project.libUri);
      assert.ok(published !== undefined, "the imported file's own diagnostics publish");
      assert.equal(published.diagnostics.length, 1);
      const diag = published.diagnostics[0]!;
      assert.equal(diag.range.start.line, 1, "the error sits at its own line in the file");
      assert.match(diag.message, /initializing 'x'/);
      assert.doesNotMatch(diag.message, /lib\.rho:/, "no import-line path prefix on the file's own entry");
      assert.ok(
        h.lastDiagnostics(project.mainUri)!.diagnostics.some((d) => /lib\.rho:/.test(d.message)),
        "the open document keeps its import-line marker",
      );
    } finally {
      project.close();
    }
  });

  it("clears the imported file's diagnostics when the fix lands on disk", () => {
    const project = brokenProject();
    try {
      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: project.mainUri, languageId: "rho", version: 1, text: readFileSync(project.mainUri.replace("file://", ""), "utf8") },
      });
      assert.ok(h.lastDiagnostics(project.libUri)!.diagnostics.length >= 1);
      project.writeLib("pub fn greet(name: string) -> string {\n  let x: i32 = 3;\n  \"hi\"\n}\n");
      h.notify("workspace/didChangeWatchedFiles", {
        changes: [{ uri: project.libUri, type: 2 }],
      });
      const published = h.lastDiagnostics(project.libUri);
      assert.ok(published !== undefined);
      assert.deepEqual(published.diagnostics, [], JSON.stringify(published.diagnostics));
    } finally {
      project.close();
    }
  });

  it("clears the imported file's diagnostics when the import is removed", () => {
    const project = brokenProject();
    try {
      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: project.mainUri, languageId: "rho", version: 1, text: readFileSync(project.mainUri.replace("file://", ""), "utf8") },
      });
      assert.ok(h.lastDiagnostics(project.libUri)!.diagnostics.length >= 1);
      h.notify("textDocument/didChange", {
        textDocument: { uri: project.mainUri, version: 2 },
        contentChanges: [
          { text: readFileSync(project.mainUri.replace("file://", ""), "utf8").replace('import "lib";\n', "") },
        ],
      });
      const published = h.lastDiagnostics(project.libUri);
      assert.ok(published !== undefined);
      assert.deepEqual(published.diagnostics, [], JSON.stringify(published.diagnostics));
    } finally {
      project.close();
    }
  });

  it("clears the imported file's diagnostics when the open document closes", () => {
    const project = brokenProject();
    try {
      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: project.mainUri, languageId: "rho", version: 1, text: readFileSync(project.mainUri.replace("file://", ""), "utf8") },
      });
      assert.ok(h.lastDiagnostics(project.libUri)!.diagnostics.length >= 1);
      h.notify("textDocument/didClose", { textDocument: { uri: project.mainUri } });
      const published = h.lastDiagnostics(project.libUri);
      assert.ok(published !== undefined);
      assert.deepEqual(published.diagnostics, [], JSON.stringify(published.diagnostics));
    } finally {
      project.close();
    }
  });

  it("never writes over an imported file that is itself open: its own analysis owns the panel", () => {
    const project = brokenProject();
    try {
      const h = createHarness();
      const libText = readFileSync(project.libUri.replace("file://", ""), "utf8");
      h.notify("textDocument/didOpen", {
        textDocument: { uri: project.libUri, languageId: "rho", version: 1, text: libText },
      });
      const libPublishesBefore = h.notifications.filter(
        (n) => n.method === "textDocument/publishDiagnostics" && (n.params as PublishDiagnosticsParams).uri === project.libUri,
      ).length;
      // Opening the importer must not republish the open file's diagnostics
      // from the disk-reading project walk.
      h.notify("textDocument/didOpen", {
        textDocument: { uri: project.mainUri, languageId: "rho", version: 1, text: readFileSync(project.mainUri.replace("file://", ""), "utf8") },
      });
      const libPublishesAfter = h.notifications.filter(
        (n) => n.method === "textDocument/publishDiagnostics" && (n.params as PublishDiagnosticsParams).uri === project.libUri,
      ).length;
      assert.equal(libPublishesAfter, libPublishesBefore, "the root's walk does not touch an open file's publish");
      // And closing the importer leaves the open file's own publish standing.
      h.notify("textDocument/didClose", { textDocument: { uri: project.mainUri } });
      const published = h.lastDiagnostics(project.libUri);
      assert.ok(published !== undefined && published.diagnostics.length >= 1, "the open file keeps its own diagnostics");
    } finally {
      project.close();
    }
  });
});
