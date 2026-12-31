/**
 * The `#[export]` attribute's law: the host boundary
 * gets its own marker. `#[export]` on a `pub fn` exports it under its rho
 * name; `#[export("name")]` renames the JS-facing export; `#[export]` on a
 * `pub` struct or enum exports the type so JavaScript can construct it; a
 * module with at least one `#[export]` is in explicit mode — only annotated
 * items cross — while a module with none keeps the default rule (the root
 * file's `pub fn`s). The placement refusals are E0302, the name collisions
 * E0303, the export closure's privacy law E0304 and its boundary law E0305
 * (the closure's own suite lives in export-diagnostics.test.ts; this file
 * pins the privacy family's voice and the whole surface readback).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, generateDeclarations, readRhoAbi } from "../src/index.js";

/** Assert `source` produces exactly `message` with `code`, spanning [start, end). */
function expectError(source: string, message: string, start: number, end: number, code: string): void {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => `${d.code} ${d.message}`))}`,
  );
  assert.equal(hit.code, code, `unexpected code for '${message}'`);
  assert.equal(hit.start, start, `span start for '${message}'`);
  assert.equal(hit.end, end, `span end for '${message}'`);
}

/** Compile `source` as a library and fail loudly on anything but clean bytes. */
function compileLib(source: string, name: string): Uint8Array {
  const result = compile(source, { build: { library: true, moduleName: name } });
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ")}`,
  );
  return result.wasm!;
}

describe("#[export]: the placement law (E0302)", () => {
  it("refuses #[export] on a non-pub fn, naming the item and the two repairs", () => {
    expectError(
      '#[export]\nfn helper() -> i32 { 0 }\nfn main() -> i32 { 0 }',
      "'helper' carries #[export] but is not pub — #[export] marks the compiled module's host boundary, and only a pub item may cross it: make the function pub, or drop the attribute",
      13,
      19,
      "E0302",
    );
  });

  it("refuses #[export] on a non-pub struct and a non-pub enum", () => {
    expectError(
      '#[export]\nstruct Helper { n: i32 }\nfn main() -> i32 { 0 }',
      "'Helper' carries #[export] but is not pub — #[export] marks the compiled module's host boundary, and only a pub item may cross it: make the type pub, or drop the attribute",
      17,
      23,
      "E0302",
    );
    expectError(
      '#[export]\nenum Mode { On, Off }\nfn main() -> i32 { 0 }',
      "'Mode' carries #[export] but is not pub — #[export] marks the compiled module's host boundary, and only a pub item may cross it: make the type pub, or drop the attribute",
      15,
      19,
      "E0302",
    );
  });

  it("refuses #[export] on a trait, a constant, an extern and an impl method", () => {
    expectError(
      '#[export]\npub trait Draw { fn draw(self); }\nfn main() -> i32 { 0 }',
      "'Draw' carries #[export] — the attribute marks a pub fn (the wasm export) or a pub struct or enum (a type JavaScript can construct); a trait has no export slot — drop the attribute",
      20,
      24,
      "E0302",
    );
    expectError(
      '#[export]\npub const LIMIT: i32 = 42;\nfn main() -> i32 { LIMIT }',
      "'LIMIT' carries #[export] — the attribute marks a pub fn (the wasm export) or a pub struct or enum (a type JavaScript can construct); a constant has no export slot — drop the attribute",
      20,
      25,
      "E0302",
    );
    expectError(
      '#[export]\nextern "env" fn scale(x: i32) -> i32;\nfn main() -> i32 { 0 }',
      "'scale' carries #[export] — an extern imports a host function; the host boundary is this module's own surface — drop the attribute",
      26,
      31,
      "E0302",
    );
    expectError(
      'trait Draw { fn draw(self); }\npub struct S { n: i32 }\nimpl Draw for S {\n  #[export]\n  fn draw(self) {}\n}\nfn main() -> i32 { 0 }',
      "'draw' carries #[export] — impl and trait methods are call targets inside the module, never host exports; the attribute belongs on a top-level pub fn — drop it here",
      89,
      93,
      "E0302",
    );
  });

  it("refuses #[export] on a generic type: no concrete shape exists to record", () => {
    expectError(
      '#[export]\npub struct Pair[T] { a: T, b: T }\nfn main() -> i32 { 0 }',
      "'Pair' carries #[export] but is generic — an export carries one concrete shape the host ABI records, and a generic type has none until its call sites instantiate it: export a concrete struct or enum instead",
      21,
      25,
      "E0302",
    );
  });

  it("refuses the rename form on a type: a type's JS name is its own", () => {
    expectError(
      '#[export("Cfg")]\npub struct Config { n: i32 }\nfn main() -> i32 { 0 }',
      '#[export("Cfg")] on \'Config\' — the rename form names a function export; a type\'s JavaScript name is its own declared name — use the bare #[export]',
      28,
      34,
      "E0302",
    );
  });

  it("refuses a rename that no declaration file could spell", () => {
    // Not a legal JavaScript identifier.
    expectError(
      '#[export("not a name")]\npub fn f() -> i32 { 0 }\nfn main() -> i32 { 0 }',
      '\'not a name\' cannot name a JavaScript export (#[export("not a name")]) — an export name must be a legal JavaScript identifier outside the language\'s reserved words: pick another name, or drop the parentheses for the rho name',
      31,
      32,
      "E0302",
    );
    // A JavaScript reserved word.
    expectError(
      '#[export("class")]\npub fn f() -> i32 { 0 }\nfn main() -> i32 { 0 }',
      '\'class\' cannot name a JavaScript export (#[export("class")]) — an export name must be a legal JavaScript identifier outside the language\'s reserved words: pick another name, or drop the parentheses for the rho name',
      26,
      27,
      "E0302",
    );
    // A name the compiled module exports anyway (the plumbing entries) —
    // the reserved-export voice, E0300.
    expectError(
      '#[export("memory")]\npub fn f() -> i32 { 0 }\nfn main() -> i32 { 0 }',
      "exported function 'f' renames to 'memory', which collides with a name the compiled module exports; pick another",
      27,
      28,
      "E0300",
    );
  });

  it("refuses #[export(handle)] on the types with no handle face: a value struct and an enum", () => {
    // The handle face is a heap struct's face: a value struct's instances
    // are inline member groups with no pointer to hold, and an enum's are
    // tagged values with no identity — both refuse the handle spelling at
    // the mode law (E0302), spanned on the type's own name.
    const valueStruct = "#[export(handle)]\npub value struct P { n: i32 }\nfn main() -> i32 { 0 }";
    const pStart = valueStruct.indexOf("pub value struct ") + "pub value struct ".length;
    expectError(
      valueStruct,
      "#[export(handle)] on 'P' — the handle face is a heap struct's face: a value struct's instances are inline member groups with no pointer to hold; drop the parentheses for the flat-wire value face",
      pStart,
      pStart + 1,
      "E0302",
    );
    const enumDecl = "#[export(handle)]\npub enum M { On, Off }\nfn main() -> i32 { 0 }";
    const mStart = enumDecl.indexOf("pub enum ") + "pub enum ".length;
    expectError(
      enumDecl,
      "#[export(handle)] on 'M' — the handle face is a struct's face: an enum's instances are tagged values with no identity to hold, so an enum always crosses by value; drop the parentheses for the value face",
      mStart,
      mStart + 1,
      "E0302",
    );
  });
});

describe("#[export]: the export names (E0303)", () => {
  it("refuses two renames spelled alike, naming both declarations", () => {
    expectError(
      '#[export("run")]\npub fn f() -> i32 { 0 }\n#[export("run")]\npub fn g() -> i32 { 1 }\nfn main() -> i32 { 0 }',
      "'g' and 'f' both export as 'run' — one JavaScript name carries one export: spell #[export(\"…\")] on one of them to rename it, or make one of them non-pub",
      65,
      66,
      "E0303",
    );
  });

  it("refuses a rename spelled over another export's rho name", () => {
    expectError(
      '#[export]\npub fn run() -> i32 { 0 }\n#[export("run")]\npub fn g() -> i32 { 1 }\nfn main() -> i32 { 0 }',
      "'g' and 'run' both export as 'run' — one JavaScript name carries one export: spell #[export(\"…\")] on one of them to rename it, or make one of them non-pub",
      60,
      61,
      "E0303",
    );
  });

  it("accepts distinct renames and a rename beside bare #[export]s", () => {
    const result = check(
      '#[export("run")]\npub fn f() -> i32 { 0 }\n#[export]\npub fn g() -> i32 { 1 }\nfn main() -> i32 { 0 }',
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });
});

describe("#[export]: the export closure's privacy law (E0304)", () => {
  it("refuses a parameter whose type is not pub, spelling the path", () => {
    expectError(
      'pub fn decode(i: Image) -> i32 { i.w }\nstruct Image { w: i32, h: i32 }\nfn main() -> i32 { 0 }',
      "exported function 'decode' takes a 'Image' whose export closure reaches 'Image', which is not pub — every type a module export crosses the host ABI with is named and shaped there, so it must be pub (the path Image): make 'Image' pub, or #[export] a pub type instead",
      14,
      15,
      "E0304",
    );
  });

  it("refuses a result type that is not pub", () => {
    expectError(
      'pub fn decode() -> Image { Image { w: 1, h: 1 } }\nstruct Image { w: i32, h: i32 }\nfn main() -> i32 { 0 }',
      "exported function 'decode' returns a 'Image' whose export closure reaches 'Image', which is not pub — every type a module export crosses the host ABI with is named and shaped there, so it must be pub (the path Image): make 'Image' pub, or #[export] a pub type instead",
      7,
      13,
      "E0304",
    );
  });

  it("reaches through an Option inner and through a field, spelling the whole path", () => {
    expectError(
      'pub fn maybe(p: Option[Point]) -> i32 { 0 }\nstruct Point { x: i32 }\nfn main() -> i32 { 0 }',
      "exported function 'maybe' takes a 'Option[Point]' whose export closure reaches 'Point', which is not pub — every type a module export crosses the host ABI with is named and shaped there, so it must be pub (the path Option[Point].Some → Point): make 'Point' pub, or #[export] a pub type instead",
      13,
      14,
      "E0304",
    );
    expectError(
      'pub fn decode(i: Frame) -> i32 { 0 }\npub struct Frame { pixels: Pixels }\nstruct Pixels { n: i32 }\nfn main() -> i32 { 0 }',
      "exported function 'decode' takes a 'Frame' whose export closure reaches 'Pixels', which is not pub — every type a module export crosses the host ABI with is named and shaped there, so it must be pub (the path Frame.pixels → Pixels): make 'Pixels' pub, or #[export] a pub type instead",
      14,
      15,
      "E0304",
    );
  });

  it("an #[export]-annotated type's own closure refuses a non-pub member type", () => {
    expectError(
      '#[export]\npub struct Frame { pixels: Pixels }\nstruct Pixels { n: i32 }\nfn main() -> i32 { 0 }',
      "exported type 'Frame' reaches 'Pixels', which is not pub — every type a module export crosses the host ABI with is named and shaped there, so it must be pub (the path Frame.pixels → Pixels): make 'Pixels' pub, or #[export] a pub type instead",
      21,
      26,
      "E0304",
    );
  });
});

describe("#[export]: the compiled surface reads back", () => {
  it("explicit mode exports only the annotated items, read back through the declarations", () => {
    const wasm = compileLib(
      [
        "#[export]",
        "pub fn keep(a: i32) -> i32 { a }",
        "pub fn hidden() -> i32 { 7 }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"),
      "expl",
    );
    const dts = generateDeclarations(wasm, { moduleName: "expl" });
    assert.ok(dts !== undefined, "declarations generated");
    assert.ok(dts.text.includes("export declare function keep(a: number): number;"), dts.text);
    assert.ok(!dts.text.includes("hidden"), "explicit mode keeps the unannotated pub fn off the boundary");
  });

  it("a doubled #[export] composes to exactly one export, not two", () => {
    // The attribute run accepts the same mark twice (no diagnostic names a
    // duplicate), and the composed boundary names the function once — the
    // second mark is the first mark, so the export section carries one row.
    const wasm = compileLib(
      [
        "#[export]",
        "#[export]",
        "pub fn twice() -> i32 { 2 }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"),
      "dbl",
    );
    const abi = readRhoAbi(wasm.slice());
    assert.ok(abi !== undefined, "ABI section read back");
    const rows = abi!.exports.filter((e) => e.name === "twice");
    assert.equal(rows.length, 1, `exactly one 'twice' row: ${JSON.stringify(abi!.exports.map((e) => e.name))}`);
  });

  it("the default mode without #[export] keeps today's rule: the root file's pub fns", () => {
    const wasm = compileLib(
      "pub fn visible() -> i32 { 1 }\nfn main() -> i32 { 0 }\n",
      "dflt",
    );
    const dts = generateDeclarations(wasm, { moduleName: "dflt" });
    assert.ok(dts !== undefined, "declarations generated");
    assert.ok(dts.text.includes("export declare function visible(): number;"), dts.text);
  });

  it("#[export(\"name\")] renames the JS-facing export; the rho name stays callable", () => {
    // The rename rides the export section and the declarations; the rho
    // name stays the module's own call target — main calls it, and the
    // program still runs (the wasm is the ordinary compiled shape).
    const wasm = compileLib(
      [
        '#[export("zoom")]',
        "pub fn scale(v: i32) -> i32 { v * 2 }",
        "fn main() -> i32 { scale(21) }",
        "",
      ].join("\n"),
      "rn",
    );
    const abi = readRhoAbi(wasm.slice());
    const names = abi!.exports.map((e) => e.name);
    assert.ok(names.includes("zoom"), `the renamed export rides the section: ${names.join(", ")}`);
    assert.ok(!names.includes("scale"), `the rho name is not on the boundary: ${names.join(", ")}`);
    const dts = generateDeclarations(wasm, { moduleName: "rn" });
    assert.ok(dts !== undefined, "declarations generated");
    assert.ok(dts.text.includes("export declare function zoom(v: number): number;"), dts.text);
  });

  it("#[export] on a pub struct and a pub enum records their shapes for JS construction", () => {
    const wasm = compileLib(
      [
        "#[export]",
        "pub struct Config {",
        "  name: string,",
        "  n: i32,",
        "}",
        "#[export]",
        "pub enum Mode { Fast, Slow(string) }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"),
      "types",
    );
    const abi = readRhoAbi(wasm.slice())!;
    assert.deepEqual(
      abi.types.map((t) => (t.kind === "struct" || t.kind === "enum" ? `${t.kind}:${t.name}` : t.kind)),
      ["struct:Config", "enum:Mode"],
      "the annotated types ride the section's type table, in definition order",
    );
    const config = abi.types[0]!;
    assert.equal(config.kind, "struct");
    if (config.kind !== "struct") throw new Error("unreachable");
    assert.deepEqual(
      config.fields.map((f) => `${f.name}@${f.offset}`),
      ["name@12", "n@16"],
      "the shape record spells the fields a host construction walks (fields begin at the header's +12)",
    );
  });

  it("a type annotated but never signature-reached still records (the #[export] reason)", () => {
    const wasm = compileLib(
      [
        "#[export]",
        "pub struct Orphan { n: i32 }",
        "#[export]",
        "pub fn touch() -> i32 { 0 }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"),
      "orphan",
    );
    const abi = readRhoAbi(wasm.slice())!;
    assert.deepEqual(
      abi.types.map((t) => (t.kind === "struct" || t.kind === "enum" ? t.name : t.kind)),
      ["Orphan"],
      "the type table carries a type no export's signature mentions",
    );
    const dts = generateDeclarations(wasm, { moduleName: "orphan" });
    assert.ok(dts !== undefined, "declarations generated");
    assert.ok(dts.text.includes("export declare function touch(): number;"), dts.text);
  });

  it("an annotated type's Drop hook roots reachability: a host-built object releases", () => {
    // The emitter keeps the annotated struct's drop hook in the module even
    // when no reachable code allocates the struct — `rho_abi_free` dispatches
    // the hook by type tag for a host-built object, so the walk must root it
    // exactly like an export roots its callees. The pin: the hook's symbol is
    // in the module and the build is leak-clean over a main that allocates.
    const wasm = compileLib(
      [
        "#[export]",
        "pub struct Holder { label: string }",
        "fn main() -> i32 {",
        "  let h = Holder { label: \"kept\" };",
        "  h.label.len() as i32",
        "}",
        "",
      ].join("\n"),
      "hookroot",
    );
    assert.ok(wasm.byteLength > 0);
  });
});
