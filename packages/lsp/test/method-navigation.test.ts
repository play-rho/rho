import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { checkProject } from "@play-rho/compiler";
import {
  LspServer,
  type LspPosition,
  type LspTextEdit,
  type WorkspaceEdit,
} from "../src/handlers.js";

/**
 * Method-name navigation — the seam between method-call sugar and the impl
 * block it dispatches to. The checker's own records decide identity: a call
 * site's `recv.name(...)` resolves through the recorded method call to the
 * mangled impl fn, a `dyn Trait` receiver to the trait's method declaration,
 * and the declaration itself carries the same identity back — so go to
 * definition, find references and rename agree from either side, across
 * files, and a same-named method on another type never joins. Every claim
 * runs through the real server over real files; the rename proof re-checks
 * the renamed project with the real compiler.
 */

interface Harness {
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

/** The position of `needle`'s first occurrence, advanced `extra` characters. */
function positionOf(source: string, needle: string, extra = 0): LspPosition {
  const offset = source.indexOf(needle);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return {
    line: lines.length - 1,
    character: lines[lines.length - 1]!.length + extra,
  };
}

/** A `uri@line:character` label for one location, readable in failures. */
function locationLabel(loc: { uri: string; range: { start: { line: number; character: number } } }): string {
  return `${loc.uri.split("/").pop()}@${loc.range.start.line}:${loc.range.start.character}`;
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

describe("method navigation in one file", () => {
  const SOURCE = [
    "struct Counter {",
    "  n: i32,",
    "}",
    "",
    "impl Counter {",
    "  /// Adds one, in place.",
    "  fn bump(mut self) {",
    "    self.n = self.n + 1;",
    "  }",
    "",
    "  fn peek(self) -> i32 {",
    "    return self.n;",
    "  }",
    "}",
    "",
    "struct Tally {",
    "  bump: i32,",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut c = Counter { n: 0 };",
    "  c.bump();",
    "  let t = Tally { bump: 3 };",
    "  return c.peek() + t.bump;",
    "}",
  ].join("\n");
  const h = createHarness();
  const uri = "file:///workspace/methods.rho";
  h.open(uri, SOURCE);

  it("go to definition from the call site lands on the impl method's declaration", () => {
    // The caret inside the callee's name (`c.b|ump()`), not on the receiver.
    const def = h.request("textDocument/definition", {
      textDocument: { uri },
      position: positionOf(SOURCE, "c.bump();", 2),
    }) as { uri: string; range: { start: { line: number } } } | null;
    assert.ok(def !== null, "the method name resolves");
    assert.equal(def.uri, uri);
    assert.equal(def.range.start.line, 6, "the `fn bump(` declaration line");
  });

  it("a plain field read of the same name resolves to the field, not the method", () => {
    // `t.bump` names Tally's field: the field branch answers before the
    // method branch ever runs, and the two never share an identity.
    const def = h.request("textDocument/definition", {
      textDocument: { uri },
      position: positionOf(SOURCE, "t.bump;", 2),
    }) as { uri: string; range: { start: { line: number } } } | null;
    assert.ok(def !== null, "the field read resolves");
    assert.equal(def.range.start.line, 16, "Tally's own field declaration, not Counter's method at line 6");
  });

  it("references from the call site and from the declaration agree exactly", () => {
    const fromCall = h.request("textDocument/references", {
      textDocument: { uri },
      position: positionOf(SOURCE, "c.bump();", 2),
      context: { includeDeclaration: true },
    }) as Array<{ uri: string; range: { start: { line: number; character: number } } }>;
    const fromDecl = h.request("textDocument/references", {
      textDocument: { uri },
      position: positionOf(SOURCE, "fn bump(", 3),
      context: { includeDeclaration: true },
    }) as Array<{ uri: string; range: { start: { line: number; character: number } } }>;
    const labels = (list: Array<{ uri: string; range: { start: { line: number; character: number } } }>) =>
      list.map(locationLabel).sort();
    assert.deepEqual(labels(fromCall), labels(fromDecl), "one identity, either anchor");
    // String-sorted like the labels themselves (`2` sorts before `6`).
    assert.deepEqual(labels(fromCall), [`${uri.split("/").pop()}@21:4`, `${uri.split("/").pop()}@6:5`]);
  });

  it("rename from the call site edits the declaration and every call site", () => {
    const rename = h.request("textDocument/rename", {
      textDocument: { uri },
      position: positionOf(SOURCE, "c.bump();", 2),
      newName: "inc",
    }) as WorkspaceEdit;
    const groups = rename.documentChanges as Array<{
      textDocument: { uri: string };
      edits: LspTextEdit[];
    }>;
    assert.equal(groups.length, 1, "one file's worth of edits");
    const edits = groups[0]!.edits;
    assert.equal(edits.length, 2, "the declaration and the one call site");
    const renamed = applyEdits(SOURCE, edits);
    // The renamed project must compile: the field `bump` on Tally stays, the
    // method is `inc` at both its declaration and its call.
    assert.ok(renamed.includes("fn inc(mut self)"), "the declaration renamed");
    assert.ok(renamed.includes("c.inc();"), "the call site renamed");
    assert.ok(renamed.includes("t.bump;"), "the unrelated field untouched");
    const checked = checkProject(renamed, {
      path: "/workspace/methods.rho",
      resolve: () => null,
    });
    assert.ok(
      !checked.diagnostics.some((d) => d.severity === "error"),
      `the renamed program compiles: ${checked.diagnostics.map((d) => d.message).join(" | ")}`,
    );
  });

  it("prepareRename offers the method name from a call site", () => {
    const prepare = h.request("textDocument/prepareRename", {
      textDocument: { uri },
      position: positionOf(SOURCE, "c.bump();", 2),
    }) as { range: unknown; placeholder: string };
    assert.equal(prepare.placeholder, "bump");
  });
});

describe("method navigation across files", () => {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-methodx-"));
  const LIB = [
    "/// A point on the integer grid.",
    "struct Point {",
    "  x: i32,",
    "  y: i32,",
    "}",
    "",
    "impl Point {",
    "  /// The Euclidean length.",
    "  pub fn len(self) -> f64 {",
    "    return ((self.x * self.x + self.y * self.y) as f64).sqrt();",
    "  }",
    "}",
    "",
  ].join("\n");
  const MAIN = [
    'import "lib.rho";',
    "",
    "fn main() -> i32 {",
    "  let p = lib::Point { x: 3, y: 4 };",
    "  let l = p.len();",
    "  return l as i32;",
    "}",
    "",
  ].join("\n");
  writeFileSync(join(dir, "rho.toml"), `[dependencies]\n`);
  writeFileSync(join(dir, "lib.rho"), LIB);
  writeFileSync(join(dir, "main.rho"), MAIN);
  const libUri = pathToFileURL(join(dir, "lib.rho")).href;
  const mainUri = pathToFileURL(join(dir, "main.rho")).href;

  const h = createHarness();
  h.open(mainUri, MAIN);
  h.open(libUri, LIB);

  it("go to definition from the importing call site opens the declaring file", () => {
    const def = h.request("textDocument/definition", {
      textDocument: { uri: mainUri },
      position: positionOf(MAIN, "p.len();", 2),
    }) as { uri: string; range: { start: { line: number; character: number } } } | null;
    assert.ok(def !== null, "the cross-file method name resolves");
    assert.equal(def.uri, libUri, "the declaring file");
    assert.equal(def.range.start.line, 8, "the `pub fn len(` line in lib.rho");
    assert.equal(def.range.start.character, 9, "the method name's own column (`  pub fn |len(`)");
  });

  it("references from the importing call site reach the declaration and the site", () => {
    const refs = h.request("textDocument/references", {
      textDocument: { uri: mainUri },
      position: positionOf(MAIN, "p.len();", 2),
      context: { includeDeclaration: true },
    }) as Array<{ uri: string; range: { start: { line: number } } }>;
    const uris = refs.map((r) => r.uri).sort();
    assert.deepEqual(uris, [libUri, mainUri].sort(), "both files answer");
    assert.ok(refs.every((r) => r.range.start.line >= 0));
  });

  it("references from the declaration reach the importers' call sites", () => {
    const refs = h.request("textDocument/references", {
      textDocument: { uri: libUri },
      position: positionOf(LIB, "pub fn len(", 7),
      context: { includeDeclaration: true },
    }) as Array<{ uri: string; range: { start: { line: number } } }>;
    const uris = refs.map((r) => r.uri).sort();
    assert.deepEqual(uris, [libUri, mainUri].sort(), "the declaration and the importer's site");
  });

  it("rename from the importing call site edits both files and the project compiles", () => {
    const rename = h.request("textDocument/rename", {
      textDocument: { uri: mainUri },
      position: positionOf(MAIN, "p.len();", 2),
      newName: "measure",
    }) as WorkspaceEdit;
    const groups = rename.documentChanges as Array<{
      textDocument: { uri: string; version?: number };
      edits: LspTextEdit[];
    }>;
    assert.equal(groups.length, 2, "one edit group per file");
    const byUri = new Map(groups.map((g) => [g.textDocument.uri, g]));
    const mainGroup = byUri.get(mainUri);
    const libGroup = byUri.get(libUri);
    assert.ok(mainGroup !== undefined && libGroup !== undefined, "both files' groups present");
    assert.equal(mainGroup.textDocument.version, 1, "the open document carries its version");
    assert.equal(libGroup.textDocument.version, undefined, "a disk file's group is versionless");

    const renamedMain = applyEdits(MAIN, mainGroup.edits);
    const renamedLib = applyEdits(LIB, libGroup.edits);
    assert.ok(renamedLib.includes("pub fn measure(self)"), "the declaration renamed");
    assert.ok(renamedMain.includes("p.measure();"), "the call site renamed");
    writeFileSync(join(dir, "main.rho"), renamedMain);
    writeFileSync(join(dir, "lib.rho"), renamedLib);
    const checked = checkProject(renamedMain, {
      path: join(dir, "main.rho"),
      resolve: diskResolver(),
    });
    assert.ok(
      !checked.diagnostics.some((d) => d.severity === "error"),
      `the renamed project compiles: ${checked.diagnostics.map((d) => d.message).join(" | ")}`,
    );
  });

  it("a same-named method on another type never joins the rename", () => {
    // A second open document whose own type carries a `len` method: its
    // sites must stay out of lib::Point's method identity.
    const otherLib = [
      "struct Rope {",
      "  n: i32,",
      "}",
      "",
      "impl Rope {",
      "  pub fn len(self) -> i32 {",
      "    return self.n;",
      "  }",
      "}",
      "",
    ].join("\n");
    const otherMain = [
      'import "other.rho";',
      "",
      "fn main() -> i32 {",
      "  let r = other::Rope { n: 1 };",
      "  let n = r.len();",
      "  0",
      "}",
      "",
    ].join("\n");
    const otherLibUri = pathToFileURL(join(dir, "other.rho")).href;
    const otherMainUri = pathToFileURL(join(dir, "other-main.rho")).href;
    writeFileSync(join(dir, "other.rho"), otherLib);
    h.open(otherLibUri, otherLib);
    h.open(otherMainUri, otherMain);

    const refs = h.request("textDocument/references", {
      textDocument: { uri: libUri },
      position: positionOf(LIB, "pub fn len(", 7),
      context: { includeDeclaration: true },
    }) as Array<{ uri: string }>;
    for (const ref of refs) {
      assert.notEqual(ref.uri, otherLibUri, "the other unit's declaration stays out");
      assert.notEqual(ref.uri, otherMainUri, "the other unit's call site stays out");
    }
  });

  it("a std builtin method name is not renamable", () => {
    // A builtin method (`chars` on a string) resolves through the builtin
    // method tables, not to any source declaration: there is nothing to
    // edit, and the shipped std is never rewritten.
    const stdSource = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      '  let up = "a".chars();',
      "  0",
      "}",
    ].join("\n");
    const stdUri = pathToFileURL(join(dir, "std-use.rho")).href;
    writeFileSync(join(dir, "std-use.rho"), stdSource);
    h.open(stdUri, stdSource);
    const rename = h.request("textDocument/rename", {
      textDocument: { uri: stdUri },
      position: positionOf(stdSource, ".chars();", 1),
      newName: "characters",
    });
    assert.equal(rename, null, "no declaration, no rename");
  });
});

describe("method navigation under dyn dispatch", () => {
  const SOURCE = [
    "trait Area {",
    "  fn area(self) -> f64;",
    "}",
    "",
    "struct Circle {",
    "  r: f64,",
    "}",
    "",
    "impl Area for Circle {",
    "  fn area(self) -> f64 {",
    "    return self.r * 2.0;",
    "  }",
    "}",
    "",
    "fn pick(shape: dyn Area) -> f64 {",
    "  return shape.area();",
    "}",
    "",
    "fn main() -> i32 {",
    "  let c = Circle { r: 1.0 };",
    "  let a = pick(c as dyn Area);",
    "  return a as i32;",
    "}",
  ].join("\n");
  const h = createHarness();
  const uri = "file:///workspace/dynmethods.rho";
  h.open(uri, SOURCE);

  it("a dyn receiver's method name lands on the trait's method declaration", () => {
    const def = h.request("textDocument/definition", {
      textDocument: { uri },
      position: positionOf(SOURCE, "shape.area();", 6),
    }) as { uri: string; range: { start: { line: number } } } | null;
    assert.ok(def !== null, "the dyn dispatch site resolves");
    assert.equal(def.uri, uri);
    assert.equal(def.range.start.line, 1, "the trait's `fn area(self) -> f64;` line");
  });

  it("every dyn dispatch site of the trait method shares the one identity", () => {
    const fromUse = h.request("textDocument/references", {
      textDocument: { uri },
      position: positionOf(SOURCE, "shape.area();", 6),
      context: { includeDeclaration: true },
    }) as Array<{ range: { start: { line: number } } }>;
    assert.deepEqual(
      fromUse.map((r) => r.range.start.line).sort(),
      [1, 15],
      "the trait's declaration and the dispatch site",
    );
  });
});
