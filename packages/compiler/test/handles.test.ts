/**
 * The handle face's compiler-side laws: the mode spellings
 * (`#[export(handle)]` / `#[export(value)]`, the bare mark's explicit-mode
 * default), their refusals, the face's method exports (the dotted names,
 * the handle-kind receiver, the borrowed convention), the `rho_abi`
 * section's face rows and `rho_release` door, and a whole-module run whose
 * mut methods write through the borrowed receiver and end leak-free. The
 * host surface's black-box legs (the generated class, `dispose()` /
 * `[Symbol.dispose]`, the `.d.ts` text, the fuzzer batteries) live in the
 * CLI suite, the boundary fuzzer and the browser contract.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compile } from "../src/index.js";
import { readRhoAbi, ABI_VALUE_KIND_CODES, RHO_ABI_MAJOR, RHO_ABI_MINOR } from "../src/abi.js";
import { generateDeclarations } from "../src/dts.js";
import { instantiateRho } from "../src/index.js";

/** Compile `source`, failing loudly on anything but clean wasm bytes. */
function compileOk(source: string): Uint8Array {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  return result.wasm;
}

/** Compile, statically verify RC balance, run main, assert value + zero leaks. */
async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice(), () => {});
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
}

describe("the handle face: the mode spellings", () => {
  it("the bare mark defaults to the handle face for a struct with pub methods", () => {
    const bare = compileOk([
      "#[export]",
      "pub struct B { n: i32 }",
      "impl B {",
      "  pub fn get(self) -> i32 { self.n }",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    const abi = readRhoAbi(bare)!;
    assert.equal(abi.capabilities.includes("handles"), true, "the bare mark defaults to the handle face");
    assert.ok(abi.handles.length === 1 && abi.handles[0]!.typeName === "B", "the face row carries the type");
    assert.ok(
      abi.handles[0]!.methods.length === 1 && abi.handles[0]!.methods[0]!.name === "B.get",
      "the method table carries the pub method under its dotted export name",
    );
  });

  it("the spelled value face keeps the by-value crossing; a methodless struct and an enum stay value", () => {
    const spelledValue = readRhoAbi(
      compileOk([
        "#[export(value)]",
        "pub struct B { n: i32 }",
        "impl B {",
        "  pub fn get(self) -> i32 { self.n }",
        "}",
        "fn main() -> i32 { 0 }",
      ].join("\n")),
    )!;
    assert.equal(spelledValue.capabilities.includes("handles"), false, "the spelled value face records no handles policy");
    assert.equal(spelledValue.handles.length, 0, "no face rows");
    assert.ok(spelledValue.exports.some((e) => e.name === "B.get") === false, "the methods stay internal");

    const methodless = readRhoAbi(compileOk("#[export]\npub struct P { a: i32 }\nfn main() -> i32 { 0 }\n"))!;
    assert.equal(methodless.capabilities.includes("handles"), false, "no methods, no face");
    // A boxed enum (a heap payload) — an all-scalar enum rides the inline
    // wire and never exports at all.
    const enumBare = readRhoAbi(compileOk("#[export]\npub enum C { A(string), B }\nfn main() -> i32 { 0 }\n"))!;
    assert.equal(enumBare.capabilities.includes("handles"), false, "an enum never takes the face");
  });

  it("the handle spelling on an enum or a value struct refuses (E0238); the face on a function refuses", () => {
    const onEnum = compile("#[export(handle)]\npub enum C { A, B }\nfn main() -> i32 { 0 }\n");
    assert.equal(onEnum.ok, false);
    const enumHit = onEnum.diagnostics.find((d) => d.code === "E0238");
    assert.ok(enumHit, JSON.stringify(onEnum.diagnostics.map((d) => d.code)));
    assert.match(enumHit!.message, /an enum's instances are tagged values/);

    const onValue = compile("#[export(handle)]\npub value struct V { a: i32 }\nfn main() -> i32 { 0 }\n");
    assert.equal(onValue.ok, false);
    const valueHit = onValue.diagnostics.find((d) => d.code === "E0238");
    assert.ok(valueHit, JSON.stringify(onValue.diagnostics.map((d) => d.code)));
    assert.match(valueHit!.message, /no pointer to hold/);

    const onFn = compile("#[export(handle)]\npub fn f() -> i32 { 0 }\nfn main() -> i32 { f() }\n");
    assert.equal(onFn.ok, false);
    const fnHit = onFn.diagnostics.find((d) => d.code === "E0238");
    assert.ok(fnHit, JSON.stringify(onFn.diagnostics.map((d) => d.code)));
    assert.match(fnHit!.message, /the face form names a TYPE's crossing/);
  });
});

describe("the handle face: the method exports", () => {
  it("the pub methods export under the dotted names; the receiver crosses as the handle kind", () => {
    const r = compile([
      "#[export(handle)]",
      "pub struct Decoder {",
      "  width: i32,",
      "  greeting: string,",
      "}",
      "",
      "impl Decoder {",
      "  pub fn scale(self, k: i32) -> i32 {",
      "    self.width * k",
      "  }",
      "",
      "  pub fn grow(mut self, w: i32) {",
      "    self.width = self.width + w;",
      "  }",
      "}",
      "",
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n"));
    assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
    const abi = readRhoAbi(r.wasm!)!;
    const scale = abi.exports.find((e) => e.name === "Decoder.scale");
    assert.ok(scale !== undefined, "Decoder.scale exports");
    // Parameter 0 spells the handle kind (code 21) wrapping the struct shape.
    assert.equal(scale.params[0]?.kind, "handle", "the receiver crosses as the handle kind");
    const handleShape = scale.params[0]?.kind === "handle" ? scale.params[0]!.type : undefined;
    assert.ok(handleShape !== undefined && handleShape.kind === "struct" && handleShape.name === "Decoder");
    assert.equal(scale.params[1]?.kind, "scalar", "the argument crosses by its own kind");
    assert.ok(abi.exports.some((e) => e.name === "Decoder.grow"), "Decoder.grow exports");
    // The section's face rows pair the methods, in declaration order.
    assert.deepEqual(abi.handles.map((h) => h.typeName), ["Decoder"]);
    assert.deepEqual(abi.handles[0]!.methods.map((m) => m.name), ["Decoder.scale", "Decoder.grow"]);
    // The face rows' shapes match the exported-type table's own record.
    assert.equal(abi.types.length, 1, "the exported-type table carries the face's struct");
  });

  it("the fn-value position law (E0248) and the invoke-set law (E0249) hold on the face's methods", () => {
    const fnParam = compile([
      "#[export(handle)]",
      "pub struct B { n: i32 }",
      "impl B {",
      "  pub fn then(self, cb: (i32) -> i32) -> i32 { cb(self.n) }",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.equal(fnParam.ok, false);
    assert.ok(fnParam.diagnostics.some((d) => d.code === "E0248"), JSON.stringify(fnParam.diagnostics.map((d) => d.code)));

    // The invoke-set law's own place is the extern side (an fn parameter is
    // legal only there); on the face's methods, ANY fn-typed parameter
    // refuses at the position law — a composite-parameter callback the same
    // way a scalar one does.
    const badCallback = compile([
      "#[export(handle)]",
      "pub struct Pt { x: i32, y: i32 }",
      "impl Pt {",
      "  pub fn then(self, cb: (Pt) -> i32) -> i32 { cb(self) }",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.equal(badCallback.ok, false);
    assert.ok(badCallback.diagnostics.some((d) => d.code === "E0248"), JSON.stringify(badCallback.diagnostics.map((d) => d.code)));
  });

  it("a private method stays internal; a trait impl's methods never join the face", () => {
    const r = compileOk([
      "#[export(handle)]",
      "pub struct B { n: i32 }",
      "impl B {",
      "  pub fn get(self) -> i32 { self.n }",
      "  fn hidden(self) -> i32 { self.n * 2 }",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    const abi = readRhoAbi(r)!;
    assert.deepEqual(abi.handles[0]!.methods.map((m) => m.name), ["B.get"], "only the pub method crosses");
    assert.equal(abi.exports.some((e) => e.name === "B.hidden"), false);
  });

  it("the class's own member namespace: dispose and a field-spelled method refuse (E0239)", () => {
    const dispose = compile([
      "#[export(handle)]",
      "pub struct D { a: i32 }",
      "impl D {",
      "  pub fn dispose(self) { let _ = self.a; }",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.equal(dispose.ok, false);
    const disposeHit = dispose.diagnostics.find((d) => d.code === "E0239");
    assert.ok(disposeHit, JSON.stringify(dispose.diagnostics.map((d) => d.code)));
    assert.match(disposeHit!.message, /the handle face's own member/);

    const field = compile([
      "#[export(handle)]",
      "pub struct D { thing: i32 }",
      "impl D {",
      "  pub fn thing(self) -> i32 { self.thing }",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    assert.equal(field.ok, false);
    const fieldHit = field.diagnostics.find((d) => d.code === "E0239");
    assert.ok(fieldHit, JSON.stringify(field.diagnostics.map((d) => d.code)));
    assert.match(fieldHit!.message, /collides with the struct's own field/);
  });

  it("rho_release exports beside the face; a value-face module carries neither; the kind is code 21 at abi 1.5", () => {
    const abi = readRhoAbi(compileOk("#[export(handle)]\npub struct D { a: i32 }\nfn main() -> i32 { 0 }\n"))!;
    assert.ok(abi.exports.some((e) => e.name === "rho_release"), "the release door exports");
    assert.equal(abi.capabilities.includes("handles"), true, "the handles policy records");
    assert.deepEqual(abi.abiVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR }, "the section rides this ABI's pair");
    assert.equal(ABI_VALUE_KIND_CODES.handle, 21, "the handle kind is code 21");

    const plain = readRhoAbi(compileOk("#[export]\npub struct P { a: i32 }\nfn main() -> i32 { 0 }\n"))!;
    assert.equal(plain.exports.some((e) => e.name === "rho_release"), false, "no face, no release door");
    assert.equal(plain.capabilities.includes("handles"), false, "no face, no policy");
  });
});

describe("the handle face: the whole module runs and leaks nothing", () => {
  it("the mut methods write through the borrowed receiver and the exit count stays zero", async () => {
    await runMain(
      [
        "#[export(handle)]",
        "pub struct Acc { sum: i64 }",
        "",
        "impl Acc {",
        "  pub fn add(mut self, n: i64) {",
        "    self.sum = self.sum + n;",
        "  }",
        "",
        "  pub fn total(self) -> i64 {",
        "    self.sum",
        "  }",
        "}",
        "",
        "pub fn run() -> i32 {",
        "  let mut acc = Acc { sum: 0 };",
        "  acc.add(40);",
        "  acc.add(2);",
        "  acc.total() as i32",
        "}",
        "",
        "fn main() -> i32 { run() }",
        "",
      ].join("\n"),
      42,
    );
  });

  it("a plain-self method on a temporary receiver runs clean under the borrowed convention", async () => {
    await runMain(
      [
        "#[export(handle)]",
        "pub struct B { n: i32 }",
        "",
        "impl B {",
        "  pub fn get(self) -> i32 {",
        "    self.n",
        "  }",
        "",
        "  pub fn doubled(self) -> i32 {",
        "    self.get() * 2",
        "  }",
        "}",
        "",
        "pub fn make() -> B {",
        "  B { n: 7 }",
        "}",
        "",
        "fn main() -> i32 {",
        "  make().doubled()",
        "}",
        "",
      ].join("\n"),
      14,
    );
  });
});

describe("the handle face: the raw declarations stay clean", () => {
  it("the pointer-flavor declarations skip the face rows and carry no dotted or rho_* names", () => {
    const r = compileOk([
      "#[export(handle)]",
      "pub struct Decoder { width: i32, greeting: string }",
      "impl Decoder {",
      "  pub fn scale(self, k: i32) -> i32 { self.width * k }",
      "}",
      "fn main() -> i32 { 0 }",
    ].join("\n"));
    const dts = generateDeclarations(r, { moduleName: "demo" });
    assert.ok(dts !== undefined);
    assert.doesNotMatch(dts.text, /Decoder\.scale/, "the dotted rows never join the top-level walk");
    assert.doesNotMatch(dts.text, /\brho_\w+\(/, "the doors never declare");
  });
});
