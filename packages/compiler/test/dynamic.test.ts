/**
 * The builtin `dynamic` surface (item 132): a JavaScript value held opaque —
 * no declaration written. These legs hold the compiler's laws: the type
 * resolves at the bare name, the doors synthesize per shape (one import per
 * shape, shared across call sites), the section records the `dynamic` VALUE
 * kind (code 24, abi 1.8) with the capability beside it, the refusals carry
 * their own codes (the clone capability law, the property voice, the
 * boundary set's voice), and a module that never writes `dynamic` compiles
 * byte-identical to the shape before the kind existed.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, readRhoAbi, RHO_ABI_MAJOR, RHO_ABI_MINOR } from "../src/index.js";

/** Compile (or read the first diagnostic off) a source. */
function compileOr(src: string): { ok: true; wasm: Uint8Array } | { ok: false; code: string; message: string } {
  const c = compile(src);
  if (c.ok) {
    assert.ok(c.wasm, "a successful compile carries the module bytes");
    return { ok: true, wasm: c.wasm };
  }
  const d = c.diagnostics[0];
  return { ok: false, code: d?.code ?? "(none)", message: d?.message ?? "" };
}

const BASE = 'extern "host" fn load() -> dynamic;\nfn main() -> i32 { load(); return 0; }\n';

describe("checker: the builtin dynamic (item 132)", () => {
  it("the bare type name resolves with no declaration; the section records the kind", () => {
    const c = compileOr(BASE);
    assert.equal(c.ok, true, c.ok ? "" : c.message);
    if (!c.ok) return;
    const abi = readRhoAbi(c.wasm);
    assert.ok(abi, "the section reads");
    const load = abi!.imports.find((imp) => imp.module === "host" && imp.name === "load");
    assert.ok(load, "the extern import row exists");
    assert.equal(load!.result?.kind, "dynamic", "the result spells the dynamic kind");
    assert.deepEqual(abi!.abiVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR }, "the section carries this reader's pair");
    assert.ok(abi!.capabilities.includes("dynamic"), "the capability list names the dynamic policy");
    assert.ok(abi!.capabilities.includes("extern-handles"), "the shared release law rides the same namespace");
  });

  it("the doors synthesize per shape and share across call sites", () => {
    const src = `extern "host" fn load() -> dynamic;
pub fn probe() -> string {
  let d = load();
  d.get("x");
  d.get("y");
  let c = d.has("x");
  let mut s = "";
  if c { s = "y"; }
  return s;
}
fn main() -> i32 { load(); return 0; }
`;
    const c = compileOr(src);
    assert.equal(c.ok, true, c.ok ? "" : c.message);
    if (!c.ok) return;
    const abi = readRhoAbi(c.wasm);
    const doors = abi!.imports.filter((imp) => imp.module === "rho_extern_js");
    assert.deepEqual(
      doors.map((imp) => imp.name).sort(),
      ["dynamic.get", "dynamic.has"],
      "two get call sites share one door; has carries its own",
    );
    const get = doors.find((imp) => imp.name === "dynamic.get");
    assert.equal(get!.params.length, 2, "the receiver rides first");
    assert.equal(get!.params[0]!.kind, "dynamic", "the receiver spells the dynamic kind");
    assert.equal(get!.params[1]!.kind, "string", "the key is a string");
    assert.equal(get!.result?.kind, "dynamic", "get answers a dynamic");
  });

  it("set and call doors pick the shape per argument type", () => {
    const src = `extern "host" fn load() -> dynamic;
pub fn probe() -> bool {
  let d = load();
  d.set("n", 42);
  d.set("s", "hi");
  let r = d.call("f", 1);
  return r.has("n");
}
fn main() -> i32 { load(); return 0; }
`;
    const c = compileOr(src);
    assert.equal(c.ok, true, c.ok ? "" : c.message);
    if (!c.ok) return;
    const abi = readRhoAbi(c.wasm);
    const doors = abi!.imports.filter((imp) => imp.module === "rho_extern_js").map((imp) => imp.name).sort();
    assert.deepEqual(
      doors,
      ["dynamic.call.i32", "dynamic.has", "dynamic.set.i32", "dynamic.set.string"],
      "each value type mints its own door",
    );
  });

  it("clone refuses with the capability law; a property read names get", () => {
    const clone = compileOr(`extern "host" fn load() -> dynamic;
fn main() -> i32 {
  let d = load();
  let c = d.clone();
  return 0;
}
`);
    assert.equal(clone.ok, false);
    assert.equal(clone.code, "E0253", "the clone refusal carries the capability code");
    assert.match(clone.message, /a dynamic is a capability/);

    const prop = compileOr(`extern "host" fn load() -> dynamic;
fn main() -> i32 {
  let d = load();
  let x = d.name;
  return 0;
}
`);
    assert.equal(prop.ok, false);
    assert.match(prop.message, /read through the surface/, "the property refusal names get");
  });

  it("an unknown method names the surface; a set value outside the boundary set refuses", () => {
    const unknown = compileOr(`extern "host" fn load() -> dynamic;
fn main() -> i32 {
  let d = load();
  d.snorf("x");
  return 0;
}
`);
    assert.equal(unknown.ok, false);
    assert.match(unknown.message, /the dynamic surface is:/, "the refusal names the door set");

    const bad = compileOr(`extern "host" fn load() -> dynamic;
fn main() -> i32 {
  let d = load();
  let oo: Option[Option[i32]] = Some(None);
  d.set("oo", oo);
  return 0;
}
`);
    assert.equal(bad.ok, false);
    assert.equal(bad.code, "E0202", "a non-crossing value refuses with the boundary voice");
    assert.match(bad.message, /the bridge serves the boundary set only/);
  });

  it("for over a dynamic mints the streaming walk's doors; the loop variable is a dynamic", () => {
    const c = compileOr(`extern "host" fn load() -> dynamic;
extern "host" fn take(v: dynamic) -> i32;
pub fn probe() -> i32 {
  let mut seen = 0;
  for v in load() {
    seen += take(v);
  }
  return seen;
}
fn main() -> i32 { 0 }
`);
    assert.equal(c.ok, true, c.ok ? "" : c.message);
    if (!c.ok) return;
    const abi = readRhoAbi(c.wasm);
    const doors = abi!.imports.filter((imp) => imp.module === "rho_extern_js").map((imp) => imp.name).sort();
    assert.deepEqual(
      doors,
      ["dynamic.doneOf", "dynamic.get", "dynamic.iter", "dynamic.next"],
      "the walk's doors mint beside the written one",
    );
  });

  it("a dynamic stream binds the element alone: the index and the pattern refuse", () => {
    const idx = compileOr(`extern "host" fn load() -> dynamic;
fn main() -> i32 {
  for i, v in load() {
    break;
  }
  return 0;
}
`);
    assert.equal(idx.ok, false);
    assert.match(idx.message, /binds the element alone/, "the index refusal names the streaming law");

    const destructure = compileOr(`extern "host" fn load() -> dynamic;
fn main() -> i32 {
  for (k, v) in load() {
    break;
  }
  return 0;
}
`);
    assert.equal(destructure.ok, false);
    assert.match(destructure.message, /cannot destructure a dynamic 'for' binding/, "the pattern refusal names the entry shapes' home");

    const zip = compileOr(`extern "host" fn load() -> dynamic;
extern "host" fn load2() -> dynamic;
fn main() -> i32 {
  for a, b in load(), load2() {
    break;
  }
  return 0;
}
`);
    assert.equal(zip.ok, false);
    assert.match(zip.message, /streams a host iterator with no index/, "the zip refusal names the index loop");
  });

  it("the leaf conversion mints the as door: the section spells the Result composite and the throws cell", () => {
    const c = compileOr(`extern "host" fn load() -> dynamic;
pub fn probe() -> i32 {
  let d = load();
  let r = d as? i32;
  match r {
    Result.Ok(v) => { d.set("ok", v); return 1; }
    Result.Err(e) => { d.set("err", e.message); return 2; }
  }
}
fn main() -> i32 { 0 }
`);
    assert.equal(c.ok, true, c.ok ? "" : c.message);
    if (!c.ok) return;
    const abi = readRhoAbi(c.wasm);
    const door = abi!.imports.find((imp) => imp.name === "dynamic.as.i32");
    assert.ok(door, "the cast mints the dynamic.as.i32 door");
    assert.equal(door!.throws, true, "the door row carries the throws cell — the bridge catches the mismatch");
    assert.ok(door!.result !== undefined && door!.result.kind === "result", "the row's result is the Result composite");
    const shared = compileOr(`extern "host" fn load() -> dynamic;
pub fn probe() -> i32 {
  let a = load() as? i32;
  let b = load() as? i32;
  return 1;
}
fn main() -> i32 { 0 }
`);
    assert.equal(shared.ok, true, shared.ok ? "" : shared.message);
    if (!shared.ok) return;
    const sharedAbi = readRhoAbi(shared.wasm);
    const asRows = sharedAbi!.imports.filter((imp) => imp.name.startsWith("dynamic.as."));
    assert.equal(asRows.length, 1, "two casts of one leaf share one import row");
    // The full leaf set: nine leaves, nine rows — the scalars, string, Bytes.
    const all = compileOr(`extern "host" fn load() -> dynamic;
pub fn probe(d: dynamic) -> i32 {
  let a = d as? i32;
  let b = d as? i64;
  let c = d as? f32;
  let e = d as? f64;
  let f = d as? byte;
  let g = d as? bool;
  let h = d as? char;
  let j = d as? string;
  let k = d as? Bytes;
  return 1;
}
fn main() -> i32 { 0 }
`);
    assert.equal(all.ok, true, all.ok ? "" : all.message);
    if (!all.ok) return;
    const allAbi = readRhoAbi(all.wasm);
    const leaves = ["i32", "i64", "f32", "f64", "byte", "bool", "char", "string", "Bytes"];
    for (const leaf of leaves) {
      const row = allAbi!.imports.find((imp) => imp.name === `dynamic.as.${leaf}`);
      assert.ok(row, `the ${leaf} leaf mints its own as door`);
    }
  });

  it("a cast off a dynamic refuses with the surface voice: a composite is not a leaf", () => {
    const fallible = compileOr(`extern "host" fn load() -> dynamic;
struct P { x: i32 }
fn main() -> i32 {
  let r = load() as? P;
  return 0;
}
`);
    assert.equal(fallible.ok, false);
    assert.equal(fallible.code, "E0202");
    assert.match(fallible.message, /converts a boundary leaf only/, "the fallible cast to a non-leaf names the leaf set");

    const infallible = compileOr(`extern "host" fn load() -> dynamic;
fn main() -> i32 {
  let r = load() as i32;
  return 0;
}
`);
    assert.equal(infallible.ok, false);
    assert.equal(infallible.code, "E0202");
    assert.match(infallible.message, /spell 'as\?' to a boundary leaf/, "the infallible cast names the as? cure");
  });

  it("Show prints the JSON form: the printer resolves through the json door", () => {
    const c = compileOr(`extern "host" fn load() -> dynamic;
pub fn probe() -> string {
  return load().show();
}
fn main() -> i32 { 0 }
`);
    assert.equal(c.ok, true, c.ok ? "" : c.message);
    if (!c.ok) return;
    const abi = readRhoAbi(c.wasm);
    const door = abi!.imports.find((imp) => imp.name === "dynamic.json");
    assert.ok(door, "the json door's import row rides the printer");
    assert.ok(abi!.capabilities.includes("dynamic"), "the capability rides");
  });

  it("a dynamic stays out of composites; the signature positions take it whole", () => {
    // The extern row itself spells the Option over the dynamic edge (the
    // ABI walk's own arm); the run-time walk trio reads shapes — the composite
    // face of a dynamic is the one position the boundary trio cannot serve,
    // so the compiled row is the honest record here, not a refusal.
    const c = compileOr(`extern "host" fn load() -> dynamic;
extern "host" fn take(o: Option[dynamic]) -> i32;
pub fn probe() -> i32 {
  let d = load();
  let o: Option[dynamic] = Some(d);
  return take(o);
}
fn main() -> i32 { return probe(); }
`);
    assert.equal(c.ok, false, "Option[dynamic] refuses: the walk trio reads composites by shape records, and the dynamic is a table row");
    assert.equal(c.code, "E0228", "the member law's code");
    assert.match(c.message, /signature's own position only/, "the clause names the working spelling");
  });

  it("a dynamic crosses IN as an extern parameter and back OUT as a result", () => {
    const src = `extern "host" fn load() -> dynamic;
extern "host" fn save(v: dynamic) -> i32;
pub fn probe() -> i32 {
  let d = load();
  return save(d);
}
fn main() -> i32 { 0 }
`;
    const c = compileOr(src);
    assert.equal(c.ok, true, c.ok ? "" : c.message);
    if (!c.ok) return;
    const abi = readRhoAbi(c.wasm);
    const save = abi!.imports.find((imp) => imp.name === "save");
    assert.equal(save!.params[0]!.kind, "dynamic", "the parameter spells the dynamic kind");
  });

  it("a module that never writes dynamic stays byte-identical: no doors, no capability, no release import", () => {
    const plain = `extern "env" fn noise(x: i32) -> i32;
fn main() -> i32 { noise(1) }
`;
    const c = compileOr(plain);
    assert.equal(c.ok, true);
    if (!c.ok) return;
    const abi = readRhoAbi(c.wasm);
    assert.ok(!abi!.capabilities.includes("dynamic"), "no dynamic policy without the type");
    assert.ok(abi!.imports.every((imp) => imp.module !== "rho_extern_js"), "no bridge doors without the type");
    assert.ok(abi!.imports.every((imp) => imp.module !== "rho" || imp.name !== "js_release"), "no release import without the type");
  });
});
