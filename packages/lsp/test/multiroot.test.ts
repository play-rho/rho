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
 * Multi-root workspaces: one language server serves documents from two
 * separate rho.toml projects at once, and every answer is scoped by the
 * DOCUMENT's own path — the manifest walk starts at the document's
 * directory and walks up, so two roots never bleed into each other.
 *
 * The law this file pins, per shape:
 * - Two roots owning same-named units (`src/main.rho` in both): open,
 *   edit, diagnostics, hover and go-to-definition resolve against the
 *   right root's unit — the per-file keys (the analysis memo, the scopes
 *   key, the parsed-module supply keyed by absolute path) never confuse
 *   one root's `main.rho` with the other's.
 * - A dependency route name defined in BOTH roots (`geom` in each, to
 *   different trees): neither ambiguity nor a global first-root-wins —
 *   each document's own manifest owns its routes, so the same import
 *   spelling resolves into the importing document's own dependency tree.
 * - A document from root B edited while root A's caches are hot: the
 *   shared parsed-module supply validates every entry against the text it
 *   serves (keyed by absolute path), so root B's edit re-analyzes root B
 *   and root A's next analysis still answers with root A's own files —
 *   no cross-root staleness in either direction.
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

/** The position of `needle`'s first occurrence (after `from`'s own first
 * occurrence when given — the item segment of a qualified name), as
 * line/character. */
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

interface Root {
  dir: string;
  close: () => void;
}

/** One workspace root: a rho.toml project with `[dependencies] geom = "vendor/geom"`. */
function makeRoot(label: string): Root {
  const dir = mkdtempSync(join(tmpdir(), `rho-lsp-multiroot-${label}-`));
  put(
    dir,
    "rho.toml",
    ['[package]', `name = "app-${label}"`, 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"'].join("\n"),
  );
  // The vendored package carries its own manifest: only a package whose
  // root has one enters the rho source graph, so the route import resolves.
  put(
    dir,
    "vendor/geom/rho.toml",
    ['[package]', 'name = "geom"', 'version = "0.1.0"', "# The unit ships at the package root.", 'source = "."', ""].join("\n"),
  );
  return { dir, close: () => rmSync(dir, { recursive: true, force: true }) };
}

interface OpenDoc {
  uri: string;
  text: string;
}

function open(h: Harness, file: string, text: string): OpenDoc {
  const uri = pathToFileURL(file).href;
  h.notify("textDocument/didOpen", {
    textDocument: { uri, languageId: "rho", version: 1, text },
  });
  return { uri, text };
}

describe("LSP multi-root workspaces", () => {
  it("two roots owning main.rho each: every answer resolves against the right root's unit", () => {
    const rootA = makeRoot("a");
    const rootB = makeRoot("b");
    try {
      // Same-named units, deliberately different surfaces: root A's
      // dependency sums a Point, root B's measures a Rect.
      put(rootA.dir, "vendor/geom/vec.rho", [
        "pub struct Point { x: i32, y: i32 }",
        "",
        "pub fn sum(p: Point) -> i32 {",
        "  return p.x + p.y;",
        "}",
        "",
      ].join("\n"));
      put(rootB.dir, "vendor/geom/vec.rho", [
        "pub struct Rect { w: i32, h: i32 }",
        "",
        "pub fn area(r: Rect) -> i32 {",
        "  return r.w * r.h;",
        "}",
        "",
      ].join("\n"));
      const mainA = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  let p = vec.Point { x: 20, y: 22 };",
        "  vec.sum(p)",
        "}",
      ].join("\n");
      const mainB = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  let r = vec.Rect { w: 3, h: 4 };",
        "  vec.area(r)",
        "}",
      ].join("\n");
      const fileA = put(rootA.dir, "src/main.rho", `${mainA}\n`);
      const fileB = put(rootB.dir, "src/main.rho", `${mainB}\n`);
      const h = createHarness();
      const docA = open(h, fileA, mainA);
      const docB = open(h, fileB, mainB);

      // Diagnostics: both roots analyze clean against their OWN dependency.
      const pubA = h.lastDiagnostics(docA.uri);
      assert.ok(pubA !== undefined, "root A published");
      assert.deepEqual(pubA.diagnostics, [], `root A is clean: ${JSON.stringify(pubA.diagnostics)}`);
      const pubB = h.lastDiagnostics(docB.uri);
      assert.ok(pubB !== undefined, "root B published");
      assert.deepEqual(pubB.diagnostics, [], `root B is clean: ${JSON.stringify(pubB.diagnostics)}`);

      // Hover names the RIGHT root's signature — A's sum, never B's area
      // (and the other way), with the same `vec.` spelling in both.
      const hoverA = h.request("textDocument/hover", {
        textDocument: { uri: docA.uri },
        position: positionOf(mainA, "sum", "vec.sum"),
      });
      const hoverAText = (hoverA.result as { contents: { value: string } } | null)?.contents.value ?? "";
      assert.match(hoverAText, /sum/);
      assert.doesNotMatch(hoverAText, /area/, "root A's hover never shows root B's surface");
      const hoverB = h.request("textDocument/hover", {
        textDocument: { uri: docB.uri },
        position: positionOf(mainB, "area", "vec.area"),
      });
      const hoverBText = (hoverB.result as { contents: { value: string } } | null)?.contents.value ?? "";
      assert.match(hoverBText, /area/);
      assert.doesNotMatch(hoverBText, /sum/, "root B's hover never shows root A's surface");

      // Go-to-definition from each root's import line lands in THAT root's
      // vendor tree.
      const defA = h.request("textDocument/definition", {
        textDocument: { uri: docA.uri },
        position: positionOf(mainA, 'import "geom/vec";'),
      }).result as { uri: string } | null;
      assert.ok(defA !== null);
      assert.equal(defA.uri, pathToFileURL(join(rootA.dir, "vendor", "geom", "vec.rho")).href);
      const defB = h.request("textDocument/definition", {
        textDocument: { uri: docB.uri },
        position: positionOf(mainB, 'import "geom/vec";'),
      }).result as { uri: string } | null;
      assert.ok(defB !== null);
      assert.equal(defB.uri, pathToFileURL(join(rootB.dir, "vendor", "geom", "vec.rho")).href);

      // An edit in root B publishes on root B's document only, and root A's
      // publish stands untouched.
      const brokenB = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  let r = vec.Rect { w: 3, h: 4 };",
        "  vec.area(r) + ghost",
        "}",
      ].join("\n");
      h.notify("textDocument/didChange", {
        textDocument: { uri: docB.uri, version: 2 },
        contentChanges: [{ text: brokenB }],
      });
      const brokenPub = h.lastDiagnostics(docB.uri);
      assert.ok(brokenPub !== undefined);
      assert.ok(
        brokenPub.diagnostics.some((d) => /undefined variable 'ghost'/.test(d.message)),
        `root B's edit diagnosed on root B: ${JSON.stringify(brokenPub.diagnostics)}`,
      );
      assert.equal(h.lastDiagnostics(docA.uri)!.diagnostics.length, 0, "root A stays clean through root B's edit");
    } finally {
      rootA.close();
      rootB.close();
    }
  });

  it("a dependency route name defined in BOTH roots: each document's own manifest owns the routes", () => {
    // The same route name `geom` in two roots, pointing at two different
    // trees. The law is neither a surfaced ambiguity nor a session-wide
    // first-root-wins: the scopes ride each analysis job and are built by
    // the walk from the document's own directory, so root A's `geom`
    // resolves for root A's documents and root B's `geom` for root B's —
    // the manifest table is the route law, per project.
    const rootA = makeRoot("a");
    const rootB = makeRoot("b");
    try {
      put(rootA.dir, "vendor/geom/vec.rho", "pub fn sum(x: i32, y: i32) -> i32 {\n  return x + y;\n}\n");
      put(rootB.dir, "vendor/geom/vec.rho", "pub fn dot(x: i32, y: i32) -> i32 {\n  return x * y;\n}\n");
      const mainA = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  vec.sum(20, 22)",
        "}",
      ].join("\n");
      const mainB = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  vec.dot(3, 4)",
        "}",
      ].join("\n");
      const fileA = put(rootA.dir, "src/main.rho", `${mainA}\n`);
      const fileB = put(rootB.dir, "src/main.rho", `${mainB}\n`);
      const h = createHarness();
      const docA = open(h, fileA, mainA);
      const docB = open(h, fileB, mainB);

      // Each document resolves its own tree: A's sum, B's dot — same route
      // spelling, two answers, no cross talk and no ambiguity refusal.
      const pubA = h.lastDiagnostics(docA.uri);
      assert.ok(pubA !== undefined);
      assert.deepEqual(pubA.diagnostics, [], `root A resolves its own geom: ${JSON.stringify(pubA.diagnostics)}`);
      const pubB = h.lastDiagnostics(docB.uri);
      assert.ok(pubB !== undefined);
      assert.deepEqual(pubB.diagnostics, [], `root B resolves its own geom: ${JSON.stringify(pubB.diagnostics)}`);

      const defA = h.request("textDocument/definition", {
        textDocument: { uri: docA.uri },
        position: positionOf(mainA, "sum", "vec.sum"),
      }).result as { uri: string } | null;
      assert.ok(defA !== null);
      assert.equal(defA.uri, pathToFileURL(join(rootA.dir, "vendor", "geom", "vec.rho")).href);
      const defB = h.request("textDocument/definition", {
        textDocument: { uri: docB.uri },
        position: positionOf(mainB, "dot", "vec.dot"),
      }).result as { uri: string } | null;
      assert.ok(defB !== null);
      assert.equal(defB.uri, pathToFileURL(join(rootB.dir, "vendor", "geom", "vec.rho")).href);
    } finally {
      rootA.close();
      rootB.close();
    }
  });

  it("a root B edit while root A's parse cache is hot: both roots re-analyze correctly", () => {
    // The staleness shape: root A's dependency unit sits parsed in the
    // session's shared supply when root B's document changes. The supply
    // is keyed by absolute path and its entries are validated against the
    // served text, so B's edit re-analyzes B against B's text and A's next
    // change re-analyzes A against A's — the same-named unit in the other
    // root never substitutes.
    const rootA = makeRoot("a");
    const rootB = makeRoot("b");
    try {
      const vecA = [
        "pub struct Point { x: i32, y: i32 }",
        "",
        "pub fn sum(p: Point) -> i32 {",
        "  return p.x + p.y;",
        "}",
        "",
      ].join("\n");
      const vecB = [
        "pub struct Rect { w: i32, h: i32 }",
        "",
        "pub fn area(r: Rect) -> i32 {",
        "  return r.w * r.h;",
        "}",
        "",
      ].join("\n");
      put(rootA.dir, "vendor/geom/vec.rho", vecA);
      put(rootB.dir, "vendor/geom/vec.rho", vecB);
      const mainA = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  let p = vec.Point { x: 20, y: 22 };",
        "  vec.sum(p)",
        "}",
      ].join("\n");
      const mainB = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  let r = vec.Rect { w: 3, h: 4 };",
        "  vec.area(r)",
        "}",
      ].join("\n");
      const fileA = put(rootA.dir, "src/main.rho", `${mainA}\n`);
      const fileB = put(rootB.dir, "src/main.rho", `${mainB}\n`);
      const h = createHarness();
      const docA = open(h, fileA, mainA);
      const docB = open(h, fileB, mainB);
      assert.deepEqual(h.lastDiagnostics(docA.uri)!.diagnostics, []);
      assert.deepEqual(h.lastDiagnostics(docB.uri)!.diagnostics, []);
      // Root A's units are parsed and memoized now. Edit root B: an error
      // that only B's own dependency surface can diagnose (a field B's
      // Rect has and A's Point does not).
      const editedB = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  let r = vec.Rect { w: 3, h: 4 };",
        "  vec.area(r);",
        "  r.ghost",
        "}",
      ].join("\n");
      h.notify("textDocument/didChange", {
        textDocument: { uri: docB.uri, version: 2 },
        contentChanges: [{ text: editedB }],
      });
      const editedPub = h.lastDiagnostics(docB.uri);
      assert.ok(editedPub !== undefined);
      assert.ok(
        editedPub.diagnostics.some((d) => /ghost/.test(d.message)),
        `root B's edit re-analyzed against root B's own unit: ${JSON.stringify(editedPub.diagnostics)}`,
      );
      // Now edit root A while everything from B is still around: A's
      // re-analysis is A's own — clean through A's dependency, and the
      // same-named main.rho from root B does not answer for it.
      const editedA = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  let p = vec.Point { x: 20, y: 22 };",
        "  println(p.x);",
        "  vec.sum(p)",
        "}",
      ].join("\n");
      h.notify("textDocument/didChange", {
        textDocument: { uri: docA.uri, version: 2 },
        contentChanges: [{ text: editedA }],
      });
      const pubA = h.lastDiagnostics(docA.uri);
      assert.ok(pubA !== undefined);
      assert.deepEqual(pubA.diagnostics, [], `root A re-analyzed clean against its own unit: ${JSON.stringify(pubA.diagnostics)}`);
      // And root A's hover still reads root A's dependency surface.
      const hoverA = h.request("textDocument/hover", {
        textDocument: { uri: docA.uri },
        position: positionOf(editedA, "sum", "vec.sum"),
      });
      const hoverAText = (hoverA.result as { contents: { value: string } } | null)?.contents.value ?? "";
      assert.match(hoverAText, /sum/, "root A's own surface answers after the cross-root churn");
      assert.doesNotMatch(hoverAText, /area/, "root B's same-named unit never substitutes");
    } finally {
      rootA.close();
      rootB.close();
    }
  });
});
