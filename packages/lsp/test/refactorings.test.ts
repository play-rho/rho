import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { declareDependencies, STD_UNITS_ROOT } from "./std-fixture.js";
import { check, checkProject } from "@play-rho/compiler";
import {
  LspServer,
  positionToOffset,
  spanToRange,
  type CallHierarchyItem,
  type CodeAction,
  type LspDiagnostic,
  type LspRange,
  type LspTextEdit,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

// ---------------------------------------------------------------------------
// Harness: the same in-process server drive the other suites use, plus the
// compile assertion every refactoring's result must pass.
// ---------------------------------------------------------------------------

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  request: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
  });
  return {
    server,
    notifications,
    request(method: string, params?: unknown): any {
      const resp = server.handleMessage({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        ...(params !== undefined ? { params } : {}),
      });
      assert.ok(resp !== undefined, `expected a response for ${method}`);
      return resp;
    },
    notify(method: string, params?: unknown): void {
      const resp = server.handleMessage({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      });
      assert.equal(resp, undefined);
    },
    open(uri: string, text: string): void {
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "rho", version: 1, text } },
      });
    },
    lastDiagnostics(uri: string): PublishDiagnosticsParams | undefined {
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

/** The 0-based position of `needle`'s first occurrence at or after `from`. */
function positionOf(source: string, needle: string, from?: string): { line: number; character: number } {
  const base = from !== undefined ? source.indexOf(from) : 0;
  const offset = source.indexOf(needle, base);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

function applyEdits(source: string, edits: LspTextEdit[]): string {
  let out = source;
  for (let i = edits.length - 1; i >= 0; i--) {
    const edit = edits[i]!;
    const start = positionToOffset(source, edit.range.start);
    const end = positionToOffset(source, edit.range.end);
    out = out.slice(0, start) + edit.newText + out.slice(end);
  }
  return out;
}

/** The edited text compiles as a single-file program: no error diagnostics. */
function assertCompiles(text: string, context: string): void {
  const checked = check(text);
  assert.deepEqual(
    checked.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
    [],
    `${context}: ${JSON.stringify(checked.diagnostics)}`,
  );
}

/** The edited project compiles with its sibling imports resolved from `files`. */
function assertProjectCompiles(
  text: string,
  path: string,
  files: Record<string, string>,
  context: string,
): void {
  const recheck = checkProject(text, {
    path,
    resolve: (p: string) => files[p] ?? null,
  });
  assert.deepEqual(
    recheck.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
    [],
    `${context}: ${JSON.stringify(recheck.diagnostics)}`,
  );
}

/** The one code action of `kind` the request answers, or undefined. */
function actionOfKind(h: Harness, uri: string, range: LspRange, kind: string): CodeAction | undefined {
  const resp = h.request("textDocument/codeAction", {
    textDocument: { uri },
    range,
    context: { diagnostics: [] },
  });
  assert.equal(resp.error, undefined);
  const actions = resp.result as CodeAction[];
  return actions.find((a) => a.kind === kind);
}

/** The extract-variable action for a range — extract function shares the kind, so the title decides. */
function variableActionOf(h: Harness, uri: string, range: LspRange): CodeAction | undefined {
  const resp = h.request("textDocument/codeAction", {
    textDocument: { uri },
    range,
    context: { diagnostics: [] },
  });
  assert.equal(resp.error, undefined);
  const actions = resp.result as CodeAction[];
  return actions.find((a) => a.title.startsWith("Extract into variable"));
}

/** Asserts a range addresses exactly `text[start..end]` in `source`. */
function rangeIs(source: string, range: LspRange, expected: string, label: string): void {
  const start = positionToOffset(source, range.start);
  const end = positionToOffset(source, range.end);
  assert.equal(source.slice(start, end), expected, label);
}

/** A zero-width range at one position. */
function at(position: { line: number; character: number }): LspRange {
  return { start: position, end: position };
}

// ---------------------------------------------------------------------------
// Organize imports
// ---------------------------------------------------------------------------

const ORGANIZE_BEFORE = [
  "// Locale helpers, organized by the action.",
  'import "util";',
  'import "vec";',
  'import "util" as u2;',
  'import "vec";',
  "",
  "fn main() {",
  "  let v = vec.make(1);",
  "  println(v.a);",
  "  let s = u2.twice(21);",
  "  println(s);",
  "  println(util.twice(2));",
  "}",
].join("\n");

const VEC_FILE = "pub struct V { a: i32 }\n\npub fn make(a: i32) -> V {\n  V { a: a }\n}\n";
const UTIL_FILE = "pub fn twice(x: i32) -> i32 {\n  x * 2\n}\n";

function organizeProject(): { dir: string; uri: string; main: string; files: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-org-"));
  const files = { "vec.rho": VEC_FILE, "util.rho": UTIL_FILE };
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(dir, name), text);
  }
  const uri = pathToFileURL(join(dir, "main.rho")).toString();
  return { dir, uri, main: ORGANIZE_BEFORE, files };
}

describe("organize imports", () => {
  it("sorts by path, drops duplicates, keeps aliases and the doc comment above", () => {
    const h = createHarness();
    const { dir, uri, main, files } = organizeProject();
    try {
      h.open(uri, main);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.severity === 1 ? d.message : "").filter((m) => m !== ""), []);

      const action = actionOfKind(h, uri, at({ line: 0, character: 0 }), "source.organizeImports");
      assert.ok(action !== undefined, "expected an organize-imports action");
      assert.equal(action.edit.changes[uri]!.length, 1);

      const edit = action.edit.changes[uri]![0]!;
      // The edit covers exactly the four import lines, not the doc comment.
      rangeIs(
        main,
        edit.range,
        [
          'import "util";',
          'import "vec";',
          'import "util" as u2;',
          'import "vec";',
        ].join("\n"),
        "the edited range is the import block",
      );

      const organized = applyEdits(main, [edit]);
      assert.match(organized, /\/\/ Locale helpers, organized by the action\.\nimport "util\";\nimport "util\" as u2;\nimport "vec\";\n/);
      // The duplicate vec.rho line is gone.
      assert.equal((organized.match(/import "vec\";/g) ?? []).length, 1);

      // The organized file is a legal project.
      assertProjectCompiles(organized, "main.rho", files, "the organized file compiles");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("offers no action when the imports are already organized and all used", () => {
    const h = createHarness();
    const { dir, uri } = organizeProject();
    try {
      const organized = [
        "// Locale helpers, organized by the action.",
        'import "util" as u2;',
        'import "vec";',
        "",
        "fn main() {",
        "  let v = vec.make(1);",
        "  println(v.a);",
        "  let s = u2.twice(21);",
        "  println(s);",
        "}",
      ].join("\n");
      h.open(uri, organized);
      const action = actionOfKind(h, uri, at({ line: 0, character: 0 }), "source.organizeImports");
      assert.equal(action, undefined, "an organized block offers no action");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("drops an import whose module binding the file never uses", () => {
    const h = createHarness();
    const { dir, uri, files } = organizeProject();
    try {
      const withUnused = [
        'import "util";',
        'import "vec";',
        'import "unused";',
        "",
        "fn main() {",
        "  let v = vec.make(1);",
        "  println(v.a);",
        "  println(util.twice(2));",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "unused.rho"), "pub const badge: i32 = 7;\n");
      files["unused.rho"] = "pub const badge: i32 = 7;\n";
      h.open(uri, withUnused);
      const action = actionOfKind(h, uri, at({ line: 0, character: 0 }), "source.organizeImports");
      assert.ok(action !== undefined, "an unused import still acts");
      const edit = action.edit.changes[uri]![0]!;
      const organized = applyEdits(withUnused, [edit]);
      assert.equal(organized.includes('import "unused";'), false, "the unused import is gone");
      assert.equal(organized.includes('import "vec";'), true, "the used imports stay");
      assertProjectCompiles(organized, "main.rho", files, "the file without the dropped import compiles");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("adds the missing import an unresolved module use needs, and the result compiles", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-add-"));
    try {
      writeFileSync(join(dir, "vec.rho"), VEC_FILE);
      const mainFile = [
        "fn main() {",
        "  let v = vec.make(1);",
        "  println(v.a);",
        "}",
      ].join("\n");
      const uri = pathToFileURL(join(dir, "main.rho")).toString();
      h.open(uri, mainFile);
      // The unresolved `vec.make` is a real diagnostic; organize rides the
      // auto-import search to close it.
      const action = actionOfKind(h, uri, at({ line: 0, character: 0 }), "source.organizeImports");
      assert.ok(action !== undefined, "a missing import acts");
      const organized = applyEdits(mainFile, action.edit.changes[uri]!);
      assert.equal(
        organized.split("\n")[0],
        'import "vec";',
        "the addition lands above the first line of code",
      );
      assertProjectCompiles(organized, "main.rho", { "vec.rho": VEC_FILE }, "the imported program compiles");
      // The organized file re-organizes to nothing: the addition was the change.
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: organized }],
      });
      const settled = actionOfKind(h, uri, at({ line: 0, character: 0 }), "source.organizeImports");
      assert.equal(settled, undefined, "the organized file offers no further action");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("adds the missing import into an existing block, in the block's own path order", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-add2-"));
    try {
      writeFileSync(join(dir, "util.rho"), UTIL_FILE);
      writeFileSync(join(dir, "vec.rho"), VEC_FILE);
      const mainFile = [
        'import "util";',
        "",
        "fn main() {",
        "  let v = vec.make(1);",
        "  println(v.a);",
        "  println(util.twice(2));",
        "}",
      ].join("\n");
      const uri = pathToFileURL(join(dir, "main.rho")).toString();
      h.open(uri, mainFile);
      const action = actionOfKind(h, uri, at({ line: 0, character: 0 }), "source.organizeImports");
      assert.ok(action !== undefined, "an existing block with a missing import acts");
      const organized = applyEdits(mainFile, action.edit.changes[uri]!);
      assert.match(
        organized,
        /import "util\";\nimport "vec\";\n\nfn main/,
        "the addition lands in path order inside the block",
      );
      assertProjectCompiles(
        organized,
        "main.rho",
        { "util.rho": UTIL_FILE, "vec.rho": VEC_FILE },
        "the extended block compiles",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("adds the std unit a qualified use names when no sibling ships the module", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-std-"));
    declareDependencies(dir, [{ route: "std", root: STD_UNITS_ROOT.slice(0, STD_UNITS_ROOT.length - "/src".length), packageName: "@play-rho/std" }]);
    try {
      const mainFile = [
        "fn main() {",
        '  let parsed = json.parse("{\\"a\\": 1}".intoBytes());',
        "  println(parsed.isOk());",
        "}",
      ].join("\n");
      const uri = pathToFileURL(join(dir, "main.rho")).toString();
      h.open(uri, mainFile);
      const action = actionOfKind(h, uri, at({ line: 0, character: 0 }), "source.organizeImports");
      assert.ok(action !== undefined, "a missing std import acts");
      const organized = applyEdits(mainFile, action.edit.changes[uri]!);
      assert.equal(organized.split("\n")[0], 'import "std/json";', "the std unit routes the way the build spells it");
      // The edited program compiles against the declared std dependency's
      // units — json and the siblings it imports, read the way the build
      // routes them.
      const root = STD_UNITS_ROOT;
      // A directory unit reads as its composite — the entry first, then its
      // sibling units sorted — the one text carrying the namespace the
      // import merges (the same reading the shipped payloads use).
      const stdUnit = (name: string): string => {
        const flat = join(root, `${name}.rho`);
        if (existsSync(flat)) return readFileSync(flat, "utf8");
        const dir = join(root, name);
        const parts = [readFileSync(join(dir, "mod.rho"), "utf8")];
        for (const entry of readdirSync(dir).sort()) {
          if (entry.endsWith(".rho") && entry !== "mod.rho" && !entry.endsWith(".test.rho")) {
            parts.push(readFileSync(join(dir, entry), "utf8"));
          }
        }
        return parts.join("\n");
      };
      const sources: Record<string, string> = {
        "std/json.rho": stdUnit("json"),
        "bigint.rho": stdUnit("bigint"),
        "bytesio.rho": stdUnit("bytesio"),
        "math.rho": stdUnit("math"),
        "text.rho": stdUnit("text"),
      };
      const recheck = checkProject(organized, {
        path: join(dir, "main.rho"),
        resolve: (p: string) => sources[p] ?? null,
      });
      assert.deepEqual(
        recheck.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
        [],
        "the std-imported program compiles",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("suggests no import for a module-shaped head a local already binds", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-local-"));
    try {
      // `vec.rho` exists beside the file, but `vec` names the local here —
      // the head resolves, so no import is suggested.
      writeFileSync(join(dir, "vec.rho"), VEC_FILE);
      const mainFile = [
        "struct V { a: i32 }",
        "",
        "fn main() {",
        "  let vec = V { a: 1 };",
        "  println(vec.a);",
        "}",
      ].join("\n");
      const uri = pathToFileURL(join(dir, "main.rho")).toString();
      h.open(uri, mainFile);
      assert.deepEqual(
        (h.lastDiagnostics(uri)?.diagnostics ?? []).filter((d) => (d as LspDiagnostic).severity === 1),
        [],
        "the fixture itself compiles",
      );
      const action = actionOfKind(h, uri, at({ line: 0, character: 0 }), "source.organizeImports");
      assert.equal(action, undefined, "a bound head suggests no import");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses when a comment sits between the imports", () => {
    const h = createHarness();
    const { dir, uri } = organizeProject();
    try {
      const commented = [
        'import "vec";',
        'import "util"; // a note that must not drift',
        "",
        "fn main() {",
        "  let v = vec.make(1);",
        "  println(v.a);",
        "  println(util.twice(21));",
        "}",
      ].join("\n");
      h.open(uri, commented);
      const action = actionOfKind(h, uri, at({ line: 0, character: 0 }), "source.organizeImports");
      assert.equal(action, undefined, "a wedged comment refuses the sort");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Call hierarchy
// ---------------------------------------------------------------------------

const HIER_MAIN = [
  'import "vec";',
  "",
  "fn helper(x: i32) -> i32 {",
  "  double(x)",
  "}",
  "",
  "fn double(x: i32) -> i32 {",
  "  x * 2",
  "}",
  "",
  "fn main() {",
  "  let a = helper(2);",
  "  let b = double(a);",
  "  let v = vec.make(b);",
  "  println(v.a);",
  "}",
].join("\n");

const HIER_VEC = [
  "pub struct V { a: i32 }",
  "",
  "pub fn make(a: i32) -> V {",
  "  let v = V { a: a };",
  "  return v;",
  "}",
].join("\n");

function hierProject(): { dir: string; uri: string; vecUri: string; main: string } {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-hier-"));
  writeFileSync(join(dir, "vec.rho"), HIER_VEC);
  writeFileSync(join(dir, "main.rho"), HIER_MAIN);
  const uri = pathToFileURL(join(dir, "main.rho")).toString();
  const vecUri = pathToFileURL(join(dir, "vec.rho")).toString();
  return { dir, uri, vecUri, main: HIER_MAIN };
}

describe("call hierarchy", () => {
  it("prepares the declaration from its own name and from a use site, with exact ranges", () => {
    const h = createHarness();
    const { dir, uri } = hierProject();
    try {
      h.open(uri, HIER_MAIN);
    const fromDecl = h.request("textDocument/prepareCallHierarchy", {
      textDocument: { uri },
      position: positionOf(HIER_MAIN, "helper", "fn helper"),
    });
    const item = (fromDecl.result as CallHierarchyItem[])[0]!;
    assert.ok(item !== null);
    assert.equal(item.name, "helper");
    assert.equal(item.kind, 12);
    assert.equal(item.uri, uri);
    rangeIs(HIER_MAIN, item.selectionRange, "helper", "the selection is the fn name");
    rangeIs(HIER_MAIN, item.range, "fn helper(x: i32) -> i32 {\n  double(x)\n}", "the range is the whole declaration");

    // From a use site the same declaration anchors.
    const fromUse = h.request("textDocument/prepareCallHierarchy", {
      textDocument: { uri },
      position: positionOf(HIER_MAIN, "helper(2)", "let a = "),
    });
    const item2 = (fromUse.result as CallHierarchyItem[])[0]!;
    assert.ok(item2 !== null);
    assert.equal(item2.name, "helper");
    assert.deepEqual(item2.selectionRange, item.selectionRange);

    // A local is not callable.
    const notFn = h.request("textDocument/prepareCallHierarchy", {
      textDocument: { uri },
      position: positionOf(HIER_MAIN, "a = helper", "let a"),
    });
    assert.equal(notFn.result, null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lists incoming calls with exact call-site ranges, across files", () => {
    const h = createHarness();
    const { dir, uri } = hierProject();
    try {
      h.open(uri, HIER_MAIN);
      const prep = h.request("textDocument/prepareCallHierarchy", {
        textDocument: { uri },
        position: positionOf(HIER_MAIN, "helper", "fn helper"),
      });
      const incoming = h.request("callHierarchy/incomingCalls", {
        item: (prep.result as CallHierarchyItem[])[0],
      });
      const calls = incoming.result as Array<{ from: CallHierarchyItem; fromRanges: LspRange[] }>;
      assert.equal(calls.length, 1);
      assert.equal(calls[0]!.from.name, "main");
      assert.equal(calls[0]!.from.uri, uri);
      assert.equal(calls[0]!.fromRanges.length, 1);
      rangeIs(HIER_MAIN, calls[0]!.fromRanges[0]!, "helper", "the call site is the callee's name at the use");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reaches an imported fn's callers from a use-site preparation without opening the declaring file", () => {
    const h = createHarness();
    const { dir, uri, vecUri } = hierProject();
    try {
      h.open(uri, HIER_MAIN);
      // Prepare from the `vec.make` use site: the item anchors vec.rho,
      // which this session never opened.
      const prep = h.request("textDocument/prepareCallHierarchy", {
        textDocument: { uri },
        position: positionOf(HIER_MAIN, "make(b)", "vec."),
      });
      const item = (prep.result as CallHierarchyItem[])[0]!;
      assert.equal(item.name, "make");
      assert.equal(item.uri, vecUri);
      assert.equal(item.uri === uri, false, "the item points at the declaring file");

      const incoming = h.request("callHierarchy/incomingCalls", { item });
      const calls = incoming.result as Array<{ from: CallHierarchyItem; fromRanges: LspRange[] }>;
      assert.equal(calls.length, 1);
      assert.equal(calls[0]!.from.name, "main");
      assert.equal(calls[0]!.from.uri, uri);
      rangeIs(HIER_MAIN, calls[0]!.fromRanges[0]!, "make", "the call site is in the importing file");

      const outgoing = h.request("callHierarchy/outgoingCalls", { item });
      assert.equal((outgoing.result as unknown[]).length, 0, "make's body makes no calls");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lists outgoing calls grouped by callee, including an impl method and skipping variant constructors", () => {
    const h = createHarness();
    const src = [
      "struct Counter { n: i32 }",
      "",
      "enum Op { Add, Sub }",
      "",
      "impl Counter {",
      "  fn bump(self) -> Counter {",
      "    Counter { n: self.n + 1 }",
      "  }",
      "}",
      "",
      "fn loud(x: i32) -> i32 {",
      "  println(x);",
      "  x",
      "}",
      "",
      "fn main() {",
      "  let mut c = Counter { n: 0 };",
      "  c = c.bump();",
      "  let which = Op.Add;",
      "  let n = loud(match which { Op.Add => 1, Op.Sub => 2 });",
      "  println(n);",
      "}",
    ].join("\n");
    const uri = "file:///workspace/hier2.rho";
    h.open(uri, src);
    assert.deepEqual(
      (h.lastDiagnostics(uri)?.diagnostics ?? []).filter((d) => (d as LspDiagnostic).severity === 1),
      [],
    );
    const prep = h.request("textDocument/prepareCallHierarchy", {
      textDocument: { uri },
      position: positionOf(src, "main", "fn main"),
    });
    const outgoing = h.request("callHierarchy/outgoingCalls", {
      item: (prep.result as CallHierarchyItem[])[0],
    });
    const calls = outgoing.result as Array<{ to: CallHierarchyItem; toRanges: LspRange[] }>;
    assert.deepEqual(
      calls.map((c) => c.to.name),
      ["bump", "loud"],
      "the body's calls, variant constructors dropped",
    );
    assert.equal(calls[0]!.to.kind, 6, "an impl method is a Method item");
    rangeIs(src, calls[0]!.toRanges[0]!, "bump", "the method call site is the field name");
    rangeIs(src, calls[1]!.toRanges[0]!, "loud", "the plain call site is the callee name");
  });
});

// ---------------------------------------------------------------------------
// Find the implementing trait
// ---------------------------------------------------------------------------

const IMPL_SRC = [
  "trait Area {",
  "  fn area(self) -> f64;",
  "}",
  "",
  "struct Sq { s: f64 }",
  "",
  "impl Area for Sq {",
  "  fn area(self) -> f64 {",
  "    self.s * self.s",
  "  }",
  "}",
  "",
  "impl Area for f64 {",
  "  fn area(self) -> f64 {",
  "    self",
  "  }",
  "}",
  "",
  "fn total(shape: dyn Area) -> f64 {",
  "  shape.area()",
  "}",
  "",
  "fn main() {",
  "  let q = Sq { s: 2.0 };",
  "  println(total(q));",
  "}",
].join("\n");

describe("implementations", () => {
  it("answers the impl blocks from the trait declaration, a dyn type use, and a trait-typed binding", () => {
    const h = createHarness();
    const uri = "file:///workspace/impl.rho";
    h.open(uri, IMPL_SRC);

    const fromDecl = h.request("textDocument/implementation", {
      textDocument: { uri },
      position: positionOf(IMPL_SRC, "Area", "trait Area"),
    });
    const sites = fromDecl.result as Array<{ uri: string; range: LspRange }>;
    assert.equal(sites.length, 2);
    assert.equal(sites[0]!.uri, uri);
    assert.equal(sites[1]!.uri, uri);
    rangeIs(IMPL_SRC, sites[0]!.range, "impl Area for Sq {\n  fn area(self) -> f64 {\n    self.s * self.s\n  }\n}", "the Sq impl");
    rangeIs(IMPL_SRC, sites[1]!.range, "impl Area for f64 {\n  fn area(self) -> f64 {\n    self\n  }\n}", "the f64 impl");

    // From the trait name inside the `dyn Area` parameter type.
    const fromDyn = h.request("textDocument/implementation", {
      textDocument: { uri },
      position: positionOf(IMPL_SRC, "Area", "dyn Area"),
    });
    assert.deepEqual(fromDyn.result, sites);

    // From a trait-typed binding's use — total's parameter names the trait.
    const fromBinding = h.request("textDocument/implementation", {
      textDocument: { uri },
      position: positionOf(IMPL_SRC, "shape.area()", "  shape"),
    });
    assert.deepEqual(fromBinding.result, sites);
  });

  it("answers null away from trait positions and an empty list for an unimplemented trait", () => {
    const h = createHarness();
    const uri = "file:///workspace/impl2.rho";
    const src = [
      "trait Unused {",
      "  fn go(self) -> i32;",
      "}",
      "",
      "fn main() {",
      "  let x = 3;",
      "  println(x);",
      "}",
    ].join("\n");
    h.open(uri, src);
    const none = h.request("textDocument/implementation", {
      textDocument: { uri },
      position: positionOf(src, "Unused", "trait Unused"),
    });
    assert.deepEqual(none.result, [], "a trait with no impls answers an empty list");
    const notATrait = h.request("textDocument/implementation", {
      textDocument: { uri },
      position: positionOf(src, "x", "let x"),
    });
    assert.equal(notATrait.result, null, "a local that is not dyn answers null");
  });

  it("reaches an impl declared in an imported file", () => {
    const h = createHarness();
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-impl-"));
    try {
      const traitFile = "pub trait Greeter {\n  fn greet(self) -> string;\n}\n";
      const mainFile = [
        'import "greeter";',
        "",
        "pub struct Bot { name: string }",
        "",
        "impl greeter.Greeter for Bot {",
        "  fn greet(self) -> string {",
        "    self.name",
        "  }",
        "}",
        "",
        "fn main() {",
        "  let b: dyn greeter.Greeter = Bot { name: \"b\" };",
        "  println(b.greet());",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "greeter.rho"), traitFile);
      writeFileSync(join(dir, "main.rho"), mainFile);
      const uri = pathToFileURL(join(dir, "main.rho")).toString();
      h.open(uri, mainFile);

      // From the qualified `dyn greeter.Greeter` use: the impl block, in
      // main.rho's own coordinates.
      const resp = h.request("textDocument/implementation", {
        textDocument: { uri },
        position: positionOf(mainFile, "Greeter", "dyn greeter."),
      });
      const sites = resp.result as Array<{ uri: string; range: LspRange }>;
      assert.equal(sites.length, 1);
      rangeIs(
        mainFile,
        sites[0]!.range,
        "impl greeter.Greeter for Bot {\n  fn greet(self) -> string {\n    self.name\n  }\n}",
        "the imported trait's impl, in the importing file's coordinates",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Inline variable
// ---------------------------------------------------------------------------

const INLINE_SRC = [
  "fn squared(x: i32) -> i32 {",
  "  let delta = x + 1;",
  "  delta * 2",
  "}",
  "",
  "fn parenthesized(x: i32) -> i32 {",
  "  let sum = x + 1;",
  "  sum * 2",
  "}",
  "",
  "fn multiUse(x: i32) -> i32 {",
  "  let twice = x * 2;",
  "  twice + twice",
  "}",
  "",
  "fn mutBind(x: i32) -> i32 {",
  "  let mut acc = x;",
  "  acc = acc + 1;",
  "  acc",
  "}",
  "",
  "fn prints(x: i32) {",
  "  let shown = println(x);",
  "  shown",
  "}",
  "",
  "fn collide(x: i32) -> i32 {",
  "  let m = x * 2;",
  "  let n = m + 1;",
  "  if x > 0 {",
  "    let m = x;",
  "    n + m",
  "  } else {",
  "    n",
  "  }",
  "}",
].join("\n");

describe("inline variable", () => {
  it("replaces the single use with the initializer and drops the declaration; the result compiles", () => {
    const h = createHarness();
    const uri = "file:///workspace/inline.rho";
    h.open(uri, INLINE_SRC);

    const action = actionOfKind(h, uri, at(positionOf(INLINE_SRC, "delta", "let delta")), "refactor.inline");
    assert.ok(action !== undefined, "expected an inline action");
    assert.match(action.title, /Inline variable 'delta'/);
    assert.equal(action.edit.changes[uri]!.length, 2);

    const edited = applyEdits(INLINE_SRC, action.edit.changes[uri]!);
    assert.match(edited, /  \(x \+ 1\) \* 2\n/, "the use becomes the initializer, parenthesized against the use's operator");
    assert.equal(edited.includes("let delta"), false, "the declaration is gone");
    assertCompiles(edited, "the inlined program compiles");
  });

  it("inlines from a use-site caret too, parenthesizing a non-atomic initializer", () => {
    const h = createHarness();
    const uri = "file:///workspace/inline2.rho";
    h.open(uri, INLINE_SRC);

    const action = actionOfKind(h, uri, at(positionOf(INLINE_SRC, "sum * 2", "sum")), "refactor.inline");
    assert.ok(action !== undefined, "expected an inline action from the use site");
    const edited = applyEdits(INLINE_SRC, action.edit.changes[uri]!);
    assert.match(edited, /  \(x \+ 1\) \* 2\n/, "the binary initializer is parenthesized at the use");
    assertCompiles(edited, "the parenthesized inline compiles");
  });

  it("refuses multi-use, mut bindings, printing initializers and shadowing collisions", () => {
    const h = createHarness();
    const uri = "file:///workspace/inline3.rho";
    h.open(uri, INLINE_SRC);

    const multi = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: at(positionOf(INLINE_SRC, "twice = x * 2", "let ")),
      context: { diagnostics: [] },
    });
    const multiAction = (multi.result as CodeAction[]).find((a) => a.kind === "refactor.inline");
    assert.equal(multiAction, undefined, "a two-use binding offers no inline");

    const mut = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: at(positionOf(INLINE_SRC, "mut acc", "let ")),
      context: { diagnostics: [] },
    });
    assert.equal(
      (mut.result as CodeAction[]).find((a) => a.kind === "refactor.inline"),
      undefined,
      "a let mut binding offers no inline",
    );

    const print = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: at(positionOf(INLINE_SRC, "shown = println(x)", "let ")),
      context: { diagnostics: [] },
    });
    assert.equal(
      (print.result as CodeAction[]).find((a) => a.kind === "refactor.inline"),
      undefined,
      "a printing initializer offers no inline",
    );

    // `n`'s initializer reads `m`; at the `n + m` use inside the branch an
    // inner `m` shadows the initializer's `m` — the inline would re-bind it.
    const shadow = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: at(positionOf(INLINE_SRC, "n = m + 1", "let ")),
      context: { diagnostics: [] },
    });
    assert.equal(
      (shadow.result as CodeAction[]).find((a) => a.kind === "refactor.inline"),
      undefined,
      "a shadowing collision offers no inline",
    );
  });

  it("inlines a user fn call whose body is pure, and refuses one that prints", () => {
    const h = createHarness();
    const uri = "file:///workspace/inline4.rho";
    const src = [
      "fn pureHelper(x: i32) -> i32 {",
      "  x * 3",
      "}",
      "",
      "fn noisyHelper(x: i32) -> i32 {",
      "  println(x);",
      "  x",
      "}",
      "",
      "fn main() {",
      "  let a = pureHelper(2);",
      "  println(a);",
      "  let b = noisyHelper(3);",
      "  println(b);",
      "}",
    ].join("\n");
    h.open(uri, src);

    const pure = actionOfKind(h, uri, at(positionOf(src, "a = pureHelper", "let ")), "refactor.inline");
    assert.ok(pure !== undefined, "a call of a pure user fn inlines");
    const edited = applyEdits(src, pure.edit.changes[uri]!);
    assert.match(edited, /  println\(pureHelper\(2\)\);/);
    assertCompiles(edited, "the inlined call compiles");

    const noisy = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: at(positionOf(src, "b = noisyHelper", "let ")),
      context: { diagnostics: [] },
    });
    assert.equal(
      (noisy.result as CodeAction[]).find((a) => a.kind === "refactor.inline"),
      undefined,
      "a call whose fn prints refuses",
    );
  });
});

// ---------------------------------------------------------------------------
// Extract function
// ---------------------------------------------------------------------------

const EXTRACT_SRC = [
  "fn report(width: i32, height: i32) -> i32 {",
  "  let area = width * height;",
  "  let label = area + width;",
  "  let mut scaled = label * 2;",
  "  scaled = scaled + width;",
  "  println(scaled);",
  "  scaled",
  "}",
].join("\n");

describe("extract function", () => {
  it("extracts whole statements into a new fn above, with the free reads as parameters", async () => {
    const { run } = await import("@play-rho/compiler");
    const h = createHarness();
    const uri = "file:///workspace/extract.rho";
    h.open(uri, EXTRACT_SRC);

    // Select `scaled = scaled + width; .. println(scaled);` — `scaled` is an
    // outer binding the selection rebinds and the fn's tail reads, so the
    // write escapes through the new fn's return and the call site rebinds.
    const start = positionOf(EXTRACT_SRC, "scaled = scaled + width;");
    const endPos = {
      line: positionOf(EXTRACT_SRC, "println(scaled);").line,
      character: "  println(scaled);".length,
    };
    const action = actionOfKind(h, uri, { start, end: endPos }, "refactor.extract");
    assert.ok(action !== undefined, "expected an extract action");
    assert.match(action.title, /Extract into function 'extractedFn'/);
    assert.equal(action.edit.changes[uri]!.length, 2);

    const edited = applyEdits(EXTRACT_SRC, action.edit.changes[uri]!);
    assert.match(
      edited,
      /fn extractedFn\(mut scaled: i32, width: i32\) -> i32 \{\n  scaled = scaled \+ width;\n  println\(scaled\);\n  scaled\n\}\n\nfn report/,
      "the new fn sits above the old one with the write-through parameter spelled mut, returning the written binding",
    );
    assert.match(edited, /  scaled = extractedFn\(scaled, width\);\n  scaled\n\}/, "the call site rebinds the written-through binding");
    assertCompiles(edited, "the extracted program compiles");

    // The refactor means the same thing: the program with a main around the
    // report body runs to the same stdout and the same return value before
    // and after the extraction (a parameter is a copy — without the return
    // plumbing the write would be silently lost).
    const withMain = (text: string): string =>
      `${text}\n\nfn main() -> i32 { report(3, 4) }\n`;
    const before = await run(withMain(EXTRACT_SRC));
    const after = await run(withMain(edited));
    assert.equal(before.ok, true, JSON.stringify(before));
    assert.equal(after.ok, true, JSON.stringify(after));
    assert.equal(before.stdout, after.stdout, "the extraction keeps the program's stdout");
    assert.equal(before.value, after.value, "the extraction keeps the program's return value");
  });

  it("returns one escaped binding, spelling `let mut` when the binding is mutable", () => {
    const h = createHarness();
    const uri = "file:///workspace/extract2.rho";
    h.open(uri, EXTRACT_SRC);

    // Select `let label .. scaled = scaled + width;` — `scaled` escapes and
    // is written again after the selection.
    const start = positionOf(EXTRACT_SRC, "let label");
    const endPos = {
      line: positionOf(EXTRACT_SRC, "scaled = scaled + width;").line,
      character: "  scaled = scaled + width;".length,
    };
    const action = actionOfKind(h, uri, { start, end: endPos }, "refactor.extract");
    assert.ok(action !== undefined);
    const edited = applyEdits(EXTRACT_SRC, action.edit.changes[uri]!);
    assert.match(
      edited,
      /fn extractedFn\(area: i32, width: i32\) -> i32 \{\n  let label = area \+ width;\n  let mut scaled = label \* 2;\n  scaled = scaled \+ width;\n  scaled\n\}/,
      "the escaped binding becomes the fn's tail",
    );
    assert.match(edited, /  let mut scaled = extractedFn\(area, width\);/, "the call site re-declares the escapee, mut included");
    assertCompiles(edited, "the escaping extraction compiles");
  });

  it("extracts an element write through an outer array with a mut parameter, and the edited program runs the same", async () => {
    const { run } = await import("@play-rho/compiler");
    const h = createHarness();
    const uri = "file:///workspace/extract-index-write.rho";
    const src = [
      "fn fill(mut xs: Array[i32]) -> i32 {",
      "  xs[0] = 9;",
      "  xs[0]",
      "}",
      "",
      "fn main() -> i32 {",
      "  let mut xs: Array[i32] = Array.new(2, 0);",
      "  fill(xs)",
      "}",
      "",
    ].join("\n");
    h.open(uri, src);

    // Select `xs[0] = 9;` — a write through a place: the object joins the
    // parameters (spelled mut, the language's own index-write law) and the
    // element write lands in the object the caller still references, so no
    // return plumbing is needed.
    const start = positionOf(src, "xs[0] = 9;");
    const endPos = {
      line: start.line,
      character: "  xs[0] = 9;".length,
    };
    const action = actionOfKind(h, uri, { start, end: endPos }, "refactor.extract");
    assert.ok(action !== undefined, "expected an extract action");
    const edited = applyEdits(src, action.edit.changes[uri]!);
    assert.match(
      edited,
      /fn extractedFn\(mut xs: Array\[i32\]\) \{\n  xs\[0\] = 9;\n\}\n\nfn fill/,
      "the place write's object becomes a mut parameter, with no return plumbing",
    );
    assert.match(edited, /  extractedFn\(xs\);\n  xs\[0\]\n\}/, "the call site replaces the selection");
    assertCompiles(edited, "the extracted program compiles");

    // The write is observed: the run answers 9 before and after the extract.
    const before = await run(src);
    const after = await run(edited);
    assert.equal(before.ok, true, JSON.stringify(before));
    assert.equal(after.ok, true, JSON.stringify(after));
    assert.equal(before.value, after.value, "the element write is kept");
  });

  it("refuses a selection that rebinds an outer binding the rest of the fn reads alongside a declared escapee", () => {
    const h = createHarness();
    const uri = "file:///workspace/extract-two-escapes.rho";
    const src = [
      "fn work(n: i32) -> i32 {",
      "  let mut total = 0;",
      "  let bonus = n * 2;",
      "  total = bonus + n;",
      "  println(total + bonus);",
      "  total + bonus",
      "}",
      "",
    ].join("\n");
    h.open(uri, src);

    // Select `let bonus .. total = bonus + n;` — `bonus` is declared in the
    // selection and the rest of the fn reads it, and the selection rebinds
    // the outer `total` the tail reads: two escapes, no single return shape.
    const start = positionOf(src, "let bonus");
    const endPos = {
      line: positionOf(src, "total = bonus + n;").line,
      character: "  total = bonus + n;".length,
    };
    const resp = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start, end: endPos },
      context: { diagnostics: [] },
    });
    const actions = resp.result as CodeAction[];
    assert.equal(
      actions.find((a) => a.kind === "refactor.extract"),
      undefined,
      JSON.stringify(actions.map((a) => a.title)),
    );
  });

  it("returns the tail expression's value when the selection covers it", () => {
    const h = createHarness();
    const uri = "file:///workspace/extract3.rho";
    const src = [
      "fn score(x: i32) -> i32 {",
      "  let base = x * 2;",
      "  let bonus = base + 1;",
      "  bonus - base",
      "}",
    ].join("\n");
    h.open(uri, src);

    const start = positionOf(src, "let base");
    const endPos = {
      line: positionOf(src, "bonus - base").line,
      character: "  bonus - base".length,
    };
    const action = actionOfKind(h, uri, { start, end: endPos }, "refactor.extract");
    assert.ok(action !== undefined);
    const edited = applyEdits(src, action.edit.changes[uri]!);
    assert.match(
      edited,
      /fn extractedFn\(x: i32\) -> i32 \{\n  let base = x \* 2;\n  let bonus = base \+ 1;\n  bonus - base\n\}\n\nfn score\(x: i32\) -> i32 \{\n  extractedFn\(x\)\n\}/,
      "the tail flows through the call site without a semicolon",
    );
    assertCompiles(edited, "the tail extraction compiles");
  });

  it("refuses a selection that spans match arms, carries a return, or breaks an outer loop", () => {
    const h = createHarness();
    const uri = "file:///workspace/extract4.rho";
    const src = [
      "fn pick(x: i32) -> i32 {",
      "  let mut total = 0;",
      "  match x {",
      "    1 => {",
      "      total = total + 1;",
      "    }",
      "    2 => {",
      "      total = total + 2;",
      "    }",
      "    _ => 0",
      "  }",
      "  total",
      "}",
      "",
      "fn early(x: i32) -> i32 {",
      "  let a = x + 1;",
      "  if a > 2 {",
      "    return a;",
      "  }",
      "  a",
      "}",
      "",
      "fn loops(n: i32) -> i32 {",
      "  let mut hits = 0;",
      "  while n > 0 {",
      "    let inner = n * 2;",
      "    if inner > 4 {",
      "      break;",
      "    }",
      "    n = n - 1;",
      "  }",
      "  hits",
      "}",
    ].join("\n");
    h.open(uri, src);

    // Across the two match arms' bodies: starts in arm 1, ends in arm 2.
    const armStart = positionOf(src, "total = total + 1;");
    const armEnd = {
      line: positionOf(src, "total = total + 2;", "2 =>").line,
      character: "      total = total + 2;".length,
    };
    const across = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: armStart, end: armEnd },
      context: { diagnostics: [] },
    });
    assert.equal(
      (across.result as CodeAction[]).find(
        (a) => a.kind === "refactor.extract" && a.title.startsWith("Extract into function"),
      ),
      undefined,
      "a selection across match arms offers no extract function",
    );

    const retStart = positionOf(src, "let a = x + 1;");
    const retEnd = {
      line: positionOf(src, "return a;").line,
      character: "    return a;".length,
    };
    const withReturn = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: retStart, end: retEnd },
      context: { diagnostics: [] },
    });
    assert.equal(
      (withReturn.result as CodeAction[]).find((a) => a.kind === "refactor.extract"),
      undefined,
      "a selection with a return offers no extract",
    );

    // The `if inner > 4 { break; }` breaks the while OUTSIDE the selection.
    const brkStart = positionOf(src, "let inner = n * 2;");
    const brkEnd = {
      line: positionOf(src, "break;").line,
      character: "      break;".length,
    };
    const withBreak = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: brkStart, end: brkEnd },
      context: { diagnostics: [] },
    });
    assert.equal(
      (withBreak.result as CodeAction[]).find((a) => a.kind === "refactor.extract"),
      undefined,
      "a selection that breaks an outer loop offers no extract",
    );
  });

  it("refuses a partial statement and a selection reading `self`", () => {
    const h = createHarness();
    const uri = "file:///workspace/extract5.rho";
    const src = [
      "struct Point { x: i32, y: i32 }",
      "",
      "impl Point {",
      "  fn sum(self) -> i32 {",
      "    let doubled = self.x * 2;",
      "    doubled + self.y",
      "  }",
      "}",
    ].join("\n");
    h.open(uri, src);

    // Half of one statement: from inside the initializer to the line's end.
    const partial = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: positionOf(src, "self.x * 2"), end: { line: positionOf(src, "self.x * 2").line, character: "    let doubled = self.x * 2;".length } },
      context: { diagnostics: [] },
    });
    assert.equal(
      (partial.result as CodeAction[]).find((a) => a.kind === "refactor.extract"),
      undefined,
      "a partial statement offers no extract",
    );

    // The selection reads `self`.
    const selfStart = positionOf(src, "let doubled");
    const selfEnd = {
      line: positionOf(src, "let doubled").line,
      character: "    let doubled = self.x * 2;".length,
    };
    const withSelf = h.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: selfStart, end: selfEnd },
      context: { diagnostics: [] },
    });
    assert.equal(
      (withSelf.result as CodeAction[]).find((a) => a.kind === "refactor.extract"),
      undefined,
      "a selection reading self offers no extract",
    );
  });

  it("spells a mut parameter for a builtin mutator on the free read, and the result compiles", () => {
    const h = createHarness();
    const uri = "file:///workspace/extract6.rho";
    const src = [
      "fn collect(n: i32) -> i32 {",
      "  let mut xs: Array[i32] = [];",
      "  for i in 0..n {",
      "    xs.push(i);",
      "  }",
      "  xs.len()",
      "}",
    ].join("\n");
    h.open(uri, src);

    const start = positionOf(src, "for i in 0..n");
    const endPos = {
      line: positionOf(src, "xs.push(i);").line + 1,
      character: "  }".length,
    };
    const action = actionOfKind(h, uri, { start, end: endPos }, "refactor.extract");
    assert.ok(action !== undefined, "the loop extracts");
    const edited = applyEdits(src, action.edit.changes[uri]!);
    assert.match(edited, /fn extractedFn\(n: i32, mut xs: Array\[i32\]\) \{/, "the push marks the parameter mut, in first-use order");
    assert.match(edited, /  extractedFn\(n, xs\);/);
    assertCompiles(edited, "the mut-parameter extraction compiles");
  });
});

// ---------------------------------------------------------------------------
// Extract variable
// ---------------------------------------------------------------------------

describe("extract variable", () => {
  it("extracts the selected expression into a let above its statement; the result compiles", () => {
    const h = createHarness();
    const uri = "file:///workspace/extractvar.rho";
    const src = [
      "fn scaled(x: i32) -> i32 {",
      "  let base = x * 2;",
      "  base + 10",
      "}",
    ].join("\n");
    h.open(uri, src);

    const start = positionOf(src, "base + 10");
    const endPos = {
      line: positionOf(src, "base + 10").line,
      character: "  base + 10".length,
    };
    const action = variableActionOf(h, uri, { start, end: endPos });
    assert.ok(action !== undefined, "expected an extract-variable action");
    assert.match(action.title, /Extract into variable 'extracted'/);
    assert.equal(action.edit.changes[uri]!.length, 2);

    const edited = applyEdits(src, action.edit.changes[uri]!);
    assert.match(
      edited,
      /  let base = x \* 2;\n  let extracted = base \+ 10;\n  extracted\n\}/,
      "the new let takes the statement's line and indentation, the use becomes the name",
    );
    assertCompiles(edited, "the extracted variable compiles");
  });

  it("takes the expression around a caret too — the operator's innermost cover", () => {
    const h = createHarness();
    const uri = "file:///workspace/extractvar2.rho";
    const src = [
      "fn scaled(x: i32) -> i32 {",
      "  let base = x * 2;",
      "  base + 10",
      "}",
    ].join("\n");
    h.open(uri, src);

    // The caret sits on the `+`: the idents either side are smaller covers,
    // so the expression the operator joins is what extracts.
    const caret = positionOf(src, "+ 10");
    const action = actionOfKind(h, uri, at(caret), "refactor.extract");
    assert.ok(action !== undefined, "a caret on the operator extracts the whole expression");
    const edited = applyEdits(src, action.edit.changes[uri]!);
    assert.match(edited, /  let extracted = base \+ 10;\n  extracted\n\}/);
    assertCompiles(edited, "the caret extraction compiles");
  });

  it("numbers the name past a binding the fn already declares", () => {
    const h = createHarness();
    const uri = "file:///workspace/extractvar3.rho";
    const src = [
      "fn collide(x: i32) -> i32 {",
      "  let extracted = x + 1;",
      "  extracted * 2",
      "}",
    ].join("\n");
    h.open(uri, src);

    const start = positionOf(src, "extracted * 2");
    const endPos = {
      line: positionOf(src, "extracted * 2").line,
      character: "  extracted * 2".length,
    };
    const action = variableActionOf(h, uri, { start, end: endPos });
    assert.ok(action !== undefined);
    assert.match(action.title, /Extract into variable 'extracted2'/, "the taken name is numbered");
    const edited = applyEdits(src, action.edit.changes[uri]!);
    assert.match(edited, /  let extracted2 = extracted \* 2;\n  extracted2\n\}/);
    assertCompiles(edited, "the numbered extraction compiles");
  });

  it("lands inside a nested block at the block's own indentation, and compiles", () => {
    const h = createHarness();
    const uri = "file:///workspace/extractvar4.rho";
    const src = [
      "fn nested(x: i32) -> i32 {",
      "  let mut total = 0;",
      "  if x > 0 {",
      "    total = x * 3;",
      "  }",
      "  total",
      "}",
    ].join("\n");
    h.open(uri, src);

    // The selection is exactly `x * 3` — one expression inside the block, so
    // the whole `if` (which also covers a wider selection) is not it.
    const start = positionOf(src, "x * 3");
    const endPos = { line: start.line, character: start.character + "x * 3".length };
    const action = variableActionOf(h, uri, { start, end: endPos });
    assert.ok(action !== undefined, "an expression inside an if block extracts");
    const edited = applyEdits(src, action.edit.changes[uri]!);
    assert.match(
      edited,
      /  if x > 0 \{\n    let extracted = x \* 3;\n    total = extracted;\n  \}/,
      "the let takes the inner block's indentation",
    );
    assertCompiles(edited, "the nested extraction compiles");
  });

  it("refuses when a read is only visible through the enclosing pattern or statement", () => {
    const h = createHarness();
    const uri = "file:///workspace/extractvar5.rho";
    const src = [
      "fn choose(opt: Option[i32]) -> i32 {",
      "  let fallback = 0;",
      "  match opt {",
      "    Option.Some(v) => v + 1,",
      "    Option.None => fallback,",
      "  }",
      "}",
    ].join("\n");
    h.open(uri, src);

    // `v` is the arm pattern's binding: above the match it does not exist,
    // so the moved initializer would read a name that is not there.
    const start = positionOf(src, "v + 1");
    const endPos = {
      line: positionOf(src, "v + 1").line,
      character: "    Option.Some(v) => v + 1,".length - 1,
    };
    const action = variableActionOf(h, uri, { start, end: endPos });
    assert.equal(action, undefined, "a read bound by the arm pattern offers no extract variable");
  });
});
