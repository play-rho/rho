import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { checkProject, run } from "@play-rho/compiler";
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
 * files, and a same-named method on another type never joins. A trait
 * method's answer is project-wide: the reverse walk aggregates every `dyn`
 * dispatch site and every impl of the trait across the project's known file
 * set, a rename of a trait method edits them all (the impls and their direct
 * callers included — requirement matching is by name), and the honest limits
 * (files the session cannot enumerate, an in-memory declaring file) keep
 * their refusals. Every claim runs through the real server over real files;
 * the rename proofs re-compile (and run) the renamed project with the real
 * compiler.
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

// ---------------------------------------------------------------------------
// The trait method's project-wide reverse walk
// ---------------------------------------------------------------------------

/** The rename edit groups of a WorkspaceEdit, keyed by file name. */
function editsByFile(edit: WorkspaceEdit | null): Map<string, LspTextEdit[]> {
  const byUri = new Map<string, LspTextEdit[]>();
  for (const group of edit?.documentChanges ?? []) {
    byUri.set(group.textDocument.uri, group.edits);
  }
  return byUri;
}

describe("trait-method navigation across the project", () => {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-traitdyn-"));
  const SHAPES = [
    "trait Area {",
    "  fn area(self) -> f64;",
    "}",
    "",
  ].join("\n");
  const CIRCLE = [
    'import "shapes.rho";',
    "",
    "struct Circle {",
    "  r: f64,",
    "}",
    "",
    "impl shapes::Area for Circle {",
    "  fn area(self) -> f64 {",
    "    return self.r * 3.0;",
    "  }",
    "}",
    "",
    "fn makeArea(r: f64) -> dyn shapes::Area {",
    "  return Circle { r: r } as dyn shapes::Area;",
    "}",
    "",
    "fn directArea(c: Circle) -> f64 {",
    "  return c.area();",
    "}",
    "",
  ].join("\n");
  // The transitive importer: it never spells the trait's stem — the dyn
  // value arrives through circle.rho's own return type — so only the walk's
  // closure test (not a text filter on imports) can find its dispatch site.
  const MORE = [
    'import "circle.rho";',
    "",
    "fn indirectArea(r: f64) -> f64 {",
    "  let a = circle::makeArea(r);",
    "  return a.area();",
    "}",
    "",
  ].join("\n");
  // A second trait carrying a same-named method in the same project tree:
  // the identity is the declaration, so its impl, call sites and dispatch
  // sites must stay out of Area's answer (and vice versa).
  const ROPE = [
    "trait Span {",
    "  fn area(self) -> i32;",
    "}",
    "",
    "struct Rope {",
    "  n: i32,",
    "}",
    "",
    "impl Span for Rope {",
    "  fn area(self) -> i32 {",
    "    return self.n;",
    "  }",
    "}",
    "",
    "fn spanArea(r: dyn Span) -> i32 {",
    "  return r.area();",
    "}",
    "",
  ].join("\n");
  const MAIN = [
    'import "circle.rho";',
    'import "shapes.rho";',
    "",
    "fn pick(shape: dyn shapes::Area) -> f64 {",
    "  return shape.area();",
    "}",
    "",
    "fn main() -> i32 {",
    "  let c = circle::Circle { r: 1.0 };",
    "  let a = pick(c as dyn shapes::Area);",
    "  let b = circle::directArea(c);",
    "  return a as i32 + b as i32;",
    "}",
    "",
  ].join("\n");
  writeFileSync(join(dir, "rho.toml"), `[dependencies]\n`);
  writeFileSync(join(dir, "shapes.rho"), SHAPES);
  writeFileSync(join(dir, "circle.rho"), CIRCLE);
  writeFileSync(join(dir, "more.rho"), MORE);
  writeFileSync(join(dir, "rope.rho"), ROPE);
  writeFileSync(join(dir, "main.rho"), MAIN);
  const uriOf = (file: string): string => pathToFileURL(join(dir, file)).href;
  const shapesUri = uriOf("shapes.rho");
  const circleUri = uriOf("circle.rho");
  const moreUri = uriOf("more.rho");
  const ropeUri = uriOf("rope.rho");
  const mainUri = uriOf("main.rho");

  const h = createHarness();
  h.open(mainUri, MAIN);
  h.open(shapesUri, SHAPES);
  h.open(circleUri, CIRCLE);
  h.open(moreUri, MORE);
  h.open(ropeUri, ROPE);

  /** The full answer a trait-method anchor must produce, as sorted labels. */
  const expectedLabels = (): string[] =>
    [
      `shapes.rho@1:5`,
      `circle.rho@7:5`,
      `circle.rho@17:11`,
      `main.rho@4:15`,
      `more.rho@4:11`,
    ].sort();

  it("references from the trait declaration reach the impls and every dispatch site across files", () => {
    const refs = h.request("textDocument/references", {
      textDocument: { uri: shapesUri },
      position: positionOf(SHAPES, "fn area(", 3),
      context: { includeDeclaration: true },
    }) as Array<{ uri: string; range: { start: { line: number; character: number } } }>;
    assert.deepEqual(
      refs.map(locationLabel).sort(),
      expectedLabels(),
      "the declaration, the impl method, its direct call, and both dispatch sites (the transitive importer included)",
    );
  });

  it("the context flag alone governs the declaration, from the trait declaration too", () => {
    const refs = h.request("textDocument/references", {
      textDocument: { uri: shapesUri },
      position: positionOf(SHAPES, "fn area(", 3),
      context: { includeDeclaration: false },
    }) as Array<{ uri: string; range: { start: { line: number; character: number } } }>;
    assert.deepEqual(
      refs.map(locationLabel).sort(),
      expectedLabels().filter((label) => !label.startsWith("shapes.rho")),
      "every site answers, the declaration left out",
    );
  });

  it("references from a dyn dispatch site answer the same project-wide set", () => {
    const refs = h.request("textDocument/references", {
      textDocument: { uri: mainUri },
      position: positionOf(MAIN, "shape.area();", 6),
      context: { includeDeclaration: true },
    }) as Array<{ uri: string; range: { start: { line: number; character: number } } }>;
    assert.deepEqual(refs.map(locationLabel).sort(), expectedLabels(), "one identity, any anchor");
  });

  it("go to definition from a dispatch site in an importing file lands in the declaring file", () => {
    const def = h.request("textDocument/definition", {
      textDocument: { uri: mainUri },
      position: positionOf(MAIN, "shape.area();", 6),
    }) as { uri: string; range: { start: { line: number; character: number } } } | null;
    assert.ok(def !== null, "the cross-file dispatch site resolves");
    assert.equal(def.uri, shapesUri, "the trait's declaring file");
    assert.deepEqual(def.range.start, { line: 1, character: 5 }, "the trait method's name span");
  });

  it("the same-named trait method of another unit answers with its own identity alone", () => {
    const refs = h.request("textDocument/references", {
      textDocument: { uri: ropeUri },
      position: positionOf(ROPE, "fn area(", 3),
      context: { includeDeclaration: true },
    }) as Array<{ uri: string }>;
    assert.ok(refs.length > 0, "the other trait's method navigates");
    for (const ref of refs) {
      assert.equal(ref.uri, ropeUri, `only the rope unit answers: ${ref.uri}`);
    }
  });
});

describe("trait-method rename across the project", () => {
  /**
   * A fresh copy of the four-file project per rename proof: the proof writes
   * the renamed files back to disk, so one shared tree would leak a renamed
   * spelling into the next anchor's disk reads.
   */
  function traitProject(): {
    dir: string;
    uriOf: (file: string) => string;
    sources: Map<string, string>;
  } {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-traitren-"));
    const SHAPES = ["trait Area {", "  fn area(self) -> f64;", "}", ""].join("\n");
    const CIRCLE = [
      'import "shapes.rho";',
      "",
      "struct Circle {",
      "  r: f64,",
      "}",
      "",
      "impl shapes::Area for Circle {",
      "  fn area(self) -> f64 {",
      "    return self.r * 3.0;",
      "  }",
      "}",
      "",
      "fn makeArea(r: f64) -> dyn shapes::Area {",
      "  return Circle { r: r } as dyn shapes::Area;",
      "}",
      "",
      "fn directArea(c: Circle) -> f64 {",
      "  return c.area();",
      "}",
      "",
    ].join("\n");
    const MORE = [
      'import "circle.rho";',
      "",
      "fn indirectArea(r: f64) -> f64 {",
      "  let a = circle::makeArea(r);",
      "  return a.area();",
      "}",
      "",
    ].join("\n");
    const ROPE = [
      "trait Span {",
      "  fn area(self) -> i32;",
      "}",
      "",
      "struct Rope {",
      "  n: i32,",
      "}",
      "",
      "impl Span for Rope {",
      "  fn area(self) -> i32 {",
      "    return self.n;",
      "  }",
      "}",
      "",
      "fn spanArea(r: dyn Span) -> i32 {",
      "  return r.area();",
      "}",
      "",
    ].join("\n");
    const MAIN = [
      'import "circle.rho";',
      'import "shapes.rho";',
      "",
      "fn pick(shape: dyn shapes::Area) -> f64 {",
      "  return shape.area();",
      "}",
      "",
      "fn main() -> i32 {",
      "  let c = circle::Circle { r: 1.0 };",
      "  let a = pick(c as dyn shapes::Area);",
      "  let b = circle::directArea(c);",
      "  return a as i32 + b as i32;",
      "}",
      "",
    ].join("\n");
    const sources = new Map<string, string>([
      ["shapes.rho", SHAPES],
      ["circle.rho", CIRCLE],
      ["more.rho", MORE],
      ["rope.rho", ROPE],
      ["main.rho", MAIN],
    ]);
    writeFileSync(join(dir, "rho.toml"), `[dependencies]\n`);
    for (const [file, text] of sources) writeFileSync(join(dir, file), text);
    return { dir, uriOf: (file) => pathToFileURL(join(dir, file)).href, sources };
  }

  it("rename from the trait declaration edits every site, and the renamed project runs", async () => {
    const p = traitProject();
    try {
      const h = createHarness();
      h.open(p.uriOf("shapes.rho"), p.sources.get("shapes.rho")!);
      h.open(p.uriOf("main.rho"), p.sources.get("main.rho")!);
      const rename = h.request("textDocument/rename", {
        textDocument: { uri: p.uriOf("shapes.rho") },
        position: positionOf(p.sources.get("shapes.rho")!, "fn area(", 3),
        newName: "measure",
      }) as WorkspaceEdit;
      const groups = editsByFile(rename);
      for (const file of ["shapes.rho", "circle.rho", "main.rho", "more.rho"]) {
        assert.ok(groups.has(p.uriOf(file)), `${file} joins the rename: ${JSON.stringify([...groups.keys()])}`);
      }
      assert.ok(!groups.has(p.uriOf("rope.rho")), "the same-named trait of another unit stays out");

      const renamed = new Map<string, string>();
      for (const file of ["shapes.rho", "circle.rho", "main.rho", "more.rho"]) {
        const text = p.sources.get(file)!;
        const renamedText = applyEdits(text, groups.get(p.uriOf(file))!);
        renamed.set(file, renamedText);
        assert.ok(!renamedText.includes("area"), `${file} left no 'area' behind`);
      }
      assert.match(renamed.get("shapes.rho")!, /fn measure\(self\) -> f64;/, "the trait's signature renamed");
      assert.match(renamed.get("circle.rho")!, /fn measure\(self\) -> f64 \{/, "the impl's requirement renamed");
      assert.match(renamed.get("circle.rho")!, /c\.measure\(\);/, "the impl method's direct call renamed");
      assert.match(renamed.get("main.rho")!, /shape\.measure\(\);/, "the dispatch site renamed");
      assert.match(renamed.get("more.rho")!, /a\.measure\(\);/, "the transitive dispatch site renamed");

      // The proof, through the real pipeline: write every renamed file back
      // to disk, run the project's main (the dyn vtable dispatch executes
      // through the renamed trait method and its impl), and re-check the
      // sibling root the run does not load.
      for (const [file, text] of renamed) writeFileSync(join(p.dir, file), text);
      const ran = await run(renamed.get("main.rho")!, {
        path: join(p.dir, "main.rho"),
        resolve: diskResolver(),
      });
      assert.ok(
        ran.ok,
        `the renamed project runs: ${ran.error ?? ran.diagnostics.map((d) => d.message).join(" | ")}`,
      );
      assert.equal(ran.value, 6, "the dispatch sites answer through the renamed method");
      const checked = checkProject(renamed.get("more.rho")!, {
        path: join(p.dir, "more.rho"),
        resolve: diskResolver(),
      });
      assert.ok(
        checked.diagnostics.every((d) => d.severity !== "error"),
        `the transitive importer compiles after the rename: ${JSON.stringify(checked.diagnostics)}`,
      );
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("rename from a dispatch site deep in the reverse closure answers the whole project", () => {
    const p = traitProject();
    try {
      const h = createHarness();
      // The anchor is the transitive importer's dispatch site — a file that
      // never imports the trait's own unit directly.
      h.open(p.uriOf("more.rho"), p.sources.get("more.rho")!);
      const rename = h.request("textDocument/rename", {
        textDocument: { uri: p.uriOf("more.rho") },
        position: positionOf(p.sources.get("more.rho")!, "a.area();", 2),
        newName: "sq",
      }) as WorkspaceEdit;
      const groups = editsByFile(rename);
      for (const file of ["shapes.rho", "circle.rho", "main.rho", "more.rho"]) {
        assert.ok(groups.has(p.uriOf(file)), `${file} joins the rename: ${JSON.stringify([...groups.keys()])}`);
      }
      assert.ok(!groups.has(p.uriOf("rope.rho")), "the other unit's trait method stays out");

      const renamed = new Map<string, string>();
      for (const file of ["shapes.rho", "circle.rho", "main.rho", "more.rho"]) {
        const text = p.sources.get(file)!;
        renamed.set(file, applyEdits(text, groups.get(p.uriOf(file))!));
      }
      for (const [file, text] of renamed) writeFileSync(join(p.dir, file), text);
      for (const root of ["more.rho", "main.rho"]) {
        const checked = checkProject(renamed.get(root)!, {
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
});

describe("trait-method rename's honest limits", () => {
  it("a dispatch site in a file outside the known set keeps its spelling: the walk edits only the known files", () => {
    // A manifest-less project: the walk's known set is the declaring
    // directory's own tree. The importer lives in a sibling tree nothing
    // scopes and no session opened — outside every guarantee, so the rename
    // covers the known files and the unknown file is left alone.
    const outer = mkdtempSync(join(tmpdir(), "rho-lsp-traitlim-"));
    try {
      mkdirSync(join(outer, "proj"));
      mkdirSync(join(outer, "other"));
      const shapes = ["trait Area {", "  fn area(self) -> f64;", "}", ""].join("\n");
      const user = [
        'import "../proj/shapes.rho";',
        "",
        "fn useArea(a: dyn Area) -> f64 {",
        "  return a.area();",
        "}",
        "",
      ].join("\n");
      writeFileSync(join(outer, "proj", "shapes.rho"), shapes);
      writeFileSync(join(outer, "other", "user.rho"), user);
      const shapesUri = pathToFileURL(join(outer, "proj", "shapes.rho")).href;
      const userUri = pathToFileURL(join(outer, "other", "user.rho")).href;
      const h = createHarness();
      h.open(shapesUri, shapes);

      const refs = h.request("textDocument/references", {
        textDocument: { uri: shapesUri },
        position: positionOf(shapes, "fn area(", 3),
        context: { includeDeclaration: true },
      }) as Array<{ uri: string }>;
      for (const ref of refs) {
        assert.notEqual(ref.uri, userUri, "the unknown file's site is never claimed");
      }

      const rename = h.request("textDocument/rename", {
        textDocument: { uri: shapesUri },
        position: positionOf(shapes, "fn area(", 3),
        newName: "measure",
      }) as WorkspaceEdit;
      const groups = editsByFile(rename);
      assert.ok(groups.has(shapesUri), "the known declaring file renames");
      assert.ok(!groups.has(userUri), "the unknown file is untouched");
      assert.equal(readFileSync(join(outer, "other", "user.rho"), "utf8"), user, "the disk text kept its spelling");
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });

  it("an in-memory declaring file keeps the rename refusal, naming the limit", () => {
    const source = [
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
      "    return self.r;",
      "  }",
      "}",
      "",
      "fn pick(s: dyn Area) -> f64 {",
      "  return s.area();",
      "}",
      "",
    ].join("\n");
    const h = createHarness();
    const untitledUri = "untitled:trait-scratch";
    h.open(untitledUri, source);

    // No rename box where the walk cannot ground itself...
    const prep = h.request("textDocument/prepareRename", {
      textDocument: { uri: untitledUri },
      position: positionOf(source, "fn area(", 3),
    }) as unknown;
    assert.equal(prep, null, "no rename box for an in-memory declaring file");
    // ...and the request names the limit.
    let refusal: unknown;
    try {
      refusal = h.request("textDocument/rename", {
        textDocument: { uri: untitledUri },
        position: positionOf(source, "fn area(", 3),
        newName: "measure",
      });
      assert.fail("the rename should have been refused");
    } catch (err) {
      refusal = (err as Error).message;
    }
    assert.match(String(refusal), /not on disk/, "the refusal names the coverage limit");

    // The read-only answers still work inside the buffer.
    const refs = h.request("textDocument/references", {
      textDocument: { uri: untitledUri },
      position: positionOf(source, "fn area(", 3),
      context: { includeDeclaration: true },
    }) as Array<{ range: { start: { line: number } } }>;
    assert.deepEqual(
      refs.map((r) => r.range.start.line).sort(),
      [1, 15],
      "the declaration and this buffer's dispatch site",
    );
    const def = h.request("textDocument/definition", {
      textDocument: { uri: untitledUri },
      position: positionOf(source, "s.area();", 2),
    }) as { range: { start: { line: number } } } | null;
    assert.ok(def !== null && def.range.start.line === 1, "the dispatch site lands on the declaration");
  });
});
