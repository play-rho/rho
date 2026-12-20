import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parse, formatResult, FnDecl, StructDecl, type Attribute } from "../src/index.js";

/** The single attribute of the first item, typed for the assertions. */
function firstAttr(src: string): { attr: Attribute; diagnostics: number } {
  const { module, diagnostics } = parse(src);
  const fn = module.items[0] as FnDecl;
  return { attr: fn.attributes![0]!, diagnostics: diagnostics.length };
}

describe("parser: attributes", () => {
  it("parses the three scoped forms with their names and spans", () => {
    // #[cfg(simd)] — the positive variant selection.
    const pos = firstAttr("#[cfg(simd)]\nfn fast() -> i32 { 1 }\n");
    assert.equal(pos.diagnostics, 0);
    assert.equal(pos.attr.attr, "cfg");
    assert.equal(pos.attr.negated, false);
    assert.equal(pos.attr.name, "simd");

    // #[cfg(not(simd))] — the negative selection.
    const neg = firstAttr("#[cfg(not(simd))]\nfn baseline() -> i32 { 2 }\n");
    assert.equal(neg.diagnostics, 0);
    assert.equal(neg.attr.attr, "cfg");
    assert.equal(neg.attr.negated, true);
    assert.equal(neg.attr.name, "simd");

    // #[requires(simd)] — the per-item contract.
    const req = firstAttr("#[requires(simd)]\nfn gated() -> i32 { 3 }\n");
    assert.equal(req.diagnostics, 0);
    assert.equal(req.attr.attr, "requires");
    assert.equal(req.attr.negated, false);
    assert.equal(req.attr.name, "simd");

    // #![requires(threads)] — the module-level contract.
    const mod = parse("#![requires(threads)]\nfn main() {}\n");
    assert.equal(mod.diagnostics.length, 0);
    assert.equal(mod.module.attributes!.length, 1);
    assert.equal(mod.module.attributes![0]!.attr, "requires");
    assert.equal(mod.module.attributes![0]!.name, "threads");
  });

  it("parses a hyphenated capability name as one name", () => {
    const { attr, diagnostics } = firstAttr("#[cfg(relaxed-simd)]\nfn r() -> i32 { 1 }\n");
    assert.equal(diagnostics, 0);
    assert.equal(attr.name, "relaxed-simd");
  });

  it("parses an attribute run above any item kind, and above methods", () => {
    const src = `#[cfg(simd)]
pub struct Wide {
  n: i32,
}

#[cfg(not(simd))]
pub const BASE: i32 = 1;

impl Wide {
    #[requires(simd)]
    pub fn n(self: Wide) -> i32 { self.n }
}
`;
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const s = module.items[0] as StructDecl;
    assert.equal(s.attributes![0]!.name, "simd");
    assert.equal((module.items[2] as { methods: FnDecl[] }).methods[0]!.attributes![0]!.attr, "requires");
  });

  it("refuses an unknown attribute word, naming the supported set", () => {
    const { diagnostics } = parse("#[deprecated]\nfn f() -> i32 { 1 }\n");
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0100");
    assert.match(diagnostics[0]!.message, /unknown attribute 'deprecated'/);
    assert.match(diagnostics[0]!.message, /#\[cfg\(name\)\]/);
    assert.match(diagnostics[0]!.message, /#\[requires\(name\)\]/);
    // The unknown attribute still parses the item below it: one error stands.
    const { module } = parse("#[deprecated]\nfn f() -> i32 { 1 }\n");
    assert.equal(module.items.length, 1);
  });

  it("refuses an unknown capability name, naming the feature set", () => {
    const { diagnostics } = parse("#[cfg(quantum)]\nfn f() -> i32 { 1 }\n");
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0100");
    assert.match(diagnostics[0]!.message, /unknown capability name 'quantum'/);
    assert.match(diagnostics[0]!.message, /simd/);
    assert.match(diagnostics[0]!.message, /threads/);
  });

  it("refuses #! above an item — the module form rides the top of the file", () => {
    const { diagnostics, module } = parse("fn a() {}\n#![requires(threads)]\nfn b() {}\n");
    assert.equal(diagnostics.length, 1);
    assert.match(diagnostics[0]!.message, /top of the file/);
    // Both items still parse: the refusal does not eat the program.
    assert.equal(module.items.length, 2);
  });

  it("refuses requires(not(..)) — the negative selection is cfg's", () => {
    const { diagnostics } = parse("#[requires(not(simd))]\nfn f() -> i32 { 1 }\n");
    assert.equal(diagnostics.length, 1);
    assert.match(diagnostics[0]!.message, /negative selection is cfg's/);
  });

  it("refuses a bare attribute without a name", () => {
    const { diagnostics } = parse("#[cfg]\nfn f() -> i32 { 1 }\n");
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0100");
    assert.match(diagnostics[0]!.message, /capability name/);
  });
});

describe("format: attributes", () => {
  it("prints attributes one per line above their item, idempotently", () => {
    const src = `#![requires(threads)]

#[cfg(simd)]
pub fn fast() -> i32 {
  1
}

#[cfg(not(simd))]
pub fn baseline() -> i32 {
  2
}
`;
    const first = formatResult(src);
    assert.equal(first.unplacedComments, 0);
    assert.equal(first.diagnostics.length, 0);
    assert.equal(first.text, src, "already-canonical source must not move");
    const second = formatResult(first.text);
    assert.equal(second.text, first.text, "format is idempotent");
  });

  it("keeps an attributed import out of the sorted import run", () => {
    const src = `import "b.rho";

#[cfg(simd)]
import "a.rho";
`;
    const out = formatResult(src);
    assert.equal(out.unplacedComments, 0);
    assert.equal(out.text, src);
  });

  it("formats a scrambled attribute spelling back onto one line", () => {
    const src = "#[cfg(simd)] pub fn fast() -> i32 { 1 }\n";
    const out = formatResult(src);
    assert.equal(out.unplacedComments, 0);
    assert.equal(out.text, "#[cfg(simd)]\npub fn fast() -> i32 {\n  1\n}\n");
    const again = formatResult(out.text);
    assert.equal(again.text, out.text, "format is idempotent");
  });
});
