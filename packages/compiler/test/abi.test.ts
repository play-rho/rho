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
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
  RHO_CORE_MAJOR,
  RHO_CORE_MINOR,
  ABI_RECORD,
  ABI_VALUE_KIND_CODES,
  RHO_SCALAR_TS_TYPES,
  RHO_RICH_TS_TYPES,
  rhoValueTsType,
  boundaryAbiValue,
  readRhoAbi,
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

/**
 * One LEAF boundary value's wire bytes: the kind byte plus the kind's own
 * inline payload. Composites never spell inline — the builder interns them
 * into the type pool and their edges read `type-ref`.
 */
function leafBytes(value: RhoAbiValueType): number[] {
  if (
    value.kind !== "scalar" && value.kind !== "string" && value.kind !== "bytes" &&
    value.kind !== "array-byte" && value.kind !== "array-i32" && value.kind !== "array-i64" &&
    value.kind !== "array-f32" && value.kind !== "array-f64" && value.kind !== "array-bool" &&
    value.kind !== "array-char" && value.kind !== "type-ref"
  ) {
    throw new Error(`leafBytes: ${value.kind} is a pool node kind — the builder interns it`);
  }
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
  if (value.kind === "scalar") name(value.name ?? "");
  if (value.kind === "type-ref") u32(value.node);
  return out;
}

/** Fixed-width little-endian u32 bytes (the frame lengths' spelling). */
function rawU32Bytes(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

/** The ABI `rho_abi` payload under the record grammar, from parts the tests spell out. */
function abiPayload(parts: {
  /** The prologue's abiMajor (default this reader's). */
  abiMajor?: number;
  abiMinor?: number;
  coreVersion?: { major: number; minor: number };
  compilerVersion?: string;
  buildId?: string;
  features?: string[];
  capabilities?: string[];
  exports: { name: string; kind: number; params: RhoAbiValueType[]; paramNames?: string[]; result?: RhoAbiValueType }[];
  imports?: { module: string; name: string; params: RhoAbiValueType[]; paramNames?: string[]; result?: RhoAbiValueType; /** Set to spell an optional row (the 1 byte plus the slot). */ optionalSlot?: number; /** Set to spell a throws-marked row (the trailing 1 byte). */ throws?: boolean }[];
  /** The exported types' composite shapes; the hand-built sections default to none. */
  types?: RhoAbiValueType[];
  /** Extra raw records: [kindByte, ...fixedU32LengthPrefixedPayload] appended after the standard ones. */
  extraRecords?: number[][];
  /** Drop these record kinds (the missing/duplicate law's probes). */
  omit?: number[];
  /** Replace the FIRST pool node's kind byte with this code (the unknown-node-kind probes). */
  poisonPoolKind?: number;
  /** The panic-hook record (1.1's addition); the hand-built sections default to none. */
  hookPath?: boolean;
  /** Duplicate this record kind (its bytes ride twice). */
  duplicate?: number;
}): number[] {
  const nameBytes = (text: string): number[] => {
    const out: number[] = [text.length];
    for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
    return out;
  };
  const u32 = (value: number): number[] => {
    const out: number[] = [];
    for (;;) {
      const byte = value & 0x7f;
      value >>>= 7;
      out.push(value === 0 ? byte : byte | 0x80);
      if (value === 0) break;
    }
    return out;
  };
  // The pool: every composite the section spells, interned children-first
  // (post-order, so every edge references a smaller id), deduped by its
  // canonical spelling.
  const pool: { kindByte: number; body: number[]; canonical: string }[] = [];
  const byCanonical = new Map<string, number>();
  /**
   * One edge, spelled: the wire bytes (leaves inline, composites as a
   * type-ref to the interned node) and the canonical text the parent node
   * dedups (and hashes) by.
   */
  const spell = (value: RhoAbiValueType): { wire: number[]; canon: string } => {
    if (value.kind === "struct" || value.kind === "enum" || value.kind === "option" || value.kind === "result") {
      const id = intern(value);
      return { wire: leafBytes({ kind: "type-ref", node: id }), canon: `#${id}` };
    }
    if (value.kind === "scalar") return { wire: leafBytes(value), canon: `sc:${value.name ?? ""}` };
    return { wire: leafBytes(value), canon: value.kind };
  };
  const intern = (value: RhoAbiValueType): number => {
    const composite = value as Extract<RhoAbiValueType, { kind: "struct" | "enum" | "option" | "result" }>;
    const nameOf = (text: string): string => JSON.stringify(text);
    let canonical: string;
    let kindByte: number;
    const body: number[] = [];
    if (composite.kind === "struct") {
      kindByte = ABI_VALUE_KIND_CODES.struct;
      const fields = composite.fields.map((f) => ({ name: f.name, offset: f.offset, edge: spell(f.value) }));
      canonical = `s ${nameOf(composite.name)} ${composite.size} ${composite.tag} ${fields.map((f) => `${nameOf(f.name)}@${f.offset}=${f.edge.canon}`).join(",")}`;
      body.push(...nameBytes(composite.name), ...u32(composite.size), ...u32(composite.tag), ...u32(fields.length));
      for (const f of fields) {
        body.push(...nameBytes(f.name), ...u32(f.offset), ...f.edge.wire);
      }
    } else if (composite.kind === "enum") {
      kindByte = ABI_VALUE_KIND_CODES.enum;
      const variants = composite.variants.map((v) => ({
        name: v.name,
        payloads: v.payloads.map((s) => ({ offset: s.offset, edge: spell(s.value) })),
      }));
      canonical = `e ${nameOf(composite.name)} ${composite.size} ${composite.tag} ${variants.map((v) => `${nameOf(v.name)}(${v.payloads.map((p) => `${p.offset}=${p.edge.canon}`).join(",")})`).join(",")}`;
      body.push(...nameBytes(composite.name), ...u32(composite.size), ...u32(composite.tag), ...u32(variants.length));
      for (const v of variants) {
        body.push(...nameBytes(v.name), ...u32(v.payloads.length));
        for (const p of v.payloads) body.push(...u32(p.offset), ...p.edge.wire);
      }
    } else if (composite.kind === "option") {
      kindByte = ABI_VALUE_KIND_CODES.option;
      const inner = spell(composite.inner);
      canonical = `o ${composite.size} ${composite.tag} ${composite.offset}=${inner.canon}`;
      body.push(...u32(composite.size), ...u32(composite.tag), ...u32(composite.offset), ...inner.wire);
    } else {
      kindByte = ABI_VALUE_KIND_CODES.result;
      const ok = spell(composite.ok);
      const err = spell(composite.err);
      canonical = `r ${composite.size} ${composite.tag} ${composite.okOffset} ${composite.errOffset} ok=${ok.canon} err=${err.canon}`;
      body.push(...u32(composite.size), ...u32(composite.tag), ...u32(composite.okOffset), ...u32(composite.errOffset), ...ok.wire, ...err.wire);
    }
    const existing = byCanonical.get(canonical);
    if (existing !== undefined) return existing;
    const id = pool.length;
    pool.push({ kindByte, body, canonical });
    byCanonical.set(canonical, id);
    return id;
  };
  // Signatures spell through the same edges.
  const edge = (value: RhoAbiValueType): number[] => spell(value).wire;

  /** One signature's rows: the param count, each VALUE with its source name (and, on the export side, the has-default byte), then the result. */
  const sig = (params: RhoAbiValueType[], paramNames: string[] | undefined, result?: RhoAbiValueType, exportSide = false): number[] => {
    const out: number[] = u32(params.length);
    params.forEach((p, i) => {
      out.push(...edge(p));
      out.push(...nameBytes(paramNames?.[i] ?? ""));
      if (exportSide) out.push(0); // the has-default byte: no defaults here
    });
    out.push(result !== undefined ? 1 : 0);
    if (result !== undefined) out.push(...edge(result));
    return out;
  };

  // The exported types intern first (the deterministic definition order).
  const exportedTypeIds = (parts.types ?? []).map((t) => intern(t));
  // Then every composite a signature spells.
  for (const exp of parts.exports) {
    exp.params.forEach(edge);
    if (exp.result !== undefined) edge(exp.result);
  }
  for (const imp of parts.imports ?? []) {
    imp.params.forEach(edge);
    if (imp.result !== undefined) edge(imp.result);
  }

  // The records, in the fixed order.
  const records: number[][] = [];
  const record = (kind: number, payload: number[]): number[] => [
    kind | 0x80,
    ...rawU32Bytes(payload.length),
    ...payload,
  ];
  records.push(record(ABI_RECORD.identity, [
    ...nameBytes(parts.compilerVersion ?? ""),
    ...nameBytes(parts.buildId ?? ""),
  ]));
  const feats = parts.features ?? [];
  records.push(record(ABI_RECORD.features, [...u32(feats.length), ...feats.flatMap(nameBytes)]));
  const caps = parts.capabilities ?? [];
  records.push(record(ABI_RECORD.capabilities, [...u32(caps.length), ...caps.flatMap(nameBytes)]));
  const poolPayload: number[] = u32(pool.length);
  for (const node of pool) {
    // The frame: an 8-byte structural hash (zeros here — the bytes are
    // recorded, never interpreted by the reader), the body's fixed-width
    // length (kind byte included), the kind byte, the body.
    poolPayload.push(0, 0, 0, 0, 0, 0, 0, 0);
    poolPayload.push(...rawU32Bytes(node.body.length + 1));
    const kindByte = node === pool[0] && parts.poisonPoolKind !== undefined ? parts.poisonPoolKind : node.kindByte;
    poolPayload.push(kindByte, ...node.body);
  }
  records.push(record(ABI_RECORD.types, poolPayload));
  // The face byte rides every row (ABI 1.5): the hand-built sections are all
  // value-face rows.
  records.push(record(ABI_RECORD.exportedTypes, [
    ...u32(exportedTypeIds.length),
    ...exportedTypeIds.flatMap((id) => [...u32(id), 0]),
  ]));
  const exportsPayload: number[] = u32(parts.exports.length);
  for (const exp of parts.exports) {
    exportsPayload.push(...nameBytes(exp.name), exp.kind, ...sig(exp.params, exp.paramNames, exp.result, true));
  }
  records.push(record(ABI_RECORD.exports, exportsPayload));
  const imps = parts.imports ?? [];
  const importsPayload: number[] = u32(imps.length);
  for (const imp of imps) {
    importsPayload.push(...nameBytes(imp.module), ...nameBytes(imp.name), ...sig(imp.params, imp.paramNames, imp.result));
    // The optional cells: the hand-built rows are all hard imports (the 0
    // byte); an optional row spells its slot through `optionalSlot`. The
    // throws cell rides after them: the hand-built rows default to the
    // propagate law (0), a `throws` row spells the mark through `throws`.
    if (imp.optionalSlot !== undefined) {
      importsPayload.push(1, ...u32(imp.optionalSlot));
    } else {
      importsPayload.push(0);
    }
    importsPayload.push(imp.throws === true ? 1 : 0);
  }
  records.push(record(ABI_RECORD.imports, importsPayload));
  if (parts.hookPath === true) records.push([ABI_RECORD.panicHook, ...rawU32Bytes(1), 1]);
  for (const extra of parts.extraRecords ?? []) records.push(extra);
  let ordered = records;
  if (parts.duplicate !== undefined) {
    const at = records.findIndex((r) => (r[0]! & 0x7f) === parts.duplicate);
    ordered = [...records.slice(0, at + 1), records[at]!, ...records.slice(at + 1)];
  }
  const kept = ordered.filter((r) => parts.omit === undefined || !(parts.omit as number[]).includes(r[0]! & 0x7f));
  // The prologue: four fixed-width u16s, no LEB.
  const prologue = [
    (parts.abiMajor ?? RHO_ABI_MAJOR) & 0xff,
    ((parts.abiMajor ?? RHO_ABI_MAJOR) >>> 8) & 0xff,
    (parts.abiMinor ?? RHO_ABI_MINOR) & 0xff,
    ((parts.abiMinor ?? RHO_ABI_MINOR) >>> 8) & 0xff,
    (parts.coreVersion?.major ?? 1) & 0xff,
    ((parts.coreVersion?.major ?? 1) >>> 8) & 0xff,
    (parts.coreVersion?.minor ?? 0) & 0xff,
    ((parts.coreVersion?.minor ?? 0) >>> 8) & 0xff,
  ];
  return [...prologue, ...kept.flat()];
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
    assert.deepEqual(abi.abiVersion, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR });
    assert.deepEqual(abi.coreVersion, { major: RHO_CORE_MAJOR, minor: RHO_CORE_MINOR });
    assert.equal(abi.buildId, "");
    assert.equal(abi.compilerVersion, "9.9.9-test");
  });

  it("records an empty capability set for a pure module (ABI v6)", () => {
    // The scalar-only module imports nothing and carries no v128. The
    // fixture's status main carries the `_start` wrapper, whose `proc_exit`
    // import records the streams tier (the fixed imports record their tier
    // beside the declared externs — the module honestly says what its
    // import section carries); a module with a unit main stays pure.
    assert.deepEqual(abi.capabilities, ["wasi-streams"]);
    const pure = readRhoAbi(compileOk("pub fn ping(v: i64) -> i64 {\n  v\n}\n\nfn main() {\n  let _ = ping(1);\n}\n"))!;
    assert.deepEqual(pure.capabilities, []);
    assert.deepEqual(pure.features, []);
    // The fixed preview1 imports record their tier beside the declared
    // externs: a status main's proc_exit makes the module a streams-tier
    // module to every host reading the capability list, exactly as print's
    // fd_write does (no extern declared anywhere).
    const status = readRhoAbi(compileOk("pub fn ping(v: i64) -> i64 {\n  v\n}\n\nfn main() -> i32 {\n  0\n}\n"))!;
    assert.deepEqual(status.capabilities, ["wasi-streams"]);
    assert.deepEqual(status.features, []);
  });

  it("records the host groups the import table names into the capability set", () => {
    // The canonical order: the wasm tiers first, then the host groups.
    const c = readRhoAbi(
      compileOk(
        'extern "rho_clock" fn monotonicMs() -> f64;\nextern "rho_securerandom" fn secureBytesHost(n: i32) -> Bytes;\n\nfn main() {\n  let _t = monotonicMs();\n  let _b = secureBytesHost(4);\n}\n',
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
      compileOk("fn main() {\n  let v = 1.0f32.f32x4Splat();\n  if v.f32x4ExtractLane(0) == 1.0 { }\n}\n"),
    )!;
    assert.deepEqual(s.features, ["simd"]);
    assert.deepEqual(s.capabilities, ["simd"]);
    // A stated contract joins the same list, after the used tiers.
    const stated = readRhoAbi(
      compileOk(
        "#[requires(threads)]\nfn scheduled() -> i32 { 1 }\n\nfn main() {\n  let v = 1.0f32.f32x4Splat();\n  scheduled();\n  if v.f32x4ExtractLane(0) == 1.0 { }\n}\n",
        undefined,
        { features: ["simd", "threads"] },
      ),
    )!;
    // The used tier first, then the stated one — the canonical tier order.
    assert.deepEqual(stated.features, ["simd", "threads"]);
    assert.deepEqual(stated.capabilities, ["simd", "threads"]);
  });

  it("records the exports in section order, with the module's own surface first", () => {
    // memory, the leak counter, the trap law's leak answer beside it, the
    // trap record's read side, the memory statistics' getters
    // (specification exports every module carries), the host-side pair
    // (rich exports exist), main and its _start wrapper, then the pub fns
    // in declaration order — the exact export-section order.
    assert.deepEqual(
      abi.exports.map((e) => e.name),
      [
        "memory",
        "__rho_live_objects",
        "__rho_trap_leaked",
        "rho_trap",
        "__rho_stats_allocs",
        "__rho_stats_frees",
        "__rho_stats_live_bytes",
        "__rho_stats_high_water",
        "__rho_stats_pages",
        "__rho_stats_hist",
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
      abiVersion: { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR },
      buildId: "",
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
      handles: [],
      coreVersion: { major: 1, minor: 0 },
      hookPath: false,
      variadicExports: [],
      asyncExports: [],
      asyncImports: [],
    });
  });

  it("reads the async-imports record: the rows carry the pair and its ordinal, absent reads none", () => {
    // The record 14 payload: u32 count 1, the module "env", the name
    // "fetch", the ordinal 0 — spelled byte-wise like every extra record.
    const withAsync = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
      extraRecords: [[ABI_RECORD.asyncImports, ...rawU32Bytes(12), 1, 3, 101, 110, 118, 5, 102, 101, 116, 99, 104, 0]],
    })));
    assert.deepEqual(readRhoAbi(withAsync)!.asyncImports, [{ module: "env", name: "fetch", ordinal: 0 }]);
    const without = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
    })));
    assert.deepEqual(readRhoAbi(without)!.asyncImports, []);
  });

  it("reads the async-exports record: the rows carry the export and its ordinal, absent reads none", () => {
    // The record itself (kind 15): one row per exported async fn.
    const withAsync = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
      // The record 13 payload: u32 count 1, then the name "load", then the
      // ordinal 0 — spelled byte-wise like every extra record here.
      extraRecords: [[ABI_RECORD.asyncExports, ...rawU32Bytes(7), 1, 4, 108, 111, 97, 100, 0]],
    })));
    assert.deepEqual(readRhoAbi(withAsync)!.asyncExports, [{ export: "load", ordinal: 0 }]);
    // No record: the default every pre-async section spells.
    const without = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
    })));
    assert.deepEqual(readRhoAbi(without)!.asyncExports, []);
  });

  it("reads the panic-hook record: present reads true, absent reads false, and the misshapes refuse by number", () => {
    // The record itself (kind 11, one byte): a registering build says so.
    const withHook = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
      hookPath: true,
    })));
    assert.equal(readRhoAbi(withHook)!.hookPath, true);
    // No record: the default every pre-hook section spells.
    const without = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
    })));
    assert.equal(readRhoAbi(without)!.hookPath, false);
    // A flag byte that is neither 0 nor 1 refuses, naming the value.
    const bad = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
      extraRecords: [[ABI_RECORD.panicHook, ...rawU32Bytes(1), 2]],
    })));
    const refusal: string[] = [];
    assert.equal(readRhoAbi(bad, { refuse: (r) => refusal.push(r) }), undefined);
    assert.match(refusal.join(""), /panic-hook flag reads 2/);
    // A payload that is not consumed exactly refuses the same way the
    // required records' payloads do.
    const trailing = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
      extraRecords: [[ABI_RECORD.panicHook, ...rawU32Bytes(2), 1, 9]],
    })));
    const trailingRefusal: string[] = [];
    assert.equal(readRhoAbi(trailing, { refuse: (r) => trailingRefusal.push(r) }), undefined);
    assert.match(trailingRefusal.join(""), /record 11's payload was not consumed exactly/);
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
            ? 'extern "env" fn drop_one(a: Array[byte]);\npub fn noop() { drop_one(Array.new()); }\n'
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

  it("refuses a prologue naming an abiMajor this reader does not implement", () => {
    const reason: string[] = [];
    const wasm = module(customSection("rho_abi", abiPayload({ abiMajor: RHO_ABI_MAJOR + 1, exports: [] })));
    assert.equal(readRhoAbi(wasm, { refuse: (r) => reason.push(r) }), undefined);
    assert.match(reason.join(""), new RegExp(`module needs rho ABI ${RHO_ABI_MAJOR + 1}.${RHO_ABI_MINOR}, this reader implements ${RHO_ABI_MAJOR}.${RHO_ABI_MINOR}`));
    // A lower major refuses the same way — the major is an identity, not an
    // ordering (one major is one contract).
    const older = module(customSection("rho_abi", abiPayload({ abiMajor: RHO_ABI_MAJOR - 1, exports: [] })));
    assert.equal(readRhoAbi(older), undefined);
    // A higher abiMinor loads: the addition never refuses.
    const newerMinor = module(customSection("rho_abi", abiPayload({ abiMinor: RHO_ABI_MINOR + 5, exports: [] })));
    assert.equal(readRhoAbi(newerMinor)!.abiVersion.minor, RHO_ABI_MINOR + 5);
  });

  it("skips an unknown clear-bit record, refuses a must-understand one naming its number", () => {
    // An unknown record with the bit clear: skipped via its byte length —
    // the forward-compatibility law — and everything after it still parses.
    const unknownClear = [0x2a, ...rawU32Bytes(3), 1, 2, 3]; // kind 42, clear bit
    const withClear = module(customSection("rho_abi", abiPayload({
      compilerVersion: "kept",
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
      extraRecords: [unknownClear],
    })));
    const abi = readRhoAbi(withClear)!;
    assert.equal(abi.compilerVersion, "kept");
    assert.deepEqual(abi.exports.map((e) => e.name), ["f"]);
    // The same record with the must-understand bit set: refuse, naming 42.
    const unknownSet = [0x2a | 0x80, ...rawU32Bytes(3), 1, 2, 3];
    const withSet = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: KIND_FN, params: [] }],
      extraRecords: [unknownSet],
    })));
    const refusal: string[] = [];
    assert.equal(readRhoAbi(withSet, { refuse: (r) => refusal.push(r) }), undefined);
    assert.match(refusal.join(""), /record 42/);
    // Record kind 0 is no record at all: it refuses whichever bit rides it.
    const zero = module(customSection("rho_abi", abiPayload({
      exports: [],
      extraRecords: [[0, ...rawU32Bytes(0)]],
    })));
    const zeroRefusal: string[] = [];
    assert.equal(readRhoAbi(zero, { refuse: (r) => zeroRefusal.push(r) }), undefined);
    assert.match(zeroRefusal.join(""), /record 0/);
  });

  it("refuses a duplicate, an out-of-order and a missing required record, by number", () => {
    const base = { exports: [{ name: "f", kind: KIND_FN, params: [] }] };
    const dup = module(customSection("rho_abi", abiPayload({ ...base, duplicate: ABI_RECORD.features })));
    const dupRefusal: string[] = [];
    assert.equal(readRhoAbi(dup, { refuse: (r) => dupRefusal.push(r) }), undefined);
    assert.match(dupRefusal.join(""), new RegExp(`duplicate record ${ABI_RECORD.features}`));
    for (const kind of [ABI_RECORD.identity, ABI_RECORD.features, ABI_RECORD.capabilities, ABI_RECORD.types, ABI_RECORD.exportedTypes, ABI_RECORD.exports, ABI_RECORD.imports]) {
      const missing = module(customSection("rho_abi", abiPayload({ ...base, omit: [kind] })));
      const seen: string[] = [];
      assert.equal(readRhoAbi(missing, { refuse: (r) => seen.push(r) }), undefined, `missing record ${kind}`);
      assert.match(seen.join(""), new RegExp(`missing required record ${kind}`));
    }
    // Out of order: the imports record ahead of the exports one.
    const swapped = (() => {
      const full = abiPayload({ ...base, imports: [{ module: "env", name: "g", params: [] }] });
      // Locate every record by walking [kindByte][fixed u32 len].
      const records: { start: number; end: number; kind: number }[] = [];
      let p = 8; // the prologue
      while (p < full.length) {
        const kindByte = full[p++]!;
        const len = (full[p]! | (full[p + 1]! << 8) | (full[p + 2]! << 16) | (full[p + 3]! << 24)) >>> 0;
        p += 4;
        records.push({ start: p - 5, end: p + len, kind: kindByte & 0x7f });
        p += len;
      }
      const exportsRecord = records.find((r) => r.kind === ABI_RECORD.exports)!;
      const importsRecord = records.find((r) => r.kind === ABI_RECORD.imports)!;
      const exportsBytes = full.slice(exportsRecord.start, exportsRecord.end);
      const importsBytes = full.slice(importsRecord.start, importsRecord.end);
      return [
        ...full.slice(0, exportsRecord.start),
        ...importsBytes,
        ...full.slice(exportsRecord.end, importsRecord.start),
        ...exportsBytes,
        ...full.slice(importsRecord.end),
      ];
    })();
    const orderRefusal: string[] = [];
    assert.equal(readRhoAbi(module(customSection("rho_abi", swapped)), { refuse: (r) => orderRefusal.push(r) }), undefined);
    assert.match(orderRefusal.join(""), new RegExp(`record ${ABI_RECORD.exports} appears out of the fixed order`));
  });

  it("refuses bad export-kind bytes, bad edge kinds and bad has-result bytes", () => {
    // An export-kind byte outside the alphabet (0 fn, 2 memory, 3 global).
    const badKind = module(customSection("rho_abi", abiPayload({
      exports: [{ name: "f", kind: 0x04, params: [] }],
    })));
    assert.equal(readRhoAbi(badKind), undefined);
    // An unknown edge kind: the inline edge alphabet is frozen at this ABI
    // major, so a byte outside it refuses, naming the number — a reserved
    // one (15..127) and a refused one (128..255) alike.
    for (const code of [15, 42, 200]) {
      // Splice an unknown edge into the exports record: one parameter whose
      // VALUE byte is the foreign code. The payload is rebuilt by hand
      // because the builder only spells known kinds.
      const legal = abiPayload({ exports: [{ name: "f", kind: KIND_FN, params: [S("i32")] }] });
      const spliceAt = legal.findIndex((b, i) => i > 8 + 7 + 1 && b === ABI_VALUE_KIND_CODES.scalar);
      assert.ok(spliceAt > 0, "the scalar edge byte sits where the builder wrote it");
      const spliced = [...legal.slice(0, spliceAt), code, ...legal.slice(spliceAt + 1)];
      assert.equal(readRhoAbi(module(customSection("rho_abi", spliced))), undefined, `edge kind ${code}`);
    }
    // has-result set with no result value behind it: the payload runs out.
    const payload = abiPayload({ exports: [{ name: "f", kind: KIND_FN, params: [] }] });
    const cut = payload.length - 1;
    assert.equal(readRhoAbi(module(customSection("rho_abi", payload.slice(0, cut)))), undefined);
  });

  it("refuses a pool node whose by-value edge references a non-smaller id (the O(1) cycle law)", () => {
    // Two nodes: the outer struct's field references the inner one — the
    // legal DAG. Then the same bytes with the edge id pointing at the
    // OUTER node's own id — a by-value back-reference, refused naming both
    // ids.
    const inner: RhoAbiValueType = {
      kind: "struct",
      name: "Inner",
      size: 16,
      tag: 15,
      fields: [{ name: "x", offset: 12, value: S("f64") }],
    };
    const outer: RhoAbiValueType = {
      kind: "struct",
      name: "Outer",
      size: 24,
      tag: 16,
      fields: [{ name: "in", offset: 12, value: inner }],
    };
    const legal = module(customSection("rho_abi", abiPayload({ exports: [], types: [outer] })));
    const legalAbi = readRhoAbi(legal)!;
    assert.equal(legalAbi.types.length, 1);
    assert.equal((legalAbi.types[0] as { fields: { value: RhoAbiValueType }[] }).fields[0]!.value.kind, "struct");
    // Poison the edge: the outer node's type-ref now names node 1 (itself).
    const full = abiPayload({ exports: [], types: [outer] });
    const typeRefCode = ABI_VALUE_KIND_CODES["type-ref"];
    let at = -1;
    for (let i = full.length - 1; i >= 0; i--) {
      if (full[i] === typeRefCode) {
        at = i;
        break;
      }
    }
    assert.ok(at > 0, "the pool carries a type-ref edge");
    assert.equal(full[at + 1], 0, "the edge names node 0 (the inner struct)");
    const poisoned = [...full.slice(0, at + 1), 1, ...full.slice(at + 2)];
    const refusal: string[] = [];
    assert.equal(readRhoAbi(module(customSection("rho_abi", poisoned)), { refuse: (r) => refusal.push(r) }), undefined);
    assert.match(refusal.join(""), /pool node 1 references pool node 1 .* smaller ids/);
  });

  it("marks an export uncallable when its pool node's kind is unknown, never the module", () => {
    // A future minor's node kind (42) where the struct would sit: the
    // framed node skips, the export that references it goes uncallable
    // naming the kind and its feature name, and the OTHER export stays
    // callable.
    const poisoned = abiPayload({
      compilerVersion: "future",
      poisonPoolKind: 42,
      exports: [
        { name: "plain", kind: KIND_FN, params: [S("i32")], paramNames: ["n"], result: S("i64") },
        { name: "foreign", kind: KIND_FN, params: [{ kind: "struct", name: "X", size: 12, tag: 1, fields: [] }] },
      ],
    });
    const abi = readRhoAbi(module(customSection("rho_abi", poisoned)))!;
    const plain = abi.exports.find((e) => e.name === "plain")!;
    assert.deepEqual(plain.params, [S("i32")]);
    assert.deepEqual(plain.result, S("i64"));
    assert.equal(plain.uncallable, undefined);
    const foreign = abi.exports.find((e) => e.name === "foreign")!;
    assert.deepEqual(foreign.params, []);
    assert.match(foreign.uncallable ?? "", /boundary value kind 42 \(feature 'abi-kind-42'\)/);
    // The module still carries the identity the other records spelled.
    assert.equal(abi.compilerVersion, "future");
  });

  it("refuses an overlong LEB128 and a record whose payload is not consumed exactly", () => {
    // 0x80 0x00 spells 0 in two bytes — the overlong encoding the canonical
    // law refuses. Build an identity record whose compiler-version name
    // length rides the overlong form.
    const overlong = [
      ...abiPayload({ exports: [] }).slice(0, 8), // the prologue
      // identity record: kind byte, length, then a name with an overlong
      // length prefix (0x80 0x00 = 0).
      ABI_RECORD.identity | 0x80,
      ...rawU32Bytes(5),
      0x80, 0x00, // overlong 0
      0, // build id: empty
      0, 0, 0, // two more zero bytes to satisfy the declared length
    ];
    const refusal: string[] = [];
    assert.equal(readRhoAbi(module(customSection("rho_abi", overlong)), { refuse: (r) => refusal.push(r) }), undefined);
    assert.match(refusal.join(""), /overlong|consumed exactly|runs past/);
    // A record whose declared payload length leaves trailing bytes inside
    // it (the identity record carrying bytes nobody reads).
    const trailing = [
      ...abiPayload({ exports: [] }).slice(0, 8),
      ABI_RECORD.identity | 0x80,
      ...rawU32Bytes(4),
      0, // compiler version: empty
      0, // build id: empty
      0xde, 0xad, // two bytes nobody reads
    ];
    const seen: string[] = [];
    assert.equal(readRhoAbi(module(customSection("rho_abi", trailing)), { refuse: (r) => seen.push(r) }), undefined);
    assert.match(seen.join(""), /consumed exactly/);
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
    // Hand-spelled under the record grammar: a legal prologue and identity
    // record, then an exports record whose single export spells a struct
    // edge pointing at a pool node whose field count runs past the body.
    const overcounted = module(customSection("rho_abi", [
      ...abiPayload({ exports: [] }).slice(0, 8), // the prologue
      ABI_RECORD.identity | 0x80,
      ...rawU32Bytes(2),
      0, 0, // both names empty
      ABI_RECORD.features | 0x80,
      ...rawU32Bytes(1),
      0,
      ABI_RECORD.capabilities | 0x80,
      ...rawU32Bytes(1),
      0,
      ABI_RECORD.types | 0x80,
      ...rawU32Bytes(23),
      ...rawU32Bytes(0), // node count 0
      ...[0, 0, 0, 0, 0, 0, 0, 0], // a bogus frame: hash zeros
      ...rawU32Bytes(10), // body length 10
      ABI_VALUE_KIND_CODES.struct,
      5, ..."Point".split("").map((c) => c.charCodeAt(0)),
      40, // size
      16, // tag
      9, // field count 9: no such fields behind the body's end
      ABI_RECORD.exportedTypes | 0x80,
      ...rawU32Bytes(1),
      0,
      ABI_RECORD.exports | 0x80,
      ...rawU32Bytes(4),
      0,
      ABI_RECORD.imports | 0x80,
      ...rawU32Bytes(1),
      0,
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

  it("the variadic record reads back; a module without one answers an empty list", () => {
    // The compiled variadic module carries the record (the emitter writes it
    // only when the list is non-empty), the compiled plain module answers
    // the empty list with none.
    const variadic = readRhoAbi(compileOk([
      "#[export]",
      "pub fn total(a: i32, rest: i32...) -> i32 {",
      "  let mut acc = a;",
      "  for v in rest {",
      "    acc += v;",
      "  }",
      "  acc",
      "}",
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n")))!;
    assert.deepEqual(variadic.variadicExports, ["total"]);
    const plain = readRhoAbi(compileOk("pub fn one(x: i32) -> i32 {\n  x\n}\n"))!;
    assert.deepEqual(plain.variadicExports, []);

    // The hand-spelled record decodes (a clear must-understand bit, the
    // names in order), a truncated payload refuses, and the record out of
    // the fixed order refuses.
    const variadicRecord = (names: string[]): number[] => {
      const u32b = (value: number): number[] => {
        const out: number[] = [];
        for (;;) {
          const byte = value & 0x7f;
          value >>>= 7;
          out.push(value === 0 ? byte : byte | 0x80);
          if (value === 0) break;
        }
        return out;
      };
      const nameB = (text: string): number[] => {
        const out: number[] = [text.length];
        for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
        return out;
      };
      const payload: number[] = [...u32b(names.length)];
      for (const n of names) payload.push(...nameB(n));
      return [ABI_RECORD.variadicExports, ...rawU32Bytes(payload.length), ...payload];
    };
    const spelled = readRhoAbi(module(customSection("rho_abi", abiPayload({
      exports: [{ name: "total", kind: KIND_FN, params: [] }],
      extraRecords: [variadicRecord(["total", "best"])],
    }))))!;
    assert.deepEqual(spelled.variadicExports, ["total", "best"]);
    const full = abiPayload({
      exports: [{ name: "total", kind: KIND_FN, params: [] }],
      extraRecords: [variadicRecord(["total", "best"])],
    });
    for (let cut = 1; cut <= 6; cut++) {
      assert.equal(
        readRhoAbi(module(customSection("rho_abi", full.slice(0, full.length - cut)))),
        undefined,
        `variadic record truncated by ${cut} byte(s)`,
      );
    }
    // The record before the exports record: the next known kind then
    // arrives out of the fixed order, and the walk refuses naming it.
    const base = abiPayload({ exports: [{ name: "total", kind: KIND_FN, params: [] }] });
    const record = variadicRecord(["total"]);
    // Walk the framed records past the 8-byte prologue to the exports
    // record's kind byte (a record's length is a fixed-width LE u32, the
    // frame law the builder itself writes).
    let q = 8;
    for (;;) {
      const kindByte = base[q]!;
      const len =
        base[q + 1]! | (base[q + 2]! << 8) | (base[q + 3]! << 16) | (base[q + 4]! << 24);
      if ((kindByte & 0x7f) === ABI_RECORD.exports) break;
      q += 5 + len;
    }
    const reordered = [...base.slice(0, q), ...record, ...base.slice(q)];
    assert.equal(readRhoAbi(module(customSection("rho_abi", reordered))), undefined);
  });
});
