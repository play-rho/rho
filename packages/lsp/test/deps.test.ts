import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { PublishDiagnosticsParams } from "../src/handlers.js";
import { LspServer } from "../src/handlers.js";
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
 * references alike.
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
        'import "geom/vec.rho";',
        "",
        "fn main() -> i32 {",
        "  let p = vec::Point { x: 20, y: 22 };",
        "  vec::sum(p)",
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
        'import "geom/vec.rho";',
        "",
        "fn main() -> i32 {",
        "  let p = vec::Point { x: 20, y: 22 };",
        "  vec::sum(p)",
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
      const onImport = definitionAt(positionOf(main, 'import "geom/vec.rho";'));
      assert.ok(onImport !== null && typeof onImport === "object");
      assert.equal(
        (onImport as { uri: string }).uri,
        pathToFileURL(project.vecPath).href,
      );

      // On the module segment of `vec::Point`: the dependency file.
      const onModule = definitionAt(positionOf(main, "vec::Point"));
      assert.ok(onModule !== null && typeof onModule === "object");
      assert.equal((onModule as { uri: string }).uri, pathToFileURL(project.vecPath).href);

      // On the item segment: the declaration inside the dependency file.
      const onItem = definitionAt(positionOf(main, "::Point", "vec::Point"));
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
        'import "geom/vec.rho";',
        "",
        "fn main() -> i32 {",
        "  let p = vec::Point { x: 20, y: 22 };",
        "  vec::sum(p)",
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
        position: positionOf(main, "sum", "vec::sum"),
      });
      const hover = resp.result as { contents: { value: string } } | null;
      assert.ok(hover !== null);
      assert.match(hover.contents.value, /fn geom::vec::sum|fn vec::sum/);
      assert.match(hover.contents.value, /p: geom::vec::Point|p: vec::Point|p: Point/);
    } finally {
      project.close();
    }
  });

  it("surfaces a dependency file's error on the importing line, naming the file", () => {
    const project = depProject();
    try {
      put(project.dir, "vendor/geom/vec.rho", "fn broken() -> i32 { return ghost; }\n");
      const main = [
        'import "geom/vec.rho";',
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

  it("keeps serving a manifest beyond the reader's subset: imports fail loudly, no crash", () => {
    const project = depProject();
    try {
      // An inline table is beyond the reader's subset; the CLI reports it,
      // the server just loses resolution for that dependency.
      put(
        project.dir,
        "rho.toml",
        ['[package]', 'name = "app"', "", "[dependencies]", "geom = { path = \"vendor/geom\" }"].join("\n"),
      );
      const main = [
        'import "geom/vec.rho";',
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
        published.diagnostics.some((d) => /cannot resolve import 'geom\/vec\.rho'/.test(d.message)),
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
      put(
        project.dir,
        join("vendor", "geom", "rho.toml"),
        ['[package]', 'name = "geom"', 'version = "0.1.0"', "", "[dependencies]", 'b = "vendor/b"'].join("\n"),
      );
      const utilPath = join(project.dir, "vendor", "geom", "vendor", "b", "util.rho");
      put(project.dir, join("vendor", "geom", "vendor", "b", "util.rho"), "pub fn answer() -> i32 { return 99; }\n");
      put(
        project.dir,
        join("vendor", "geom", "x.rho"),
        ['import "b/util.rho";', "", "pub fn pick() -> i32 { return util::answer(); }", ""].join("\n"),
      );
      const main = ['import "geom/x.rho";', "", "fn main() -> i32 {", "  x::pick()", "}"].join("\n");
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
        position: positionOf(main, "::pick", "x::pick"),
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
        position: positionOf(xSource, "::answer", "util::answer"),
      });
      const innerLoc = inner.result as { uri: string } | null;
      assert.ok(innerLoc !== null, "the dep-of-dep function resolves from its importer");
      assert.equal(innerLoc.uri, pathToFileURL(utilPath).href);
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
        'import "geom/vec.rho";',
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
        published.diagnostics.some((d) => /cannot resolve import 'geom\/vec\.rho'/.test(d.message)),
        "the import is unresolved with its dependency missing",
      );
    } finally {
      project.close();
    }
  });
});
