import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LspServer, type LspLocation, type PublishDiagnosticsParams, type TypeHierarchyItem } from "../src/handlers.js";

/**
 * The type-directed navigation surface: Go to Declaration, Go to Type
 * Definition, and the Type Hierarchy. rho has no forward declarations —
 * every declaration is its own definition — so Go to Declaration answers
 * exactly what Go to Definition answers, and the capability exists so the
 * editor's command answers instead of falling back to nothing. Type
 * Definition reads the checker's own resolved types (the same tables hover
 * reads): a binding answers its concrete base, a fn its return type, a
 * field use its declared type, a trait name the trait itself. The type
 * hierarchy is the impl graph: a type's supertypes are the traits its impl
 * blocks satisfy, a trait's subtypes are the types whose impl blocks
 * satisfy it — rho has no inheritance between types, so a type has no
 * subtypes and a trait no supertypes. An imported type's items map into
 * the declaring module's own file.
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

/** The 0-based position of `needle`'s first character, `ahead` chars in. */
function positionOf(source: string, needle: string, ahead = 0): { line: number; character: number } {
  const offset = source.indexOf(needle);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const at = offset + ahead;
  const lines = source.slice(0, at).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

const URI = "file:///workspace/types.rho";

const SOURCE = [
  "trait Draw {",
  "  fn area(self) -> i32;",
  "}",
  "",
  "struct Point {",
  "  x: i32,",
  "}",
  "",
  "impl Draw for Point {",
  "  fn area(self) -> i32 {",
  "    self.x",
  "  }",
  "}",
  "",
  "enum Shape {",
  "  Dot(i32),",
  "}",
  "",
  "impl Draw for Shape {",
  "  fn area(self) -> i32 {",
  "    0",
  "  }",
  "}",
  "",
  "struct Inner {",
  "  n: i32,",
  "}",
  "",
  "struct Outer {",
  "  inner: Inner,",
  "}",
  "",
  "fn render(d: dyn Draw) -> i32 {",
  "  d.area()",
  "}",
  "",
  "fn main() -> i32 {",
  "  let p = Point { x: 3 };",
  "  let o = Outer { inner: Inner { n: 1 } };",
  "  let v = o.inner;",
  "  let s = Shape.Dot(2);",
  "  let code = render(p);",
  "  let n = 3;",
  "  code",
  "}",
].join("\n");

describe("go to declaration and type definition", () => {
  it("advertises declaration, typeDefinition and typeHierarchy on initialize", () => {
    const h = createHarness();
    const result = h.request("initialize", { capabilities: {} });
    assert.equal(result.capabilities.declarationProvider, true);
    assert.equal(result.capabilities.typeDefinitionProvider, true);
    assert.equal(result.capabilities.typeHierarchyProvider, true);
  });

  it("answers Go to Declaration with the definition's location (no forward declarations)", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    const at = positionOf(SOURCE, "render(p)");
    const decl = h.request("textDocument/declaration", {
      textDocument: { uri: URI },
      position: at,
    }) as LspLocation | null;
    const def = h.request("textDocument/definition", {
      textDocument: { uri: URI },
      position: at,
    }) as LspLocation | null;
    assert.deepEqual(decl, def, "the declaration IS the definition in rho");
    assert.deepEqual(decl!.range.start, { line: 32, character: 3 }, "the fn's name token");
  });

  it("answers type definition from a binding's resolved type, a use site included", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    // The inferred struct type of a let binding, from its use site (the `p`
    // inside render's argument list).
    const use = h.request("textDocument/typeDefinition", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "render(p)", 7),
    }) as LspLocation | null;
    assert.deepEqual(use!.range.start, { line: 4, character: 7 }, "the Point declaration's name");
    // From the let name itself.
    const atLet = h.request("textDocument/typeDefinition", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "p = Point"),
    }) as LspLocation | null;
    assert.deepEqual(atLet!.range.start, { line: 4, character: 7 });
  });

  it("answers type definition with the trait behind a dyn use, and from a type position", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    // The parameter's dyn Draw type, from the use inside the body.
    const fromUse = h.request("textDocument/typeDefinition", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "d.area()"),
    }) as LspLocation | null;
    assert.deepEqual(fromUse!.range.start, { line: 0, character: 6 }, "the Draw trait's name");
    // From the written `dyn Draw` annotation (a type position).
    const fromAnnotation = h.request("textDocument/typeDefinition", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "dyn Draw", 4),
    }) as LspLocation | null;
    assert.deepEqual(fromAnnotation!.range.start, { line: 0, character: 6 });
  });

  it("answers type definition for a fn's return type, a field's declared type and a variant's enum", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    // `render`'s return type is i32 — no user declaration, null. A fn whose
    // return is a struct would answer that struct; the pin here is the
    // honest null.
    const fnReturn = h.request("textDocument/typeDefinition", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "let code = render(p);", 8),
    }) as LspLocation | null;
    assert.equal(fnReturn, null, "i32 is no user-declared type");

    // The `inner` field use carries the field's declared type: Inner.
    const field = h.request("textDocument/typeDefinition", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "o.inner;", 2),
    }) as LspLocation | null;
    assert.deepEqual(field!.range.start, { line: 24, character: 7 }, "the Inner struct's name");

    // A variant constructor's payload type is its enum.
    const variant = h.request("textDocument/typeDefinition", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "Shape.Dot(2)"),
    }) as LspLocation | null;
    assert.deepEqual(variant!.range.start, { line: 14, character: 5 }, "the Shape enum's name");

    // A primitive-typed binding has no declaration to open.
    const prim = h.request("textDocument/typeDefinition", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "let n = 3;", 4),
    }) as LspLocation | null;
    assert.equal(prim, null);
  });
});

describe("the type hierarchy", () => {
  it("prepares a type from its declaration or any use, and answers nothing off a type", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    const prepared = h.request("textDocument/prepareTypeHierarchy", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "Point {"),
    }) as TypeHierarchyItem[] | null;
    assert.ok(prepared !== null && prepared.length === 1, JSON.stringify(prepared));
    assert.equal(prepared[0]!.name, "Point");
    assert.equal(prepared[0]!.uri, URI);
    assert.deepEqual(prepared[0]!.selectionRange.start, { line: 4, character: 7 });
    assert.deepEqual(prepared[0]!.range.start, { line: 4, character: 0 }, "the whole declaration");

    // From a use site (the struct literal's type name): the same
    // declaration, the same identity. A local binding's use does not
    // prepare — the hierarchy roots on types, not on variables.
    const fromUse = h.request("textDocument/prepareTypeHierarchy", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "= Point {", 2),
    }) as TypeHierarchyItem[] | null;
    assert.deepEqual(fromUse![0]!.selectionRange, prepared[0]!.selectionRange);
    const offLocal = h.request("textDocument/prepareTypeHierarchy", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "render(p)", 7),
    }) as TypeHierarchyItem[] | null;
    assert.equal(offLocal, null, "a variable is not a hierarchy root");

    // A fn is not a type.
    const off = h.request("textDocument/prepareTypeHierarchy", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "render(d: dyn Draw)"),
    }) as TypeHierarchyItem[] | null;
    assert.equal(off, null);
  });

  it("answers a struct's supertypes with the traits its impls satisfy", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    const prepared = h.request("textDocument/prepareTypeHierarchy", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "Point {"),
    }) as TypeHierarchyItem[];
    const supers = h.request("textDocument/typeHierarchy/supertypes", {
      item: prepared[0]!,
    }) as TypeHierarchyItem[];
    assert.equal(supers.length, 1, JSON.stringify(supers));
    assert.equal(supers[0]!.name, "Draw");
    assert.deepEqual(supers[0]!.selectionRange.start, { line: 0, character: 6 });

    // A trait has no supertypes: rho has no trait inheritance.
    const traitPrepared = h.request("textDocument/prepareTypeHierarchy", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "Draw {"),
    }) as TypeHierarchyItem[];
    const traitSupers = h.request("textDocument/typeHierarchy/supertypes", {
      item: traitPrepared[0]!,
    }) as TypeHierarchyItem[];
    assert.deepEqual(traitSupers, []);
  });

  it("answers a trait's subtypes with the implementing types' declarations", () => {
    const h = createHarness();
    h.open(URI, SOURCE);
    assert.deepEqual(h.lastDiagnostics(URI)?.diagnostics.map((d) => d.message), []);
    const prepared = h.request("textDocument/prepareTypeHierarchy", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "Draw {"),
    }) as TypeHierarchyItem[];
    const subs = h.request("textDocument/typeHierarchy/subtypes", {
      item: prepared[0]!,
    }) as TypeHierarchyItem[];
    assert.deepEqual(
      subs.map((s) => s.name).sort(),
      ["Point", "Shape"],
      JSON.stringify(subs),
    );
    for (const sub of subs) {
      assert.equal(sub.uri, URI, "each implementor answers its own file");
    }
    const point = subs.find((s) => s.name === "Point")!;
    assert.deepEqual(point.selectionRange.start, { line: 4, character: 7 });

    // A struct has no subtypes: rho has no inheritance between types.
    const structPrepared = h.request("textDocument/prepareTypeHierarchy", {
      textDocument: { uri: URI },
      position: positionOf(SOURCE, "Point {"),
    }) as TypeHierarchyItem[];
    const structSubs = h.request("textDocument/typeHierarchy/subtypes", {
      item: structPrepared[0]!,
    }) as TypeHierarchyItem[];
    assert.deepEqual(structSubs, []);
  });

  it("maps an imported type's hierarchy into the declaring module's own file", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-typehier-"));
    try {
      const vecPath = join(dir, "vec.rho");
      const vecSource = [
        "pub trait Movable {",
        "  fn shift(self, dx: i32) -> i32;",
        "}",
        "",
        "pub struct Cell {",
        "  value: i32,",
        "}",
        "",
        "impl Movable for Cell {",
        "  fn shift(self, dx: i32) -> i32 {",
        "    self.value + dx",
        "  }",
        "}",
        "",
      ].join("\n");
      writeFileSync(vecPath, vecSource);
      const mainPath = join(dir, "main.rho");
      const mainSource = [
        'import "vec";',
        "",
        "fn main() -> i32 {",
        "  let cell = vec.Cell { value: 7 };",
        "  cell.value",
        "}",
      ].join("\n");
      writeFileSync(mainPath, mainSource);
      const uri = pathToFileURL(mainPath).href;
      const vecUri = pathToFileURL(vecPath).href;
      const h = createHarness();
      h.open(uri, mainSource);
      assert.deepEqual(h.lastDiagnostics(uri)?.diagnostics.map((d) => d.message), [], "the project compiles clean");

      // The binding's type definition lives in the declaring module's file.
      const typeDef = h.request("textDocument/typeDefinition", {
        textDocument: { uri },
        position: positionOf(mainSource, "cell = vec.Cell"),
      }) as LspLocation | null;
      assert.equal(typeDef!.uri, vecUri, "the type definition opens the declaring file");
      assert.deepEqual(typeDef!.range.start, { line: 4, character: 11 }, "the Cell declaration, in vec.rho's own coordinates");

      // The hierarchy rides the same mapping: supertypes answer the trait's
      // declaration in its own file.
      const prepared = h.request("textDocument/prepareTypeHierarchy", {
        textDocument: { uri },
        position: positionOf(mainSource, "Cell { value: 7"),
      }) as TypeHierarchyItem[] | null;
      assert.ok(prepared !== null && prepared.length === 1, JSON.stringify(prepared));
      assert.equal(prepared[0]!.uri, vecUri);
      assert.equal(prepared[0]!.name, "Cell");
      const supers = h.request("textDocument/typeHierarchy/supertypes", {
        item: prepared[0]!,
      }) as TypeHierarchyItem[];
      assert.equal(supers.length, 1, JSON.stringify(supers));
      assert.equal(supers[0]!.name, "Movable");
      assert.equal(supers[0]!.uri, vecUri);
      assert.deepEqual(supers[0]!.selectionRange.start, { line: 0, character: 10 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
