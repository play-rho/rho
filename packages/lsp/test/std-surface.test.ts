import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LspServer,
  type CodeAction,
  type CompletionItem,
  type LspDiagnostic,
  type LspPosition,
  type LspTextEdit,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";
import { declareStdDependency, STD_UNITS_ROOT } from "./std-fixture.js";

/**
 * The module-surface editor experience: `mod.` completes an imported
 * project module's pub exports (and a qualified enum's variants), the
 * builtin std units complete through the server's disk hook even before
 * their import exists, a module name that fails to resolve gets the
 * `import "std/<name>";` fix, and the top code action carries
 * `isPreferred` for the lightbulb. Everything runs through the real server
 * over real files, and every fix proves itself by being applied and
 * re-checked clean.
 */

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

/** The caret position just after `needle`'s first occurrence. */
function after(source: string, needle: string): LspPosition {
  const offset = source.indexOf(needle);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset + needle.length).split("\n");
  return {
    line: lines.length - 1,
    character: lines[lines.length - 1]!.length,
  };
}

/** One TextEdit applied over the source, last first. */
function applyEdits(source: string, edits: LspTextEdit[]): string {
  const at = (p: LspPosition): number => {
    let offset = 0;
    for (let line = 0; line < p.line; line++) offset = source.indexOf("\n", offset) + 1;
    return offset + p.character;
  };
  const ordered = [...edits].sort((a, b) => at(b.range.start) - at(a.range.start));
  let result = source;
  for (const edit of ordered) {
    result =
      result.slice(0, at(edit.range.start)) + edit.newText + result.slice(at(edit.range.end));
  }
  return result;
}

/** The code actions over `needle`'s line, with the published diagnostics echoed. */
function actionsOver(
  h: Harness,
  uri: string,
  source: string,
  needle: string,
): CodeAction[] {
  const line = source.split("\n").findIndex((text) => text.includes(needle));
  assert.ok(line >= 0, `fixture must contain '${needle}'`);
  const published = h.lastDiagnostics(uri)!;
  const lineDiagnostics = published.diagnostics.filter((d) => d.range.start.line === line);
  return h.request("textDocument/codeAction", {
    textDocument: { uri },
    range: { start: { line, character: 0 }, end: { line, character: 400 } },
    context: { diagnostics: lineDiagnostics },
  }) as CodeAction[];
}

const VEC_MODULE = [
  "pub fn make(x: i32, y: i32) -> i32 {",
  "  x + y",
  "}",
  "pub fn bytes() -> Bytes {",
  "  Bytes.new()",
  "}",
  "pub struct Vec3 { x: i32, y: i32, z: i32 }",
  "pub enum Color { Red, Green }",
  "pub trait Shape { fn area(self) -> i32; }",
  "fn hidden() -> i32 { 0 }",
  "",
].join("\n");

describe("module-surface completions for project modules", () => {
  it("a `vec.` position offers the imported module's pub exports with signatures", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-surface-"));
    try {
      writeFileSync(join(dir, "vec.rho"), VEC_MODULE);
      const mainPath = join(dir, "main.rho");
      const source = ['import "vec";', "", "fn main() -> i32 {", "  vec.", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        // The two-space prefix keeps the caret out of the import string's
        // "vec.rho", which also contains the needle's first three characters.
        position: after(source, "  vec."),
      }) as CompletionItem[];

      const labels = items.map((item) => item.label);
      assert.ok(labels.includes("make"), `the pub fns surface: ${labels.join(", ")}`);
      assert.ok(labels.includes("bytes"), "every pub fn surfaces");
      assert.ok(labels.includes("Vec3"), "the pub struct surfaces");
      assert.ok(labels.includes("Color"), "the pub enum surfaces");
      assert.ok(labels.includes("Shape"), "the pub trait surfaces");
      assert.ok(!labels.includes("hidden"), "a non-pub fn is not the module's surface");
      assert.deepEqual(
        [...new Set(labels)],
        labels,
        "one item per export — no duplicate roots",
      );

      const make = items.find((item) => item.label === "make")!;
      assert.equal(make.kind, 3 /* Function */);
      assert.match(make.detail ?? "", /fn vec.make\(x: i32, y: i32\) -> i32/, `got: ${make.detail}`);
      const vec3 = items.find((item) => item.label === "Vec3")!;
      assert.equal(vec3.kind, 22 /* Struct */);
      assert.match(vec3.detail ?? "", /x: i32/, "the struct's fields show");
      const shape = items.find((item) => item.label === "Shape")!;
      assert.equal(shape.kind, 8 /* Interface */);
      assert.match(shape.detail ?? "", /fn area\(self\) -> i32/, "the trait's signature shows");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a qualified enum completes its variants (`vec.Color.`)", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-surface-enum-"));
    try {
      writeFileSync(join(dir, "vec.rho"), VEC_MODULE);
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "vec";',
        "",
        "fn main() -> i32 {",
        "  let c = vec.Color.",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "vec.Color."),
      }) as CompletionItem[];

      const labels = items.map((item) => item.label);
      assert.deepEqual(labels.sort(), ["Green", "Red"], `the variants: ${labels.join(", ")}`);
      assert.equal(items[0]!.kind, 20 /* EnumMember */);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an unimported project module and a plain position answer the general list, not a surface", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-surface-neg-"));
    try {
      writeFileSync(join(dir, "vec.rho"), VEC_MODULE);
      const mainPath = join(dir, "main.rho");
      // No import of vec: `vec.` is not a module surface (the checker says
      // unknown enum), so the general list answers.
      const source = ["fn main() -> i32 {", "  vec.", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "vec."),
      }) as CompletionItem[];
      assert.deepEqual(
        items.filter((item) => item.label === "make"),
        [],
        "an unimported sibling is not completed as a module surface",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("module-surface completions for builtin std units", () => {
  it("a `json.` position offers the unit's exports before any import exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-std-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const source = ["fn main() -> i32 {", "  json.", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "json."),
      }) as CompletionItem[];

      const labels = items.map((item) => item.label);
      assert.ok(labels.includes("parse"), `the parser surfaces: ${labels.join(", ")}`);
      assert.ok(labels.includes("obj"), "the constructor surfaces");
      // The method-sugar migration moved serialize/equal (and the getters)
      // into `impl Json` blocks: a method needs a receiver, so the module
      // qualifier legitimately offers the free surface only — the methods
      // answer on a Json value's dot, not on `json.`.
      assert.ok(!labels.includes("serialize"), "the serializer is a Json method, not a qualified fn");
      assert.ok(!labels.includes("equal"), "the equality is a Json method, not a qualified fn");
      assert.ok(!labels.includes("writeJson"), "a non-pub fn is not the unit's surface");
      const parse = items.find((item) => item.label === "parse")!;
      assert.equal(parse.kind, 3 /* Function */);
      assert.match(
        parse.detail ?? "",
        /fn parse\(doc: Bytes\)/,
        `the signature is the unit's own: ${parse.detail}`,
      );
      const json = items.find((item) => item.label === "Json")!;
      assert.equal(json.kind, 13 /* Enum */);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an `env.` position offers the program environment's surface", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-std-env-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const source = ['import "std/env";', "", "fn main() -> i32 {", "  env.", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "env."),
      }) as CompletionItem[];

      const labels = items.map((item) => item.label);
      // std/env's whole surface: the four functions the unit documents, the
      // host externs staying private to the unit.
      for (const name of ["args", "env", "has", "envAll"]) {
        assert.ok(labels.includes(name), `${name} surfaces: ${labels.join(", ")}`);
        assert.ok(!labels.includes(`${name}Host`), `the extern spelling stays private (${name})`);
      }
      assert.ok(!labels.includes("envArgCount"), "the externs are not the unit's surface");
      const args = items.find((item) => item.label === "args")!;
      assert.equal(args.kind, 3 /* Function */);
      // The unit is imported, so the checker's project tables answer: the
      // signature spells the module-qualified name, the same convention an
      // imported project module's dot completion keeps.
      assert.match(
        args.detail ?? "",
        /fn env\.args\(\) -> Array\[string\]/,
        `the signature is the unit's own: ${args.detail}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the prose guard holds for the std path: a request inside a comment answers nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-std-prose-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const source = ["fn main() -> i32 {", "  // json. is great", "  0", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "json"),
      }) as CompletionItem[];
      assert.deepEqual(items, [], "comment prose completes to nothing");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the std-tier import fixes", () => {
  it("an unimported `json.` use gets `import \"std/json\";` and the program compiles after", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-stdfix-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        "fn main() -> i32 {",
        "  let v = json.parse(Bytes.new());",
        "  let n = json.Json.Null;",
        "  let d = n.depth();",
        "  d",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      assert.ok(
        h.lastDiagnostics(uri)!.diagnostics.some(
          (d) =>
            d.message.includes("unknown name 'json'") &&
            d.message.includes("std/json exists but is not imported"),
        ),
        "the forgotten-import diagnostic publishes with the pointed message",
      );
      const actions = actionsOver(h, uri, source, "json.parse");
      const fix = actions.find((action) => action.title === 'Import "std/json"');
      assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
      const edits = fix!.edit.changes[uri]!;
      // One edit: the import line. The use sites are already qualified.
      assert.equal(edits.length, 1);
      const fixed = applyEdits(source, edits);
      assert.match(fixed, /^import "std\/json";\n/, "the import lands at the top, exact spelling, no extension");
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: fixed }],
      });
      assert.deepEqual(
        h.lastDiagnostics(uri)!.diagnostics,
        [],
        "the imported program re-checks clean against the real std unit",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a sibling file whose stem is the module name wins over the std unit", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-stdfix-sib-"));
    declareStdDependency(dir);
    try {
      writeFileSync(join(dir, "json.rho"), "pub fn local() -> i32 {\n  1\n}\n");
      const mainPath = join(dir, "main.rho");
      const source = ["fn main() -> i32 {", "  json.local()", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const actions = actionsOver(h, uri, source, "json.local");
      const fix = actions.find((action) => action.title === 'Import "json"');
      assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
      const fixed = applyEdits(source, fix!.edit.changes[uri]!);
      assert.match(fixed, /^import "json\";\n/, "the project-relative import wins");
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: fixed }],
      });
      assert.deepEqual(h.lastDiagnostics(uri)!.diagnostics, [], "the sibling import resolves");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an imported module's member typo and a declared enum's variant typo get no import fix", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-stdfix-neg-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const imported = [
        'import "std/json";',
        "",
        "fn main() -> i32 {",
        "  json.nope()",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, imported);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, imported);
      assert.ok(
        h.lastDiagnostics(uri)!.diagnostics.some((d) => d.message.includes("json.nope")),
        "the member typo publishes",
      );
      assert.deepEqual(
        actionsOver(h, uri, imported, "json.nope").filter((a) => a.title.startsWith("Import")),
        [],
        "the module resolves; the member does not — no import repairs it",
      );

      const typo = ["enum Json { Red }", "fn main() -> i32 {", "  let x = Json.Redd;", "  0", "}", ""].join("\n");
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: typo }],
      });
      assert.ok(
        h.lastDiagnostics(uri)!.diagnostics.some((d) => d.message.includes("no variant")),
        "the variant typo publishes",
      );
      assert.deepEqual(
        actionsOver(h, uri, typo, "Json.Redd").filter((a) => a.title.startsWith("Import")),
        [],
        "a declared enum's typo is not a missing module",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an unresolved `import \"json\";` re-spells the path `std/json`, and the import resolves", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-stdfix-path-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const source = ['import "json";', "", "fn main() -> i32 {", "  let n = json.Json.Null;", "  n.depth()", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      assert.ok(
        h.lastDiagnostics(uri)!.diagnostics.some((d) => d.message.startsWith("cannot resolve import 'json'")),
        "the unresolved import publishes",
      );
      const actions = actionsOver(h, uri, source, '"json"');
      const fix = actions.find((action) => action.title === 'Import "std/json"');
      assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
      const edits = fix!.edit.changes[uri]!;
      const fixed = applyEdits(source, edits);
      assert.match(fixed, /^import "std\/json";\n/, "the path is re-spelled exactly, no extension");
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: fixed }],
      });
      assert.deepEqual(
        h.lastDiagnostics(uri)!.diagnostics,
        [],
        "the re-spelled import resolves against the toolchain's std",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a std-routed missing unit and a stem that names no unit refuse the path fix", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-stdfix-pathneg-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const source = ['import "std/ghost";', "", "fn main() -> i32 {", "  0", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.ok(
        h.lastDiagnostics(uri)!.diagnostics.some((d) =>
          d.message.startsWith("cannot resolve import 'std/ghost'"),
        ),
        "the missing unit publishes",
      );
      assert.deepEqual(
        actionsOver(h, uri, source, '"std/ghost"').filter((a) => a.title.startsWith("Import")),
        [],
        "the unit is missing, not misspelled — no path rewrite",
      );

      const bare = ['import "ghost";', "", "fn main() -> i32 {", "  0", "}", ""].join("\n");
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: bare }],
      });
      assert.ok(
        h.lastDiagnostics(uri)!.diagnostics.some((d) =>
          d.message.startsWith("cannot resolve import 'ghost'"),
        ),
      );
      assert.deepEqual(
        actionsOver(h, uri, bare, '"ghost"').filter((a) => a.title.startsWith("Import")),
        [],
        "no unit is named ghost",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the preferred code action", () => {
  it("the top action carries isPreferred, and exactly one action does", () => {
    const h = createHarness();
    // A trait impl with both a missing method (the pinned-first action) and a
    // naming warning on the same range-bearing line: the impl action leads.
    const uri = "file:///workspace/preferred.rho";
    const source = [
      "trait Payable {",
      "  fn total(self) -> i32;",
      "}",
      "struct order { id: i32 }",
      "impl Payable for order {",
      "}",
      "",
    ].join("\n");
    h.open(uri, source);
    const published = h.lastDiagnostics(uri)!.diagnostics;
    assert.ok(published.some((d) => d.code === "W0002"), "the naming warning publishes");
    const actions = h.request("textDocument/codeAction", {
      textDocument: { uri },
      // The range covers the warning's line (the type used in the impl
      // header) and the impl itself: both fixes answer.
      range: { start: { line: 3, character: 0 }, end: { line: 5, character: 1 } },
      context: { diagnostics: published },
    }) as CodeAction[];
    assert.ok(actions.length >= 2, `several actions: ${actions.map((a) => a.title).join(" | ")}`);
    assert.match(actions[0]!.title, /^Implement the 1 missing Payable method$/);
    assert.equal(actions[0]!.isPreferred, true, "the impl action is the lightbulb's default");
    assert.equal(
      actions.filter((a) => a.isPreferred === true).length,
      1,
      "exactly one preferred action",
    );
    // The rename fix names the type-position occurrence too: `impl Payable
    // for order` renames with the declaration.
    const rename = actions.find((action) => action.title === "Rename to 'Order'");
    assert.ok(rename !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const renameEdits = rename!.edit.changes[uri]!;
    assert.equal(renameEdits.length, 2, "the declaration and the impl header");
    const renamed = applyEdits(source, renameEdits);
    assert.ok(renamed.includes("struct Order { id: i32 }"), `the type renames: ${renamed}`);
    assert.ok(renamed.includes("impl Payable for Order"), "the type position renames");
  });

  it("a lone rename fix is the preferred one", () => {
    const h = createHarness();
    const uri = "file:///workspace/preferred-rename.rho";
    const source = ["fn main() -> i32 {", "  let bad_name = 1;", "  bad_name", "}", ""].join("\n");
    h.open(uri, source);
    const actions = actionsOver(h, uri, source, "bad_name");
    const fix = actions.find((action) => action.title === "Rename to 'badName'");
    assert.ok(fix !== undefined);
    assert.equal(fix.isPreferred, true);
    assert.equal(actions.filter((a) => a.isPreferred === true).length, 1);
  });
});

/**
 * Hover and dot completion over imported units: a qualified fn's hover
 * carries the declaring file's doc comment (a std unit's `///` block, a
 * project module's `//` run) above its signature, and a dot on a value
 * offers — beneath the receiver's own methods — the imported modules' free
 * functions whose first parameter accepts the receiver, spelled as the full
 * callable form with the receiver as the first argument. The discovery
 * surface for the method-style call law: picking `text.split` after `s.`
 * writes `text.split(s, sep)` with the separator selected.
 */
describe("qualified hovers carry the declaring file's doc comment", () => {
  function hoverFence(value: string, label: string): string {
    const fence = /```rho\r?\n([^]*?)\r?\n```/.exec(value);
    assert.ok(fence !== null, `hover has a rho fence for ${label}: ${value}`);
    return fence[1]!;
  }

  it("a std fn's hover shows the unit's doc comment above the signature", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-stddoc-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "std/text";',
        "",
        "fn main() -> i32 {",
        '  let parts = text.split("a,b", ",");',
        "  println(parts[0]);",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const resp = h.request("textDocument/hover", {
        textDocument: { uri },
        position: after(source, "text.split"),
      }) as { contents: { value: string } } | null;
      assert.ok(resp !== null, "the qualified std fn hovers");
      assert.match(
        hoverFence(resp.contents.value, "text.split"),
        /fn text.split\(s: string, sep: string\) -> Array\[string\]/,
      );
      assert.match(
        resp.contents.value,
        /Split `s` on every occurrence/,
        "the unit's /// doc comment renders under the signature",
      );
      assert.match(resp.contents.value, /\*\*Example\*\*/, "the doc's sections render as bold headings");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a project module's doc-commented fn hovers with its doc; an undocumented one stays bare", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-doclib-"));
    declareStdDependency(dir);
    try {
      writeFileSync(
        join(dir, "lib.rho"),
        [
          "/// Adds two numbers, the project way.",
          "pub fn add(a: i32, b: i32) -> i32 {",
          "  a + b",
          "}",
          "pub fn plain(a: i32, b: i32) -> i32 {",
          "  a - b",
          "}",
          "",
        ].join("\n"),
      );
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "lib";',
        "",
        "fn main() -> i32 {",
        "  let a = lib.add(1, 2);",
        "  let b = lib.plain(1, 2);",
        "  println(a + b);",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const addHover = h.request("textDocument/hover", {
        textDocument: { uri },
        position: after(source, "lib.add"),
      }) as { contents: { value: string } } | null;
      assert.ok(addHover !== null);
      assert.match(addHover.contents.value, /Adds two numbers, the project way\./);
      const plainHover = h.request("textDocument/hover", {
        textDocument: { uri },
        position: after(source, "lib.plain"),
      }) as { contents: { value: string } } | null;
      assert.ok(plainHover !== null);
      assert.match(
        hoverFence(plainHover.contents.value, "lib.plain"),
        /fn lib.plain\(a: i32, b: i32\) -> i32/,
      );
      assert.doesNotMatch(
        plainHover.contents.value,
        /the project way/,
        "a fn without a doc comment invents none",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("dot completion offers the imported units' callable fns", () => {
  it("a string receiver lists text. fns below its methods, inserted as the full call", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-dotstd-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "std/text";',
        "",
        "fn main() -> i32 {",
        '  let s = "a,b";',
        "  let parts = s.",
        "  println(parts);",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "s."),
      }) as CompletionItem[];

      const labels = items.map((item) => item.label);
      assert.ok(labels.includes("text.split"), `the callable std fns surface: ${labels.join(", ")}`);
      assert.ok(labels.includes("len"), "the receiver's own methods stay");
      assert.ok(
        labels.indexOf("len") < labels.indexOf("text.split"),
        "the receiver's methods list before the callable fns",
      );
      assert.ok(
        items.every((item) => !item.label.startsWith("text.") || (item.sortText ?? "").startsWith("~")),
        "the std fns rank after every plain-labeled method",
      );
      const split = items.find((item) => item.label === "text.split")!;
      assert.equal(split.kind, 3 /* Function */);
      assert.equal(split.filterText, "split", "the bare name matches the typed prefix");
      assert.match(
        split.detail ?? "",
        /fn text.split\(s: string, sep: string\) -> Array\[string\]/,
        `the fn's own signature: ${split.detail}`,
      );
      assert.equal(split.insertTextFormat, 2 /* snippet */);
      assert.equal(
        split.insertText,
        "text.split(s, ${1:sep})$0",
        "the receiver is the written first argument, the rest are tab stops",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the typed prefix filters the callable fns by their bare names", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-dotfilter-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "std/text";',
        "",
        "fn main() -> i32 {",
        '  let s = "a,b";',
        "  let parts = s.sp",
        "  println(parts);",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "s.sp"),
      }) as CompletionItem[];
      // std/text carries the `split` spellings the prefix matches —
      // splitWhitespace arrived with the 1.7 parsing conveniences,
      // splitN/splitOnce with the 1.9 limited seam forms — and the
      // filter works on bare names, so all four surface.
      assert.deepEqual(items.map((item) => item.label), [
        "text.split",
        "text.splitN",
        "text.splitOnce",
        "text.splitWhitespace",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an array receiver gets the iter fns with its element substituted", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-dotarr-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "std/iter";',
        "",
        "fn main() -> i32 {",
        "  let mut xs = Array.new[string]();",
        "  let n = xs.",
        "  println(n);",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "xs."),
      }) as CompletionItem[];
      const labels = items.map((item) => item.label);
      assert.ok(labels.includes("iter.map"), `the generic iter fns surface: ${labels.join(", ")}`);
      const map = items.find((item) => item.label === "iter.map")!;
      assert.match(
        map.detail ?? "",
        /xs: Array\[string\]/,
        `the receiver's element substitutes into the shown signature: ${map.detail}`,
      );
      // The sums' zero-of-T merge made iter.sum generic over Zero + Add
      // (the string zero is ""), so the Array[string] receiver takes it —
      // the pre-merge concrete Array[i32] spelling refused it, and the
      // element substitution reads the same on both faces.
      assert.ok(labels.includes("iter.sum"), `the generic sum surfaces: ${labels.join(", ")}`);
      const sum = items.find((item) => item.label === "iter.sum")!;
      assert.match(
        sum.detail ?? "",
        /xs: Array\[string\]/,
        `the receiver's element substitutes into sum's signature: ${sum.detail}`,
      );
      assert.ok(
        !labels.some((label) => label.startsWith("math.")),
        "an unimported unit's fns stay out",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a fn whose first parameter cannot take the receiver never surfaces", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-dotrefuse-"));
    declareStdDependency(dir);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "std/math";',
        'import "std/text";',
        "",
        "fn main() -> i32 {",
        '  let s = "a,b";',
        "  let n = s.",
        "  println(n);",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "s."),
      }) as CompletionItem[];
      const labels = items.map((item) => item.label);
      // The scalar trio collapsed to one generic walk per name over the
      // ordering trait: string is Cmp (text.compare), so min/max/clamp take
      // a string receiver now — and every concrete f64-taking math fn still
      // refuses it.
      assert.deepEqual(
        labels.filter((label) => label.startsWith("math.")),
        ["math.min", "math.max", "math.clamp"],
        `the Cmp-generic trio takes a string receiver, the f64 fns refuse it: ${labels.join(", ")}`,
      );
      assert.ok(
        !labels.includes("math.sqrt"),
        "a concrete f64-taking fn refuses a string receiver",
      );
      assert.ok(
        !labels.includes("text.isAsciiDigit"),
        "a char-taking fn refuses a string receiver",
      );
      assert.ok(labels.includes("len"), "the string methods are the whole typed surface");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a project module's fn taking the type surfaces after a dot on that type", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-dotproj-"));
    declareStdDependency(dir);
    try {
      writeFileSync(
        join(dir, "lib.rho"),
        [
          "pub struct Vec3 { x: i32, y: i32, z: i32 }",
          "pub struct Meters { n: i32 }",
          "",
          "/// The vector's length, the free-function spelling.",
          "pub fn length(v: Vec3) -> i32 {",
          "  v.x + v.y + v.z",
          "}",
          "",
        ].join("\n"),
      );
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "lib";',
        "",
        "fn main() -> i32 {",
        "  let v = lib.Vec3 { x: 1, y: 2, z: 3 };",
        "  let n = v.le",
        "  println(n);",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "v.le"),
      }) as CompletionItem[];
      const length = items.find((item) => item.label === "lib.length");
      assert.ok(length !== undefined, `the fn taking Vec3 first surfaces: ${items.map((i) => i.label).join(", ")}`);
      assert.match(length.detail ?? "", /fn lib.length\(v: lib.Vec3\) -> i32/);
      assert.equal(length.insertText, "lib.length(v)$0", "the receiver fills the first argument");
      const others = items.filter((item) => item.label.startsWith("lib.") && item.label !== "lib.length");
      assert.deepEqual(others, [], "a fn taking another type stays out");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
