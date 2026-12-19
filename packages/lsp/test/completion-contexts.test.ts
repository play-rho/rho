import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { builtinStdRoot } from "@play-rho/cli/std";
import {
  LspServer,
  type CompletionItem,
  type LspPosition,
  type SignatureHelp,
} from "../src/handlers.js";

/**
 * The context-shaped completions and the overload-aware signature help:
 * a match arm's pattern slot offers the scrutinee's variants first (the
 * checker's own type answer, builtin Option/Result included), an
 * `Option::`/`Result::` qualifier offers its constructors, an import
 * declaration's path string completes the std units and the sibling files
 * the build resolves (the one string position that is a name, not prose),
 * and signature help activates the overload member the written argument's
 * type resolves to. The doc-comment run law closes the file: a blank line
 * ends a `///` run — `rho doc`'s law — so a unit header never rides its
 * first declaration's hover.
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

function completionItems(h: Harness, uri: string, position: LspPosition): CompletionItem[] {
  const items = h.request("textDocument/completion", {
    textDocument: { uri },
    position,
  }) as CompletionItem[] | null;
  return items ?? [];
}

describe("match arm completions", () => {
  const LOCAL = [
    "enum Hue {",
    "  Red,",
    "  Green(i32, string),",
    "}",
    "",
    "fn main() -> i32 {",
    "  let h = Hue::Green(1, \"a\");",
    "  let w = match h {",
    "    ",
    "  };",
    "  0",
    "}",
  ].join("\n");
  const h = createHarness();
  const localUri = "file:///workspace/match-local.rho";
  h.open(localUri, LOCAL);

  it("a bare arm's pattern slot offers the scrutinee's variants first", () => {
    const items = completionItems(h, localUri, positionOf(LOCAL, "    \n  };", 4));
    assert.ok(items.length >= 2, `variants offered: ${JSON.stringify(items.slice(0, 6).map((i) => i.label))}`);
    // The variants lead, ahead of every identifier in scope, with the
    // payload signature as the detail.
    assert.equal(items[0]!.label, "Red");
    assert.equal(items[1]!.label, "Green");
    assert.match(items[1]!.detail ?? "", /Hue::Green\(i32, string\)/);
    const ranks = items.slice(0, 2).map((i) => i.sortText?.charAt(0));
    assert.deepEqual(ranks, ["0", "0"], "the variants ride the reason-the-cursor-is-here rank");
  });

  it("a partially typed variant still completes", () => {
    const withPrefix = LOCAL.replace("    \n  };", "    Gr\n  };");
    h.open(localUri, withPrefix);
    const items = completionItems(h, localUri, positionOf(withPrefix, "    Gr\n  };", 6));
    assert.deepEqual(
      items.slice(0, 1).map((i) => i.label),
      ["Green"],
      "the typed prefix filters, the variant still leads",
    );
  });

  it("an arm body is a value position: no variant rank there", () => {
    const inBody = LOCAL.replace(
      "    \n  };",
      "    Red => 0,\n    Green(a, b) => a,\n  };",
    ).replace("    Red => 0,", "    Red => ,");
    h.open(localUri, inBody);
    const items = completionItems(h, localUri, positionOf(inBody, "    Red => ,", "    Red => ".length));
    const leading = items.slice(0, 2).map((i) => i.sortText?.charAt(0));
    assert.ok(
      !leading.includes("0") || !items.slice(0, 2).some((i) => i.label === "Green"),
      "the body's leading items are not the variant list",
    );
  });

  it("an Option scrutinee offers its two constructors", () => {
    const source = [
      "fn main() -> i32 {",
      "  let o: Option[i32] = Some(3);",
      "  let w = match o {",
      "    ",
      "  };",
      "  0",
      "}",
    ].join("\n");
    const uri = "file:///workspace/match-option.rho";
    h.open(uri, source);
    const items = completionItems(h, uri, positionOf(source, "    \n  };", 4));
    const labels = items.slice(0, 2).map((i) => i.label);
    assert.deepEqual(labels, ["Some", "None"], "the builtin constructors lead");
    assert.match(items[0]!.detail ?? "", /Option::Some\(T\)/);
  });
});

describe("builtin enum qualifier completions", () => {
  const h = createHarness();
  const uri = "file:///workspace/ctor-qualifier.rho";

  it("`Option::` offers Some and None with their generic payloads", () => {
    const source = [
      "fn main() -> i32 {",
      "  let o = Option::None;",
      "  0",
      "}",
    ].join("\n");
    h.open(uri, source);
    const items = completionItems(h, uri, positionOf(source, "Option::None;", 8));
    assert.deepEqual(
      items.slice(0, 2).map((i) => i.label),
      ["Some", "None"],
    );
    assert.match(items[0]!.detail ?? "", /Option::Some\(T\)/);
    assert.equal(items[1]!.detail, "Option::None");
  });

  it("`Result::` offers Ok and Err", () => {
    const source = [
      "fn main() -> i32 {",
      "  let r = Result::Ok(1);",
      "  0",
      "}",
    ].join("\n");
    h.open(uri, source);
    const items = completionItems(h, uri, positionOf(source, "Result::Ok(1);", 8));
    assert.deepEqual(
      items.slice(0, 2).map((i) => i.label),
      ["Ok", "Err"],
    );
    assert.match(items[1]!.detail ?? "", /Result::Err\(E\)/);
  });
});

describe("import path completions", () => {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-impcomp-"));
  const helper = "/// Doubles the input.\npub fn double(n: i32) -> i32 { return n * 2; }\n";
  writeFileSync(join(dir, "rho.toml"), `[dependencies]\n`);
  writeFileSync(join(dir, "helper.rho"), helper);
  const h = createHarness();
  const uri = pathToFileURL(join(dir, "main.rho")).href;

  const open = (text: string): void => {
    writeFileSync(join(dir, "main.rho"), text);
    h.open(uri, text);
  };

  it("a bare path lists the std namespace and the sibling files", () => {
    const text = 'import "";\n\nfn main() -> i32 { 0 }\n';
    open(text);
    const items = completionItems(h, uri, positionOf(text, '"";', 1));
    const labels = items.map((i) => i.label);
    assert.ok(labels.includes("std/"), `the std namespace offered: ${JSON.stringify(labels)}`);
    assert.ok(labels.includes("helper.rho"), `the sibling offered: ${JSON.stringify(labels)}`);
    const stdItem = items.find((i) => i.label === "std/")!;
    assert.equal(stdItem.insertText, "std/", "the whole label inserts — no slash has been typed");
  });

  it("a partial `std` spelling completes the namespace entry", () => {
    const text = 'import "st";\n\nfn main() -> i32 { 0 }\n';
    open(text);
    const items = completionItems(h, uri, positionOf(text, "st", 2));
    assert.deepEqual(items.map((i) => i.label), ["std/"]);
  });

  it("inside the std namespace the units complete with a signature detail", () => {
    if (builtinStdRoot() === null) {
      console.log("skipped: this CLI install ships no std directory");
      return;
    }
    const text = 'import "std/text";\n\nfn main() -> i32 { 0 }\n';
    open(text);
    // The caret after `std/` (prefix `text`): the text unit matches.
    const items = completionItems(h, uri, positionOf(text, "std/text", "std/".length));
    const textItem = items.find((i) => i.label === "std/text");
    assert.ok(textItem !== undefined, `the unit offered: ${JSON.stringify(items.map((i) => i.label))}`);
    assert.ok(textItem.insertText === "text", "only the segment after the slash inserts");
    assert.ok(textItem.detail !== undefined && textItem.detail.length > 0, "the unit's own detail line");
  });

  it("a sibling prefix filters to that file", () => {
    const text = 'import "hel";\n\nfn main() -> i32 { 0 }\n';
    open(text);
    const items = completionItems(h, uri, positionOf(text, "hel", 3));
    assert.deepEqual(items.map((i) => i.label), ["helper.rho"]);
    assert.equal(items[0]!.insertText, "helper.rho");
  });

  it("a plain string is still prose: no completions", () => {
    const text = 'fn main() -> i32 {\n  let s = "hel lo";\n  0\n}\n';
    open(text);
    const items = completionItems(h, uri, positionOf(text, 'lo";', 1));
    assert.deepEqual(items, [], "a string's literal text completes to nothing");
  });

  it("the completed import compiles: the sibling's fn is reachable", () => {
    const text = 'import "helper.rho";\n\nfn main() -> i32 { return helper::double(2); }\n';
    open(text);
    const published = h.request("textDocument/hover", {
      textDocument: { uri },
      position: positionOf(text, "helper::double(2)", "helper::dou".length),
    }) as { contents: { value: string } } | null;
    assert.ok(published !== null, "the imported fn resolves");
    assert.match(published.contents.value, /fn helper::double/, "the imported fn resolves with its module-qualified signature");
  });
});

describe("signature help picks the live overload", () => {
  const SOURCE = [
    "fn show(v: i32) -> i32 {",
    "  v",
    "}",
    "",
    "fn show(v: i64) -> i32 {",
    "  2",
    "}",
    "",
    "fn main() -> i32 {",
    "  let a = show(1);",
    "  let b = show(2i64);",
    "  a + b",
    "}",
  ].join("\n");
  const h = createHarness();
  const uri = "file:///workspace/sig-pick.rho";
  h.open(uri, SOURCE);

  const helpAt = (needle: string, extra: number): SignatureHelp =>
    h.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: positionOf(SOURCE, needle, extra),
    }) as SignatureHelp;

  it("the i32 literal activates the i32 member", () => {
    const help = helpAt("show(1);", "show(".length);
    assert.equal(help.signatures.length, 2, "both members listed");
    assert.equal(help.signatures[0]!.label, "fn show(v: i32) -> i32");
    assert.equal(help.signatures[1]!.label, "fn show(v: i64) -> i32");
    assert.equal(help.activeSignature, 0);
    assert.equal(help.activeParameter, 0);
  });

  it("the i64 literal activates the i64 member", () => {
    const help = helpAt("show(2i64);", "show(2".length);
    assert.equal(help.signatures.length, 2);
    assert.equal(help.activeSignature, 1, "the checker-resolved instance's member is active");
    assert.equal(help.activeParameter, 0);
  });

  it("a mid-edit argument the checker cannot type falls back to declaration order", () => {
    // `2i` is not a literal the checker resolved: no argument type, no type
    // pick — the arity law keeps the first declared member active and the
    // help stays honest about where the caret is.
    const midEdit = SOURCE.replace("show(2i64);", "show(2i);");
    h.open(uri, midEdit);
    const at = midEdit.indexOf("show(2i);") + "show(2".length;
    const lines = midEdit.slice(0, at).split("\n");
    const help = h.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: { line: lines.length - 1, character: lines[lines.length - 1]!.length },
    }) as SignatureHelp;
    assert.equal(help.signatures.length, 2);
    assert.equal(help.activeSignature, 0, "no resolved type: declaration order stands");
  });
});

describe("the doc-comment run law", () => {
  it("a blank line ends a /// run: a unit header stays off the first fn's hover", () => {
    const h = createHarness();
    // The file's leading /// block is the module's description; the fn's
    // own doc run sits directly above it.
    const source = [
      "/// The unit's own description, stated once.",
      "/// More of the header.",
      "",
      "/// Sums two numbers, the fn's own law.",
      "pub fn add(a: i32, b: i32) -> i32 {",
      "  a + b",
      "}",
      "",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const uri = "file:///workspace/docrun.rho";
    h.open(uri, source);
    const hover = h.request("textDocument/hover", {
      textDocument: { uri },
      position: positionOf(source, "pub fn add(", 7),
    }) as { contents: { value: string } } | null;
    assert.ok(hover !== null, "the fn hovers");
    assert.match(hover.contents.value, /Sums two numbers/, "the fn's own doc renders");
    assert.doesNotMatch(
      hover.contents.value,
      /unit's own description/,
      "the header above the blank line stays out",
    );
  });
});
