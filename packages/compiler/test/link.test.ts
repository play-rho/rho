/**
 * The link: the `$name` doors a library build records,
 * the signature content hashes that key them, the `[lib.instantiate]`
 * instantiation doors, the consumer's link-time pruning over the record's
 * per-function callee and segment lists, and the link-time door
 * verification. The section is the truth — every pin here reads a real
 * compiled module through the one reader, never a hand-built one. The type
 * registry's legs instantiate a real core provider and
 * resolve two separately compiled modules' shared shapes to one id.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkProject,
  compile,
  readRhoAbi,
  pruneLinkedModule,
  verifyLinkDoors,
  registerLinkTypes,
  signatureContentHash,
  structuralSpelling,
  fnv1a64Hex,
  CORE_REGISTRY_EXPORT,
  CORE_REGISTRY_MAX_ENTRIES,
  CORE_TYPE_ID_BASE,
} from "../src/index.js";
import type { RhoAbiExport } from "../src/index.js";

/** The wasm bytes as a module (the compile result's buffer view is generic). */
function toModule(wasm: Uint8Array): WebAssembly.Module {
  return new WebAssembly.Module(wasm.slice().buffer as ArrayBuffer);
}

/** Compile `source` with `build` gates, failing loudly on anything but clean wasm bytes. */
function compileOk(
  source: string,
  build?: { library?: boolean; dynamicCore?: boolean; libInstantiate?: string[] },
): Uint8Array {
  const result = compile(source, { ...(build !== undefined ? { build } : {}) });
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm bytes");
  return result.wasm;
}

/** The dependency the pruning legs share: eight concrete exports, one generic item
 * with a listed instantiation, and two functions nothing reaches (a private
 * helper and its private caller). */
const LIB_SOURCE = [
  "pub fn shout(s: string) -> string {",
  "  s + \"!\"",
  "}",
  "",
  "pub fn twice(x: i32) -> i32 {",
  "  x * 2",
  "}",
  "",
  "pub fn whisper(s: string) -> string {",
  "  \"shh: \" + s",
  "}",
  "",
  "pub fn widen(x: i32, y: i32) -> i64 {",
  "  x as i64 * 1000 + y as i64",
  "}",
  "",
  "pub fn half(x: f64) -> f64 {",
  "  x / 2.0",
  "}",
  "",
  "fn buried() -> i32 {",
  "  whisper(\"private\").len() as i32 + 1",
  "}",
  "",
  "pub fn dup[T](x: T) -> T {",
  "  let a = x;",
  "  a",
  "}",
  "",
].join("\n");

const LIB_BUILD = { library: true, dynamicCore: true, libInstantiate: ["dup[i32]"] };

/** Read a wasm module's code section: one body's byte range per function. */
function codeBodies(wasm: Uint8Array): number[][] {
  const readU32 = (p: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = wasm[at++]!;
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if ((byte & 0x80) === 0) return [result, at - p];
    }
  };
  let p = 8;
  const bodies: number[][] = [];
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, n] = readU32(p);
    p += n;
    const end = p + size;
    if (id === 10) {
      const [count, cn] = readU32(p);
      let q = p + cn;
      for (let i = 0; i < count; i++) {
        const [len, ln] = readU32(q);
        q += ln;
        bodies.push([...wasm.slice(q, q + len)]);
        q += len;
      }
    }
    p = end;
  }
  return bodies;
}

describe("the link: doors, hashes, instantiation lists, pruning, verification", () => {
  it("a library build records the link surface: one `$name` door per host export, keyed by the signature content hash", () => {
    const wasm = compileOk(LIB_SOURCE, LIB_BUILD);
    const abi = readRhoAbi(wasm);
    assert.ok(abi, "the library carries a section");
    assert.ok(abi!.link, "the library build writes the link record (kind 9)");
    const link = abi!.link!;
    const mod = toModule(wasm);
    for (const door of link.doors) {
      assert.ok(door.name.startsWith("$"), `the door '${door.name}' carries the dollar prefix`);
      // The door is its own wasm export entry under the `$` name, and the
      // section's row for it carries the real boundary signature.
      const wasmExports = WebAssembly.Module.exports(mod).filter((e) => e.kind === "function").map((e) => e.name);
      assert.ok(wasmExports.includes(door.name), `the door '${door.name}' ships as a wasm export`);
      const doorRow: RhoAbiExport | undefined = abi!.exports.find((e) => e.name === door.name);
      assert.ok(doorRow !== undefined && doorRow.kind === "fn", `the export table carries the door '${door.name}'`);
      assert.equal(door.signatureHash, signatureContentHash(doorRow!.params, doorRow!.result));
      // The function index sits inside the module's own code (past its imports).
      assert.ok(
        door.funcIndex >= link.importFuncCount,
        `the door '${door.name}' points into the module's own functions`,
      );
    }
    for (const name of ["twice", "shout", "widen", "half"]) {
      assert.ok(link.doors.some((d) => d.name === `$${name}`), `the export '${name}' owns a door`);
      // A concrete door's plain twin ships too: the host's `name` door and
      // rho's `$name` door, the same function index, two surfaces.
      assert.ok(
        abi!.exports.some((e) => e.name === name && e.kind === "fn"),
        `the plain export '${name}' ships beside its door`,
      );
    }
    assert.ok(link.doors.some((d) => d.name === "$dup[i32]"), "the listed instantiation owns its door");
    // The import function count matches the module's own import section.
    const importFuncs = WebAssembly.Module.imports(mod).filter((i) => i.kind === "function").length;
    assert.equal(link.importFuncCount, importFuncs);
    // The core record names exactly the rho.core imports the module declares.
    assert.ok(abi!.core, "the library build writes the core record (kind 10)");
    const coreImports = new Set(
      WebAssembly.Module.imports(mod)
        .filter((i) => i.module === "rho.core")
        .map((i) => i.name),
    );
    assert.ok(coreImports.size > 0, "a library module imports rho.core helpers");
    for (const name of abi!.core!.names) {
      assert.ok(coreImports.has(name), `the core record's '${name}' rides the import table`);
    }
    assert.equal(coreImports.size, abi!.core!.names.length, "the core record names every rho.core import");
  });

  it("two separately compiled modules that name the same struct compute the same door hash; a different shape does not", () => {
    const shapeA = "pub struct P { x: i32, y: i32 }\npub fn area(p: P) -> i32 { p.x * p.y }";
    const shapeB = "pub struct P { x: i32, y: i32 }\npub fn area(p: P) -> i32 { p.x + p.y }";
    const shapeC = "pub struct P { x: i64, y: i32 }\npub fn area(p: P) -> i64 { p.x + p.y as i64 }";
    const hash = (source: string): string => {
      const abi = readRhoAbi(compileOk(source, { library: true }))!;
      const door = abi.link!.doors.find((d) => d.name === "$area");
      assert.ok(door, "the area export owns a door");
      return door!.signatureHash;
    };
    const a = hash(shapeA);
    const b = hash(shapeB);
    const c = hash(shapeC);
    assert.equal(a, b, "the same signature computes the same hash (the body is not part of it)");
    assert.notEqual(a, c, "a different field width computes a different hash");
    // The hash is over the structural spelling — the module-local runtime
    // tag excluded — spelled with the composite resolved whole.
    const abiA = readRhoAbi(compileOk(shapeA, { library: true }))!;
    const param = abiA.exports.find((e) => e.name === "area")!.params[0]!;
    assert.equal(param.kind, "struct", "the struct rides the export row resolved");
    const areaRow: RhoAbiExport | undefined = abiA.exports.find((e) => e.name === "area");
    assert.ok(areaRow !== undefined);
    assert.equal(a, signatureContentHash([param], areaRow.result));
    // The registry carries the named type as (tag, structural hash) — the
    // row a core instance's type registry deduplicates by.
    const rowHash = fnv1a64Hex(structuralSpelling(param));
    assert.ok(
      abiA.link!.registry.some((r) => r.hash === rowHash),
      "the struct's registry row carries the tag-free structural hash",
    );
  });

  it("[lib.instantiate] gives each listed instantiation its own door; without a list the generic has none", () => {
    const withDoor = readRhoAbi(compileOk(LIB_SOURCE, LIB_BUILD))!;
    const door = withDoor.link!.doors.find((d) => d.name === "$dup[i32]");
    assert.ok(door, "the listed instantiation owns its `$dup[i32]` door");
    // The instantiation ships behind its door alone — the `$` name is a
    // wasm export entry with the real boundary signature, no plain twin
    // (no rho identifier can name it; the consumer's surface spells the
    // item under the checker's own mangled name).
    const doorRow = withDoor.exports.find((e) => e.name === "$dup[i32]");
    assert.ok(doorRow && doorRow.kind === "fn", "the instantiation compiles into the module behind its door");
    assert.equal(door!.signatureHash, signatureContentHash(doorRow!.params, doorRow!.result));
    assert.equal(doorRow!.params.length, 1, "the door's row carries the concrete signature");
    assert.equal(doorRow!.params[0]!.kind, "scalar");
    // Without a list the pub generic does not compile at all: the export
    // law refuses it, naming the [lib.instantiate] fix (the E0236 row's
    // second voice) — no list, no door, no module.
    const refused = compile(LIB_SOURCE, { build: { library: true, dynamicCore: true } });
    assert.equal(refused.ok, false, "the unlisted generic export refuses");
    assert.ok(
      refused.diagnostics.some(
        (d) => d.code === "E0236" && d.message.includes("[lib.instantiate]"),
      ),
      `the refusal names the fix: ${refused.diagnostics.map((d) => d.message).join(" | ")}`,
    );
  });

  it("the consumer's link prunes from the record's lists alone: unreached bodies become `unreachable`, the section is rewritten together", () => {
    const wasm = compileOk(LIB_SOURCE, LIB_BUILD);
    const abi = readRhoAbi(wasm)!;
    const before = readRhoAbi(wasm)!.link!;
    const reached = pruneLinkedModule(wasm, ["$twice", "$dup[i32]", "$shout"]);
    assert.ok(reached.prunedFuncs > 0, "the unreached helpers prune");
    // The pruned bytes are a valid module with the same surface: the
    // function indices never move, so the exports and imports do not either.
    const beforeExports = WebAssembly.Module.exports(toModule(wasm)).map((e) => `${e.kind}:${e.name}`);
    const afterExports = WebAssembly.Module.exports(toModule(reached.wasm)).map((e) => `${e.kind}:${e.name}`);
    assert.deepEqual(afterExports, beforeExports, "the export table never moves");
    const beforeImports = WebAssembly.Module.imports(toModule(wasm)).map((i) => `${i.module}.${i.name}:${i.kind}`);
    const afterImports = WebAssembly.Module.imports(toModule(reached.wasm)).map((i) => `${i.module}.${i.name}:${i.kind}`);
    assert.deepEqual(afterImports, beforeImports, "the import table never moves");
    // Exactly the unreached functions carry the three-byte body.
    const bodies = codeBodies(reached.wasm);
    assert.equal(bodies.length, before.funcs.length, "the code section's function count never moves");
    const UNREACHED = [0x00, 0x00, 0x0b];
    const unreached = bodies.filter((b) => b.length === 3 && b[0] === 0 && b[1] === 0 && b[2] === 0x0b).length;
    assert.equal(unreached, reached.prunedFuncs, "every pruned function's body is `unreachable`");
    // The rewritten section re-reads through the one reader: the doors ride
    // unchanged, the record still describes the module.
    const prunedAbi = readRhoAbi(reached.wasm)!;
    assert.ok(prunedAbi.link, "the pruned module carries its link record");
    assert.deepEqual(
      prunedAbi.link!.doors.map((d) => [d.name, d.funcIndex, d.signatureHash]),
      before.doors.map((d) => [d.name, d.funcIndex, d.signatureHash]),
      "the doors ride the rewrite unchanged",
    );
    assert.equal(prunedAbi.link!.funcs.length, before.funcs.length);
    // A reached function's body survives verbatim: shout's body is not the
    // three-byte stub.
    const shoutDoor = before.doors.find((d) => d.name === "$shout")!;
    const shoutBody = bodies[shoutDoor.funcIndex - before.importFuncCount]!;
    assert.notDeepEqual(shoutBody, UNREACHED, "a reached door keeps its body");
  });

  it("a callee edge keeps a body: a reached door's helper is not pruned", () => {
    const caller = compileOk(
      "pub fn entry() -> i32 {\n  helper()\n}\n\nfn helper() -> i32 {\n  41 + 1\n}\n",
      { library: true },
    );
    const alone = compileOk("pub fn entry() -> i32 {\n  42\n}\n", { library: true });
    const withHelper = readRhoAbi(caller)!.link!;
    const door = withHelper.doors.find((d) => d.name === "$entry")!;
    const entryInternal = door.funcIndex - withHelper.importFuncCount;
    assert.equal(withHelper.funcs[entryInternal]!.callees.length, 1, "the record carries the direct call edge to the helper");
    const prunedCaller = pruneLinkedModule(caller, ["$entry"]);
    const prunedAlone = pruneLinkedModule(alone, ["$entry"]);
    assert.equal(prunedCaller.prunedFuncs, prunedAlone.prunedFuncs, "the helper rides the callee edge: kept, not pruned");
    // And the kept helper's body is real code, not the stub.
    const bodies = codeBodies(prunedCaller.wasm);
    const keptBodies = bodies.filter((b) => !(b.length === 3 && b[0] === 0 && b[1] === 0 && b[2] === 0x0b));
    assert.ok(keptBodies.length >= 2, "entry and its helper both keep real bodies");
  });

  it("the pruning refuses to guess: no record, an unknown door, a disagreed module", () => {
    // A plain app module carries no link record.
    const app = compileOk("fn main() -> i32 { 0 }");
    assert.throws(() => pruneLinkedModule(app, []), /no rho_abi link record/);
    // A door the record does not carry is a consumer built against another
    // module — refused by name.
    const lib = compileOk(LIB_SOURCE, LIB_BUILD);
    assert.throws(() => pruneLinkedModule(lib, ["$nope"]), /'\$nope'/);
  });

  it("the consumer's door verification: a stale or moved surface refuses naming both sides", () => {
    const abi = readRhoAbi(compileOk(LIB_SOURCE, LIB_BUILD))!;
    const twice = abi.link!.doors.find((d) => d.name === "$twice")!;
    // The honest expectation passes.
    verifyLinkDoors(abi, new Map([["$twice", twice.signatureHash]]));
    // A different hash — the consumer checked a moved signature — refuses
    // with both hashes named.
    assert.throws(
      () => verifyLinkDoors(abi, new Map([["$twice", "0123456789abcdef"]])),
      /signature hash .*the program was checked against/,
    );
    // A door the dependency does not offer refuses by name.
    assert.throws(
      () => verifyLinkDoors(abi, new Map([["$gone", twice.signatureHash]])),
      /'\$gone' is missing/,
    );
    // A module without a link record refuses when any door is expected.
    const app = readRhoAbi(compileOk("fn main() -> i32 { 0 }"))!;
    assert.throws(() => verifyLinkDoors(app, new Map([["$twice", twice.signatureHash]])), /no link record/);
    // No doors expected, no record needed.
    verifyLinkDoors(app, new Map());
  });

  it("an indirect-heavy library's per-function edge lists dedup identically to their spelled order", () => {
    // The build exercises every dedup site the plan's row assembly runs:
    // a wide funcref table (the closures), a dispatcher making one indirect
    // call per parameter (the whole-table conservative edge, taken once),
    // a direct-call chain, and a segment-referencing export. The expected
    // record below was captured from the plan as spelled — the dedup law is
    // that the side-set cure answers the identical arrays (push order
    // included), so the record's bytes cannot move.
    const N = 12;
    const lines: string[] = [];
    lines.push(`fn helper0(x: i32, k: i32) -> i32 { return x + k; }`);
    for (let i = 1; i < N; i++) {
      lines.push(`fn helper${i}(x: i32, k: i32) -> i32 { return helper${i - 1}(x, k) + ${i}; }`);
    }
    lines.push(`fn dispatch(`);
    for (let i = 0; i < N; i++) lines.push(`  op${i}: (i32, i32) -> i32,`);
    lines.push(`  x: i32) -> i32 {`);
    lines.push(`  let mut acc = x;`);
    for (let i = 0; i < N; i++) lines.push(`  acc = acc + op${i}(x, ${i});`);
    lines.push(`  return acc;`);
    lines.push(`}`);
    lines.push(`pub fn widen(name: string) -> i32 {`);
    lines.push(`  let base = 1;`);
    for (let i = 0; i < N; i++) lines.push(`  let c${i} = fn(p: i32, q: i32) -> i32 { p + q + ${i} + base };`);
    lines.push(`  let tag = "slot-" + name;`);
    lines.push(`  return dispatch(${[...Array(N).keys()].map((i) => `c${i}`).join(", ")}, 2) + tag.len();`);
    lines.push(`}`);
    const wasm = compileOk([...lines, ""].join("\n"), { library: true });
    const abi = readRhoAbi(wasm)!;
    assert.ok(abi.link, "the library build writes the link record");
    const dispatcherRow = abi.link!.funcs[22]!;
    assert.deepEqual(
      dispatcherRow.callees,
      [0, 1, 6, 20, 21, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35],
      "the dispatcher carries the whole-table edge exactly once per target",
    );
    assert.deepEqual(dispatcherRow.segments, [0], "the dispatcher's segment refs dedup");
    // The row law over the whole record: every list is strictly ascending
    // (deduped, sorted) — a duplicate or out-of-order callee is a broken
    // record even when the count happens to match.
    for (const [i, row] of abi.link!.funcs.entries()) {
      for (let j = 1; j < row.callees.length; j++) {
        assert.ok(row.callees[j]! > row.callees[j - 1]!, `row ${i}'s callees ascend`);
      }
      for (let j = 1; j < row.segments.length; j++) {
        assert.ok(row.segments[j]! > row.segments[j - 1]!, `row ${i}'s segments ascend`);
      }
    }
    // And the whole edge surface stays the captured record: the lists'
    // contents and their order are the plan's own bytes.
    assert.deepEqual(
      abi.link!.funcs.map((row) => [row.callees, row.segments]),
      [
        [[6, 8, 11], []], [[4, 5, 9, 12], []], [[], []], [[6, 8], []], [[6], []], [[4], []],
        [[], []], [[0, 3], []], [[], []], [[], []], [[], []], [[6], []], [[8, 9], []], [[], []],
        [[], []], [[], []], [[], []], [[], []], [[], []], [[], []], [[], []], [[0, 1, 8, 9], []],
        [[0, 1, 6, 20, 21, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35], [0]],
        [[6], []], [[6], []], [[6], []], [[6], []], [[6], []], [[6], []], [[6], []], [[6], []],
        [[6], []], [[6], []], [[6], []], [[6], []], [[1, 6], []],
      ],
      "the record's edge lists ride the plan unchanged",
    );
  });
});

/** The three WASI shims, hand-written — the smallest host a static module
 * needs (spec/abi.md chapter 8); the provider build imports exactly them. */
const WASI_SHIMS = {
  wasi_snapshot_preview1: {
    fd_write(_fd: number, _iovs: number, _len: number, _nwritten: number): number {
      return 8;
    },
    fd_read(_fd: number, _iovs: number, _len: number, _nread: number): number {
      return 8;
    },
    proc_exit(_code: number): void {
      throw new Error("exit");
    },
  },
};

/** Instantiate a core provider build and return its exports object. */
async function providerExports(): Promise<Record<string, unknown>> {
  const result = compile("pub fn anchor() -> i32 {\n  7\n}\n", {
    build: { coreProvider: true, library: true },
  });
  assert.equal(result.ok, true, `the provider build failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected provider wasm bytes");
  const instance = await WebAssembly.instantiate(result.wasm.slice(), WASI_SHIMS);
  return instance.instance.exports as Record<string, unknown>;
}

describe("the type registry: cross-module identity resolves at instantiation", () => {
  it("the core provider carries the registry intern: one hash answers one id, ids mint from the type-id base", async () => {
    const core = await providerExports();
    assert.equal(typeof core[CORE_REGISTRY_EXPORT], "function", "the provider exports the registry intern");
    const register = core[CORE_REGISTRY_EXPORT] as (hash: bigint) => number;
    // The identity export still answers beside it (the pair the loader checks).
    assert.equal(typeof core.__rho_core_version, "function");
    const hashA = 0x0102030405060708n;
    const first = register(hashA);
    const again = register(hashA);
    assert.equal(first, again, "one hash answers one id whoever asks");
    assert.equal(first, CORE_TYPE_ID_BASE, "the first minted id is the type-id base");
    const second = register(0x0fn);
    assert.equal(second, CORE_TYPE_ID_BASE + 1, "a second shape mints the next id");
    // The intern stays stable across later registrations: the first hash
    // still answers its id.
    assert.equal(register(hashA), first, "the intern is append-only and stable");
  });

  it("the intern probes by slot hash: a capacity fill keeps registration-order ids, forced collisions walk, and the wall refuses only a new shape", async () => {
    // A deterministic distinct-hash family (splitmix64 over the index), so
    // the fill is the same sequence on every run and every machine.
    const hashAt = (i: number): bigint => {
      let z = (BigInt(i) + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
      z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
      z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
      return z ^ (z >> 31n);
    };
    const core = await providerExports();
    const register = core[CORE_REGISTRY_EXPORT] as (hash: bigint) => number;
    // Filling the registry to its documented capacity mints ids
    // 16..2063 in first-registration order — the probe places each entry
    // by slot hash and ids mint from the count, never from a slot.
    for (let i = 0; i < CORE_REGISTRY_MAX_ENTRIES; i++) {
      assert.equal(
        register(hashAt(i)),
        CORE_TYPE_ID_BASE + i,
        `shape ${i} mints the next id in first-registration order`,
      );
    }
    // At the full region every held hash still answers its id, wherever
    // the probe placed it; a NEW shape meets the 0 refusal the loader
    // names; and a held shape keeps answering beside that refusal.
    for (let i = 0; i < CORE_REGISTRY_MAX_ENTRIES; i += 64) {
      assert.equal(register(hashAt(i)), CORE_TYPE_ID_BASE + i, `shape ${i} answers at the full region`);
    }
    assert.equal(register(hashAt(CORE_REGISTRY_MAX_ENTRIES)), 0, "a new shape at the wall answers 0");
    assert.equal(register(hashAt(0)), CORE_TYPE_ID_BASE, "a held shape still answers beside the refusal");
    // Forced collisions: eight distinct hashes folded to ONE slot
    // (slot = (low ^ high) & 2047, so low = j and high = slot ^ j share
    // slot 7) — the first shape takes the slot and each next one walks
    // forward past the run, exercising the probe's advance; ids mint in
    // registration order and every re-ask walks to the same entry.
    const fresh = await providerExports();
    const probe = fresh[CORE_REGISTRY_EXPORT] as (hash: bigint) => number;
    const slot = 7n;
    const collided = Array.from({ length: 8 }, (_, j) => ((slot ^ BigInt(j)) << 32n) | BigInt(j));
    for (let j = 0; j < collided.length; j++) {
      assert.equal(probe(collided[j]!), CORE_TYPE_ID_BASE + j, `colliding shape ${j} walks forward and mints the next id`);
    }
    for (let j = 0; j < collided.length; j++) {
      assert.equal(probe(collided[j]!), CORE_TYPE_ID_BASE + j, `colliding shape ${j} re-ask walks to the same entry`);
    }
  });

  it("a type two separately compiled modules describe resolves to one id — even from different local tags", async () => {
    // Library A describes P first (its pool mints 16 for it); library B
    // describes Q first, so ITS P lands at the next tag — the same shape,
    // different module-local ids, which is exactly why the registry keys by
    // the structural content hash and not by a tag or a mangled name.
    const libA = compileOk(
      "pub struct P { x: i32, y: i32 }\npub fn area(p: P) -> i32 { p.x * p.y }",
      { library: true, dynamicCore: true },
    );
    const libB = compileOk(
      "pub struct Q { a: i32 }\npub fn vol(q: Q) -> i32 { q.a }\npub struct P { x: i32, y: i32 }\npub fn area(p: P) -> i32 { p.x + p.y }",
      { library: true, dynamicCore: true },
    );
    const rowsA = readRhoAbi(libA)!.link!.registry;
    const rowsB = readRhoAbi(libB)!.link!.registry;
    const pHash = fnv1a64Hex(structuralSpelling(readRhoAbi(libA)!.exports.find((e) => e.name === "area")!.params[0]!));
    const aRow = rowsA.find((r) => r.hash === pHash)!;
    const bRow = rowsB.find((r) => r.hash === pHash)!;
    assert.ok(aRow && bRow, "both modules carry P's registry row, keyed by the same structural hash");
    assert.notEqual(aRow.tag, bRow.tag, "the two compiles minted P different module-local tags");

    const core = await providerExports();
    const registration = registerLinkTypes(core, [libA, libB]);
    const idA = registration.modules[0]!.rows.find((r) => r.hash === pHash)!.id;
    const idB = registration.modules[1]!.rows.find((r) => r.hash === pHash)!.id;
    assert.equal(idA, idB, "the shared type resolves to ONE canonical id");
    assert.ok(idA >= CORE_TYPE_ID_BASE, "the canonical id sits in the registry's id space");
    // A different shape resolves to a different id: Q's row is not P's.
    const qHash = fnv1a64Hex(structuralSpelling(readRhoAbi(libB)!.exports.find((e) => e.name === "vol")!.params[0]!));
    const idQ = registration.modules[1]!.rows.find((r) => r.hash === qHash)!.id;
    assert.notEqual(idQ, idA, "a different shape mints a different id");
    // The registry's own answer table lists each distinct shape once.
    assert.equal(registration.types.length, new Set(registration.types.map((t) => t.hash)).size, "the registered shapes dedup by hash");
  });

  it("the registration refuses to guess: a core without the intern, a module without the record", async () => {
    // An exports object without the registry export (a stale provider, or
    // any non-core object) refuses naming the export and the rebuild.
    assert.throws(
      () => registerLinkTypes({}, [compileOk(LIB_SOURCE, LIB_BUILD)]),
      new RegExp(CORE_REGISTRY_EXPORT),
    );
    // A linked module whose bytes carry no link record — the manifest does
    // not describe what is on disk — refuses naming the rebuild. A program
    // build never writes the record (its section ends at the optional
    // records), so a program's bytes stand in for the corrupt artifact.
    const core = await providerExports();
    const plain = compileOk("fn main() -> i32 { 0 }");
    const plainAbi = readRhoAbi(plain)!;
    assert.ok(plainAbi.link === undefined, "the program build carries no link record");
    assert.throws(() => registerLinkTypes(core, [plain]), /no readable rho_abi link record/);
  });
});

describe("the instantiation list's laws (E0242, E0243)", () => {
  // The registry rows carry the causes and fixes; these legs hold each
  // [lib.instantiate] refusal arm to the checker beside the census's one
  // repro per code, and pin the list's own cure — a boundary-kind spelled
  // instantiation ships its `$name` door.
  const diagnosticsOf = (
    source: string,
    libInstantiate: string[],
  ): { code: string; message: string }[] =>
    compile(source, { build: { library: true, dynamicCore: true, libInstantiate } }).diagnostics
      .map((d) => ({ code: d.code ?? "", message: d.message }));

  it("a key naming no generic, a wrong arity and an unresolved type argument refuse with E0242", () => {
    const generic = LIB_SOURCE + "\npub fn shoutTwice(s: string) -> string { s }\n";
    const noGeneric = diagnosticsOf(generic, ["shoutTwice[i32]"]);
    assert.ok(
      noGeneric.some((d) => d.code === "E0242" && d.message.includes("names no generic function")),
      JSON.stringify(noGeneric),
    );
    const arity = diagnosticsOf(LIB_SOURCE, ["dup[i32, string]"]);
    assert.ok(
      arity.some((d) => d.code === "E0242" && d.message.includes("2 type argument(s) but 'dup' declares 1")),
      JSON.stringify(arity),
    );
    const unresolved = diagnosticsOf(LIB_SOURCE, ["dup[Bogus]"]);
    assert.ok(
      unresolved.some((d) => d.code === "E0242" && d.message.includes("does not resolve as a rho type")),
      JSON.stringify(unresolved),
    );
  });

  it("a door over a user struct refuses with E0243; the boundary-kind spelling ships the door", () => {
    // The registry repro's arm beside its code: the struct param makes the
    // instantiation's signature a non-door shape, and the refusal names the
    // type and the cure (drop the parameter, spell the value as a boundary
    // kind, or drop the key).
    const structDoor = diagnosticsOf(
      "pub struct S { a: i32 }\nfn make[T](v: T) -> T { v }\nfn main() -> i32 { 0 }\n",
      ["make[S]"],
    );
    assert.ok(
      structDoor.some((d) => d.code === "E0243" && d.message.includes("cannot carry 'S'")),
      JSON.stringify(structDoor),
    );
    // The cure: the same generic seeded with a boundary kind — the door
    // compiles into the module behind its `$make[i32]` name, its row
    // spelling the concrete scalar signature.
    const wasm = compileOk("fn make[T](v: T) -> T { v }\nfn main() -> i32 { 0 }\n", {
      library: true,
      dynamicCore: true,
      libInstantiate: ["make[i32]"],
    });
    const abi = readRhoAbi(wasm)!;
    const door = abi.link?.doors.find((d) => d.name === "$make[i32]");
    assert.ok(door !== undefined, `doors: ${abi.link?.doors.map((d) => d.name).join(", ")}`);
    const row = abi.exports.find((e) => e.name === "$make[i32]");
    assert.ok(row !== undefined && row.kind === "fn", "the instantiation compiles behind its door");
    assert.equal(row.params.length, 1);
    assert.equal(row.params[0]!.kind, "scalar");
  });
});

describe("the link: the unlisted-door call refusal (E0204)", () => {
  it("a generic call whose instantiation the dependency does not ship refuses naming the two fixes", () => {
    // The dependency lists `dup[i32]` under [lib.instantiate], so its
    // section ships exactly that instantiation's door; the surface module
    // answers `dup__i32` and nothing else for the generic. The consumer
    // spells the plain generic call with a string argument — an
    // instantiation the door list does not offer — and the checker must
    // refuse with E0204's own voice (depend on the sources, or ask for
    // the instantiation), never a plain undefined-name error.
    const lib = compileOk(LIB_SOURCE, LIB_BUILD);
    const main = [
      'import "image";',
      "fn main() -> i32 {",
      '  let s = image.dup("x");',
      "  0",
      "}",
    ].join("\n");
    const project = checkProject(main, {
      path: "/p/src/main.rho",
      resolve: () => null,
      linkDeps: [{ name: "image", wasm: lib }],
    });
    assert.equal(project.ok, false, "the unlisted instantiation must refuse");
    const e0204 = project.diagnostics.filter((d) => d.code === "E0204");
    assert.ok(
      e0204.some(
        (d) => d.message.includes("no listed instantiation answers this call") && d.message.includes("[lib.instantiate]"),
      ),
      `the refusal names the unlisted door: ${JSON.stringify(e0204.map((d) => d.message))}`,
    );
  });

  it("the listed instantiation's mangled call answers, so the refusal is about the door list", () => {
    // The twin positive: the same dependency answers the LISTED
    // instantiation through its mangled door — the negative above is
    // about the door list, not the link surface as a whole.
    const lib = compileOk(LIB_SOURCE, LIB_BUILD);
    const main = [
      'import "image";',
      "fn main() -> i32 {",
      "  let n = image.dup__i32(10);",
      "  0",
      "}",
    ].join("\n");
    const project = checkProject(main, {
      path: "/p/src/main.rho",
      resolve: () => null,
      linkDeps: [{ name: "image", wasm: lib }],
    });
    assert.equal(
      project.ok,
      true,
      `the listed door must answer: ${project.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" | ")}`,
    );
  });
});
