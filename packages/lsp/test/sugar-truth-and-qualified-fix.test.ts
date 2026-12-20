import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LspServer,
  type CodeAction,
  type CompletionItem,
  type LspPosition,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";
import { builtinStdRoot } from "@play-rho/cli/std";

/**
 * The method-sugar editor surface, audited against the checker's law, plus
 * the two seams that round closes: dot completion for a receiver the parser
 * dropped (a dot followed by `,` or `)` inside an argument list recovers
 * nothing — the server's repair re-check types the receiver through the
 * checker's own tables), and the E0206 qualified-call hint as a code action
 * that rewrites the dot call. Everything runs through the real server over
 * real files.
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
    onExit: () => {},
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

/** A temporary directory with `name` written as `source`, opened in a server. */
function openFixture(
  h: Harness,
  name: string,
  source: string,
): { uri: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-sugar-"));
  const filePath = join(dir, name);
  writeFileSync(filePath, source);
  const uri = pathToFileURL(filePath).href;
  h.open(uri, source);
  return { uri, dir };
}

/** One TextEdit applied over the source. */
function applyEdit(source: string, edit: { range: any; newText: string }): string {
  const at = (p: LspPosition): number => {
    let offset = 0;
    for (let line = 0; line < p.line; line++) offset = source.indexOf("\n", offset) + 1;
    return offset + p.character;
  };
  return (
    source.slice(0, at(edit.range.start)) + edit.newText + source.slice(at(edit.range.end))
  );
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

const CONTAINS_SUGAR = [
  'import "std/text";',
  "",
  "fn main() -> i32 {",
  '  let s = "hello";',
  '  if s.contains("ell") {',
  "    return 1;",
  "  }",
  "  return 0;",
  "}",
].join("\n");

const GENERIC_CALL_SUGAR = [
  'import "std/iter";',
  "",
  "fn main() -> i32 {",
  "  let mut xs: Array[string] = Array.new();",
  '  xs.push("a");',
  '  xs.push("bb");',
  "  let lens = iter.map(xs, fn(t) => t.len());",
  "  let total = lens.sum();",
  "  return total;",
  "}",
].join("\n");

describe("method sugar over imported std answers truthfully", () => {
  it("hover on a sugar callee carries the resolved unit fn's signature and doc", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    const { uri, dir } = openFixture(h, "contains.rho", CONTAINS_SUGAR);
    try {
      assert.deepEqual(h.lastDiagnostics(uri)!.diagnostics, []);
      const hover = h.request("textDocument/hover", {
        textDocument: { uri },
        position: after(CONTAINS_SUGAR, "s.contains"),
      });
      assert.ok(hover !== null, "the sugar callee hovers");
      const text = hover.contents.value;
      assert.match(text, /fn text.contains\(s: string, needle: string\) -> bool/);
      assert.match(text, /contain/, "the unit fn's own doc comment rides along");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hover on a sugar callee over a generic-call result shows the instantiated std fn", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    const { uri, dir } = openFixture(h, "gencall.rho", GENERIC_CALL_SUGAR);
    try {
      assert.deepEqual(h.lastDiagnostics(uri)!.diagnostics, []);
      const hover = h.request("textDocument/hover", {
        textDocument: { uri },
        position: after(GENERIC_CALL_SUGAR, "lens.sum"),
      });
      assert.ok(hover !== null, "the sugar callee over the call result hovers");
      assert.match(
        hover.contents.value,
        /fn iter.sum\(xs: Array\[i32\]\) -> i32/,
        `the element type substitutes into the shown signature: ${hover.contents.value}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("dot completion after a generic-call receiver offers the array surface with the iter fns as whole calls", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    // Mid-edit: the dot ends the line, so nothing follows it to parse.
    const source = [
      'import "std/iter";',
      "",
      "fn main() -> i32 {",
      "  let mut xs: Array[string] = Array.new();",
      "  let lens = iter.map(xs, fn(t) => t.len()).",
      "  0",
      "}",
    ].join("\n");
    const { uri, dir } = openFixture(h, "dotgencall.rho", source);
    try {
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "t.len())."),
      }) as CompletionItem[];
      const labels = items.map((item) => item.label);
      assert.ok(labels.includes("len"), `the receiver's own method surface: ${labels.join(", ")}`);
      assert.ok(labels.includes("iter.sum"), `the callable iter fns: ${labels.join(", ")}`);
      const sum = items.find((item) => item.label === "iter.sum")!;
      assert.match(sum.detail ?? "", /fn iter.sum\(xs: Array\[i32\]\) -> i32/);
      assert.equal(
        sum.insertText,
        "iter.sum(${1:xs})$0",
        "the receiver is not a plain name, so its slot is a placeholder",
      );
      assert.ok(
        (sum.sortText ?? "").startsWith("~"),
        "the callable fns rank after the receiver's own surface",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Bytes == Bytes publishes no diagnostic", () => {
    const h = createHarness();
    const source = [
      "fn main() -> i32 {",
      "  let a: Bytes = Bytes.new();",
      "  let b: Bytes = Bytes.new();",
      "  if a == b {",
      "    return 1;",
      "  }",
      "  return 0;",
      "}",
    ].join("\n");
    const { uri, dir } = openFixture(h, "byteseq.rho", source);
    try {
      assert.deepEqual(
        h.lastDiagnostics(uri)!.diagnostics,
        [],
        "Bytes equality is the language's own — no E-law noise",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("dot completion survives a parse-dropped receiver", () => {
  it("a dot inside an argument list answers the receiver's surface, not the general list", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    // `s.trim().` followed by `,`: the parser drops the whole statement, so
    // no field access exists to read — the repair re-check answers.
    const source = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      '  let s = "  hi  ";',
      '  let t = text.contains(s.trim()., "x");',
      "  return 0;",
      "}",
    ].join("\n");
    const { uri, dir } = openFixture(h, "dropdot.rho", source);
    try {
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "s.trim()."),
      }) as CompletionItem[];
      const labels = items.map((item) => item.label);
      assert.ok(labels.includes("intoBytes"), `the string surface: ${labels.join(", ")}`);
      assert.ok(labels.includes("text.substring"), `the callable text fns: ${labels.join(", ")}`);
      assert.ok(!labels.includes("fn"), "the keyword list stays out — this is a receiver answer");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the typed prefix filters the repaired answer", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    const source = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      '  let s = "  hi  ";',
      '  let t = text.contains(s.trim().su, "x");',
      "  return 0;",
      "}",
    ].join("\n");
    const { uri, dir } = openFixture(h, "dropdot2.rho", source);
    try {
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "s.trim().su"),
      }) as CompletionItem[];
      assert.deepEqual(
        items.map((item) => item.label),
        ["text.substring"],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a generic-call receiver dropped inside an argument list answers its element surface", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    const source = [
      'import "std/iter";',
      "",
      "fn main() -> i32 {",
      "  let mut xs: Array[string] = Array.new();",
      "  println(iter.map(xs, fn(t) => t.len()).);",
      "  0",
      "}",
    ].join("\n");
    const { uri, dir } = openFixture(h, "dropdot3.rho", source);
    try {
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "t.len())."),
      }) as CompletionItem[];
      const labels = items.map((item) => item.label);
      assert.ok(labels.includes("push"), `Array[i32]'s method surface: ${labels.join(", ")}`);
      assert.ok(labels.includes("iter.sum"), `the callable iter fns: ${labels.join(", ")}`);
      assert.ok(!labels.includes("let"), "the keyword list stays out");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a dot inside a string literal never repair-completes the string's contents", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    const source = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      '  let s = "ab.";',
      "  return 0;",
      "}",
    ].join("\n");
    const { uri, dir } = openFixture(h, "strdot.rho", source);
    try {
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, '"ab."'),
      }) as CompletionItem[];
      const labels = items.map((item) => item.label);
      // The dot sits inside a string token: no receiver exists, the repair's
      // placeholder lands inside the literal where no AST node types it, and
      // the answer is the general surface — module fns and keywords, never a
      // string's method names with the text. prefix stripped.
      assert.ok(labels.includes("text.trim"), `the general surface: ${labels.join(", ")}`);
      assert.ok(labels.includes("fn"), "the keyword list rides the general answer");
      for (const method of ["trim", "intoBytes", "padLeft", "toUpper"]) {
        assert.ok(!labels.includes(method), `no bare method '${method}' may leak from the string's content`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // A partial word after the dot inside the string: still no receiver —
    // the answer carries no member surface at all (an empty list here, the
    // general list filtered to a prefix nothing matches inside a literal).
    const h2 = createHarness();
    const prefixed = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      '  let s = "ab.in";',
      "  return 0;",
      "}",
    ].join("\n");
    const opened = openFixture(h2, "strdot2.rho", prefixed);
    try {
      const items = h2.request("textDocument/completion", {
        textDocument: { uri: opened.uri },
        position: after(prefixed, '"ab.in'),
      }) as CompletionItem[];
      const labels = items.map((item) => item.label);
      for (const method of ["trim", "intoBytes", "indexOf", "padLeft"]) {
        assert.ok(!labels.includes(method), `no method '${method}' may repair-complete inside a string`);
      }
    } finally {
      rmSync(opened.dir, { recursive: true, force: true });
    }
  });

  it("two dropped dots on one line: the dot before the caret drives the repair", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    const source = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      '  let s = "hi";',
      '  let t = text.contains(s.trim()., s.trim().);',
      "  return 0;",
      "}",
    ].join("\n");
    const { uri, dir } = openFixture(h, "twodot.rho", source);
    try {
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "s.trim()., s.trim()."),
      }) as CompletionItem[];
      const labels = items.map((item) => item.label);
      // The patch inserts its placeholder after the NEAREST dot — the one
      // before the caret — so the receiver is that `s.trim()` call's string,
      // not the first dot's.
      assert.ok(labels.includes("intoBytes"), `the string surface at the caret's dot: ${labels.join(", ")}`);
      assert.ok(labels.includes("text.substring"), "the callable module fns ride along");
      assert.ok(!labels.includes("fn"), "the keyword list stays out — this is a receiver answer");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the repair types a receiver that is a PARAMETER", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    const source = [
      'import "std/text";',
      "",
      "fn greet(name: string) -> i32 {",
      '  if text.contains(name.trim()., "x") {',
      "    return 1;",
      "  }",
      "  return 0;",
      "}",
      "",
      'fn main() -> i32 { return greet("alex"); }',
    ].join("\n");
    const { uri, dir } = openFixture(h, "paramrecv.rho", source);
    try {
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "name.trim()."),
      }) as CompletionItem[];
      const labels = items.map((item) => item.label);
      assert.ok(labels.includes("intoBytes"), `the parameter's string surface: ${labels.join(", ")}`);
      assert.ok(labels.includes("text.substring"), "the callable module fns ride along");
      assert.ok(!labels.includes("let"), "the keyword list stays out — this is a receiver answer");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a document with no dot answers the general list — no receiver answer can exist", () => {
    const h = createHarness();
    const source = ["fn main() -> i32 {", "  return 0;", "}"].join("\n");
    const { uri, dir } = openFixture(h, "nodot.rho", source);
    try {
      const items = h.request("textDocument/completion", {
        textDocument: { uri },
        position: after(source, "return "),
      }) as CompletionItem[];
      const labels = items.map((item) => item.label);
      assert.ok(labels.includes("fn"), `the general surface with keywords: ${labels.join(", ")}`);
      assert.ok(labels.includes("main"), "the file's own declarations ride the general list");
      // The repair's receiver answer never carries keywords — its presence
      // here is the proof the hook had nothing to fire on.
      assert.ok(!labels.includes("intoBytes"), "no receiver surface exists without a dot");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the qualified-call quick fix", () => {
  it("the singular E0206 hint offers the dot call rewritten as the qualified call", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    const source = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      "  let b: Bytes = Bytes.new();",
      "  let t = b.split(44);",
      "  return 0;",
      "}",
    ].join("\n");
    const { uri, dir } = openFixture(h, "qualified.rho", source);
    try {
      const actions = actionsOver(h, uri, source, "split(44)");
      const fix = actions.find((a) => a.title.startsWith("Rewrite as the qualified call"));
      assert.ok(fix !== undefined, `the rewrite is offered: ${actions.map((a) => a.title).join("; ")}`);
      assert.match(fix.title, /'text.split\(b, \.\.\.\)'/);
      const edit = fix.edit!.changes![uri]![0]!;
      assert.equal(edit.newText, "text.split(b, 44)");
      const patched = applyEdit(source, edit);
      assert.match(patched, /let t = text.split\(b, 44\);/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("applied and re-checked, the no-method refusal is gone and the qualified call's own verdict stands", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    const source = [
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      "  let b: Bytes = Bytes.new();",
      "  let t = b.split(44);",
      "  return 0;",
      "}",
    ].join("\n");
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-sugar-"));
    const filePath = join(dir, "applied.rho");
    writeFileSync(filePath, source);
    const uri = pathToFileURL(filePath).href;
    try {
      h.open(uri, source);
      const actions = actionsOver(h, uri, source, "split(44)");
      const fix = actions.find((a) => a.title.startsWith("Rewrite as the qualified call"))!;
      const patched = applyEdit(source, fix.edit!.changes![uri]![0]!);
      writeFileSync(filePath, patched);
      h.open(uri, patched);
      const diagnostics = h.lastDiagnostics(uri)!.diagnostics;
      assert.ok(
        diagnostics.every((d) => !/has no method/.test(d.message)),
        `the no-method voice is gone: ${diagnostics.map((d) => d.message).join("; ")}`,
      );
      assert.ok(
        diagnostics.some((d) => /argument 1 of 'text.split'/.test(d.message)),
        `the qualified spelling reports the real mismatch: ${diagnostics.map((d) => d.message).join("; ")}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the plural hint (several units ship the name) gets no rewrite", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-sugar-"));
    try {
      // Neither member reaches an i32 receiver — i32 widens only toward
      // i64, and neither string nor f64 sits on that path — so the name
      // stays an ambiguity between the two units: the plural hint's shape.
      writeFileSync(
        join(dir, "l1.rho"),
        "pub fn zorp(s: string, k: string) -> string {\n  return s + k;\n}\n",
      );
      writeFileSync(
        join(dir, "l2.rho"),
        "pub fn zorp(s: f64, k: f64) -> f64 {\n  return s + k;\n}\n",
      );
      const source = [
        'import "l1";',
        'import "l2";',
        "",
        "fn main() -> i32 {",
        "  let n = 5i32;",
        "  let z = n.zorp(1);",
        "  return z as i32;",
        "}",
      ].join("\n");
      const filePath = join(dir, "plural.rho");
      writeFileSync(filePath, source);
      const uri = pathToFileURL(filePath).href;
      const h = createHarness();
      h.open(uri, source);
      const published = h.lastDiagnostics(uri)!;
      const hint = published.diagnostics.find((d) => /are free functions of imported units/.test(d.message));
      assert.ok(hint !== undefined, `the ambiguity publishes: ${published.diagnostics.map((d) => d.message).join("; ")}`);
      const line = source.split("\n").findIndex((text) => text.includes("zorp"));
      const actions = h.request("textDocument/codeAction", {
        textDocument: { uri },
        range: { start: { line, character: 0 }, end: { line, character: 400 } },
        context: { diagnostics: published.diagnostics.filter((d) => d.range.start.line === line) },
      }) as CodeAction[];
      assert.equal(
        actions.filter((a) => a.title.startsWith("Rewrite as the qualified call")).length,
        0,
        `an ambiguity is not a mechanical fix: ${actions.map((a) => a.title).join("; ")}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a computed receiver's hint (the ellipsis spelling) gets no rewrite", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const h = createHarness();
    const source = [
      'import "std/math";',
      'import "std/text";',
      "",
      "fn main() -> i32 {",
      '  let s = "hi";',
      "  let x = s.trim().abs();",
      "  return x as i32;",
      "}",
    ].join("\n");
    const { uri, dir } = openFixture(h, "computed.rho", source);
    try {
      const published = h.lastDiagnostics(uri)!;
      assert.ok(
        published.diagnostics.some((d) => /call it qualified with the receiver first: 'math.abs\(…, \.\.\.\)'/.test(d.message)),
        `the hint names the receiver with the ellipsis spelling: ${published.diagnostics.map((d) => d.message).join("; ")}`,
      );
      const actions = actionsOver(h, uri, source, "abs()");
      assert.equal(
        actions.filter((a) => a.title.startsWith("Rewrite as the qualified call")).length,
        0,
        "a receiver the rewrite cannot move verbatim refuses",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
