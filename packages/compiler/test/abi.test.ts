/**
 * The `rho_abi` section reader: the exact exports of a real compiled module
 * (kinds, rho's boundary values — scalars by prim name, rich kinds by their
 * byte — the absent unit result, the ABI order), the empty-then-synthetic
 * shapes the compiler never writes — absent sections, truncated payloads,
 * unknown versions, unknown value kinds, several custom sections — and the
 * reader's determinism.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  compileProject,
  RHO_ABI_VERSION,
  ABI_VALUE_KIND_CODES,
  RHO_SCALAR_TS_TYPES,
  RHO_RICH_TS_TYPES,
  rhoValueTsType,
  boundaryAbiValue,
  readRhoAbi,
  readRhoAbiVersion,
} from "../src/index.js";
import type { RhoAbiValueType } from "../src/index.js";

/** Compile `source`, failing loudly on anything but clean wasm bytes. */
function compileOk(
  source: string,
  compilerVersion?: string,
  build?: { features?: string[] },
): Uint8Array {
  const result = compile(source, {
    ...(compilerVersion !== undefined || build !== undefined
      ? { build: { ...(compilerVersion !== undefined ? { compilerVersion } : {}), ...(build ?? {}) } }
      : {}),
  });
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm bytes");
  return result.wasm;
}

/** The wasm header every synthetic module below starts with. */
const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

/** The empty module: header and nothing else — no sections at all. */
const EMPTY_MODULE = new Uint8Array(HEADER);

/**
 * A custom section named `name` with `payload` as its body: the id byte,
 * the u32 LEB size of (name + payload), the name's length-prefixed bytes,
 * then the payload. Sections only — `module(...)` wraps them with the
 * header.
 */
function customSection(name: string, payload: number[]): number[] {
  const body: number[] = [];
  // The name's u32 length and bytes (ASCII names only in these tests).
  body.push(name.length);
  for (let i = 0; i < name.length; i++) body.push(name.charCodeAt(i));
  body.push(...payload);
  // The size LEB128 (the loop spells the multi-byte form when needed).
  const sizeBytes: number[] = [];
  let size = body.length;
  for (;;) {
    const byte = size & 0x7f;
    size >>>= 7;
    sizeBytes.push(size === 0 ? byte : byte | 0x80);
    if (size === 0) break;
  }
  return [0x00, ...sizeBytes, ...body];
}

/** A whole module: the header followed by already-encoded sections. */
function module(...sections: number[][]): Uint8Array {
  return new Uint8Array([...HEADER, ...sections.flat()]);
}

/** One boundary value's payload bytes, as the section (ABI v4) encodes it. */
function valueBytes(value: RhoAbiValueType): number[] {
  const out: number[] = [ABI_VALUE_KIND_CODES[value.kind]];
  const name = (text: string): void => {
    out.push(text.length);
    for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
  };
  const u32 = (n: number): void => {
    for (;;) {
      const byte = n & 0x7f;
      n >>>= 7;
      out.push(n === 0 ? byte : byte | 0x80);
      if (n === 0) break;
    }
  };
  if (value.kind === "scalar") {
    name(value.name ?? "");
  } else if (value.kind === "struct") {
    name(value.name);
    u32(value.size);
    u32(value.tag);
    u32(value.fields.length);
    for (const field of value.fields) {
      name(field.name);
      u32(field.offset);
      out.push(...valueBytes(field.value));
    }
  } else if (value.kind === "enum") {
    name(value.name);
    u32(value.size);
    u32(value.tag);
    u32(value.variants.length);
    for (const variant of value.variants) {
      name(variant.name);
      u32(variant.payloads.length);
      for (const payload of variant.payloads) {
        u32(payload.offset);
        out.push(...valueBytes(payload.value));
      }
    }
  } else if (value.kind === "option") {
    u32(value.size);
    u32(value.tag);
    u32(value.offset);
    out.push(...valueBytes(value.inner));
  } else if (value.kind === "result") {
    u32(value.size);
    u32(value.tag);
    u32(value.okOffset);
    u32(value.errOffset);
    out.push(...valueBytes(value.ok));
    out.push(...valueBytes(value.err));
  }
  return out;
}

/** An ABI v7 `rho_abi` payload's bytes, from parts the tests spell out. */
function abiPayload(parts: {
  version?: number;
  compilerVersion?: string;
  features?: string[];
  capabilities?: string[];
  exports: { name: string; kind: number; params: RhoAbiValueType[]; paramNames?: string[]; result?: RhoAbiValueType }[];
  imports?: { module: string; name: string; params: RhoAbiValueType[]; paramNames?: string[]; result?: RhoAbiValueType }[];
  /** The v7 type table's composite records; the hand-built sections default to none. */
  types?: RhoAbiValueType[];
  /** The v8 core version pair; the hand-built sections default to the toolchain's own. */
  coreVersion?: { major: number; minor: number };
  /** The v9 build identity; the hand-built sections default to none. */
  buildId?: string;
  /** The v10 variadic-export names; the hand-built sections default to none. */
  variadicExports?: string[];
}): number[] {
  const out: number[] = [];
  const name = (text: string): void => {
    out.push(text.length);
    for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
  };
  const u32 = (value: number): void => {
    for (;;) {
      const byte = value & 0x7f;
      value >>>= 7;
      out.push(value === 0 ? byte : byte | 0x80);
      if (value === 0) break;
    }
  };
  const sig = (params: RhoAbiValueType[], paramNames: string[] | undefined, result?: RhoAbiValueType, exportSide = false): void => {
    u32(params.length);
    // ABI v2: each VALUE is followed by its parameter's source name — empty
    // strings here, the hand-built default for a producer with no names.
    // ABI v4 (export side only): the source name is followed by the
    // has-default byte; these hand-built sections carry no defaults.
    params.forEach((p, i) => {
      out.push(...valueBytes(p));
      name(paramNames?.[i] ?? "");
      if (exportSide) out.push(0);
    });
    out.push(result !== undefined ? 1 : 0);
    if (result !== undefined) out.push(...valueBytes(result));
  };
  u32(parts.version ?? RHO_ABI_VERSION);
  name(parts.compilerVersion ?? "");
  // ABI v5: the feature set (a count, then the names) before the export
  // table; the hand-built sections default to none.
  const feats = parts.features ?? [];
  u32(feats.length);
  for (const f of feats) name(f);
  // ABI v6: the capability set (the tiers plus the host groups) rides right
  // after the features; the hand-built sections default to none.
  const caps = parts.capabilities ?? [];
  u32(caps.length);
  for (const c of caps) name(c);
  u32(parts.exports.length);
  for (const exp of parts.exports) {
    name(exp.name);
    out.push(exp.kind);
    sig(exp.params, exp.paramNames, exp.result, true);
  }
  // The import table; the hand-built sections default to none. The import
  // signature keeps the v2 shape: an extern refuses defaults, so no
  // has-default bytes ride the import side.
  const imps = parts.imports ?? [];
  u32(imps.length);
  for (const imp of imps) {
    name(imp.module);
    name(imp.name);
    sig(imp.params, imp.paramNames, imp.result);
  }
  // ABI v7: the exported types' shape records (a count, then that many
  // composite values); the hand-built sections default to none.
  const types = parts.types ?? [];
  u32(types.length);
  for (const t of types) out.push(...valueBytes(t));
  // ABI v8: the core version pair; ABI v9: the build identity; ABI v10: the
  // variadic-export list closes the payload (the empty list when the
  // hand-built section names none).
  const coreVersion = parts.coreVersion ?? { major: 0, minor: 1 };
  u32(coreVersion.major);
  u32(coreVersion.minor);
  name(parts.buildId ?? "");
  const variadic = parts.variadicExports ?? [];
  u32(variadic.length);
  for (const v of variadic) name(v);
  return out;
}

const KIND_FN = 0x00;
const KIND_MEMORY = 0x02;
const S = (name: string): RhoAbiValueType => ({ kind: "scalar", name });

describe("abi: readRhoAbi over a real module", () => {
  // Every boundary value on both sides of a signature — scalars, the rich
  // kinds, and the unit case; `main` pins the module's own surface among the
  // exports, and the rich exports pin the host-side pair the emitter adds.
  const source = [
    "pub fn add(a: i32, b: i32) -> i32 {",
    "  a + b",
    "}",
    "",
    "pub fn widen(v: i32) -> i64 {",
    "  v as i64",
    "}",
    "",
    "pub fn halve(d: f64) -> f64 {",
    "  d / 2.0",
    "}",
    "",
    "pub fn narrow(f: f32) -> f32 {",
    "  f",
    "}",
    "",
    "pub fn clampByte(b: byte) -> byte {",
    "  b",
    "}",
    "",
    "pub fn toggle(flag: bool) -> bool {",
    "  flag",
    "}",
    "",
    "pub fn mix(i: i32, l: i64, f: f32, d: f64, b: byte, flag: bool) -> f64 {",
    "  d",
    "}",
    "",
    "pub fn mark() {",
    "}",
    "",
    "pub fn echo(s: string) -> string { s }",
    "",
    "pub fn take(b: Bytes) -> i32 { b.len() }",
    "",
    "pub fn give() -> Bytes { Bytes.new() }",
    "",
    "pub fn count(a: Array[byte]) -> i32 { a.len() }",
    "",
    "fn main() -> i32 {",
    "  0",
    "}",
    "",
  ].join("\n");

  const abi = readRhoAbi(compileOk(source, "9.9.9-test"))!;

  it("carries the ABI version and the compiler version string", () => {
    assert.equal(abi.version, RHO_ABI_VERSION);
    assert.equal(abi.compilerVersion, "9.9.9-test");
  });

  it("records an empty capability set for a pure module (ABI v6)", () => {
    // The scalar-only module imports nothing and carries no v128: pure,
    // the empty list, the instantiate-from-the-empty-import-object law.
    assert.deepEqual(abi.capabilities, []);
    const pure = readRhoAbi(compileOk("pub fn ping(v: i64) -> i64 {\n  v\n}\n\nfn main() -> i32 {\n  0\n}\n"))!;
    assert.deepEqual(pure.capabilities, []);
    assert.deepEqual(pure.features, []);
  });

  it("records the host groups the import table names into the capability set", () => {
    // The canonical order: the wasm tiers first, then the host groups.
    const c = readRhoAbi(
      compileOk(
        'extern "rho_clock" fn monotonicMs() -> f64;\nextern "rho_securerandom" fn secureBytesHost(n: i32) -> Bytes;\n\nfn main() -> i32 {\n  let _t = monotonicMs();\n  let _b = secureBytesHost(4);\n  0\n}\n',
      ),
    )!;
    assert.deepEqual(c.capabilities, ["rho_clock", "rho_securerandom"]);
    assert.deepEqual(c.features, []);
    // The import table itself still names the pairs (the (module, field)
    // law the binding generator reads).
    assert.deepEqual(c.imports.map((i) => i.module), ["rho_clock", "rho_securerandom"]);
  });

  it("records the simd tier when the code carries v128, tier first", () => {
    const s = readRhoAbi(
      compileOk("fn main() -> i32 {\n  let v = 1.0f32.f32x4Splat();\n  if v.f32x4ExtractLane(0) == 1.0 { 0 } else { 1 }\n}\n"),
    )!;
    assert.deepEqual(s.features, ["simd"]);
    assert.deepEqual(s.capabilities, ["simd"]);
    // A stated contract joins the same list, after the used tiers.
    const stated = readRhoAbi(
      compileOk(
        "#[requires(threads)]\nfn scheduled() -> i32 { 1 }\n\nfn main() -> i32 {\n  let v = 1.0f32.f32x4Splat();\n  scheduled();\n  if v.f32x4ExtractLane(0) == 1.0 { 0 } else { 1 }\n}\n",
        undefined,
        { features: ["simd", "threads"] },
      ),
    )!;
    // The used tier first, then the stated one — the canonical tier order.
    assert.deepEqual(stated.features, ["simd", "threads"]);
    assert.deepEqual(stated.capabilities, ["simd", "threads"]);
  });

  it("records the exports in section order, with the module's own surface first", () => {
    // memory, the leak counter, the trap law's leak answer beside it,
    // the host-side pair (rich exports exist), main and its _start wrapper,
    // then the pub fns in declaration order — the exact export-section
    // order (the `__rho_trap_leaked` entry rides the trap law).
    assert.deepEqual(
      abi.exports.map((e) => e.name),
      [
        "memory",
        "__rho_live_objects",
        "__rho_trap_leaked",
        "rho_abi_alloc",
        "rho_abi_free",
        "main",
        "_start",
        "add",
        "widen",
        "halve",
        "narrow",
        "clampByte",
        "toggle",
        "mix",
        "mark",
        "echo",
        "take",
        "give",
        "count",
      ],
    );
  });

  it("spells kinds, parameters and results the way rho wrote them", () => {
    const byName = new Map(abi.exports.map((e) => [e.name, e]));
    // The memory export: kind "memory", no signature at all.
    assert.equal(byName.get("memory")!.kind, "memory");
    assert.deepEqual(byName.get("memory")!.params, []);
    assert.deepEqual(byName.get("memory")!.paramNames, []);
    assert.equal(byName.get("memory")!.result, undefined);
    // The leak counter's signature (internal, but the ABI records it).
    assert.equal(byName.get("__rho_live_objects")!.kind, "fn");
    assert.deepEqual(byName.get("__rho_live_objects")!.params, []);
    assert.deepEqual(byName.get("__rho_live_objects")!.result, S("i32"));
    // The host-side pair, scalar-shaped like any export: the allocator takes
    // (len, kind) — kind is the section's own value-kind code — and the
    // release is a single pointer (it is rho_drop under its boundary name).
    assert.deepEqual(byName.get("rho_abi_alloc")!.params, [S("i32"), S("i32")]);
    assert.deepEqual(byName.get("rho_abi_alloc")!.result, S("i32"));
    assert.deepEqual(byName.get("rho_abi_free")!.params, [S("i32")]);
    assert.equal(byName.get("rho_abi_free")!.result, undefined);
    // The pub fns, in rho's spellings — a byte reads back "byte", an i64 "i64".
    assert.deepEqual(byName.get("add")!.params, [S("i32"), S("i32")]);
    assert.deepEqual(byName.get("add")!.result, S("i32"));
    assert.deepEqual(byName.get("widen")!.params, [S("i32")]);
    assert.deepEqual(byName.get("widen")!.result, S("i64"));
    assert.deepEqual(byName.get("halve")!.params, [S("f64")]);
    assert.deepEqual(byName.get("narrow")!.result, S("f32"));
    assert.deepEqual(byName.get("clampByte")!.params, [S("byte")]);
    assert.deepEqual(byName.get("clampByte")!.result, S("byte"));
    assert.deepEqual(byName.get("toggle")!.params, [S("bool")]);
    assert.deepEqual(byName.get("toggle")!.result, S("bool"));
    assert.deepEqual(byName.get("mix")!.params, [S("i32"), S("i64"), S("f32"), S("f64"), S("byte"), S("bool")]);
    assert.deepEqual(byName.get("mix")!.result, S("f64"));
    // The rich kinds read back by their kind byte, not the wasm pairs they ride.
    assert.deepEqual(byName.get("echo")!.params, [{ kind: "string" }]);
    assert.deepEqual(byName.get("echo")!.result, { kind: "string" });
    assert.deepEqual(byName.get("take")!.params, [{ kind: "bytes" }]);
    assert.deepEqual(byName.get("give")!.result, { kind: "bytes" });
    assert.deepEqual(byName.get("count")!.params, [{ kind: "array-byte" }]);
    // ABI v2's parameter source names: the pub fns carry their rho
    // identifiers, the plumbing entries name nothing (they are never
    // declared).
    assert.deepEqual(byName.get("add")!.paramNames, ["a", "b"]);
    assert.deepEqual(byName.get("mix")!.paramNames, ["i", "l", "f", "d", "b", "flag"]);
    assert.deepEqual(byName.get("echo")!.paramNames, ["s"]);
    assert.deepEqual(byName.get("count")!.paramNames, ["a"]);
    assert.deepEqual(byName.get("rho_abi_alloc")!.paramNames, ["", ""]);
    assert.deepEqual(byName.get("rho_abi_free")!.paramNames, [""]);
    assert.deepEqual(byName.get("mark")!.paramNames, []);
  });

  it("leaves a unit result absent rather than recording the kind", () => {
    const mark = abi.exports.find((e) => e.name === "mark")!;
    assert.deepEqual(mark.params, []);
    assert.equal(mark.result, undefined);
    assert.ok(!("result" in mark), "the result key must be absent, not undefined-valued");
    // The same law for _start's and rho_abi_free's signatures.
    const start = abi.exports.find((e) => e.name === "_start")!;
    assert.ok(!("result" in start));
    const free = abi.exports.find((e) => e.name === "rho_abi_free")!;
    assert.ok(!("result" in free));
  });

  it("parses identically from byte-identical compilations", () => {
    const first = compileOk(source, "9.9.9-test");
    const second = compileOk(source, "9.9.9-test");
    assert.deepEqual([...first], [...second], "the module compiles byte-identically");
    assert.deepEqual(readRhoAbi(first), readRhoAbi(second));
  });

  it("a scalar-only module carries neither host-side helper", () => {
    const abi = readRhoAbi(compileOk("pub fn add(a: i32, b: i32) -> i32 {\n  a + b\n}\n"))!;
    assert.ok(
      abi.exports.every((e) => e.name !== "rho_abi_alloc" && e.name !== "rho_abi_free"),
      "no rich export, no host-side pair in the export surface",
    );
  });
});

describe("abi: absent and synthetic sections", () => {
  it("returns undefined for a module with no custom sections at all", () => {
    assert.equal(readRhoAbi(EMPTY_MODULE), undefined);
    // The version fast path agrees.
    assert.equal(readRhoAbiVersion(EMPTY_MODULE), undefined);
  });

  it("reads a synthetic rho_abi section the way it reads a compiled one", () => {
    const wasm = module(customSection("rho_abi", abiPayload({
      compilerVersion: "7.7.7",
      exports: [
        { name: "memory", kind: KIND_MEMORY, params: [] },
        { name: "one", kind: KIND_FN, params: [S("i32")], paramNames: ["n"], result: S("i64") },
        { name: "two", kind: KIND_FN, params: [], result: S("bool") },
        { name: "rich", kind: KIND_FN, params: [{ kind: "string" }, { kind: "bytes" }], paramNames: ["s", "b"], result: { kind: "array-byte" } },
      ],
    })));
    assert.deepEqual(readRhoAbi(wasm), {
      version: RHO_ABI_VERSION,
      compilerVersion: "7.7.7",
      features: [],
      capabilities: [],
      exports: [
        { name: "memory", kind: "memory", params: [], paramNames: [] },
        { name: "one", kind: "fn", params: [S("i32")], paramNames: ["n"], result: S("i64") },
        { name: "two", kind: "fn", params: [], paramNames: [], result: S("bool") },
        {
          name: "rich",
          kind: "fn",
          params: [{ kind: "string" }, { kind: "bytes" }],
          paramNames: ["s", "b"],
          result: { kind: "array-byte" },
        },
      ],
      imports: [],
      types: [],
      coreVersion: { major: 0, minor: 1 },
      buildId: "",
      variadicExports: [],
    });
  });

  it("parses the type table: one composite record per #[export]-annotated type", () => {
    const point: RhoAbiValueType = {
      kind: "struct",
      name: "Point",
      size: 40,
      tag: 16,
      fields: [
        { name: "x", offset: 12, value: S("f64") },
        { name: "label", offset: 20, value: { kind: "string" } },
      ],
    };
    const wasm = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
      types: [point],
    })));
    assert.deepEqual(readRhoAbi(wasm)!.types, [point]);
  });

  it("parses the import table: one entry per extern, keyed by the pair", () => {
    const wasm = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "memory", kind: KIND_MEMORY, params: [] }],
      imports: [
        { module: "env", name: "probe", params: [S("i32"), { kind: "string" }], paramNames: ["code", "tag"], result: { kind: "bytes" } },
        { module: "env", name: "note", params: [{ kind: "array-byte" }] },
      ],
    })));
    assert.deepEqual(readRhoAbi(wasm)!.imports, [
      { module: "env", name: "probe", params: [S("i32"), { kind: "string" }], paramNames: ["code", "tag"], result: { kind: "bytes" } },
      { module: "env", name: "note", params: [{ kind: "array-byte" }], paramNames: [""] },
    ]);
    // The emitter records the REAL module's externs the same way: rich kinds
    // read back by kind, a module-qualified field by its pair, and the
    // extern's own parameter names ride along.
    const project = compileProject(
      [
        'import "m";',
        'extern "env" fn grab(b: Bytes) -> string;',
        "fn main() -> i32 {",
        "  m.noop();",
        '  if grab(Bytes.new()) != "" { return 1; }',
        "  0",
        "}",
        "",
      ].join("\n"),
      {
        resolve: (path) =>
          path === "m.rho"
            ? 'extern "env" fn drop_one(a: Array[byte]);\nfn noop() { drop_one(Array.new()); }\n'
            : null,
      },
    );
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    const compiled = readRhoAbi(project.result.wasm!)!;
    assert.deepEqual(compiled.imports, [
      { module: "env", name: "grab", params: [{ kind: "bytes" }], paramNames: ["b"], result: { kind: "string" } },
      { module: "env", name: "m.drop_one", params: [{ kind: "array-byte" }], paramNames: ["a"] },
    ]);
  });

  it("returns undefined for every truncation of the import table", () => {
    const full = abiPayload({
      exports: [],
      imports: [{ module: "env", name: "f", params: [S("i32")], result: S("i64") }],
    });
    for (let cut = 0; cut < full.length; cut++) {
      const wasm = module(customSection("rho_abi", full.slice(0, cut)));
      assert.equal(readRhoAbi(wasm), undefined, `import-table payload truncated to ${cut} bytes`);
    }
  });

  it("steps over other custom sections and still finds rho_abi", () => {
    const wasm = module(
      customSection("other", [0xde, 0xad]),
      customSection("rho_abi", abiPayload({ exports: [{ name: "f", kind: KIND_FN, params: [] }] })),
    );
    const abi = readRhoAbi(wasm)!;
    assert.equal(abi.compilerVersion, "");
    assert.deepEqual(abi.exports.map((e) => e.name), ["f"]);
  });

  it("the first of several rho_abi sections decides", () => {
    const wasm = module(
      customSection("rho_abi", abiPayload({ compilerVersion: "first", exports: [] })),
      customSection("rho_abi", abiPayload({ compilerVersion: "second", exports: [] })),
    );
    assert.equal(readRhoAbi(wasm)!.compilerVersion, "first");
  });

  it("returns undefined for every truncation of a well-formed payload", () => {
    const payload = abiPayload({
      compilerVersion: "1.2.3",
      exports: [
        { name: "memory", kind: KIND_MEMORY, params: [] },
        { name: "f", kind: KIND_FN, params: [S("i32"), { kind: "string" }], result: S("f64") },
      ],
    });
    // Every proper prefix of the payload, byte by byte, is unreadable.
    for (let cut = 0; cut < payload.length; cut++) {
      const wasm = module(customSection("rho_abi", payload.slice(0, cut)));
      assert.equal(readRhoAbi(wasm), undefined, `payload truncated to ${cut} bytes`);
    }
    // The name is intact but the section body itself is cut short: the
    // declared size runs past the module's last byte.
    const body = [2 + "rho_abi".length + payload.length]; // overlong size
    const overrun = new Uint8Array([
      ...HEADER,
      0x00,
      ...body,
      "rho_abi".length,
      ..."rho_abi".split("").map((c) => c.charCodeAt(0)),
      ...payload,
    ]);
    assert.equal(readRhoAbi(overrun), undefined, "a size past the module end is malformed");
  });

  it("returns undefined for a section naming a version this reader does not implement", () => {
    const wasm = module(customSection("rho_abi", abiPayload({ version: RHO_ABI_VERSION + 1, exports: [] })));
    assert.equal(readRhoAbi(wasm), undefined);
    // The version fast path still reports the number: instantiateRho is the
    // one that refuses a mismatch loudly.
    assert.equal(readRhoAbiVersion(wasm), RHO_ABI_VERSION + 1);
    // A clean break across the board: an ABI v1 module (kinds only, no
    // parameter names — the layout before the v2 bump) is refused the same
    // way, never approximated into a name-less declaration.
    const v1Payload = [
      1, // version 1
      0, // compiler version: empty
      1, // export count
      1, ..."f".split("").map((c) => c.charCodeAt(0)),
      KIND_FN, // export kind
      1, // parameter count
      ABI_VALUE_KIND_CODES.scalar,
      3, ..."i32".split("").map((c) => c.charCodeAt(0)),
      // ...and no parameter NAME after the VALUE — that absence IS v1.
      0, // has-result
    ];
    const v1 = module(customSection("rho_abi", v1Payload));
    assert.equal(readRhoAbiVersion(v1), 1, "the fast path reports the old version");
    assert.equal(readRhoAbi(v1), undefined, "the reader refuses the pre-name layout");
  });

  it("returns undefined for unknown kind bytes, value kinds and bad has-result bytes", () => {
    // (ABI v8 widened the kind byte with 3 = global, so the unknown-kind
    // probe moved to 0x04 — still outside the reader's alphabet.)
    const badKind = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: 0x04, params: [] }],
    })));
    assert.equal(readRhoAbi(badKind), undefined);
    // An unknown value kind (8 is past the value-kind alphabet): the payload
    // is not the layout this reader implements.
    const handSpelledValue = module(customSection("rho_abi", [
      RHO_ABI_VERSION & 0x7f, // version (single byte under 128)
      0, // compiler version: empty
      1, // export count
      1, ..."f".split("").map((c) => c.charCodeAt(0)), // the name
      KIND_FN, // export kind
      1, // parameter count
      8, // value kind 8: unknown
    ]));
    assert.equal(readRhoAbi(handSpelledValue), undefined);
    // has-result set with no result value behind it: the payload runs out.
    const handSpelled = module(customSection("rho_abi", [
      RHO_ABI_VERSION & 0x7f, // version
      0, // compiler version: empty
      1, // export count
      1, ..."f".split("").map((c) => c.charCodeAt(0)), // the name
      KIND_FN, // kind
      0, // parameter count
      1, // has-result
    ]));
    assert.equal(readRhoAbi(handSpelled), undefined);
  });

  it("returns undefined when the payload carries bytes after the variadic list", () => {
    const payload = abiPayload({ exports: [{ name: "f", kind: KIND_FN, params: [] }] });
    const wasm = module(customSection("rho_abi", [...payload, 0x00]));
    assert.equal(readRhoAbi(wasm), undefined);
    // A count naming more names than the payload holds also refuses.
    const shortList = abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
      variadicExports: ["total", "best"],
    });
    for (let cut = 1; cut <= 6; cut++) {
      const head = shortList.slice(0, shortList.length - cut);
      assert.equal(
        readRhoAbi(module(customSection("rho_abi", head))),
        undefined,
        `variadic list truncated by ${cut} byte(s)`,
      );
    }
  });

  it("decodes the composite kinds: struct, enum, option, result, nested", () => {
    const point: RhoAbiValueType = {
      kind: "struct",
      name: "Point",
      size: 40,
      tag: 16,
      fields: [
        { name: "x", offset: 12, value: S("f64") },
        { name: "label", offset: 20, value: { kind: "string" } },
      ],
    };
    const shape: RhoAbiValueType = {
      kind: "enum",
      name: "Shape",
      size: 24,
      tag: 17,
      variants: [
        { name: "Circle", payloads: [{ offset: 16, value: S("f64") }] },
        { name: "Bare", payloads: [] },
      ],
    };
    const option: RhoAbiValueType = { kind: "option", size: 16, tag: 18, offset: 12, inner: S("i32") };
    const result: RhoAbiValueType = { kind: "result", size: 24, tag: 19, okOffset: 12, errOffset: 12, ok: S("i32"), err: { kind: "string" } };
    const wasm = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [point, shape], result: result }],
      imports: [{ module: "env", name: "g", params: [option] }],
    })));
    const abi = readRhoAbi(wasm)!;
    assert.deepEqual(abi.exports[0]!.params[0], point);
    assert.deepEqual(abi.exports[0]!.params[1], shape);
    assert.deepEqual(abi.exports[0]!.result, result);
    assert.deepEqual(abi.imports[0]!.params[0], option);
    // A composite nested inside a composite decodes recursively: the shape
    // record is a tree, so the reader is one.
    const named: RhoAbiValueType = {
      kind: "struct",
      name: "Named",
      size: 48,
      tag: 20,
      fields: [
        { name: "spot", offset: 12, value: point },
        { name: "hue", offset: 44, value: option },
      ],
    };
    const nested = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [named] }],
    })));
    assert.deepEqual(readRhoAbi(nested)!.exports[0]!.params[0], named);
  });

  it("returns undefined for a truncated composite payload (every cut inside the tree)", () => {
    const point: RhoAbiValueType = {
      kind: "struct",
      name: "Point",
      size: 40,
      tag: 16,
      fields: [
        { name: "x", offset: 12, value: S("f64") },
        { name: "label", offset: 20, value: { kind: "string" } },
      ],
    };
    const payload = abiPayload({ exports: [{ name: "f", kind: KIND_FN, params: [point] }] });
    // The composite record's own bytes, plus its trailing has-result byte
    // and the import table's count: cutting anywhere inside the shape must
    // abandon the parse, never guess.
    const recordEnd = payload.length - 1 - 4;
    for (let cut = 8; cut < recordEnd; cut += 3) {
      const wasm = module(customSection("rho_abi", payload.slice(0, cut)));
      assert.equal(readRhoAbi(wasm), undefined, `payload truncated to ${cut} bytes`);
    }
    // A declared field count past the payload's end: overrun, not a read.
    const overcounted = module(customSection("rho_abi", [
      RHO_ABI_VERSION & 0x7f,
      0,
      1,
      1, ..."f".split("").map((c) => c.charCodeAt(0)),
      KIND_FN,
      1, // parameter count
      ABI_VALUE_KIND_CODES.struct,
      5, ..."Point".split("").map((c) => c.charCodeAt(0)),
      40 & 0x7f, // size
      16, // tag
      9, // field count 9: no such fields behind it
    ]));
    assert.equal(readRhoAbi(overcounted), undefined);
  });
});

describe("abi: the boundary mapping tables", () => {
  it("pins the scalar row exactly", () => {
    assert.deepEqual(RHO_SCALAR_TS_TYPES, {
      i32: "number",
      f32: "number",
      f64: "number",
      byte: "number",
      u32: "number",
      u64: "bigint",
      u16: "number",
      i8: "number",
      i16: "number",
      char: "number",
      i64: "bigint",
      bool: "boolean",
      unit: "void",
    });
  });

  it("pins the rich row exactly", () => {
    assert.deepEqual(RHO_RICH_TS_TYPES, {
      string: "string",
      bytes: "Uint8Array",
      "array-byte": "Uint8Array",
    });
    assert.equal(rhoValueTsType({ kind: "string" }), "string");
    assert.equal(rhoValueTsType({ kind: "bytes" }), "Uint8Array");
    assert.equal(rhoValueTsType({ kind: "array-byte" }), "Uint8Array");
    assert.equal(rhoValueTsType(S("i64")), "bigint");
    assert.equal(rhoValueTsType(S("nonexistent")), undefined, "an unknown scalar has no row");
  });

  it("the raw spelling of the composite kinds is the pointer law; the glue names them itself", () => {
    const struct = { kind: "struct", name: "P", size: 12, tag: 1, fields: [] } as RhoAbiValueType;
    const option = { kind: "option", size: 12, tag: 2, offset: 12, inner: S("i32") } as RhoAbiValueType;
    const result = { kind: "result", size: 12, tag: 3, okOffset: 12, errOffset: 12, ok: S("i32"), err: { kind: "string" } } as RhoAbiValueType;
    const enumValue = { kind: "enum", name: "E", size: 12, tag: 4, variants: [] } as RhoAbiValueType;
    // A direct host implements the pointer protocol, so the raw declarations
    // spell one number; the glue's own generator builds named types from the
    // shapes and never calls this function for the composite kinds.
    assert.equal(rhoValueTsType(struct), "number");
    assert.equal(rhoValueTsType(option), "number");
    assert.equal(rhoValueTsType(enumValue), "number");
    assert.equal(rhoValueTsType(result), "number");
    assert.equal(rhoValueTsType(result, "glue-import"), "number", "no composite ever rides an extern");
  });

  it("the glue-import flavor unions | null onto rich results, and nothing else", () => {
    // The glue's import side: a rich result may report allocation failure
    // (the wrapper crosses null as 0), so its row carries the union.
    assert.equal(rhoValueTsType({ kind: "string" }, "glue-import"), "string | null");
    assert.equal(rhoValueTsType({ kind: "bytes" }, "glue-import"), "Uint8Array | null");
    assert.equal(rhoValueTsType({ kind: "array-byte" }, "glue-import"), "Uint8Array | null");
    // Parameters borrow, never null; scalars have no failure law. The
    // flavor changes rich RESULTS only.
    assert.equal(rhoValueTsType(S("i32"), "glue-import"), "number");
    assert.equal(rhoValueTsType(S("i64"), "glue-import"), "bigint");
    assert.equal(rhoValueTsType(S("bool"), "glue-import"), "boolean");
    assert.equal(rhoValueTsType(S("char"), "glue-import"), "number");
    // Outside the boundary table there is no row in either flavor.
    assert.equal(rhoValueTsType(S("nonexistent"), "glue-import"), undefined);
  });

  it("the classifier maps exactly the boundary set, and nothing else", () => {
    // Read the rich values back through a compiled module's own section:
    // what the emitter records IS the classifier's output.
    const abi = readRhoAbi(compileOk([
      'pub fn probe(s: string, b: Bytes, a: Array[byte]) -> string { s }',
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n")))!;
    assert.deepEqual(abi.exports.find((e) => e.name === "probe")!.params, [
      { kind: "string" },
      { kind: "bytes" },
      { kind: "array-byte" },
    ]);
  });
});
