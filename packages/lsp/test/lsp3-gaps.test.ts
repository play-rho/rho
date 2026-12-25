import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LspServer,
  type CompletionItem,
  type DocumentLink,
  type FoldingRange,
  type LspPosition,
  type LspRange,
  type LspTextEdit,
  type PublishDiagnosticsParams,
  type SignatureHelp,
  type WorkspaceEdit,
  type WorkspaceSymbolInfo,
} from "../src/handlers.js";
import { symbolQueryMatches } from "../src/analysis/index.js";

/**
 * The gaps this server round closes, each driven through the real handlers:
 * signature help (overloads, the active parameter, qualified and method
 * callees), document links over import paths, folding ranges, the
 * auto-import completions over project files, rename and references that
 * reach the files importing the open document, workspace symbols over the
 * disk index, and the analysis generation guard.
 */

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  request: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
  change: (uri: string, version: number, text: string) => void;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
  publishCount: (uri: string) => number;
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
    change(uri: string, version: number, text: string): void {
      this.notify("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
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
    publishCount(uri: string): number {
      return notifications.filter(
        (n) =>
          n.method === "textDocument/publishDiagnostics" &&
          (n.params as PublishDiagnosticsParams).uri === uri,
      ).length;
    },
  };
}

/** The 0-based position of `needle`'s first occurrence at or after `from`. */
function positionOf(source: string, needle: string, from = 0): LspPosition {
  const offset = source.indexOf(needle, from);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

/** An offset -> LSP position helper for carets mid-line. */
function offsetPosition(source: string, offset: number): LspPosition {
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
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
    result = result.slice(0, at(edit.range.start)) + edit.newText + result.slice(at(edit.range.end));
  }
  return result;
}

// ---------------------------------------------------------------------------
// Signature help
// ---------------------------------------------------------------------------

const SIGNATURE_SOURCE = [
  "fn mix(a: i32) -> i32 {",
  "  a",
  "}",
  "",
  "fn mix(a: i32, b: i32, c: i32) -> i32 {",
  "  a + b + c",
  "}",
  "",
  "fn main() -> i32 {",
  "  let one = mix(1);",
  "  let three = mix(1, 2, 3);",
  "  one + three",
  "}",
  "",
].join("\n");

describe("signature help", () => {
  it("lists every overload with parameter spans and picks the arity that fits", () => {
    const h = createHarness();
    const uri = "file:///workspace/sig.rho";
    h.open(uri, SIGNATURE_SOURCE);

    // The caret right after the third argument: two overloads, the
    // three-parameter one active, the parameter under the caret highlighted
    // by its span inside the label.
    const caret = offsetPosition(SIGNATURE_SOURCE, SIGNATURE_SOURCE.indexOf("mix(1, 2, 3)") + "mix(1, 2, 3".length);
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: caret,
    }) as SignatureHelp;
    assert.equal(help.signatures.length, 2, "both overloads are listed");
    assert.deepEqual(
      help.signatures.map((s) => s.label),
      ["fn mix(a: i32) -> i32", "fn mix(a: i32, b: i32, c: i32) -> i32"],
      "declaration order",
    );
    assert.equal(help.activeSignature, 1, "the arity the argument count fits is active");
    assert.equal(help.activeParameter, 2, "the caret sits in the third argument");
    const active = help.signatures[help.activeSignature]!;
    assert.ok(active.parameters !== undefined && active.parameters.length === 3);
    const third = active.parameters[2]!.label;
    assert.deepEqual(
      active.label.slice(third[0], third[1]),
      "c: i32",
      "the parameter label span addresses the label string",
    );
    const first = active.parameters[0]!.label;
    assert.deepEqual(active.label.slice(first[0], first[1]), "a: i32");
  });

  it("follows the commas: the active parameter moves with the caret", () => {
    const h = createHarness();
    const uri = "file:///workspace/sig-commas.rho";
    h.open(uri, SIGNATURE_SOURCE);
    // The caret right after the first comma: argument slot 1, and the
    // arity-fitting overload is the three-parameter one.
    const caret = offsetPosition(SIGNATURE_SOURCE, SIGNATURE_SOURCE.indexOf("mix(1,") + "mix(1,".length);
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: caret,
    }) as SignatureHelp;
    assert.equal(help.signatures.length, 2);
    assert.equal(help.activeParameter, 1);
  });

  it("the completion hands off to signature help for an overloaded callee", () => {
    const h = createHarness();
    const uri = "file:///workspace/sig-handoff.rho";
    // The call is not written yet: the typed prefix is all the completion
    // sees, and the item's detail shows one member of the overload set.
    const draft = [
      "fn mix(a: i32) -> i32 {",
      "  a",
      "}",
      "",
      "fn mix(a: i32, b: i32, c: i32) -> i32 {",
      "  a + b + c",
      "}",
      "",
      "fn main() -> i32 {",
      "  let one = mi",
      "}",
      "",
    ].join("\n");
    h.open(uri, draft);
    const typedAt = draft.indexOf("let one = mi") + "let one = mi".length;
    const caret = offsetPosition(draft, typedAt);
    const items = h.request("textDocument/completion", {
      textDocument: { uri },
      position: caret,
    }) as CompletionItem[];
    const mix = items.find((item) => item.label === "mix");
    assert.ok(mix !== undefined, JSON.stringify(items.map((item) => item.label)));
    assert.match(mix.detail ?? "", /fn mix\(a: i32\)/, "the detail shows the callee's signature");

    // The editor inserts the picked name and the user opens the argument
    // list: signature help answers for the same callee, the overloads all
    // listed and the active one picked by the argument count.
    const picked = draft.replace("  let one = mi", "  let one = mix(");
    h.change(uri, 2, picked);
    const callAt = picked.indexOf("mix(", picked.indexOf("let one"));
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: offsetPosition(picked, callAt + "mix(".length),
    }) as SignatureHelp;
    assert.equal(help.signatures.length, 2, "both overloads follow the picked completion");
    assert.equal(help.activeSignature, 0, "no argument yet: the smallest arity is active");
    assert.equal(help.activeParameter, 0);

    // One argument in: the arity that fits two arguments (only the
    // three-parameter overload passes them) is the active signature.
    const filled = picked.replace("let one = mix(", "let one = mix(1, ");
    h.change(uri, 3, filled);
    const helpFilled = h.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: offsetPosition(filled, filled.indexOf("mix(1, ", filled.indexOf("let one")) + "mix(1, ".length),
    }) as SignatureHelp;
    assert.equal(helpFilled.signatures.length, 2);
    assert.equal(helpFilled.activeSignature, 1);
    assert.equal(helpFilled.activeParameter, 1);
  });

  it("resolves a qualified callee through the project tables", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-sig-"));
    try {
      writeFileSync(join(dir, "vec.rho"), "pub fn make(x: i32, y: i32) -> i32 {\n  x + y\n}\n");
      const mainPath = join(dir, "main.rho");
      const main = [
        'import "vec";',
        "",
        "fn main() -> i32 {",
        "  vec.make(1, 2)",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, main);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, main);
      const caret = offsetPosition(main, main.indexOf("vec.make(1, 2") + "vec.make(1, 2".length);
      const help = h.request("textDocument/signatureHelp", {
        textDocument: { uri },
        position: caret,
      }) as SignatureHelp;
      assert.equal(help.signatures.length, 1);
      assert.equal(help.signatures[0]!.label, "pub fn make(x: i32, y: i32) -> i32");
      assert.equal(help.activeParameter, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves a method call off the receiver's type, self hidden", () => {
    const h = createHarness();
    const uri = "file:///workspace/sig-method.rho";
    const source = [
      "fn main() -> i32 {",
      '  let s = "hi";',
      "  let c = s.charAt(0);",
      "  0",
      "}",
      "",
    ].join("\n");
    h.open(uri, source);
    const caret = offsetPosition(source, source.indexOf("s.charAt(0") + "s.charAt(0".length);
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: caret,
    }) as SignatureHelp;
    assert.equal(help.signatures.length, 1);
    assert.equal(help.signatures[0]!.label, "fn charAt(index: i32) -> Option[char]");
    assert.equal(help.activeParameter, 0);
  });

  it("answers null off a call and for an unresolvable callee", () => {
    const h = createHarness();
    const uri = "file:///workspace/sig-null.rho";
    const source = "fn main() -> i32 {\n  let x = 1;\n  x\n}\n";
    h.open(uri, source);
    assert.equal(
      h.request("textDocument/signatureHelp", {
        textDocument: { uri },
        position: positionOf(source, "let x"),
      }),
      null,
      "not inside any argument list",
    );
    const broken = "fn main() -> i32 {\n  ghost(1)\n}\n";
    h.change(uri, 2, broken);
    assert.equal(
      h.request("textDocument/signatureHelp", {
        textDocument: { uri },
        position: offsetPosition(broken, broken.indexOf("ghost(1") + "ghost(1".length),
      }),
      null,
      "the callee resolves to nothing",
    );
    // Strings and comments never count: a paren inside a string is not a call.
    const quoted = 'fn main() -> i32 {\n  let s = "f(x";\n  0\n}\n';
    h.change(uri, 3, quoted);
    assert.equal(
      h.request("textDocument/signatureHelp", {
        textDocument: { uri },
        position: positionOf(quoted, '"f(x"'),
      }),
      null,
    );
  });
});

// ---------------------------------------------------------------------------
// Document links
// ---------------------------------------------------------------------------

describe("document links", () => {
  it("links each resolvable import path to its file and skips the rest", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-links-"));
    try {
      writeFileSync(join(dir, "vec.rho"), "pub fn make(x: i32) -> i32 {\n  x\n}\n");
      const mainPath = join(dir, "main.rho");
      const main = [
        'import "vec";',
        'import "ghost";',
        "",
        "fn main() -> i32 {",
        "  vec.make(1)",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, main);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, main);

      const links = h.request("textDocument/documentLink", {
        textDocument: { uri },
      }) as DocumentLink[];
      assert.equal(links.length, 1, "the unresolved import gets no link");
      assert.equal(links[0]!.target, pathToFileURL(join(dir, "vec.rho")).href);
      assert.equal(links[0]!.tooltip, "vec");
      // The link covers the path string, not the whole line.
      const range = links[0]!.range;
      const lineText = main.split("\n")[range.start.line]!;
      assert.deepEqual(lineText.slice(range.start.character, range.end.character), '"vec"');

      assert.deepEqual(
        h.request("textDocument/documentLink", { textDocument: { uri: "file:///none.rho" } }),
        [],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("routes a dependency import through the manifest's roots", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-links-dep-"));
    try {
      mkdirSync(join(dir, "vendor", "geom"), { recursive: true });
      writeFileSync(join(dir, "rho.toml"), '[dependencies]\ngeom = "vendor/geom"\n');
      // The vendored route is a rho source package: its rho.toml opts it
      // into rho source consumption (the manifest-less shape refuses).
      writeFileSync(join(dir, "vendor", "geom", "rho.toml"), '[package]\nname = "geom"\nversion = "0.1.0"\nsource = "."\n');
      writeFileSync(join(dir, "vendor", "geom", "vec.rho"), "pub struct V3 { x: i32 }\n");
      const mainPath = join(dir, "main.rho");
      const main = [
        'import "geom/vec";',
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, main);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, main);
      const links = h.request("textDocument/documentLink", {
        textDocument: { uri },
      }) as DocumentLink[];
      assert.equal(links.length, 1);
      assert.equal(links[0]!.target, pathToFileURL(join(dir, "vendor", "geom", "vec.rho")).href);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Folding ranges
// ---------------------------------------------------------------------------

describe("folding ranges", () => {
  const FOLD_SOURCE = [
    "struct Order {",
    "  id: i32,",
    "  paid: bool,",
    "}",
    "",
    "enum Shade {",
    "  Dark,",
    "  Light,",
    "}",
    "",
    "fn main() -> i32 {",
    "  let o = Order { id: 1, paid: true };",
    "  o.id",
    "}",
    "",
    "trait Bill {",
    "  fn total(self) -> i32;",
    "}",
    "",
    "impl Bill for Order {",
    "  fn total(self) -> i32 {",
    "    self.id",
    "  }",
    "}",
    "",
    "fn tiny() -> i32 { 0 }",
    "",
  ].join("\n");

  function rangesOf(source: string, uri: string): FoldingRange[] {
    const h = createHarness();
    h.open(uri, source);
    return h.request("textDocument/foldingRange", { textDocument: { uri } }) as FoldingRange[];
  }

  it("folds every multi-line declaration body and skips one-liners", () => {
    const uri = "file:///workspace/fold.rho";
    const ranges = rangesOf(FOLD_SOURCE, uri);
    const has = (start: number, end: number): boolean =>
      ranges.some((r) => r.startLine === start && r.endLine === end);
    assert.ok(has(0, 3), "the struct body folds over its fields");
    assert.ok(has(5, 8), "the enum body folds over its variants");
    assert.ok(has(10, 13), "the function body folds over its braces");
    assert.ok(has(15, 17), "the trait's member region folds");
    assert.ok(has(19, 23), "the impl's member region folds");
    assert.ok(has(20, 22), "the impl method's body folds too");
    assert.ok(
      !ranges.some((r) => r.startLine === r.endLine),
      "a one-line declaration has nothing to fold",
    );
    // Sorted by start line, in document order.
    for (let i = 1; i < ranges.length; i++) {
      assert.ok(ranges[i - 1]!.startLine <= ranges[i]!.startLine);
    }
    assert.deepEqual(
      h_requestFoldingUnknown(),
      [],
      "an unknown document answers an empty list",
    );
  });

  function h_requestFoldingUnknown(): FoldingRange[] {
    const h = createHarness();
    return h.request("textDocument/foldingRange", {
      textDocument: { uri: "file:///none.rho" },
    }) as FoldingRange[];
  }
});

// ---------------------------------------------------------------------------
// Auto-import completions
// ---------------------------------------------------------------------------

describe("auto-import completions", () => {
  const DIR_FILES = {
    "vec.rho": [
      "pub fn make(x: i32, y: i32) -> i32 {",
      "  x + y",
      "}",
      "",
      "pub struct Cell {",
      "  value: i32,",
      "}",
      "",
      "fn private() -> i32 {",
      "  0",
      "}",
      "",
    ].join("\n"),
  };

  function projectWith(main: string): { dir: string; uri: string } {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-autoimp-"));
    for (const [name, source] of Object.entries(DIR_FILES)) {
      writeFileSync(join(dir, name), source);
    }
    const mainPath = join(dir, "main.rho");
    writeFileSync(mainPath, main);
    return { dir, uri: pathToFileURL(mainPath).href };
  }

  it("offers the sibling's pub exports below the in-file names and above the keywords", () => {
    const main = [
      "fn main() -> i32 {",
      "  let made = ma",
      "}",
      "",
    ].join("\n");
    const { dir, uri } = projectWith(main);
    try {
      const h = createHarness();
      h.open(uri, main);
      const caret = offsetPosition(main, main.indexOf("ma") + 2);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: caret,
      }) as CompletionItem[];

      const auto = items.find((item) => item.label === "make");
      assert.ok(auto !== undefined, JSON.stringify(items.map((i) => i.label)));
      assert.equal(auto.insertText, "vec.make", "the qualified spelling is the insert");
      assert.match(auto.detail ?? "", /vec — /, "the detail names the module");
      assert.match(auto.detail ?? "", /fn make\(x: i32, y: i32\) -> i32/, "and the signature");
      assert.equal(auto.filterText, "make");
      assert.ok(
        (auto.sortText ?? "").startsWith("3~"),
        `ranked below the standard library, above keywords: ${auto.sortText}`,
      );
      // The rank law, as the client compares sortText: the standard
      // library's matches sit above the auto-import (same tier digit, the
      // `~` sorts past every identifier character), the keywords below.
      const keyword = items.find((item) => item.label === "match");
      assert.ok(keyword !== undefined && keyword.sortText !== undefined,
        "a keyword matching the prefix is in the list");
      assert.ok(auto.sortText! < keyword.sortText!, "above the keywords");
      // The std-only law: the bare primitives (`map_set` and kin) match the
      // prefix but are never user surface, so the std tier above the
      // auto-import carries no `ma` entry here — the rank digit (3~) still
      // spells the tier law.
      assert.ok(
        items.every((item) => !item.label.startsWith("map_")),
        "a std-only primitive is never offered",
      );
      assert.ok(
        items.every((item) => item.label !== "Cell"),
        "the prefix decides: `ma` does not offer Cell",
      );
      assert.ok(
        items.every((item) => item.label !== "private"),
        "a non-pub sibling fn is never offered",
      );

      // The additional edit inserts the import line after the top of the
      // document; applying it leaves the use spelling reachable.
      const extra = auto.additionalTextEdits ?? [];
      assert.equal(extra.length, 1);
      const patched = applyEdits(main, extra);
      assert.match(patched, /^import "vec\";\n/, "the import lands at the top");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never offers a file the document already imports", () => {
    const main = [
      'import "vec";',
      "",
      "fn main() -> i32 {",
      "  let made = mak",
      "}",
      "",
    ].join("\n");
    const { dir, uri } = projectWith(main);
    try {
      const h = createHarness();
      h.open(uri, main);
      const caret = offsetPosition(main, main.indexOf("mak") + 3);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: caret,
      }) as CompletionItem[];
      assert.ok(
        items.every((item) => item.label !== "make" || item.insertText === undefined),
        "the already-imported module is not offered again",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("offers nothing without a typed prefix and nothing off real files", () => {
    const main = ["fn main() -> i32 {", "  let made = ", "}", ""].join("\n");
    const { dir, uri } = projectWith(main);
    try {
      const h = createHarness();
      h.open(uri, main);
      const caret = offsetPosition(main, main.indexOf("let made = ") + "let made = ".length);
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: caret,
      }) as CompletionItem[];
      // An auto-import is the one item carrying the import line as an
      // additional edit — the builtin sugar's `Array.new()` insert text has
      // always ridden the same dot, so the shape, not a character class,
      // is what this pins.
      assert.ok(items.every((item) => item.additionalTextEdits === undefined),
        "no auto-imports without a typed prefix");

      // A document that is not a file has no directory to search.
      const ghost = "file:///workspace/ghost.rho";
      h.open(ghost, main);
      const ghostItems = h.request("textDocument/completion", {
        textDocument: { uri: ghost },
        position: caret,
      }) as CompletionItem[];
      assert.ok(ghostItems.every((item) => item.additionalTextEdits === undefined));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Rename and references across the reverse imports
// ---------------------------------------------------------------------------

describe("rename and references across reverse imports", () => {
  function project(): { dir: string; libUri: string; mainUri: string; lib: string; main: string } {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-rev-"));
    const lib = [
      "pub fn helper(x: i32) -> i32 {",
      "  x + 1",
      "}",
      "",
      "fn inner() -> i32 {",
      "  helper(1)",
      "}",
      "",
    ].join("\n");
    const main = [
      'import "lib";',
      "",
      "fn main() -> i32 {",
      "  lib.helper(1) + lib.helper(2)",
      "}",
      "",
    ].join("\n");
    writeFileSync(join(dir, "lib.rho"), lib);
    writeFileSync(join(dir, "main.rho"), main);
    return {
      dir,
      libUri: pathToFileURL(join(dir, "lib.rho")).href,
      mainUri: pathToFileURL(join(dir, "main.rho")).href,
      lib,
      main,
    };
  }

  it("renaming a pub fn of the open file reaches its uses in the importers", () => {
    const { dir, libUri, mainUri, lib, main } = project();
    try {
      const h = createHarness();
      h.open(libUri, lib);
      // The caret on the declaration in lib.rho.
      const caret = positionOf(lib, "pub fn helper");
      caret.character += "pub fn ".length;
      const edit = h.request("textDocument/rename", {
        textDocument: { uri: libUri },
        position: caret,
        newName: "transform",
      }) as WorkspaceEdit;
      const byUri = new Map(
        (edit.documentChanges ?? []).map((entry) => [entry.textDocument.uri, entry.edits]),
      );
      const libEdits = byUri.get(libUri);
      const mainEdits = byUri.get(mainUri);
      assert.ok(libEdits !== undefined, `lib.rho is edited: ${JSON.stringify([...byUri.keys()])}`);
      assert.ok(mainEdits !== undefined, "main.rho's qualified uses are edited too");
      assert.equal(mainEdits.length, 2, "both uses in the importer");
      // The open document's entry carries its version; the disk file's does not.
      const versioned = (edit.documentChanges ?? []).find(
        (entry) => entry.textDocument.uri === libUri,
      );
      assert.equal(versioned?.textDocument.version, 1, "the open document's version rides along");
      const renamedLib = applyEdits(lib, libEdits);
      assert.match(renamedLib, /pub fn transform/, "the declaration renames");
      assert.match(renamedLib, /transform\(1\)/, "the in-file use renames");
      const renamedMain = applyEdits(main, mainEdits);
      assert.match(renamedMain, /lib.transform\(1\) \+ lib.transform\(2\)/, "the qualified uses rename");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("references from the declaring file find the importers' qualified uses", () => {
    const { dir, libUri, lib, main } = project();
    try {
      const h = createHarness();
      h.open(libUri, lib);
      const caret = positionOf(lib, "pub fn helper");
      caret.character += "pub fn ".length;
      const refs = h.request("textDocument/references", {
        textDocument: { uri: libUri },
        position: caret,
        context: { includeDeclaration: true },
      }) as Array<{ uri: string; range: LspRange }>;
      const uris = new Set(refs.map((ref) => ref.uri));
      assert.ok(uris.has(libUri), "the declaration file");
      assert.ok(uris.has(pathToFileURL(join(dir, "main.rho")).href), "the importer file");
      assert.equal(refs.length, 4, "declaration, the in-file use, two qualified uses");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a private fn renames in its own file alone", () => {
    const { dir, libUri, lib, main } = project();
    try {
      const h = createHarness();
      h.open(libUri, lib);
      const caret = positionOf(lib, "fn inner");
      caret.character += "fn ".length;
      const edit = h.request("textDocument/rename", {
        textDocument: { uri: libUri },
        position: caret,
        newName: "inside",
      }) as WorkspaceEdit;
      const uris = (edit.documentChanges ?? []).map((entry) => entry.textDocument.uri);
      assert.deepEqual(uris, [libUri], "no importer can name a private fn");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Workspace symbols over the disk index
// ---------------------------------------------------------------------------

describe("workspace symbols over the disk index", () => {
  it("lists declarations of project files no open document loads, beside the dependency units' pub surface", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-sym-disk-"));
    try {
      writeFileSync(join(dir, "vec.rho"), "pub fn make(x: i32) -> i32 {\n  x\n}\n");
      writeFileSync(join(dir, "side.rho"), "pub fn lonely() -> i32 {\n  1\n}\n");
      const mainPath = join(dir, "main.rho");
      const main = [
        'import "vec";',
        "",
        "fn main() -> i32 {",
        "  vec.make(1)",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, main);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, main);

      const symbols = h.request("workspace/symbol", { query: "lone" }) as WorkspaceSymbolInfo[];
      const lonely = symbols.find((s) => s.name === "lonely");
      assert.ok(lonely !== undefined, JSON.stringify(symbols.map((s) => s.name)));
      assert.equal(lonely.location.uri, pathToFileURL(join(dir, "side.rho")).href);
      // The dependency half's std surface joins the fuzzy answer (std's
      // `clone` fns answer "lone" too); every name still answers the query
      // by fuzzy subsequence.
      for (const symbol of symbols) {
        assert.ok(
          symbolQueryMatches("lone", symbol.name),
          `fuzzy subsequence matches: ${symbol.name}`,
        );
      }

      // The covered file's symbols still answer exactly once, the project's
      // own match leading the answer.
      const makes = h.request("workspace/symbol", { query: "mak" }) as WorkspaceSymbolInfo[];
      const make = makes.find((s) => s.name === "make");
      assert.ok(make !== undefined, JSON.stringify(makes.map((s) => s.name)));
      assert.equal(make.location.uri, pathToFileURL(join(dir, "vec.rho")).href);
      for (const symbol of makes) {
        assert.ok(
          symbolQueryMatches("mak", symbol.name),
          `fuzzy subsequence matches: ${symbol.name}`,
        );
      }

      // A file covered by an open project is not listed twice through the
      // disk index.
      const all = h.request("workspace/symbol", { query: "" }) as WorkspaceSymbolInfo[];
      const makeCount = all.filter((s) => s.name === "make").length;
      assert.equal(makeCount, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// The analysis generation guard
// ---------------------------------------------------------------------------

describe("analysis generations", () => {
  it("rapid changes publish exactly once each and leave the newest state live", () => {
    const h = createHarness();
    const uri = "file:///workspace/gen.rho";
    const broken = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';
    h.open(uri, broken);
    assert.equal(h.publishCount(uri), 1);
    assert.ok((h.lastDiagnostics(uri)?.diagnostics.length ?? 0) >= 1);

    // Three changes in one burst: each analysis claims its own generation,
    // every publish carries its own text, and the final state is the last
    // text — no superseded snapshot lingers.
    h.change(uri, 2, "fn main() -> i32 {\n  1\n}\n");
    h.change(uri, 3, 'fn main() -> i32 {\n  let y: i32 = "no";\n  y\n}\n');
    h.change(uri, 4, "fn main() -> i32 {\n  2\n}\n");
    assert.equal(h.publishCount(uri), 4, "one publish per change, none dropped, none duplicated");
    assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics, [], "the final text is the live analysis");
    const doc = h.server.getDocument(uri);
    assert.ok(doc !== undefined && doc.text.endsWith("2\n}\n"), "the stored document is the newest text");
  });
});
