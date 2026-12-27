import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { PublishDiagnosticsParams } from "../src/handlers.js";
import { LspServer } from "../src/handlers.js";

/**
 * The manifest-change refresh: a rho.toml edit re-routes the import law
 * server-side, and the watched-files event the editor's manifest watcher
 * forwards is the trigger. Adding a dependency to a project's manifest makes
 * a previously-failing import resolve with NO document change beyond the
 * manifest — the diagnostics clear off the open buffer — and the resolved
 * graph answers the new route (go-to-definition lands in the dependency).
 * The refresh is scoped: another project's manifest edit never republishes
 * this project's open file, and a manifest created above a file that sat
 * outside any project makes that file a project member.
 *
 * The server's caches need no manual drop here: the per-document analysis
 * memo keys on the manifest state (the dependency scopes plus the build
 * target), so the re-resolve falls through it to the fresh path exactly
 * when the manifest changed what the analysis consumes.
 */

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  notify: (method: string, params?: unknown) => void;
  request: (method: string, params?: unknown) => any;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
  publishCount: (uri: string) => number;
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
    notify(method, params) {
      server.handleMessage({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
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
    publishCount(uri) {
      return notifications.filter(
        (n) =>
          n.method === "textDocument/publishDiagnostics" &&
          (n.params as PublishDiagnosticsParams).uri === uri,
      ).length;
    },
  };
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
  "",
].join("\n");

const MAIN_SOURCE = [
  'import "geom/vec";',
  "",
  "fn main() -> i32 {",
  "  let p = vec.Point { x: 20, y: 22 };",
  "  vec.sum(p)",
  "}",
  "",
].join("\n");

/** A project whose manifest declares no dependencies yet; the vendor tree
 * the dependency will name is already on disk. */
function manifestProject(): { dir: string; manifestPath: string; manifestUri: string; mainPath: string; mainUri: string; vecPath: string; close: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-manifest-"));
  const manifestPath = put(
    dir,
    "rho.toml",
    ['[package]', 'name = "app"', 'version = "0.1.0"', "", ""].join("\n"),
  );
  put(dir, "vendor/geom/rho.toml", VENDOR_MANIFEST);
  put(dir, "vendor/geom/vec.rho", VEC_SOURCE);
  put(dir, "src/main.rho", MAIN_SOURCE);
  return {
    dir,
    manifestPath,
    manifestUri: pathToFileURL(manifestPath).href,
    mainPath: join(dir, "src", "main.rho"),
    mainUri: pathToFileURL(join(dir, "src", "main.rho")).href,
    vecPath: join(dir, "vendor", "geom", "vec.rho"),
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const MANIFEST_WITH_DEP = [
  "[package]",
  'name = "app"',
  'version = "0.1.0"',
  "",
  "[dependencies]",
  'geom = "vendor/geom"',
  "",
].join("\n");

// The vendored package carries its own manifest: only a package whose root
// has one enters the rho source graph, so the route the dependency names
// resolves.
const VENDOR_MANIFEST = [
  "[package]",
  'name = "geom"',
  'version = "0.1.0"',
  "# The unit ships at the package root.",
  'source = "."',
  "",
].join("\n");

describe("LSP manifest-change refresh", () => {
  it("adding a dependency to rho.toml resolves the import with no document change", () => {
    const project = manifestProject();
    try {
      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: project.mainUri, languageId: "rho", version: 1, text: MAIN_SOURCE },
      });
      const before = h.lastDiagnostics(project.mainUri);
      assert.ok(before !== undefined, "the open published once");
      assert.ok(
        before.diagnostics.some((d) => d.message.includes("geom/vec")),
        `the undeclared import is a diagnostic: ${JSON.stringify(before.diagnostics)}`,
      );

      // The manifest edit, then the watcher event the editor's manifest
      // watcher forwards. The document itself never changes: no didChange,
      // no didOpen, no save — the manifest is the whole delta.
      writeFileSync(project.manifestPath, MANIFEST_WITH_DEP);
      h.notify("workspace/didChangeWatchedFiles", {
        changes: [{ uri: project.manifestUri, type: 2 }],
      });

      const after = h.lastDiagnostics(project.mainUri);
      assert.ok(after !== undefined);
      assert.deepEqual(
        after.diagnostics,
        [],
        `the declared import clears without a document change: ${JSON.stringify(after.diagnostics)}`,
      );
      assert.equal(h.publishCount(project.mainUri), 2, "the importer republished once");

      // The resolved graph answers the new route too: go-to-definition on
      // the import lands in the dependency the manifest named.
      const definition = h.request("textDocument/definition", {
        textDocument: { uri: project.mainUri },
        position: { line: 0, character: 10 },
      });
      assert.ok(definition !== null && typeof definition === "object");
      assert.equal(
        (definition as { uri: string }).uri,
        pathToFileURL(project.vecPath).href,
        "definition reaches the newly-declared dependency",
      );
    } finally {
      project.close();
    }
  });

  it("an unrelated project's manifest edit never republishes another project's open file", () => {
    const project = manifestProject();
    const other = manifestProject();
    try {
      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: project.mainUri, languageId: "rho", version: 1, text: MAIN_SOURCE },
      });
      h.notify("textDocument/didOpen", {
        textDocument: { uri: other.mainUri, languageId: "rho", version: 1, text: MAIN_SOURCE },
      });
      const otherBefore = h.publishCount(other.mainUri);
      const otherDiag = h.lastDiagnostics(other.mainUri);

      writeFileSync(project.manifestPath, MANIFEST_WITH_DEP);
      h.notify("workspace/didChangeWatchedFiles", {
        changes: [{ uri: project.manifestUri, type: 2 }],
      });

      assert.ok(h.publishCount(project.mainUri) > 1, "the manifest's own project republished");
      assert.equal(
        h.publishCount(other.mainUri),
        otherBefore,
        "the other project's file never republishes",
      );
      assert.deepEqual(
        h.lastDiagnostics(other.mainUri)?.diagnostics,
        otherDiag?.diagnostics,
        "the other project's diagnostics are untouched",
      );
    } finally {
      project.close();
      other.close();
    }
  });

  it("a manifest created above a file outside any project makes it a project file", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-manifest-create-"));
    try {
      put(dir, "vendor/geom/rho.toml", VENDOR_MANIFEST);
      put(dir, "vendor/geom/vec.rho", VEC_SOURCE);
      const mainPath = put(dir, "main.rho", MAIN_SOURCE);
      const mainUri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.notify("textDocument/didOpen", {
        textDocument: { uri: mainUri, languageId: "rho", version: 1, text: MAIN_SOURCE },
      });
      const before = h.lastDiagnostics(mainUri);
      assert.ok(before !== undefined);
      assert.ok(
        before.diagnostics.some((d) => d.message.includes("geom/vec")),
        "the manifest-less file's import refuses",
      );

      // The manifest lands (a create event), naming the dependency the
      // file's import needs. No document event rides along.
      const manifestPath = put(dir, "rho.toml", MANIFEST_WITH_DEP);
      h.notify("workspace/didChangeWatchedFiles", {
        changes: [{ uri: pathToFileURL(manifestPath).href, type: 1 }],
      });

      const after = h.lastDiagnostics(mainUri);
      assert.ok(after !== undefined);
      assert.deepEqual(
        after.diagnostics,
        [],
        `the created manifest routes the import: ${JSON.stringify(after.diagnostics)}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a manifest edit that removes the dependency republishes the unresolved import", () => {
    // The remove direction of the refresh: an open document whose import
    // resolved through the manifest must not keep serving yesterday's
    // scopes once the [dependencies] table is gone — the analysis memo
    // keys on the manifest state, so the same watched-files event that
    // clears an added route must re-break a removed one. The republished
    // diagnostic is the routed cure, the same text the build prints.
    const project = manifestProject();
    try {
      const h = createHarness();
      writeFileSync(project.manifestPath, MANIFEST_WITH_DEP);
      h.notify("textDocument/didOpen", {
        textDocument: { uri: project.mainUri, languageId: "rho", version: 1, text: MAIN_SOURCE },
      });
      assert.deepEqual(
        h.lastDiagnostics(project.mainUri)?.diagnostics,
        [],
        "the declared import starts clean",
      );

      // The dependency leaves the table; the document never changes.
      writeFileSync(project.manifestPath, ['[package]', 'name = "app"', 'version = "0.1.0"', "", ""].join("\n"));
      h.notify("workspace/didChangeWatchedFiles", {
        changes: [{ uri: project.manifestUri, type: 2 }],
      });

      const after = h.lastDiagnostics(project.mainUri);
      assert.ok(after !== undefined, "the removal republished");
      const unresolved = after.diagnostics.find((d) => d.message.startsWith("cannot resolve import 'geom/vec'"));
      assert.ok(unresolved !== undefined, `the import is unresolved again: ${JSON.stringify(after.diagnostics)}`);
      assert.match(
        unresolved.message,
        /'geom\/\.\.\.' routes only through \[dependencies\] — run 'rho add <package>' to declare 'geom' and install the npm package that ships it \(rho never guesses the package from node_modules\), or add the entry by hand: 'geom = \{ version = "\.\.\." \}' \(an npm package, then run 'npm install geom'\) or 'geom = "vendor\/geom"' \(a local path\)/,
        "the republished diagnostic carries the routed cure",
      );
      // The resolved graph answers the removal too: the route no longer
      // resolves anywhere.
      const definition = h.request("textDocument/definition", {
        textDocument: { uri: project.mainUri },
        position: { line: 0, character: 10 },
      });
      assert.equal(definition ?? null, null, "definition answers null for the removed route");
    } finally {
      project.close();
    }
  });
});
