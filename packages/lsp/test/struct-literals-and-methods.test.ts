import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CompletionItemKind,
  LspServer,
  type CompletionItem,
  type Hover,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";
import { SEMANTIC_TOKEN_TYPES } from "../src/analysis/semantic-tokens.js";

/** The semantic token type index of `keyword` in the legend. */
const KEYWORD_TOKEN_INDEX = SEMANTIC_TOKEN_TYPES.indexOf("keyword");

/**
 * The editing surfaces around the struct-update syntax and user-defined
 * methods, every answer read off the checker's own tables:
 *
 * - Struct-literal field completions: `Spec { ` and `Spec { width: 9, `
 *   offer exactly the struct's not-yet-provided fields, each with its type
 *   and its doc comment. Every other brace refuses the surface: the
 *   `..base` slot (the base expression goes there), a value slot, a struct
 *   PATTERN's braces (the `Reading { ok: false, .. } =>` match arms of
 *   examples/struct-patterns), an array or set or map literal, and a struct
 *   declaration's own body. The qualified head is the corpus's most common
 *   shape — examples/pendulum-table, seeded-darts, leaderboard, mlp-xor and nn-train build every column as
 *   `fmt.Spec { width: 9, prec: 2, ..fmt.spec() }` — pinned with a real
 *   project file so the merged tables resolve it exactly as they resolve
 *   std/fmt.
 * - Method completions on user types: a struct receiver offers its fields
 *   then every impl method, an enum receiver its impl methods, the detail
 *   line carries the signature, and the surfaces answer inside impl method
 *   bodies too (`self.`, a parameter receiver) — where the corpus's own
 *   impls (examples/structs-and-traits, dynamic-dispatch, collection-literals) do their work. The checker registers each
 *   impl method callable (`pub` on methods is inert notation, there is no
 *   private set), so the list filters nothing.
 * - Hover for enum constructors and methods: bare and qualified builtin
 *   ctors (`Some(7)`, `Option.Some`, `None`, `Result.Err` —
 *   examples/result and nn-train), bare and qualified user variants, the checker's
 *   own shadow gate (a user `Some` hovers the user variant while
 *   `Option.Some` stays builtin), a builtin variant pattern's name, and a
 *   method call's name with the checker's signature and the method's doc
 *   comment.
 * - Signature help for user methods: the same request path the builtin
 *   Option/Result methods use, now highlighting the positional argument
 *   the caret sits in (`self` stays out of the shown parameters, so the
 *   index counts the call's arguments directly), capped at the last slot.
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

/** The caret `back` characters before `marker`'s end (default: right after it). */
function positionAt(source: string, marker: string, back = 0): { line: number; character: number } {
  const at = source.indexOf(marker) + marker.length - back;
  assert.ok(at >= marker.length - back, `fixture must contain '${marker}'`);
  const lines = source.slice(0, at).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

function completionsAt(h: Harness, uri: string, source: string, marker: string, back = 0): CompletionItem[] {
  return h.request("textDocument/completion", {
    textDocument: { uri },
    position: positionAt(source, marker, back),
  }) as CompletionItem[];
}

function hoverAt(h: Harness, uri: string, source: string, marker: string, back = 0): Hover {
  return h.request("textDocument/hover", {
    textDocument: { uri },
    position: positionAt(source, marker, back),
  }) as Hover;
}

function signatureHelpAt(h: Harness, uri: string, source: string, marker: string, back = 0): {
  signatures?: Array<{ label: string; parameters?: unknown[] }>;
  activeSignature?: number;
  activeParameter?: number;
} {
  return h.request("textDocument/signatureHelp", {
    textDocument: { uri },
    position: positionAt(source, marker, back),
  });
}

const labelsOf = (items: CompletionItem[]): string[] => items.map((item) => item.label);

// ---------------------------------------------------------------------------
// Struct-literal field completions
// ---------------------------------------------------------------------------

const SPEC_SOURCE = [
  "struct Spec {",
  "  width: i32,",
  "  prec: i32,",
  "  left: bool,",
  "}",
  "",
  "fn main() -> i32 {",
  "  let base = Spec { width: 1, prec: 2, left: false };",
  "  let full = Spec { width: 9, prec: 3, left: true };",
  "  let part = Spec { width: 8, ..base };",
  "  let _ = (full, part);",
  "  0",
  "}",
].join("\n");
const SPEC_URI = "file:///workspace/spec-fields.rho";

describe("struct-literal field completions", () => {
  const h = createHarness();
  h.open(SPEC_URI, SPEC_SOURCE);

  it("the head offers every field with its type", () => {
    const items = completionsAt(h, SPEC_URI, SPEC_SOURCE, "let full = Spec { ");
    assert.deepEqual(labelsOf(items), ["width", "prec", "left"], "declaration order, all fields");
    const width = items.find((item) => item.label === "width")!;
    assert.equal(width.kind, CompletionItemKind.Field);
    assert.equal(width.detail, "i32", "the field's type is the detail line");
  });

  it("after a provided field only the remaining fields are offered", () => {
    const items = completionsAt(h, SPEC_URI, SPEC_SOURCE, "let full = Spec { width: 9, ");
    assert.deepEqual(labelsOf(items), ["prec", "left"], "the provided `width` is omitted");
    const rest = completionsAt(h, SPEC_URI, SPEC_SOURCE, "let full = Spec { width: 9, prec: 3, ");
    assert.deepEqual(labelsOf(rest), ["left"]);
  });

  it("a partially typed field name filters the surface", () => {
    const items = completionsAt(h, SPEC_URI, SPEC_SOURCE, "let full = Spec { w");
    assert.deepEqual(labelsOf(items), ["width"]);
  });

  it("the base-only `{ ..base }` head offers the fields like any head", () => {
    // `Spec { ..base }` lists nothing of its own, so its head — the caret
    // right after `{`, the `..` about to be typed — offers all of them.
    const items = completionsAt(h, SPEC_URI, SPEC_SOURCE, "let part = Spec { ");
    assert.deepEqual(labelsOf(items), ["width", "prec", "left"]);
  });

  it("the `..` slot offers nothing field-like: the base expression goes there", () => {
    const items = completionsAt(h, SPEC_URI, SPEC_SOURCE, "Spec { width: 8, ..");
    // The general value surface answers (the base is any expression, the
    // `base` binding included) — but no struct field may ride in it.
    assert.ok(!labelsOf(items).includes("prec"), `no field names in the .. slot: ${labelsOf(items)}`);
    assert.ok(!labelsOf(items).includes("left"), `no field names in the .. slot: ${labelsOf(items)}`);
    assert.ok(labelsOf(items).includes("base"), "the base binding itself is offered");
  });

  it("a value slot after `field:` offers no field names", () => {
    const items = completionsAt(h, SPEC_URI, SPEC_SOURCE, "let full = Spec { width: ");
    assert.ok(!labelsOf(items).includes("prec") && !labelsOf(items).includes("left"));
  });

  it("the program stays clean under every completion position", () => {
    const published = h.lastDiagnostics(SPEC_URI);
    assert.ok(published !== undefined);
    const errors = published.diagnostics.filter((d) => d.severity === 1);
    assert.deepEqual(errors.map((d) => d.message), []);
  });
});

describe("struct-literal field completions refuse every non-literal brace", () => {
  const SOURCE = [
    "struct Reading { ok: bool, celsius: f64 }",
    "",
    "fn grade(r: Reading) -> i32 {",
    "  match r {",
    "    Reading { ok: false, .. } => 0,",
    "    Reading { ok: true, celsius: c } if c >= 40.0 => 3,",
    "    Reading { .. } => 1,",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let xs: Array[i32] = [1, 2];",
    "  let _ = xs;",
    "  grade(Reading { ok: true, celsius: 12.0 })",
    "}",
  ].join("\n");
  const URI = "file:///workspace/spec-refusals.rho";

  const h = createHarness();
  h.open(URI, SOURCE);

  it("a match arm's struct pattern braces offer no field completions", () => {
    // examples/struct-patterns' shape: the pattern's `{` follows a declared struct's
    // name exactly like a literal head, and the pattern is not a literal.
    const arm = completionsAt(h, URI, SOURCE, "    Reading { ");
    assert.ok(
      !labelsOf(arm).includes("ok") && !labelsOf(arm).includes("celsius"),
      `pattern braces offer no fields: ${labelsOf(arm)}`,
    );
    const rest = completionsAt(h, URI, SOURCE, "    Reading { ok: false, ");
    assert.ok(!labelsOf(rest).includes("celsius"), `the pattern's later slot offers no fields: ${labelsOf(rest)}`);
    const restSlot = completionsAt(h, URI, SOURCE, "    Reading { ..");
    assert.ok(!labelsOf(restSlot).includes("ok") && !labelsOf(restSlot).includes("celsius"));
  });

  it("an array literal offers no field completions", () => {
    const items = completionsAt(h, URI, SOURCE, "let xs: Array[i32] = [");
    assert.ok(!labelsOf(items).includes("ok") && !labelsOf(items).includes("celsius"));
  });

  it("a struct declaration's own braces offer no field completions", () => {
    const items = completionsAt(h, URI, SOURCE, "struct Reading { ");
    assert.ok(
      !labelsOf(items).includes("ok") && !labelsOf(items).includes("celsius"),
      `a declaration is not a literal: ${labelsOf(items)}`,
    );
  });
});

describe("set and map literal braces carry no struct name, so no field surface fires", () => {
  const SOURCE = [
    "struct Reading { ok: bool, celsius: f64 }",
    "",
    "fn main() -> i32 {",
    "  let s: Set[i32] = { 7, 9 };",
    "  let m: Map[string, i32] = { \"a\": 1 };",
    "  let _ = (s, m);",
    "  0",
    "}",
  ].join("\n");
  const URI = "file:///workspace/spec-collections.rho";

  const h = createHarness();
  h.open(URI, SOURCE);

  it("a set literal's braces offer no field completions", () => {
    const items = completionsAt(h, URI, SOURCE, "let s: Set[i32] = { ");
    assert.ok(!labelsOf(items).includes("ok") && !labelsOf(items).includes("celsius"));
  });

  it("a map literal's braces offer no field completions", () => {
    const items = completionsAt(h, URI, SOURCE, 'let m: Map[string, i32] = { ');
    assert.ok(!labelsOf(items).includes("ok") && !labelsOf(items).includes("celsius"));
  });
});

describe("struct-literal field completions on a qualified head (the fmt.Spec corpus shape)", () => {
  const SPEC_MODULE = [
    "/// The formatting spec: every knob a column needs.",
    "pub struct Spec {",
    "  width: i32,",
    "  prec: i32,",
    "  left: bool,",
    "}",
    "",
    "/// The default spec every column starts from.",
    "pub fn defaults() -> Spec {",
    "  Spec { width: 0, prec: 6, left: false }",
    "}",
    "",
  ].join("\n");

  it("the imported struct's fields complete with the checker's types", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-structlit-"));
    try {
      const mainPath = join(dir, "main.rho");
      const MAIN = [
        'import "spec";',
        "",
        "fn main() -> i32 {",
        "  let lenCol = spec.Spec { width: 9, left: true, ..spec.defaults() };",
        "  let tCol = spec.Spec { width: 8, ..spec.defaults() };",
        "  let _ = (lenCol, tCol);",
        "  0",
        "}",
        "",
      ].join("\n");
      writeFileSync(mainPath, MAIN);
      writeFileSync(join(dir, "spec.rho"), SPEC_MODULE);
      const uri = pathToFileURL(mainPath).href;

      const h = createHarness();
      h.open(uri, MAIN);
      const published = h.lastDiagnostics(uri);
      assert.ok(published !== undefined);
      assert.deepEqual(
        published.diagnostics.filter((d) => d.severity === 1).map((d) => d.message),
        [],
        `the corpus-shaped program compiles: ${published.diagnostics.map((d) => d.message).join("; ")}`,
      );

      const head = completionsAt(h, uri, MAIN, "let lenCol = spec.Spec { ");
      assert.deepEqual(labelsOf(head), ["width", "prec", "left"], "the merged tables resolve `spec.Spec`");
      assert.equal(head.find((item) => item.label === "width")!.detail, "i32");
      const after = completionsAt(h, uri, MAIN, "let lenCol = spec.Spec { width: 9, left: true, ");
      assert.deepEqual(labelsOf(after), ["prec"], "the listed fields are omitted, the update's own remain");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("struct-literal field completions carry the field's doc comment", () => {
  const SOURCE = [
    "struct Spec {",
    "  /// minimum WIDTH of the whole result, in characters",
    "  width: i32,",
    "  prec: i32, // a trailing note is no one's doc",
    "  left: bool,",
    "}",
    "",
    "fn main() -> i32 {",
    "  let s = Spec { };",
    "  let _ = s;",
    "  0",
    "}",
  ].join("\n");
  const URI = "file:///workspace/spec-docs.rho";

  const h = createHarness();
  h.open(URI, SOURCE);

  it("the doc comment directly above a field rides the completion, as hover markdown", () => {
    const items = completionsAt(h, URI, SOURCE, "let s = Spec { ");
    const width = items.find((item) => item.label === "width")!;
    // The run renders through the shared doc-text conventions (a plain
    // prose run renders to itself as one markdown string).
    assert.deepEqual(width.documentation, {
      kind: "markdown",
      value: "minimum WIDTH of the whole result, in characters",
    });
  });

  it("a trailing note on a code line is no field's documentation", () => {
    const items = completionsAt(h, URI, SOURCE, "let s = Spec { ");
    const prec = items.find((item) => item.label === "prec")!;
    assert.equal(prec.documentation, undefined, "the note sits on prec's own line, after the code");
    const left = items.find((item) => item.label === "left")!;
    assert.equal(left.documentation, undefined);
  });
});

// ---------------------------------------------------------------------------
// Method completions on user types
// ---------------------------------------------------------------------------

const METHODS_SOURCE = [
  "struct Rect { w: f64, h: f64 }",
  "",
  "impl Rect {",
  "  /// The area in square units.",
  "  fn area(self) -> f64 { self.w * self.h }",
  "  fn taller(self, other: Rect) -> bool { self.h > other.h }",
  "  pub fn scaled(self, k: f64) -> Rect { Rect { w: self.w * k, h: self.h * k } }",
  "}",
  "",
  "enum Shape { Dot, Box(f64, f64) }",
  "",
  "impl Shape {",
  "  fn kind(self) -> i32 { 1 }",
  "}",
  "",
  "fn main() -> i32 {",
  "  let r = Rect { w: 3.0, h: 4.0 };",
  "  let a = r.area() as i32;",
  "  let s = Shape.Box(1.0, 2.0);",
  "  let k = s.kind();",
  "  a + k",
  "}",
].join("\n");
const METHODS_URI = "file:///workspace/user-methods.rho";

describe("method completions on user types", () => {
  const h = createHarness();
  h.open(METHODS_URI, METHODS_SOURCE);

  it("a struct receiver offers its fields then every impl method, signatures in the details", () => {
    const items = completionsAt(h, METHODS_URI, METHODS_SOURCE, "let a = r.");
    assert.deepEqual(labelsOf(items).slice(0, 2), ["w", "h"], "fields first");
    for (const name of ["area", "taller", "scaled"]) {
      assert.ok(labelsOf(items).includes(name), `the impl method '${name}' is offered: ${labelsOf(items)}`);
    }
    const area = items.find((item) => item.label === "area")!;
    assert.equal(area.kind, CompletionItemKind.Method);
    assert.equal(area.detail, "fn area() -> f64", "the detail line carries the signature, `self` left out");
    const taller = items.find((item) => item.label === "taller")!;
    assert.equal(taller.detail, "fn taller(other: Rect) -> bool");
  });

  it("every impl method is offered — rho has no private method set to filter", () => {
    // The checker registers each impl method callable (`pub` on methods is
    // inert notation): the plain and the `pub` one complete alike.
    const items = completionsAt(h, METHODS_URI, METHODS_SOURCE, "let a = r.");
    assert.ok(labelsOf(items).includes("taller"), "the plain method");
    assert.ok(labelsOf(items).includes("scaled"), "the `pub` method");
  });

  it("an enum receiver offers its impl methods (and no fields)", () => {
    const items = completionsAt(h, METHODS_URI, METHODS_SOURCE, "let k = s.");
    assert.deepEqual(labelsOf(items), ["kind"]);
    assert.equal(items.find((item) => item.label === "kind")!.detail, "fn kind() -> i32");
  });

  it("`self.` completes fields and methods inside an impl method body", () => {
    const SOURCE = [
      "struct Rect { w: f64, h: f64 }",
      "",
      "impl Rect {",
      "  fn area(self) -> f64 {",
      "    let double = 2.0 * self.w;",
      "    self.h * double",
      "  }",
      "}",
      "",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const uri = "file:///workspace/self-dot.rho";
    const inner = createHarness();
    inner.open(uri, SOURCE);
    const items = completionsAt(inner, uri, SOURCE, "let double = 2.0 * self.");
    for (const name of ["w", "h", "area"]) {
      assert.ok(labelsOf(items).includes(name), `'${name}' offered on self: ${labelsOf(items)}`);
    }
  });

  it("a parameter receiver completes its builtin method surface", () => {
    const SOURCE = [
      "fn shrink(v: f64) -> f64 {",
      "  let clamped = v.abs();",
      "  clamped",
      "}",
      "",
      "fn main() -> i32 { 0 }",
    ].join("\n");
    const uri = "file:///workspace/param-dot.rho";
    const inner = createHarness();
    inner.open(uri, SOURCE);
    const items = completionsAt(inner, uri, SOURCE, "let clamped = v.");
    for (const name of ["abs", "floor", "sqrt"]) {
      assert.ok(labelsOf(items).includes(name), `the f64 surface offered on a parameter: ${labelsOf(items)}`);
    }
  });
});

// ---------------------------------------------------------------------------
// Hover: enum constructors, variants, and methods
// ---------------------------------------------------------------------------

const VARIANTS_SOURCE = [
  "enum Color { Rgb(i32, i32, i32), Named(string) }",
  "",
  "/// A user variant deliberately named like the builtin's.",
  "enum Maybe { Some(bool), None }",
  "",
  "fn main() -> i32 {",
  "  let a = Option.Some(5);",
  "  let b = Option.None;",
  "  let c = Some(true);",
  "  let d = Err(\"x\");",
  "  let e = Color.Rgb(1, 2, 3);",
  "  let g = Named(\"y\");",
  "  let v = match a {",
  "    Some(x) => x,",
  "    None => 0,",
  "  };",
  "  let _ = (b, c, d, e, g, v);",
  "  0",
  "}",
].join("\n");
const VARIANTS_URI = "file:///workspace/variant-hover.rho";

describe("hover for enum constructors and variants", () => {
  const h = createHarness();
  h.open(VARIANTS_URI, VARIANTS_SOURCE);

  it("a bare builtin constructor names the payload type and the owning enum", () => {
    // No user variant may name itself `Some` here, so the builtin's own
    // bare spelling resolves by expected type — examples/result's `Some(x)`
    // chains. (With a user `Some` in the file the shadow gate below
    // decides, and the bare spelling hovers the user variant instead.)
    const source = [
      "fn main() -> i32 {",
      "  let a = Some(7);",
      "  let b = Ok(2);",
      "  let _ = (a, b);",
      "  a.unwrapOr(0) + b.unwrapOr(0)",
      "}",
    ].join("\n");
    const uri = "file:///workspace/bare-builtin-ctors.rho";
    const inner = createHarness();
    inner.open(uri, source);
    // ON `Some` in `let a = Some(7);`.
    const some = hoverAt(inner, uri, source, "= Some(", 2);
    assert.match(some.contents.value, /Some\(i32\)/);
    assert.doesNotMatch(some.contents.value, /Option\.Some/);
    // ON `Ok` in `let b = Ok(2);`.
    const ok = hoverAt(inner, uri, source, "= Ok(", 2);
    assert.match(ok.contents.value, /Ok\(i32\)/);
    assert.doesNotMatch(ok.contents.value, /Result\.Ok/);
  });

  it("a qualified builtin constructor hovers, nullary and payload-bearing alike", () => {
    // ON `Some` in `Option.Some(5);` — the fallback spelling hovers the
    // same bare signature the canonical form shows.
    const some = hoverAt(h, VARIANTS_URI, VARIANTS_SOURCE, "Option.Some(", 2);
    assert.match(some.contents.value, /Some\(i32\)/);
    // ON `None` in `Option.None;`.
    const none = hoverAt(h, VARIANTS_URI, VARIANTS_SOURCE, "Option.None", 1);
    assert.match(none.contents.value, /None/);
    // ON `Err` in `Err("x");`.
    const err = hoverAt(h, VARIANTS_URI, VARIANTS_SOURCE, 'Err(', 2);
    assert.match(err.contents.value, /Err\(string\)/);
    assert.doesNotMatch(err.contents.value, /Result\.Err/);
  });

  it("a bare user variant names its payloads and its enum", () => {
    // ON `Named` in `let g = Named("y");`.
    const named = hoverAt(h, VARIANTS_URI, VARIANTS_SOURCE, '= Named(', 2);
    assert.match(named.contents.value, /Color.Named\(string\)/);
  });

  it("a qualified user variant hovers like the bare one", () => {
    // ON `Rgb` in `Color.Rgb(1, 2, 3);`.
    const rgb = hoverAt(h, VARIANTS_URI, VARIANTS_SOURCE, "Color.Rgb(", 2);
    assert.match(rgb.contents.value, /Color.Rgb\(i32, i32, i32\)/);
  });

  it("a bare user variant ctor call hovers like the qualified one", () => {
    const source = VARIANTS_SOURCE.replace(
      'let g = Named("y");',
      'let g = Named("y");\n  let h = Rgb(9, 9, 9);',
    ).replace("let _ = (b, c, d, e, g, v);", "let _ = (b, c, d, e, g, h, v);");
    const uri = "file:///workspace/variant-hover-bare.rho";
    const inner = createHarness();
    inner.open(uri, source);
    // ON `Rgb` in `let h = Rgb(9, 9, 9);`.
    const rgb = hoverAt(inner, uri, source, "= Rgb(", 2);
    assert.match(rgb.contents.value, /Color.Rgb\(i32, i32, i32\)/);
  });

  it("the checker's shadow gate decides: a user `Some` hovers the user variant, `Option.Some` stays builtin", () => {
    // The corpus's own shadow law (the fuzzer's multi-unit gate): the bare
    // spelling builds the file's variant, the qualified one the builtin.
    const bare = hoverAt(h, VARIANTS_URI, VARIANTS_SOURCE, "= Some(", 2);
    assert.match(bare.contents.value, /Maybe.Some\(bool\)/);
    const qualified = hoverAt(h, VARIANTS_URI, VARIANTS_SOURCE, "Option.Some(", 2);
    // The builtin's hover presents the bare canonical signature; the user
    // enum's label is what tells the two hovers apart.
    assert.match(qualified.contents.value, /Some\(i32\)/);
    assert.doesNotMatch(qualified.contents.value, /Maybe\.Some/);
  });

  it("a builtin variant pattern's name hovers with its payload", () => {
    // ON `Some` in the match arm's pattern.
    const some = hoverAt(h, VARIANTS_URI, VARIANTS_SOURCE, "    Some(", 2);
    assert.match(some.contents.value, /Some\(i32\)/);
    assert.doesNotMatch(some.contents.value, /Maybe\.Some/);
  });
});

describe("hover for a method call's name", () => {
  const SOURCE = [
    "struct Rect { w: f64, h: f64 }",
    "",
    "impl Rect {",
    "  /// The area in square units.",
    "  fn area(self) -> f64 { self.w * self.h }",
    "  fn twice(self) -> Rect { Rect { w: self.w * 2.0, h: self.h * 2.0 } }",
    "  fn tripled(self) -> f64 {",
    "    let big = self.twice();",
    "    big.w * 3.0",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let r = Rect { w: 3.0, h: 4.0 };",
    "  r.area() as i32",
    "}",
  ].join("\n");
  const URI = "file:///workspace/method-hover.rho";

  const h = createHarness();
  h.open(URI, SOURCE);

  it("a method call hovers with the checker's signature and the method's doc comment", () => {
    // ON `area` in `r.area()`.
    const hover = hoverAt(h, URI, SOURCE, "r.area(", 2);
    assert.match(hover.contents.value, /fn area\(self: Rect\) -> f64/);
    assert.match(hover.contents.value, /The area in square units\./);
  });

  it("a method call inside the impl body hovers the same way", () => {
    // ON `twice` in `self.twice();`, inside `tripled`'s body.
    const hover = hoverAt(h, URI, SOURCE, ".twice(", 2);
    assert.match(hover.contents.value, /fn twice\(self: Rect\) -> Rect/);
  });

  it("a builtin method's name hovers with its signature and documentation", () => {
    const source = [
      "fn main() -> i32 {",
      "  let m: Option[i32] = Some(5);",
      "  let v = m.unwrapOr(0);",
      "  v",
      "}",
    ].join("\n");
    const uri = "file:///workspace/builtin-method-hover.rho";
    const inner = createHarness();
    inner.open(uri, source);
    // ON `unwrapOr` in `m.unwrapOr(0);`.
    const hover = hoverAt(inner, uri, source, "m.unwrapOr(", 2);
    assert.match(hover.contents.value, /unwrapOr/);
    assert.match(hover.contents.value, /fallback/, "the signature names the parameter");
  });
});

// ---------------------------------------------------------------------------
// Signature help for user methods
// ---------------------------------------------------------------------------

describe("signature help for user methods", () => {
  const SOURCE = [
    "struct Rect { w: f64, h: f64 }",
    "",
    "impl Rect {",
    "  fn scale(self, k: f64, label: string) -> Rect {",
    "    Rect { w: self.w * k, h: self.h * k }",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let r = Rect { w: 3.0, h: 4.0 };",
    "  let s = r.scale(2.0, \"big\");",
    "  let t = selfless(s);",
    "  s.w as i32 + t",
    "}",
    "",
    "fn selfless(x: Rect) -> i32 { x.w as i32 }",
  ].join("\n");
  const URI = "file:///workspace/method-signature.rho";

  const h = createHarness();
  h.open(URI, SOURCE);

  it("the shown parameters line up with the call's arguments (`self` left out)", () => {
    // The caret inside the first argument.
    const help = signatureHelpAt(h, URI, SOURCE, "r.scale(2.0");
    assert.ok(help.signatures !== undefined && help.signatures.length > 0, "signature help answered");
    assert.equal(help.signatures[0]!.label, "fn scale(k: f64, label: string) -> Rect");
  });

  it("the active parameter follows the caret's argument", () => {
    const first = signatureHelpAt(h, URI, SOURCE, "r.scale(2.0");
    assert.equal(first.activeParameter, 0, "the caret in the first argument highlights `k`");
    const second = signatureHelpAt(h, URI, SOURCE, 'r.scale(2.0, "big');
    assert.equal(second.activeParameter, 1, "the caret past the comma highlights `label`");
    const before = signatureHelpAt(h, URI, SOURCE, "r.scale(");
    assert.equal(before.activeParameter, 0);
  });

  it("an over-filled call caps the active parameter at the last slot", () => {
    const filled = SOURCE.replace(
      'r.scale(2.0, "big")',
      'r.scale(2.0, "big", 1.0, 2.0)',
    );
    const uri = "file:///workspace/method-signature-over.rho";
    const inner = createHarness();
    inner.open(uri, filled);
    const help = signatureHelpAt(inner, uri, filled, 'r.scale(2.0, "big", 1.0, 2.0');
    assert.equal(help.activeParameter, 1, "capped at the signature's last parameter");
  });

  it("the method path shares the plain call's law, not a separate answer", () => {
    // The same request shape as a plain callee: the base analysis answers
    // plain callees with its own active-parameter law, the method layer
    // mirrors it for the dotted ones.
    const plain = signatureHelpAt(h, URI, SOURCE, "selfless(");
    assert.equal(plain.signatures![0]!.label, "fn selfless(x: Rect) -> i32");
    assert.equal(plain.activeParameter, 0);
  });
});

// ---------------------------------------------------------------------------
// Show completion: the compiler-provided default printer surfaces as `show`
// ---------------------------------------------------------------------------

describe("show completion on default-printed types", () => {
  const SOURCE = [
    "struct P { x: i32, y: i32 }",
    "struct Never { v: i32 }",
    "impl Show for Never {",
    '  fn show(self) -> string { return "user"; }',
    "}",
    "fn main() -> i32 {",
    "  let p = P { x: 1, y: 2 };",
    "  let n = Never { v: 3 };",
    "  println(p);",
    "  println(n);",
    "  let arr = [1, 2];",
    "  println(arr);",
    "  0",
    "}",
  ].join("\n");
  const URI = "file:///workspace/show-dot.rho";

  it("a default-printed struct offers `show` with the trait's signature", () => {
    const h = createHarness();
    const source2 = SOURCE.replace("  0", "  let q = p.\n  0");
    h.open(URI, source2);
    const items = completionsAt(h, URI, source2, "let q = p.");
    assert.ok(labelsOf(items).includes("show"), `show offered: ${labelsOf(items)}`);
    const show = items.find((item) => item.label === "show")!;
    assert.equal(show.kind, CompletionItemKind.Method);
    assert.equal(show.detail, "fn show() -> string");
  });

  it("a user impl Show lists once — the impl's own item, no duplicate", () => {
    const h = createHarness();
    const source2 = SOURCE.replace("  0", "  let m = n.\n  0");
    h.open(URI, source2);
    const items = completionsAt(h, URI, source2, "let m = n.");
    const shows = items.filter((item) => item.label === "show");
    assert.equal(shows.length, 1, `exactly one show: ${labelsOf(items)}`);
    assert.equal(shows[0]!.detail, "fn show() -> string", "the impl's spelling matches the trait's law");
  });

  it("an array receiver offers `show` beside its builtin methods", () => {
    const h = createHarness();
    const source2 = SOURCE.replace("  0", "  let l = arr.\n  0");
    h.open(URI, source2);
    const items = completionsAt(h, URI, source2, "let l = arr.");
    assert.ok(labelsOf(items).includes("show"), `show offered on an array: ${labelsOf(items)}`);
    assert.ok(labelsOf(items).includes("len"), "the builtin surface stays");
  });
});

// ---------------------------------------------------------------------------
// Show hover: the compiler-provided default printer hovers the trait's law
// ---------------------------------------------------------------------------

describe("show hover on default-printed types", () => {
  const SOURCE = [
    "struct P { x: i32, y: i32 }",
    "struct Never { v: i32 }",
    "impl Show for Never {",
    '  fn show(self) -> string { return "user"; }',
    "}",
    "fn main() -> i32 {",
    "  let p = P { x: 1, y: 2 };",
    "  let n = Never { v: 3 };",
    "  println(p);",
    "  println(n);",
    "  let arr = [1, 2];",
    "  println(arr);",
    "  0",
    "}",
  ].join("\n");
  const URI = "file:///workspace/show-hover.rho";

  it("a default-printed struct's `show` call hovers the trait's law signature", () => {
    const h = createHarness();
    const source2 = SOURCE.replace("  0", "  let s = p.show();\n  0");
    h.open(URI, source2);
    const hover = hoverAt(h, URI, source2, ".show()", 3);
    assert.ok(hover !== null, "the synthesized printer hovers");
    assert.equal(hover.contents.kind, "markdown");
    const text = String(hover.contents.value);
    assert.ok(text.includes("fn show() -> string"), `the trait's signature: ${text}`);
    assert.ok(text.includes("impl Show for"), `the replacing note: ${text}`);
  });

  it("an array receiver's `show` call hovers the same law signature", () => {
    const h = createHarness();
    const source2 = SOURCE.replace("  0", "  let s = arr.show();\n  0");
    h.open(URI, source2);
    const hover = hoverAt(h, URI, source2, ".show()", 3);
    assert.ok(hover !== null, "the array's printer hovers");
    assert.ok(String(hover.contents.value).includes("fn show() -> string"), String(hover.contents.value));
  });

  it("a user impl's `show` call hovers the impl's own signature — source wins", () => {
    const h = createHarness();
    const source2 = SOURCE.replace("  0", "  let s = n.show();\n  0");
    h.open(URI, source2);
    const hover = hoverAt(h, URI, source2, ".show()", 3);
    assert.ok(hover !== null, "the user impl hovers");
    const text = String(hover.contents.value);
    assert.ok(text.includes("fn show(self: Never) -> string"), `the impl's signature: ${text}`);
    assert.ok(!text.includes("compiler-provided"), "no default-printer note rides the user impl");
  });
});

// ---------------------------------------------------------------------------
// The synthesized Eq/Cmp walks surface in the editor exactly as the default
// printer does: completions after a compare site materialized them, hovers
// on `eq`/`cmp` spell the walk's law, a source impl wins everywhere, and the
// reserved `derive` keyword colors as a keyword.
// ---------------------------------------------------------------------------

describe("synthesized Eq/Cmp completions on compared types", () => {
  const SOURCE = [
    "struct P { x: i32, y: i32 }",
    "struct Never { v: i32 }",
    "impl Eq for Never {",
    "  fn eq(self, other: Never) -> bool { return true; }",
    "}",
    "fn main() -> i32 {",
    "  let p = P { x: 1, y: 2 };",
    "  let q = P { x: 1, y: 3 };",
    "  let n = Never { v: 3 };",
    "  let m = Never { v: 4 };",
    "  if p == q { return 1; }",
    "  if p < q { return 3; }",
    "  if n == m { return 2; }",
    "  0",
    "}",
  ].join("\n");
  const URI = "file:///workspace/eqcmp-dot.rho";

  it("a compared struct offers `eq` and `cmp` after the walk materialized", () => {
    const h = createHarness();
    const source2 = SOURCE.replace("  0", "  let r = p.\n  0");
    h.open(URI, source2);
    const items = completionsAt(h, URI, source2, "let r = p.");
    assert.ok(labelsOf(items).includes("eq"), `eq offered: ${labelsOf(items)}`);
    assert.ok(labelsOf(items).includes("cmp"), `cmp offered: ${labelsOf(items)}`);
    const eq = items.find((item) => item.label === "eq")!;
    assert.equal(eq.detail, "fn eq(other: P) -> bool");
    const cmp = items.find((item) => item.label === "cmp")!;
    assert.equal(cmp.detail, "fn cmp(other: P) -> i32");
  });

  it("a user-impl type lists `eq` once — the impl's own item", () => {
    const h = createHarness();
    const source2 = SOURCE.replace("  0", "  let r = n.\n  0");
    h.open(URI, source2);
    const items = completionsAt(h, URI, source2, "let r = n.");
    const eqs = items.filter((item) => item.label === "eq");
    assert.equal(eqs.length, 1, `exactly one eq: ${labelsOf(items)}`);
    assert.equal(eqs[0]!.detail, "fn eq(other: Never) -> bool");
  });

  it("an uncompared type lists neither walk (reachability)", () => {
    const h = createHarness();
    const source2 = [
      "struct Q { v: i32 }",
      "fn main() -> i32 {",
      "  let a = Q { v: 1 };",
      "  let r = a.\n  0",
      "}",
    ].join("\n");
    const uri2 = "file:///workspace/eqcmp-quiet.rho";
    h.open(uri2, source2);
    const items = completionsAt(h, uri2, source2, "let r = a.");
    assert.ok(!labelsOf(items).includes("eq"), `no eq on an uncompared type: ${labelsOf(items)}`);
    assert.ok(!labelsOf(items).includes("cmp"), `no cmp on an uncompared type: ${labelsOf(items)}`);
  });
});

describe("synthesized Eq/Cmp hovers", () => {
  const SOURCE = [
    "struct P { x: i32, y: i32 }",
    "fn main() -> i32 {",
    "  let a = P { x: 1, y: 2 };",
    "  let b = P { x: 1, y: 3 };",
    "  if a == b { return 1; }",
    "  if a < b { return 2; }",
    "  0",
    "}",
  ].join("\n");
  const URI = "file:///workspace/eqcmp-hover.rho";

  it("`eq` on a compared struct hovers the walk's law signature", () => {
    const h = createHarness();
    const source2 = SOURCE.replace("  0", "  let r = a.eq(b);\n  0");
    h.open(URI, source2);
    const hover = hoverAt(h, URI, source2, ".eq(b)", 3);
    assert.ok(hover !== null, "the synthesized walk hovers");
    const text = String(hover.contents.value);
    assert.ok(text.includes("fn eq(other: P) -> bool"), `the law signature: ${text}`);
    assert.ok(text.includes("compiler-provided"), `the walk's note: ${text}`);
  });

  it("`cmp` on a compared struct hovers the lexicographic law", () => {
    const h = createHarness();
    const source2 = SOURCE.replace("  0", "  let r = a.cmp(b);\n  0");
    h.open(URI, source2);
    const hover = hoverAt(h, URI, source2, ".cmp(b)", 3);
    assert.ok(hover !== null, "the synthesized walk hovers");
    const text = String(hover.contents.value);
    assert.ok(text.includes("fn cmp(other: P) -> i32"), `the law signature: ${text}`);
    assert.ok(text.includes("lexicographic"), `the ordering law: ${text}`);
  });
});

// ---------------------------------------------------------------------------
// The synthesized deep copy surfaces in the editor exactly as the compare
// walks do: `clone` completes after a clone site materialized it, hovers
// spell the deep-copy law, a source impl wins, and an uncloned type lists
// nothing.
// ---------------------------------------------------------------------------

describe("synthesized Clone completions and hovers", () => {
  const CLONE_SOURCE = [
    "struct P { x: i32, nums: Array[i32] }",
    "struct Other { v: i32 }",
    "impl Clone for Other {",
    "  fn clone(self) -> Other { Other { v: self.v } }",
    "}",
    "fn main() -> i32 {",
    "  let p = P { x: 1, nums: [1] };",
    "  let o = Other { v: 2 };",
    "  let c = p.clone();",
    "  let u = o.clone();",
    "  0",
  ].join("\n");

  it("a cloned struct offers `clone` with the deep-copy signature", () => {
    const h = createHarness();
    const uri = "file:///workspace/clone-dot.rho";
    const source2 = CLONE_SOURCE.replace("  0", "  let r = p.\n  0");
    h.open(uri, source2);
    const items = completionsAt(h, uri, source2, "let r = p.");
    assert.ok(labelsOf(items).includes("clone"), `clone offered: ${labelsOf(items)}`);
    const clone = items.find((item) => item.label === "clone")!;
    assert.equal(clone.detail, "fn clone() -> P");
  });

  it("a user-impl type lists `clone` once — the impl's own item", () => {
    const h = createHarness();
    const uri = "file:///workspace/clone-impl-dot.rho";
    const source2 = CLONE_SOURCE.replace("  0", "  let r = o.\n  0");
    h.open(uri, source2);
    const items = completionsAt(h, uri, source2, "let r = o.");
    const clones = items.filter((item) => item.label === "clone");
    assert.equal(clones.length, 1, `exactly one clone: ${labelsOf(items)}`);
    assert.equal(clones[0]!.detail, "fn clone() -> Other");
  });

  it("an uncloned type lists no clone (reachability)", () => {
    const h = createHarness();
    const source2 = [
      "struct Q { v: i32 }",
      "fn main() -> i32 {",
      "  let a = Q { v: 1 };",
      "  let r = a.\n  0",
      "}",
    ].join("\n");
    const uri = "file:///workspace/clone-quiet.rho";
    h.open(uri, source2);
    const items = completionsAt(h, uri, source2, "let r = a.");
    assert.ok(!labelsOf(items).includes("clone"), `no clone on an uncloned type: ${labelsOf(items)}`);
  });

  it("`clone` on a cloned struct hovers the deep-copy law", () => {
    const h = createHarness();
    const uri = "file:///workspace/clone-hover.rho";
    h.open(uri, CLONE_SOURCE);
    const hover = hoverAt(h, uri, CLONE_SOURCE, ".clone()", 3);
    assert.ok(hover !== null, "the synthesized copy hovers");
    const text = String(hover.contents.value);
    assert.ok(text.includes("fn clone() -> P"), `the law signature: ${text}`);
    assert.ok(text.includes("shares no heap object"), `the deep-copy note: ${text}`);
  });

  it("`clone` on a user-impl type hovers the impl's own signature — source wins", () => {
    const h = createHarness();
    const uri = "file:///workspace/clone-impl-hover.rho";
    h.open(uri, CLONE_SOURCE);
    const hover = hoverAt(h, uri, CLONE_SOURCE, "o.clone()", 3);
    assert.ok(hover !== null, "the user impl hovers");
    const text = String(hover.contents.value);
    assert.ok(text.includes("fn clone(self: Other) -> Other"), `the impl's signature: ${text}`);
    assert.ok(!text.includes("shares no heap object"), "no deep-copy note rides the user impl");
  });
});

describe("the reserved `derive` keyword in the editor", () => {
  it("semantic tokens color `derive` as a keyword", () => {
    const source = ["fn main() -> i32 {", "  let derive = 1;", "  return 0;", "}"].join("\n");
    const h = createHarness();
    const uri = "file:///workspace/derive-tokens.rho";
    h.open(uri, source);
    const result = h.request("textDocument/semanticTokens/full", {
      textDocument: { uri },
    }) as { data?: number[] };
    assert.ok(Array.isArray(result.data), "semantic tokens answer");
    const tokens: Array<{ line: number; character: number; length: number; type: number }> = [];
    const data = result.data ?? [];
    let line = 0;
    let character = 0;
    for (let i = 0; i + 4 < data.length; i += 5) {
      if (data[i] !== 0) character = 0;
      line += data[i]!;
      character += data[i + 1]!;
      tokens.push({ line, character, length: data[i + 2]!, type: data[i + 3]! });
    }
    const lines = source.split("\n");
    const keywordTexts = tokens
      .filter((t) => t.type === KEYWORD_TOKEN_INDEX)
      .map((t) => (lines[t.line] ?? "").slice(t.character, t.character + t.length));
    assert.ok(
      keywordTexts.includes("derive"),
      `derive colors as a keyword: ${JSON.stringify(keywordTexts)}`,
    );
  });
});
