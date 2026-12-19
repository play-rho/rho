import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { checkProject } from "@play-rho/compiler";
import {
  LspServer,
  type LspPosition,
  type LspRange,
  type LspTextEdit,
  type PrepareRenameResult,
  type WorkspaceEdit,
} from "../src/handlers.js";

/**
 * Import aliases (`import "std/json" as j;`): go-to-definition from the
 * alias — on the import line's `as` name or on any `j.` qualified head —
 * opens the target file, rename of an alias is a FILE-LOCAL rename (the
 * `as` token and every head use in the one file, nothing else), and the
 * auto-import quick fix generates the plain form even when the project
 * already loads the unit elsewhere under an alias. Every claim runs through
 * the real server over real files; the rename proofs re-check the renamed
 * project with the real compiler.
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
    try {
      return readFileSync(resolvePath(dirname(importingFile), path), "utf8");
    } catch {
      return null;
    }
  };
}

interface AliasProject {
  dir: string;
  mainUri: string;
  unitUri: string;
  otherUri: string;
  main: string;
  unit: string;
  other: string;
}

/**
 * Two same-stem units (`a/tools.rho`, `b/tools.rho`) aliased to different
 * names, plus a third unit imported under an alias in another file — the
 * per-file namespace the editor must respect. `main.rho` (open) uses both
 * aliases through every qualified form.
 */
function aliasProject(): AliasProject {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-alias-"));
  const aTools = [
    "pub struct Point {",
    "  x: i32,",
    "}",
    "",
    "pub fn scale(p: Point, k: i32) -> Point {",
    "  Point { x: p.x * k }",
    "}",
    "",
  ].join("\n");
  const bTools = [
    "pub fn unit() -> i32 {",
    "  7",
    "}",
    "",
  ].join("\n");
  const main = [
    'import "a/tools.rho" as ta;',
    'import "b/tools.rho" as tb;',
    "",
    "fn main() -> i32 {",
    "  let p = ta::Point { x: 3 };",
    "  return ta::scale(p, 2).x + tb::unit();",
    "}",
    "",
  ].join("\n");
  const other = [
    'import "a/tools.rho" as helper;',
    "",
    "fn other() -> i32 {",
    "  helper::Point { x: 1 }.x",
    "}",
    "",
  ].join("\n");
  mkdirSync(join(dir, "a"), { recursive: true });
  mkdirSync(join(dir, "b"), { recursive: true });
  writeFileSync(join(dir, "a", "tools.rho"), aTools);
  writeFileSync(join(dir, "b", "tools.rho"), bTools);
  writeFileSync(join(dir, "main.rho"), main);
  writeFileSync(join(dir, "other.rho"), other);
  return {
    dir,
    mainUri: pathToFileURL(join(dir, "main.rho")).href,
    unitUri: pathToFileURL(join(dir, "a", "tools.rho")).href,
    otherUri: pathToFileURL(join(dir, "other.rho")).href,
    main,
    unit: aTools,
    other,
  };
}

// ---------------------------------------------------------------------------
// Go-to-definition on an alias
// ---------------------------------------------------------------------------

describe("go-to-definition on an import alias", () => {
  it("the `as` name in the import line opens the target file", () => {
    const p = aliasProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const loc = h.request("textDocument/definition", {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "as ta;", "as ".length),
      }) as { uri: string; range: LspRange };
      assert.equal(loc.uri, p.unitUri, "the alias lands in the unit it names");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a qualified head use opens the target file, the item its declaration", () => {
    const p = aliasProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const headLoc = h.request("textDocument/definition", {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "ta::scale(p, 2).x"),
      }) as { uri: string; range: LspRange };
      assert.equal(headLoc.uri, p.unitUri, "the aliased head opens the target file");
      const itemLoc = h.request("textDocument/definition", {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "ta::scale(p, 2).x", "ta::".length),
      }) as { uri: string; range: LspRange };
      assert.equal(itemLoc.uri, p.unitUri, "the item resolves into its unit");
      assert.ok(itemLoc.range.start.line > 0, "the item lands past the unit's struct");
      // The struct-literal and its type ride the same alias law.
      const litLoc = h.request("textDocument/definition", {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "ta::Point { x: 3 }"),
      }) as { uri: string; range: LspRange };
      assert.equal(litLoc.uri, p.unitUri);
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// File-local rename of an alias
// ---------------------------------------------------------------------------

describe("rename of an import alias", () => {
  it("renames the `as` token and every head use in the file, nothing else", () => {
    const p = aliasProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      // From a use site: the caret on `tb` of `tb::unit()`.
      const edit = h.request("textDocument/rename", {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "tb::unit()"),
        newName: "kit",
      }) as WorkspaceEdit;
      const changes = edit.documentChanges ?? [];
      assert.equal(changes.length, 1, `file-local: ${JSON.stringify(changes.map((c) => c.textDocument.uri))}`);
      assert.equal(changes[0]!.textDocument.uri, p.mainUri);
      // The import line's alias, the qualified head — the unit's own file is
      // untouched (its items never carried the alias).
      const renamed = applyEdits(p.main, changes[0]!.edits);
      assert.equal(renamed.split("kit").length - 1, 2, `two occurrences renamed: ${renamed}`);
      assert.ok(renamed.includes('import "b/tools.rho" as kit;'), renamed);
      assert.ok(renamed.includes("kit::unit()"), renamed);
      assert.ok(!renamed.includes("tb"), renamed);
      // The proof: the renamed project compiles with the real compiler.
      writeFileSync(join(p.dir, "main.rho"), renamed);
      const checked = checkProject(renamed, { path: join(p.dir, "main.rho"), resolve: diskResolver() });
      assert.equal(
        checked.ok,
        true,
        `renamed project must compile: ${JSON.stringify(checked.diagnostics, null, 2)}`,
      );
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("renames from the alias declaration too, and offers the box only there", () => {
    const p = aliasProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const prepared = h.request("textDocument/prepareRename", {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "as tb;", "as t".length),
      }) as PrepareRenameResult;
      assert.ok(prepared !== null, "an alias offers a rename box");
      const edit = h.request("textDocument/rename", {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "as tb;", "as t".length),
        newName: "units",
      }) as WorkspaceEdit;
      const changes = edit.documentChanges ?? [];
      assert.equal(changes.length, 1);
      assert.equal(changes[0]!.edits.length, 2, "the declaration and the one use");
      const renamed = applyEdits(p.main, changes[0]!.edits);
      assert.ok(renamed.includes('import "b/tools.rho" as units;'), renamed);
      assert.ok(renamed.includes("units::unit()"), renamed);
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("refuses a name another import of the file already binds", () => {
    const p = aliasProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      // The refusal rides the request-error channel (a client-recoverable
      // input problem), with the collision named.
      assert.throws(
        () =>
          h.request("textDocument/rename", {
            textDocument: { uri: p.mainUri },
            position: positionOf(p.main, "tb::unit()"),
            newName: "ta",
          }),
        (error: Error) => error.message.includes("already bound"),
        "the collision refusal names the binding",
      );
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Auto-import quick fixes stay in the plain form
// ---------------------------------------------------------------------------

describe("auto-import quick fixes under aliases", () => {
  it("the fix imports the plain form even when the unit is aliased elsewhere", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-alias-fix-"));
    try {
      // `helper.rho` is imported by other.rho under an alias, so the project
      // already carries the module — but main.rho does not bind it, and the
      // fix must offer the plain import spelling.
      const unit = "pub fn probe() -> i32 {\n  5\n}\n";
      const main = 'import "a/tools.rho" as ta;\n\nfn main() -> i32 {\n  helper::probe()\n}\n';
      const other = 'import "helper.rho" as helper;\n\nfn other() -> i32 {\n  helper::probe()\n}\n';
      mkdirSync(join(dir, "a"), { recursive: true });
      writeFileSync(join(dir, "a", "tools.rho"), "pub fn a() -> i32 { 1 }\n");
      writeFileSync(join(dir, "helper.rho"), unit);
      writeFileSync(join(dir, "main.rho"), main);
      writeFileSync(join(dir, "other.rho"), other);
      const mainUri = pathToFileURL(join(dir, "main.rho")).href;
      const h = createHarness();
      h.open(mainUri, main);
      // The harness drops the server's published diagnostics, so the fix is
      // requested through the codeAction call with the diagnostic the
      // checker produces for an unimported module-qualified use.
      const codeActions = h.request("textDocument/codeAction", {
        textDocument: { uri: mainUri },
        range: {
          start: positionOf(main, "helper::probe()"),
          end: positionOf(main, "helper::probe()", "helper".length),
        },
        context: {
          diagnostics: [
            {
              range: {
                start: positionOf(main, "helper::probe()"),
                end: positionOf(main, "helper::probe()", "helper".length),
              },
              severity: 1,
              message: "unknown enum 'helper'",
              source: "rho",
            },
          ],
        },
      }) as Array<{ title: string; kind: string; edit?: LspTextEdit }>;
      const fix = codeActions.find((action) => action.kind === "quickfix" && action.title.includes("helper.rho"));
      assert.ok(fix !== undefined, `expected an import fix, got: ${JSON.stringify(codeActions.map((a) => a.title))}`);
      assert.equal(
        fix!.title,
        'Import "helper.rho"',
        "the plain form — never an aliased spelling",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
