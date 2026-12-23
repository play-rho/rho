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

  it("parses the export forms: the bare mark and the quoted rename", () => {
    // #[export] — the bare host-boundary mark; the feature-name field stays
    // empty and no rename rides.
    const bare = firstAttr("#[export]\npub fn go() -> i32 { 1 }\n");
    assert.equal(bare.diagnostics, 0);
    assert.equal(bare.attr.attr, "export");
    assert.equal(bare.attr.negated, false);
    assert.equal(bare.attr.name, "");
    assert.equal(bare.attr.rename, undefined);

    // #[export("jsName")] — the quoted rename, unescaped, its span carried.
    const src = '#[export("runFast")]\npub fn go() -> i32 { 1 }\n';
    const { module, diagnostics } = parse(src);
    assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
    const fn = module.items[0] as FnDecl;
    const attr = fn.attributes![0]!;
    assert.equal(attr.attr, "export");
    assert.equal(attr.rename, "runFast");
    assert.equal(attr.renameSpan?.start, src.indexOf('"runFast"'));
    assert.equal(attr.renameSpan?.end, src.indexOf('"runFast"') + '"runFast"'.length);

    // The module-level form never takes the export word.
    const { diagnostics: bang } = parse("#![export]\nfn main() {}\n");
    assert.equal(bang.length, 1);
    assert.equal(bang[0]!.code, "E0100");
  });

  it("parses the target forms: cfg(target(name)) and its not twin", () => {
    const pos = firstAttr("#[cfg(target(browser))]\nfn shim() -> i32 { 1 }\n");
    assert.equal(pos.diagnostics, 0);
    assert.equal(pos.attr.attr, "cfg");
    assert.equal(pos.attr.isTarget, true);
    assert.equal(pos.attr.negated, false);
    assert.equal(pos.attr.name, "browser");

    const neg = firstAttr("#[cfg(not(target(node)))]\nfn plain() -> i32 { 2 }\n");
    assert.equal(neg.diagnostics, 0);
    assert.equal(neg.attr.isTarget, true);
    assert.equal(neg.attr.negated, true);
    assert.equal(neg.attr.name, "node");

    // A feature cfg carries no isTarget bit.
    const feat = firstAttr("#[cfg(simd)]\nfn fast() -> i32 { 3 }\n");
    assert.equal(feat.attr.isTarget, undefined);
    assert.equal(feat.attr.name, "simd");
  });

  it("refuses an unknown target name, naming the vocabulary", () => {
    const { diagnostics } = parse("#[cfg(target(wasmtime))]\nfn f() -> i32 { 0 }\n");
    assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics));
    assert.match(diagnostics[0]!.message, /unknown target name 'wasmtime'/);
    assert.match(diagnostics[0]!.message, /wasm, browser, node/);
  });

  it("refuses requires(target(..)) — the target selection is cfg's", () => {
    const { diagnostics } = parse("#[requires(target(browser))]\nfn f() -> i32 { 0 }\n");
    assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics));
    assert.match(diagnostics[0]!.message, /a target is cfg's selection/);
  });

  it("prints the target forms back, idempotently", () => {
    const src = "#[cfg(target(browser))]\n#[cfg(not(target(node)))]\nfn f() -> i32 {\n  0\n}\n";
    const out = formatResult(src);
    assert.equal(out.changed, false, JSON.stringify(out.text));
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
    const src = `import "b";

#[cfg(simd)]
import "a";
`;
    const out = formatResult(src);
    assert.equal(out.unplacedComments, 0);
    assert.equal(out.text, src);
  });

  it("prints the export forms back: bare and quoted rename, idempotently", () => {
    const src = '#[export("runFast")] pub fn go() -> i32 { 1 }\n\n#[export] pub struct S { n: i32 }\n';
    const out = formatResult(src);
    assert.equal(out.unplacedComments, 0);
    assert.equal(out.diagnostics.length, 0);
    assert.equal(
      out.text,
      '#[export("runFast")]\npub fn go() -> i32 {\n  1\n}\n\n#[export]\npub struct S {\n  n: i32,\n}\n',
    );
    const again = formatResult(out.text);
    assert.equal(again.text, out.text, "format is idempotent");
  });

  it("prints the export mark's arguments whole: the face, the worker word, the comma form", () => {
    // Every argument the parser carries prints back: a dropped argument
    // changes the mark's meaning (a bare `#[export]` on a fn is the plain
    // export, not the worker face), so the parenthesized forms — the face
    // identifier, the worker word, and rename and worker together, the
    // rename first — each come back exactly as written, idempotently.
    const src = [
      "#[export(handle)] pub struct H { n: i32 }",
      "",
      "#[export(value)] pub struct V { n: i32 }",
      "",
      "#[export(worker)] pub fn crunch(n: i32) -> i32 { n }",
      "",
      '#[export("crunchLong", worker)] pub fn grind(n: i32) -> i32 { n }',
      "",
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n");
    const canonical =
      "#[export(handle)]\npub struct H {\n  n: i32,\n}\n\n#[export(value)]\npub struct V {\n  n: i32,\n}\n\n#[export(worker)]\npub fn crunch(n: i32) -> i32 {\n  n\n}\n\n#[export(\"crunchLong\", worker)]\npub fn grind(n: i32) -> i32 {\n  n\n}\n\nfn main() -> i32 {\n  0\n}\n";
    const out = formatResult(src);
    assert.equal(out.unplacedComments, 0);
    assert.equal(out.diagnostics.length, 0);
    assert.equal(out.text, canonical, "every export argument prints whole");
    const again = formatResult(out.text);
    assert.equal(again.text, canonical, "format is idempotent");
  });

  it("formats a scrambled attribute spelling back onto one line", () => {
    const src = "#[cfg(simd)] pub fn fast() -> i32 { 1 }\n";
    const out = formatResult(src);
    assert.equal(out.unplacedComments, 0);
    assert.equal(out.text, "#[cfg(simd)]\npub fn fast() -> i32 {\n  1\n}\n");
    const again = formatResult(out.text);
    assert.equal(again.text, out.text, "format is idempotent");
  });

  it("stacked attributes on struct, enum and impl items print one per line, idempotently", () => {
    // The breadth the attribute grammar allows: `#[cfg]` stacked with
    // `#[requires]` on the three item kinds, scrambled onto one line with
    // the item — the canonical form is one attribute per line above what it
    // marks, and the run never grows or shrinks.
    const src =
      "#[cfg(simd)] #[requires(simd)] struct Wide { n: i32 }\n\n#[cfg(not(threads))] #[requires(simd)] enum Shade { Pale, Deep(i32) }\n";
    const out = formatResult(src);
    assert.equal(out.unplacedComments, 0);
    assert.equal(out.diagnostics.length, 0);
    assert.equal(
      out.text,
      "#[cfg(simd)]\n#[requires(simd)]\nstruct Wide {\n  n: i32,\n}\n\n#[cfg(not(threads))]\n#[requires(simd)]\nenum Shade {\n  Pale,\n  Deep(i32),\n}\n",
    );
    const again = formatResult(out.text);
    assert.equal(again.text, out.text, "format is idempotent");
  });

  it("a method's stacked attributes print above it inside the impl block", () => {
    // Regression: the impl printer skipped the method's own attributes, so
    // `rho fmt` silently rewrote the gated program — a dropped `#[cfg]`
    // compiles the method out of the simd build, a dropped `#[requires]`
    // loosens the contract, and no comment was reported lost. The printer
    // now spells them like a top-level item's: one per line at the method's
    // own indent, below any lead comments.
    const src = "impl Wide {\n  #[cfg(simd)] #[requires(simd)] pub fn n(self: Wide) -> i32 { self.n }\n}\n";
    const out = formatResult(src);
    assert.equal(out.unplacedComments, 0);
    assert.equal(out.diagnostics.length, 0);
    assert.equal(
      out.text,
      "impl Wide {\n  #[cfg(simd)]\n  #[requires(simd)]\n  pub fn n(self: Wide) -> i32 {\n    self.n\n  }\n}\n",
    );
    const again = formatResult(out.text);
    assert.equal(again.text, out.text, "format is idempotent");
    // The canonical form is already in place: the formatter leaves it alone.
    const canonical = "impl W {\n  #[cfg(simd)]\n  #[requires(simd)]\n  fn n(self: W) -> i32 {\n    self.n\n  }\n}\n";
    const kept = formatResult(canonical);
    assert.equal(kept.text, canonical, "already-canonical source must not move");
    assert.equal(kept.changed, false);
  });

  it("a comment above a method's attribute run stays attached; an unplaceable comment refuses untouched", () => {
    // The comment describes the attribute run: it stays directly above the
    // run, the formatter losing nothing (unplaced 0). A comment BETWEEN two
    // attributes has no line of the canonical layout to print on — the
    // untouched-source law answers: the file comes back exactly as written,
    // comment included, with unplacedComments naming the one it could not
    // place.
    const src = "impl W {\n  // gated behind simd\n  #[cfg(simd)]\n  #[requires(simd)]\n  fn n(self: W) -> i32 { self.n }\n}\n";
    const out = formatResult(src);
    assert.equal(out.unplacedComments, 0);
    assert.equal(
      out.text,
      "impl W {\n  // gated behind simd\n  #[cfg(simd)]\n  #[requires(simd)]\n  fn n(self: W) -> i32 {\n    self.n\n  }\n}\n",
    );
    const again = formatResult(out.text);
    assert.equal(again.text, out.text, "format is idempotent");
    const between = "#[cfg(simd)]\n// the simd-only contract\n#[requires(simd)]\nfn f() -> i32 { 1 }\n";
    const refused = formatResult(between);
    assert.equal(refused.changed, false, "the formatter refuses the run it cannot place");
    assert.equal(refused.unplacedComments, 1);
    assert.equal(refused.text, between, "the source comes back exactly as written, comment included");
  });
});
