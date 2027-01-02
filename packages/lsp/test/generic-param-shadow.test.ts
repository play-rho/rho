import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LspServer, type LspLocation, type LspPosition } from "../src/handlers.js";

/**
 * A declaration's own generic parameters (the shadowing law): hover and
 * go-to-definition answer the PARAMETER the checker reads, never a
 * same-named module item.
 *
 * The bug class one level up from the flattener's rewrite wave (the
 * rewriteaudit's miscompile face): in a non-root module, `fn
 * twice[const N: i32]() { N * 2 }` under a module `const N` answered hover
 * and definition with the MODULE constant — the binding the checker does
 * not read there, exactly the prefixing error the compiler cured — and
 * `fn idt[P](x: P) -> P` under a module `struct P` answered the struct. The
 * const-argument slots of a type-argument list (`Board[SIDE]` in an
 * annotation) answered hover but no definition: the type-position context
 * stopped the walk before the constant fallback the other slots rode.
 *
 * Every fixture drives the real server over real files, main.rho importing
 * lib.rho and both open, so the answers hold in the merged project tables
 * the editor actually serves.
 */

interface Harness {
  open(uri: string, text: string): void;
  hover(uri: string, position: LspPosition): { contents: { value: string } } | null;
  definition(uri: string, position: LspPosition): LspLocation | null;
}

function createHarness(): Harness {
  const server = new LspServer({ sendNotification: () => {} });
  let nextId = 1;
  const call = (method: string, params?: unknown): any => {
    const resp = server.handleMessage({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      ...(params !== undefined ? { params } : {}),
    });
    assert.ok(resp !== undefined, `expected a response for ${method}`);
    if (resp.error !== undefined) throw new Error(`${method} failed: ${resp.error.message}`);
    return resp.result;
  };
  call("initialize", { capabilities: {} });
  server.handleMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
  return {
    open(uri, text) {
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "rho", version: 1, text } },
      });
    },
    hover(uri, position) {
      return call("textDocument/hover", { textDocument: { uri }, position }) ?? null;
    },
    definition(uri, position) {
      return call("textDocument/definition", { textDocument: { uri }, position }) ?? null;
    },
  };
}

/** The 0-based position of `needle`'s first occurrence, advanced `extra` characters. */
function positionOf(source: string, needle: string, extra = 0): LspPosition {
  const offset = source.indexOf(needle);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return {
    line: lines.length - 1,
    character: lines[lines.length - 1]!.length + extra,
  };
}

/** The text inside the hover's ```rho fence. */
function hoverText(hover: { contents: { value: string } } | null, label: string): string {
  assert.ok(hover !== null, `expected a hover for ${label}`);
  const fence = /```rho\r?\n([^]*?)\r?\n```/.exec(hover.contents.value);
  assert.ok(fence !== null, `hover has no rho fence for ${label}: ${hover.contents.value}`);
  return fence[1]!;
}

/** A lib unit carrying every shadowing shape, imported by a root program. */
function shadowProject(): { dir: string; libUri: string; mainUri: string; lib: string; main: string } {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-shadow-"));
  const lib = [
    "const N: i32 = 100;",
    "const SIDE: i32 = 3;",
    "",
    "pub struct P {",
    "  v: i32,",
    "}",
    "",
    "pub struct Board[const W: i32] {",
    "  cells: [i32; W],",
    "}",
    "",
    "pub fn twice[const N: i32]() -> i32 {",
    "  N * 2",
    "}",
    "",
    "pub fn idt[P](x: P) -> P {",
    "  x",
    "}",
    "",
    "pub fn pick() -> i32 {",
    "  let b: Board[SIDE] = Board[SIDE] { cells: [7, 8, 9] };",
    "  twice[7]() + idt[i32](1) + b.cells[0]",
    "}",
    "",
  ].join("\n");
  const main = 'import "lib";\n\nfn main() -> i32 {\n  lib.pick()\n}\n';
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

describe("a declaration's own generic parameters answer before module items", () => {
  it("a const parameter's body read hovers the parameter, never the module const", () => {
    const p = shadowProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      h.open(p.libUri, p.lib);
      const text = hoverText(h.hover(p.libUri, positionOf(p.lib, "N * 2")), "twice's N");
      assert.equal(text, "(const parameter) N: i32");
      assert.match(h.hover(p.libUri, positionOf(p.lib, "N * 2"))!.contents.value, /declared by 'twice'/);
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a const parameter's body read goes to the parameter's own spelling", () => {
    const p = shadowProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      h.open(p.libUri, p.lib);
      const loc = h.definition(p.libUri, positionOf(p.lib, "N * 2"));
      assert.ok(loc !== null, "expected a definition for twice's N");
      assert.equal(loc.uri, p.libUri);
      const declLine = p.lib.split("\n")[loc.range.start.line]!;
      assert.match(declLine, /pub fn twice\[const N: i32\]/);
      // The target is the parameter's own `N` inside the bracket list, not
      // the declaration's name and not the module constant's.
      const within = declLine.slice(loc.range.start.character, loc.range.end.character);
      assert.equal(within, "N");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a signature's type parameter hovers the parameter, never the same-named struct", () => {
    const p = shadowProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      h.open(p.libUri, p.lib);
      const text = hoverText(h.hover(p.libUri, positionOf(p.lib, "x: P", "x: ".length)), "idt's P");
      assert.equal(text, "(type parameter) P");
      assert.match(h.hover(p.libUri, positionOf(p.lib, "x: P", "x: ".length))!.contents.value, /declared by 'idt'/);
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a signature's type parameter goes to the declaration that owns it", () => {
    const p = shadowProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      h.open(p.libUri, p.lib);
      const loc = h.definition(p.libUri, positionOf(p.lib, "x: P", "x: ".length));
      assert.ok(loc !== null, "expected a definition for idt's P");
      assert.equal(loc.uri, p.libUri);
      const declLine = p.lib.split("\n")[loc.range.start.line]!;
      assert.match(declLine, /pub fn idt\[P\]/);
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a generic struct's field type keeps its own const parameter", () => {
    const p = shadowProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      h.open(p.libUri, p.lib);
      const text = hoverText(h.hover(p.libUri, positionOf(p.lib, "[i32; W]", "[i32; ".length)), "Board's W");
      assert.equal(text, "(const parameter) W: i32");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a body let of the same name stays the lexical winner inside the body", () => {
    const p = shadowProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      h.open(p.libUri, p.lib);
      const lib = [
        "const N: i32 = 100;",
        "",
        "pub fn twice2[const N: i32]() -> i32 {",
        "  let N = 5;",
        "  N + 1",
        "}",
        "",
      ].join("\n");
      const uri = p.libUri.replace(/lib\.rho$/, "shadow.rho");
      writeFileSync(join(p.dir, "shadow.rho"), lib);
      h.open(uri, lib);
      const text = hoverText(h.hover(uri, positionOf(lib, "N + 1")), "shadowing let N");
      assert.equal(text, "let N: unknown");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a plain module-constant use answers the constant exactly as before", () => {
    const p = shadowProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      h.open(p.libUri, p.lib);
      // SIDE in the annotation's const-argument slot: no generic parameter
      // named SIDE exists in pick, so the module constant answers.
      const text = hoverText(h.hover(p.libUri, positionOf(p.lib, "let b: Board[SIDE]", "let b: Board[".length)), "module SIDE");
      assert.equal(text, "const SIDE: i32 = 3");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });
});

describe("a type position's const-argument slot answers go-to-definition", () => {
  it("an annotation's const slot goes to the constant the checker reads", () => {
    const p = shadowProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      h.open(p.libUri, p.lib);
      const loc = h.definition(p.libUri, positionOf(p.lib, "let b: Board[SIDE]", "let b: Board[".length));
      assert.ok(loc !== null, "expected a definition for the annotation's SIDE");
      assert.equal(loc.uri, p.libUri);
      const declLine = p.lib.split("\n")[loc.range.start.line]!;
      assert.match(declLine, /const SIDE: i32 = 3/);
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a struct literal's const slot goes to the constant, like the other slots", () => {
    const p = shadowProject();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      h.open(p.libUri, p.lib);
      const loc = h.definition(p.libUri, positionOf(p.lib, "= Board[SIDE] {", "= Board[".length));
      assert.ok(loc !== null, "expected a definition for the literal's SIDE");
      assert.match(p.lib.split("\n")[loc.range.start.line]!, /const SIDE: i32 = 3/);
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });
});
