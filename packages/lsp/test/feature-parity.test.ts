import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { declareDependencies, STD_PKG_ROOT, STD_UNITS_ROOT } from "./std-fixture.js";
import {
  LspServer,
  type CodeAction,
  type CompletionItem,
  type Hover,
  type WireInlayHint,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

/** The wire hint flattened for the pins: the spec's nested position read out. */
const flat = (hint: WireInlayHint) => ({
  line: hint.position.line,
  character: hint.position.character,
  label: hint.label,
  kind: hint.kind,
  paddingLeft: hint.paddingLeft,
  paddingRight: hint.paddingRight,
});

/**
 * The editor-level parity the newest language features owe the language
 * server, every answer read through a real file on disk so the document's
 * imports resolve exactly the way its project check does (a resolved
 * analysis's module is the merge: root-file nodes keep their coordinates,
 * imported declarations sit past the root text's end):
 *
 * - slice views (`xs[start..end]`): the binding hovers `Slice[i32]`, the
 *   after-dot surface is exactly the view's three methods (len,
 *   getUnchecked, setUnchecked — not the Array surface), a re-slice binding
 *   and a slice expression answer the same, and the move law's E0200
 *   publishes pointed at the moved use.
 * - the Show trait: a user impl's `show` completes and hovers with its own
 *   signature; a compiler-printed type's `show` hovers with the default
 *   printer's law note.
 * - `sort.byCmp` and every generic std fn: the qualified item hovers with
 *   the written (generic) signature and the module's own doc comment — the
 *   sign law included — although the checker's tables key only the
 *   monomorphized instances.
 * - format specs in interpolation (`${v:+8.2}`): the expression inside a
 *   spec'd part hovers like the same use outside the string, and the E0100
 *   width-bound refusal publishes pointed at the spec digits.
 * - `mut self` methods: `h.` completes the imported Heap surface, `h.push`
 *   hovers the checker's `mut self` signature with the module's doc, and
 *   the E0218 mut-place refusal publishes pointed at the immutable
 *   declaration.
 * - closures with expected-type inference (`fn(a, b) => a - b`): the `fn`
 *   keyword hovers the inferred fn type with the light-form note, each
 *   parameter hovers the inferred type the checker bound — the only place
 *   those types exist. A light closure with NO expected fn type hovers the
 *   type its body inferred (`fn(x) => x * 2` reads `(closure) fn(i32) ->
 *   i32`), the same law the compiler's own pins hold.
 * - `?` on Option: the propagated binding hovers its Option type; a
 *   forgotten std import publishes the pointed hint with the fix as the
 *   message and the import quickfix repairs the program for real.
 * - `while let Option.Some(v)`: the pattern binding hovers the payload
 *   type.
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

/** The position of the character `back` chars before `needle`'s end. */
function positionOf(source: string, needle: string, back = 1): { line: number; character: number } {
  const at = source.indexOf(needle) + needle.length - back;
  assert.ok(at >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, at).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

const hoverAt = (h: Harness, uri: string, source: string, needle: string, back = 1): string | null => {
  const hover = h.request("textDocument/hover", {
    textDocument: { uri },
    position: positionOf(source, needle, back),
  }) as Hover | null;
  return hover !== null ? hover.contents.value : null;
};

const labelsAt = (h: Harness, uri: string, source: string, needle: string, back = 1): string[] => {
  const items = h.request("textDocument/completion", {
    textDocument: { uri },
    position: positionOf(source, needle, back),
  }) as CompletionItem[];
  return items.map((item) => item.label);
};

const stdAvailable = (): boolean => existsSync(join(STD_UNITS_ROOT, "sort.rho"));

describe("slice views: the LSP surfaces", () => {
  it("hovers a slice binding, offers exactly the view's three methods, and answers a re-slice the same", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-slice-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        "fn main() -> i32 {",
        "  let mut xs: Array[i32] = Array.new();",
        "  xs.push(3);",
        "  xs.push(1);",
        "  let s = xs[0..2];",
        "  let head = s[0..1];",
        "  let mut acc = s.len() + head.getUnchecked(0);",
        "  acc",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message), []);

      assert.equal(hoverAt(h, uri, source, "let s = xs[0..2]", 11), "```rho\nlet s: Slice[i32]\n```");
      assert.equal(
        hoverAt(h, uri, source, "let head = s[0..1]", 10),
        "```rho\nlet head: Slice[i32]\n```",
      );
      // The view's surface is the three-method minimum vocabulary — the
      // Array surface must not leak onto a slice receiver. The typing
      // moment is the dangling dot (mid-edit; the program does not parse).
      const midEdit = source.replace("  acc", "  let w = s.;\n  let x = s[0..1].;\n  acc");
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: midEdit }],
      });
      assert.deepEqual(labelsAt(h, uri, midEdit, "let w = s.", 0), ["len", "getUnchecked", "setUnchecked"]);
      // A slice expression (not a binding) answers the same surface.
      assert.deepEqual(labelsAt(h, uri, midEdit, "let x = s[0..1].", 0), ["len", "getUnchecked", "setUnchecked"]);
      assert.ok(
        (hoverAt(h, uri, source, "s.len() +", 4) ?? "").includes("(field) Slice[i32].len: i32"),
        "the view's len hovers with its type",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("publishes the move law's E0200 pointed at the moved binding's use", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-slicemove-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        "fn main() -> i32 {",
        "  let mut xs: Array[i32] = Array.new();",
        "  xs.push(3);",
        "  let s = xs[0..2];",
        "  let again = xs[0..1];",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      const diag = h.lastDiagnostics(uri);
      assert.ok(diag !== undefined);
      const move = diag.diagnostics.find((d) => d.message.includes("was moved into a slice view"));
      assert.ok(move !== undefined, JSON.stringify(diag.diagnostics.map((d) => d.message)));
      // The span is the second slice's `xs` — the use that moved it, not the
      // binding or the whole statement.
      assert.deepEqual(move!.range, { start: { line: 4, character: 14 }, end: { line: 4, character: 16 } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the Show trait: the LSP surfaces", () => {
  it("completes and hovers show through a user impl with its own signature", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-show-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        "struct Temp { c: f64 }",
        "impl Show for Temp {",
        "  fn show(self) -> string {",
        '    return "${self.c}C";',
        "  }",
        "}",
        "",
        "fn main() -> i32 {",
        "  let t = Temp { c: 2.5 };",
        '  println("${t.show()}");',
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message), []);
      assert.equal(
        hoverAt(h, uri, source, "t.show()", 5),
        "```rho\nfn show(self: Temp) -> string\n```",
      );
      const midEdit = source.replace('  println("${t.show()}");', "  let pick = t.;\n  println(\"${t.show()}\");");
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: midEdit }],
      });
      assert.deepEqual(labelsAt(h, uri, midEdit, "let pick = t.", 0), ["c", "show"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hovers a compiler-printed type's show with the default printer's law note", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-showdef-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        "struct P { x: i32, y: i32 }",
        "",
        "fn main() -> i32 {",
        "  let p = P { x: 1, y: 2 };",
        '  println("${p.show()}");',
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message), []);
      const shown = hoverAt(h, uri, source, "p.show()", 5) ?? "";
      const midEdit = source.replace('  println("${p.show()}");', "  let pick = p.;\n  println(\"${p.show()}\");");
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: midEdit }],
      });
      assert.deepEqual(labelsAt(h, uri, midEdit, "let pick = p.", 0), ["x", "y", "show"]);
      assert.match(shown, /fn show\(\) -> string/);
      assert.match(shown, /compiler-provided Show printer/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sort.byCmp and the generic std fns: hover through the merge", () => {
  it("hovers the qualified generic with its written signature and the sign-law doc", () => {
    if (!stdAvailable()) return;
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-bycmp-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "std/sort";',
        "",
        "fn main() -> i32 {",
        "  let mut xs: Array[i32] = Array.new();",
        "  xs.push(5);",
        "  let asc = sort.byCmp(xs, fn(a, b) => a - b);",
        "  let desc = sort.byCmp(xs, fn(a, b) => b - a);",
        "  asc.get(0) + desc.get(0)",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message), []);
      const shown = hoverAt(h, uri, source, "sort.byCmp(xs, fn(a, b) => a - b)", 25) ?? "";
      // The generic's own signature — the checker's tables key only the
      // monomorphized instance (`sort.byCmp__i32`), so the declaration
      // answers from the merged module's AST, type parameters spelled.
      assert.match(shown, /\(function\) pub fn sort.byCmp\[T\]\(a: Array\[T\], cmp: \(T, T\) -> i32\) -> Array\[T\]/);
      // The module's own doc comment rides along: the sign law named.
      assert.match(shown, /Cmp SIGN convention|sign law/);
      // The module segment hovers as the module.
      assert.match(hoverAt(h, uri, source, "sort.byCmp(xs, fn(a, b) => a - b)", 31) ?? "", /\(module\) sort/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("closures with expected-type inference: the LSP surfaces", () => {
  it("hovers the light closure's fn keyword with the inferred type and each parameter with the bound type", () => {
    if (!stdAvailable()) return;
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-closure-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "std/sort";',
        "",
        "fn main() -> i32 {",
        "  let mut xs: Array[i32] = Array.new();",
        "  xs.push(5);",
        "  let asc = sort.byCmp(xs, fn(a, b) => a - b);",
        "  asc.get(0)",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message), []);
      const fnHover = hoverAt(h, uri, source, "fn(a, b) => a - b", 16) ?? "";
      assert.match(fnHover, /\(closure\) \(i32, i32\) -> i32/);
      assert.match(fnHover, /'=>' closure takes its parameter types from the expected fn type/);
      assert.equal(hoverAt(h, uri, source, "fn(a, b) => a - b", 14), "```rho\n(parameter) a: i32\n```");
      assert.equal(hoverAt(h, uri, source, "fn(a, b) => a - b", 11), "```rho\n(parameter) b: i32\n```");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a light closure with no expected fn type hovers the type its body inferred", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-closure-body-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        "fn main() -> i32 {",
        "  let f = fn(x) => x * 2;",
        "  return f(21);",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message), []);
      const fnHover = hoverAt(h, uri, source, "fn(x) => x * 2", 14) ?? "";
      assert.match(fnHover, /\(closure\) \(i32\) -> i32/, fnHover);
      assert.match(fnHover, /infers them from its body/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("mut self methods on imported std wrappers: the LSP surfaces", () => {
  it("completes the Heap surface, hovers push with the mut-self signature and the module's doc", () => {
    if (!existsSync(join(STD_PKG_ROOT, "..", "rho-libs", "collections", "src", "pqueue.rho"))) return;
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-mutself-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
        { route: "collections", root: join(STD_PKG_ROOT, "..", "rho-libs", "collections"), packageName: "@rho-libs/collections" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "collections/pqueue";',
        "",
        "fn main() -> i32 {",
        "  let mut h = pqueue.new(fn(a: i32, b: i32) -> bool { return a < b; });",
        "  h.push(3);",
        "  h.push(7);",
        "  let mut acc = 0;",
        "  while let Option.Some(v) = h.pop() {",
        "    acc += v;",
        "  }",
        "  acc",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message), []);
      const pushHover = hoverAt(h, uri, source, "h.push(3)", 6) ?? "";
      assert.match(pushHover, /fn push\(mut self: pqueue.Heap\[i32\], v: i32\) -> unit/);
      assert.match(pushHover, /heap in place|Add `v` to the heap/);
      // The while-let pattern binding hovers the payload type.
      assert.equal(hoverAt(h, uri, source, "acc += v;", 2), "```rho\nlet v: i32\n```");
      // The imported impl's methods complete — push and pop among them —
      // at the typing moment (the dangling dot; mid-edit).
      const midEdit = source.replace("  h.push(3);", "  let pick = h.;\n  h.push(3);");
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: midEdit }],
      });
      const labels = labelsAt(h, uri, midEdit, "let pick = h.", 0);
      assert.ok(labels.includes("push"), JSON.stringify(labels));
      assert.ok(labels.includes("pop"), JSON.stringify(labels));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("publishes the E0218 mut-place refusal pointed at the immutable declaration", () => {
    if (!existsSync(join(STD_PKG_ROOT, "..", "rho-libs", "collections", "src", "pqueue.rho"))) return;
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-mutplace-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
        { route: "collections", root: join(STD_PKG_ROOT, "..", "rho-libs", "collections"), packageName: "@rho-libs/collections" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "collections/pqueue";',
        "",
        "fn main() -> i32 {",
        "  let h = pqueue.new(fn(a: i32, b: i32) -> bool { return a < b; });",
        "  h.push(3);",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      const diag = h.lastDiagnostics(uri);
      assert.ok(diag !== undefined);
      const refusal = diag.diagnostics.find((d) => d.message.includes("receiver of a mut call must be a mutable place"));
      assert.ok(refusal !== undefined, JSON.stringify(diag.diagnostics.map((d) => d.message)));
      assert.match(refusal!.message, /change its declaration to 'let mut h'/);
      // Pointed at the DECLARATION the fix names (`let h` on line 3, the
      // binding name's own span) — the message says "change its declaration
      // to 'let mut h'", so the diagnostic sits where the edit goes.
      assert.deepEqual(refusal!.range.start, { line: 3, character: 6 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("format specs in interpolation: the LSP surfaces", () => {
  it("hovers the expression inside a spec'd part like the same use outside the string", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-fmt-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        "fn main() -> i32 {",
        "  let n = 42;",
        "  let pi = 3.14159;",
        '  println("${pi:5.2} | ${n:+8}");',
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message), []);
      assert.equal(hoverAt(h, uri, source, "${pi:5.2} |", 9), "```rho\nlet pi: f64\n```");
      assert.equal(hoverAt(h, uri, source, "${n:+8}", 5), "```rho\nlet n: i32\n```");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("publishes the E0100 width-bound refusal pointed at the spec digits", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-fmtbad-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        "fn main() -> i32 {",
        "  let n = 1;",
        '  println("${n:99999999999999999999}");',
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      const diag = h.lastDiagnostics(uri);
      assert.ok(diag !== undefined);
      const refused = diag.diagnostics.find((d) => d.message.includes("format-spec width"));
      assert.ok(refused !== undefined, JSON.stringify(diag.diagnostics.map((d) => d.message)));
      assert.match(refused!.message, /pads to at most 1024 characters/);
      // Pointed at the spec's digit run inside the string literal.
      assert.deepEqual(refused!.range, { start: { line: 2, character: 15 }, end: { line: 2, character: 35 } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("? on Option and the forgotten std import: the LSP surfaces", () => {
  it("hovers a ?-propagated binding with its Option type", () => {
    if (!stdAvailable()) return;
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-try-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "std/iter";',
        "",
        "fn firstPos(xs: Array[i32]) -> Option[i32] {",
        "  let at = iter.position(xs, fn(x) => x > 2)?;",
        "  Option.Some(at)",
        "}",
        "",
        "fn main() -> i32 {",
        "  let mut xs: Array[i32] = Array.new();",
        "  xs.push(3);",
        "  firstPos(xs).unwrapOr(0)",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message), []);
      assert.equal(hoverAt(h, uri, source, "let at =", 3), "```rho\nlet at: i32\n```");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("publishes the forgotten-import hint pointed at the name, and the quickfix compiles clean", () => {
    if (!stdAvailable()) return;
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-imp-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        "fn main() -> i32 {",
        "  let mut xs: Array[i32] = Array.new();",
        "  xs.push(3);",
        "  let asc = sort.byCmp(xs, fn(a, b) => a - b);",
        "  asc.get(0)",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      const diag = h.lastDiagnostics(uri);
      assert.ok(diag !== undefined);
      const hint = diag.diagnostics.find((d) => d.message.includes("std/sort exists but is not imported"));
      assert.ok(hint !== undefined, JSON.stringify(diag.diagnostics.map((d) => d.message)));
      assert.match(hint!.message, /add 'import "std\/sort";'/);
      // Pointed at the segment the message names (`sort`): the module the
      // user forgot, not the whole qualified spelling with the callee in it.
      assert.deepEqual(hint!.range, { start: { line: 3, character: 12 }, end: { line: 3, character: 16 } });

      const actions = h.request("textDocument/codeAction", {
        textDocument: { uri },
        range: hint!.range,
        context: { diagnostics: [hint!] },
      }) as CodeAction[];
      const fix = actions.find((action) => action.title === 'Import "std/sort"');
      assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
      const edits = fix!.edit.changes[uri]!;
      const fixed = edits.reduce(
        (text, edit) => {
          const at = text.split("\n").slice(0, edit.range.start.line).join("\n").length +
            (edit.range.start.line > 0 ? 1 : 0) + edit.range.start.character;
          return text.slice(0, at) + edit.newText + text.slice(at + (edit.range.end.line === edit.range.start.line ? edit.range.end.character - edit.range.start.character : 0));
        },
        source,
      );
      assert.match(fixed, /^import "std\/sort";\n/);
      h.notify("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: fixed }],
      });
      assert.deepEqual(
        h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message),
        [],
        "the imported program re-checks clean against the real std unit",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("inlay hints over a resolved analysis", () => {
  it("hints an imported type's binding with the checker's own answer, and nothing beyond the file's text", () => {
    if (!stdAvailable()) return;
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-hints2-"));
      declareDependencies(dir, [
        { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
      ]);
    try {
      const mainPath = join(dir, "main.rho");
      const source = [
        'import "std/sort";',
        "",
        "fn main() -> i32 {",
        "  let mut xs: Array[i32] = Array.new();",
        "  xs.push(5);",
        "  let asc = sort.byCmp(xs, fn(a, b) => a - b);",
        "  asc.get(0)",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, source);
      const uri = pathToFileURL(mainPath).href;
      const h = createHarness();
      h.open(uri, source);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message), []);
      const hints = h.request("textDocument/inlayHint", { textDocument: { uri } }) as WireInlayHint[];
      // `asc`'s type crosses the import: the hint is the checker's own
      // answer, spelled the way the source would write it. Beside it, the
      // generic call's parameters hint before their arguments — the checker
      // pinned the instance the call picked, so the resolution is certain
      // and the names are the callee's own rows.
      assert.deepEqual(
        hints.filter((hint) => hint.position.line === 5).map(flat),
        [
          { line: 5, character: 9, label: ": Array[i32]", kind: 1, paddingLeft: false, paddingRight: false },
          { line: 5, character: 23, label: "a:", kind: 2, paddingLeft: true, paddingRight: false },
          { line: 5, character: 27, label: "cmp:", kind: 2, paddingLeft: true, paddingRight: false },
        ],
        JSON.stringify(hints),
      );
      // Every hint stays inside the open file's own lines.
      const lastLine = source.split("\n").length - 1;
      assert.ok(hints.every((hint) => hint.position.line <= lastLine), JSON.stringify(hints));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
