import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parse, formatResult, compile, generateAbiJson, walkDeclarableMethods, FnDecl, StructDecl, type Attribute } from "../src/index.js";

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

  it("refuses an unknown word in the module form, with the module-form list", () => {
    // The `#![...]` spelling carries the same attribute vocabulary: an
    // unknown word there refuses with the item forms AND the module form
    // named, and the item below still parses.
    const { diagnostics, module } = parse("#![bogus]\nfn main() -> i32 { 0 }\n");
    assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics));
    assert.equal(diagnostics[0]!.code, "E0100");
    assert.match(diagnostics[0]!.message, /unknown attribute 'bogus'/);
    assert.match(diagnostics[0]!.message, /#!\[requires\(name\)\] at the top of a module/);
    assert.equal(module.items.length, 1);
  });

  it("refuses an unknown tier in the module requires contract", () => {
    // The module form's name rides the same tier vocabulary the item form
    // states: an unknown name refuses at the attribute. (One refusal comes
    // from the attribute walk; any later diagnostics are the recovery's own
    // and this pin holds only the attribute's voice.)
    const { diagnostics } = parse("#![requires(no-simd-ext)]\nfn main() -> i32 { 0 }\n");
    assert.ok(diagnostics.length >= 1);
    const hit = diagnostics.find((d) => /unknown capability name 'no-simd-ext'/.test(d.message));
    assert.ok(hit !== undefined, JSON.stringify(diagnostics.map((d) => `${d.code}: ${d.message}`)));
    assert.match(hit!.message, /requires states a wasm tier contract/);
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
    // spells them like a top-level item's: one per line at the method's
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

describe("format: attribute fidelity — the spellings' semantic round trip", () => {
  /**
   * The class-level oracle behind the per-spelling pins below: `rho fmt`
   * must preserve a mark's MEANING, not just its tokens — a dropped or
   * reordered argument silently changes the program (a bare `#[export]` is
   * the plain export, not the worker face). So every spelling goes through
   * the real pipeline twice: the original and the formatted text both
   * compile, and the two builds answer the same ABI identity —
   * `generateAbiJson` byte-equal (the export table with the renamed names,
   * the handle-face rows, the docs runs and the worker marks) and the
   * declaration walk's records equal (the worker flag the glue's Promise
   * face reads). The wasm bytes themselves are NOT pinned byte-identical:
   * the module legitimately carries source-position metadata (the trap
   * sites' line numbers), which reformatting moves. The formatted output
   * must also keep every mark's canonical text and be idempotent.
   */
  function roundTrip(
    name: string,
    src: string,
    expected: string[],
    opts?: { build: { features?: string[]; target?: string } },
  ): void {
    const res = formatResult(src);
    assert.equal(res.unplacedComments, 0, `${name}: nothing lost`);
    assert.equal(res.diagnostics.length, 0, `${name}: ${JSON.stringify(res.diagnostics)}`);
    for (const mark of expected) {
      assert.ok(res.text.includes(mark), `${name}: the mark's text must survive, wanted ${mark} in ${JSON.stringify(res.text)}`);
    }
    const again = formatResult(res.text);
    assert.equal(again.text, res.text, `${name}: format is idempotent`);
    const c1 = compile(src, opts);
    assert.equal(c1.ok, true, `${name}: the original compiles`);
    const c2 = compile(res.text, opts);
    assert.equal(c2.ok, true, `${name}: the formatted text compiles`);
    const a1 = generateAbiJson(c1.wasm!);
    const a2 = generateAbiJson(c2.wasm!);
    assert.ok(a1 !== undefined, `${name}: the original's rho_abi section reads`);
    assert.ok(a2 !== undefined, `${name}: the formatted build's rho_abi section reads`);
    assert.equal(a2, a1, `${name}: the ABI identity (exports, faces, docs, marks) is unchanged by formatting`);
    const w1 = JSON.stringify(walkDeclarableMethods(c1.wasm!, []));
    const w2 = JSON.stringify(walkDeclarableMethods(c2.wasm!, []));
    assert.equal(w2, w1, `${name}: the declaration walk (worker flags, doc rows) is unchanged by formatting`);
  }

  it("every cfg spelling round trips whole", () => {
    roundTrip("cfg.feature", "#[cfg(simd)]\nfn fast() -> i32 { 1 }\n\nfn main() -> i32 { 0 }\n", ["#[cfg(simd)]"]);
    roundTrip("cfg.not", "#[cfg(not(simd))]\nfn slow() -> i32 { 2 }\n\nfn main() -> i32 { 0 }\n", ["#[cfg(not(simd))]"]);
    roundTrip(
      "cfg.target",
      "#[cfg(target(node))]\nfn shim() -> i32 { 1 }\n\n#[cfg(not(target(node)))]\nfn shim() -> i32 { 2 }\n\nfn main() -> i32 { 0 }\n",
      ["#[cfg(target(node))]", "#[cfg(not(target(node)))]"],
    );
    roundTrip(
      "cfg.hyphenated",
      "#[cfg(relaxed-simd)]\nfn r() -> i32 { 1 }\n\nfn main() -> i32 { 0 }\n",
      ["#[cfg(relaxed-simd)]"],
    );
    roundTrip("cfg.threads", "#[cfg(threads)]\nfn t() -> i32 { 1 }\n\nfn main() -> i32 { 0 }\n", ["#[cfg(threads)]"]);
  });

  it("the requires forms round trip whole — the item contract and the module header", () => {
    roundTrip("requires.item", "#[requires(simd)]\nfn r() -> i32 { 1 }\n\nfn main() -> i32 { 0 }\n", ["#[requires(simd)]"]);
    roundTrip(
      "requires.module",
      "#![requires(threads)]\n\nfn main() -> i32 { 0 }\n",
      ["#![requires(threads)]"],
      { build: { features: ["threads"] } },
    );
  });

  it("every export spelling round trips whole — bare, rename, worker, faces, the comma form", () => {
    roundTrip("export.bare.fn", "#[export]\npub fn go() -> i32 { 1 }\n\nfn main() -> i32 { 0 }\n", ["#[export]"]);
    roundTrip("export.bare.struct", "#[export]\npub struct S { n: i32 }\n\nfn main() -> i32 { 0 }\n", ["#[export]"]);
    roundTrip("export.rename", '#[export("runFast")]\npub fn go() -> i32 { 1 }\n\nfn main() -> i32 { 0 }\n', ['#[export("runFast")]']);
    // The rename's ESCAPES: the parser unescapes the literal, the printer
    // spells the unescaped value back — the same string, one canonical
    // spelling (the ABI carries the value, so the identity holds).
    roundTrip("export.rename.escape", '#[export("js\\u0041Name")]\npub fn go() -> i32 { 1 }\n\nfn main() -> i32 { 0 }\n', []);
    roundTrip("export.worker", "#[export(worker)]\npub fn crunch(n: i32) -> i32 { n }\n\nfn main() -> i32 { 0 }\n", ["#[export(worker)]"]);
    roundTrip(
      "export.handle",
      "#[export(handle)]\npub struct Counter {\n  count: i32,\n}\n\nimpl Counter {\n  pub fn value(self) -> i32 {\n    self.count\n  }\n}\n\nfn main() -> i32 { 0 }\n",
      ["#[export(handle)]"],
    );
    roundTrip("export.value", "#[export(value)]\npub struct V { n: i32 }\n\nfn main() -> i32 { 0 }\n", ["#[export(value)]"]);
    roundTrip(
      "export.comma",
      '#[export("crunchLong", worker)]\npub fn grind(n: i32) -> i32 { n }\n\nfn main() -> i32 { 0 }\n',
      ['#[export("crunchLong", worker)]'],
    );
  });

  it("the layout and real-time marks round trip whole", () => {
    roundTrip("repr.packed", "#[repr(packed)]\npub struct P { a: byte, b: i32 }\n\nfn main() -> i32 { 0 }\n", ["#[repr(packed)]"]);
    roundTrip("real_time", "#[real_time]\nfn rt(n: i32) -> i32 { n + 1 }\n\nfn main() -> i32 { rt(1) }\n", ["#[real_time]"]);
  });

  it("stacked attributes round trip whole, on every marked kind", () => {
    roundTrip(
      "stacked.cfg.requires",
      "#[cfg(simd)]\n#[requires(simd)]\nfn w() -> i32 { 1 }\n\nfn main() -> i32 { 0 }\n",
      ["#[cfg(simd)]", "#[requires(simd)]"],
    );
    roundTrip(
      "stacked.export.cfg",
      "#[export(worker)]\n#[cfg(threads)]\npub fn w(n: i32) -> i32 { n }\n\nfn main() -> i32 { 0 }\n",
      ["#[export(worker)]", "#[cfg(threads)]"],
    );
    roundTrip(
      "stacked.three.marks",
      "#[real_time]\n#[cfg(simd)]\n#[requires(simd)]\nfn w(n: i32) -> i32 { n }\n\nfn main() -> i32 { 0 }\n",
      ["#[real_time]", "#[cfg(simd)]", "#[requires(simd)]"],
    );
    roundTrip(
      "stacked.on.method",
      "struct H {\n  n: i32,\n}\n\nimpl H {\n  #[requires(simd)]\n  pub fn get(self) -> i32 {\n    self.n\n  }\n}\n\nfn main() -> i32 { 0 }\n",
      ["#[requires(simd)]"],
    );
    roundTrip("on.import", '#[cfg(target(node))]\nimport "std/fs" as fs;\n\nfn main() -> i32 { 0 }\n', ["#[cfg(target(node))]"]);
    roundTrip("on.const", "#[cfg(simd)]\nconst K: i32 = 1;\n\nfn main() -> i32 { K }\n", ["#[cfg(simd)]"]);
    roundTrip("on.extern", '#[cfg(simd)]\nextern "rho_clock" fn monotonicMs() -> f64;\n\nfn main() -> i32 {\n  let _ = monotonicMs();\n  0\n}\n', ["#[cfg(simd)]"]);
    roundTrip("on.trait", "#[cfg(simd)]\ntrait T {\n  fn m(self) -> i32;\n}\n\nfn main() -> i32 { 0 }\n", ["#[cfg(simd)]"]);
  });

  it("a doc run above an attribute stays attached — and reaches the ABI's docs record", () => {
    // The doc run belongs to the item below the attribute run: the formatter
    // keeps it above the marks, and the compiled surface record carries the
    // run — both orders (doc above a plain export, doc above the worker
    // mark) answer the same docs row and worker flag formatted as written.
    // (The section's own record order — docs 13 before worker-exports 14 —
    // is the emitter's law, pinned in dts.test.ts's docs block; this pin is
    // the formatter's: the attachment survives `rho fmt`.)
    const src = "/// The long crunch.\n#[export(worker)]\npub fn crunch(n: i32) -> i32 { n }\n\nfn main() -> i32 { 0 }\n";
    const res = formatResult(src);
    assert.equal(res.unplacedComments, 0);
    assert.equal(res.text.includes("/// The long crunch.\n#[export(worker)]"), true, JSON.stringify(res.text));
    const again = formatResult(res.text);
    assert.equal(again.text, res.text, "format is idempotent");
    const c1 = compile(src);
    const c2 = compile(res.text);
    assert.equal(c1.ok && c2.ok, true);
    const w1 = walkDeclarableMethods(c1.wasm!, [])!.methods;
    const w2 = walkDeclarableMethods(c2.wasm!, [])!.methods;
    assert.deepEqual(w2, w1, "the doc row and the worker flag survive formatting");
    assert.equal(w1[0]!.doc, "The long crunch.");
    assert.equal(w1[0]!.worker, true);
  });

  it("scrambled spellings normalize onto the canonical line without losing the mark", () => {
    roundTrip("scrambled.cfg", "#[ cfg( simd ) ]\nfn fast() -> i32 { 1 }\n\nfn main() -> i32 { 0 }\n", ["#[cfg(simd)]"]);
    roundTrip("oneLine.cfg", "#[cfg(simd)] pub fn fast() -> i32 { 1 }\n\nfn main() -> i32 { 0 }\n", ["#[cfg(simd)]"]);
    roundTrip(
      "scrambled.export",
      '#[export( "jsName" , worker )]\npub fn grind(n: i32) -> i32 { n }\n\nfn main() -> i32 { 0 }\n',
      ['#[export("jsName", worker)]'],
    );
  });

  it("comments the attribute layout cannot place refuse untouched — the law, not a loss", () => {
    // A doc run BETWEEN two attribute lines and a trailing comment after an
    // attribute have no line of the canonical layout to print on: the
    // untouched-source law answers (the file comes back exactly as written,
    // the comment included, unplacedComments naming the one it could not
    // place). Semantics are trivially preserved — nothing moved.
    for (const src of [
      "#[export(worker)]\n/// worker doc\n#[cfg(threads)]\npub fn w(n: i32) -> i32 { n }\n",
      "#[cfg(simd)] // trailing\nfn f() -> i32 { 1 }\n",
    ]) {
      const refused = formatResult(src);
      assert.equal(refused.changed, false, JSON.stringify(src));
      assert.equal(refused.unplacedComments, 1);
      assert.equal(refused.text, src);
    }
  });
});
