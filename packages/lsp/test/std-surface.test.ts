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
import { builtinStdRoot } from "@play-rho/cli/std";

/**
 * The module-surface editor experience: `mod::` completes an imported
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
  it("a `vec::` position offers the imported module's pub exports with signatures", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-surface-"));
    try {
      writeFileSync(join(dir, "vec.rho"), VEC_MODULE);
      const mainPath = join(dir, "main.rho");
      const source = ['import "vec.rho";', "", "fn main() -> i32 {", "  vec::", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "vec::"),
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
      assert.match(make.detail ?? "", /fn vec::make\(x: i32, y: i32\) -> i32/, `got: ${make.detail}`);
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

  it("a qualified enum completes its variants (`vec::Color::`)", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-surface-enum-"));
    try {
      writeFileSync(join(dir, "vec.rho"), VEC_MODULE);
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "vec.rho";',
        "",
        "fn main() -> i32 {",
        "  let c = vec::Color::",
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
        position: after(source, "vec::Color::"),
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
      // No import of vec: `vec::` is not a module surface (the checker says
      // unknown enum), so the general list answers.
      const source = ["fn main() -> i32 {", "  vec::", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "vec::"),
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
  it("a `json::` position offers the unit's exports before any import exists", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-std-"));
    try {
      const mainPath = join(dir, "main.rho");
      const source = ["fn main() -> i32 {", "  json::", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "json::"),
      }) as CompletionItem[];

      const labels = items.map((item) => item.label);
      assert.ok(labels.includes("parse"), `the parser surfaces: ${labels.join(", ")}`);
      assert.ok(labels.includes("serialize"), "the serializer surfaces");
      assert.ok(labels.includes("equal"), "the equality surfaces");
      assert.ok(!labels.includes("fail"), "a non-pub fn is not the unit's surface");
      const parse = items.find((item) => item.label === "parse")!;
      assert.equal(parse.kind, 3 /* Function */);
      assert.match(
        parse.detail ?? "",
        /fn parse\(text: Bytes\)/,
        `the signature is the unit's own: ${parse.detail}`,
      );
      const json = items.find((item) => item.label === "Json")!;
      assert.equal(json.kind, 13 /* Enum */);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the prose guard holds for the std path: a request inside a comment answers nothing", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-std-prose-"));
    try {
      const mainPath = join(dir, "main.rho");
      const source = ["fn main() -> i32 {", "  // json:: is great", "  0", "}", ""].join("\n");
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
  it("an unimported `json::` use gets `import \"std/json\";` and the program compiles after", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-stdfix-"));
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        "fn main() -> i32 {",
        "  let v = json::parse(Bytes.new());",
        "  let d = json::depth(json::Json::Null);",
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
      const actions = actionsOver(h, uri, source, "json::parse");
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
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-stdfix-sib-"));
    try {
      writeFileSync(join(dir, "json.rho"), "pub fn local() -> i32 {\n  1\n}\n");
      const mainPath = join(dir, "main.rho");
      const source = ["fn main() -> i32 {", "  json::local()", "}", ""].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, source);
      const actions = actionsOver(h, uri, source, "json::local");
      const fix = actions.find((action) => action.title === 'Import "json.rho"');
      assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
      const fixed = applyEdits(source, fix!.edit.changes[uri]!);
      assert.match(fixed, /^import "json\.rho";\n/, "the project-relative import wins");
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
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-stdfix-neg-"));
    try {
      const mainPath = join(dir, "main.rho");
      const imported = [
        'import "std/json";',
        "",
        "fn main() -> i32 {",
        "  json::nope()",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, imported);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, imported);
      assert.ok(
        h.lastDiagnostics(uri)!.diagnostics.some((d) => d.message.includes("json::nope")),
        "the member typo publishes",
      );
      assert.deepEqual(
        actionsOver(h, uri, imported, "json::nope").filter((a) => a.title.startsWith("Import")),
        [],
        "the module resolves; the member does not — no import repairs it",
      );

      const typo = ["enum Json { Red }", "fn main() -> i32 {", "  let x = Json::Redd;", "  0", "}", ""].join("\n");
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: typo }],
      });
      assert.ok(
        h.lastDiagnostics(uri)!.diagnostics.some((d) => d.message.includes("no variant")),
        "the variant typo publishes",
      );
      assert.deepEqual(
        actionsOver(h, uri, typo, "Json::Redd").filter((a) => a.title.startsWith("Import")),
        [],
        "a declared enum's typo is not a missing module",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an unresolved `import \"json\";` re-spells the path `std/json`, and the import resolves", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-stdfix-path-"));
    try {
      const mainPath = join(dir, "main.rho");
      const source = ['import "json";', "", "fn main() -> i32 {", "  json::depth(json::Json::Null)", "}", ""].join("\n");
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
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-stdfix-pathneg-"));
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
    assert.ok(published.some((d) => d.code === "W0201"), "the naming warning publishes");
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
