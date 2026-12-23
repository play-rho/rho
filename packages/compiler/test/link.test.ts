/**
 * The link (item 125's slice 3): the `$name` doors a library build records,
 * the signature content hashes that key them, the `[lib.instantiate]`
 * instantiation doors, the consumer's link-time pruning over the record's
 * per-function callee and segment lists, and the link-time door
 * verification. The section is the truth — every pin here reads a real
 * compiled module through the one reader, never a hand-built one.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  readRhoAbi,
  pruneLinkedModule,
  verifyLinkDoors,
  signatureContentHash,
  structuralSpelling,
  fnv1a64Hex,
} from "../src/index.js";
import type { RhoAbiExport } from "../src/index.js";

/** The wasm bytes as a module (the compile result's buffer view is generic). */
function toModule(wasm: Uint8Array): WebAssembly.Module {
  return new WebAssembly.Module(wasm.slice().buffer as ArrayBuffer);
}

/** Compile `source` with `build` gates, failing loudly on anything but clean wasm bytes. */
function compileOk(source: string, build?: { library?: boolean; libInstantiate?: string[] }): Uint8Array {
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
    // law refuses it, naming the [lib.instantiate] fix (the E0201 row's
    // second voice) — no list, no door, no module.
    const refused = compile(LIB_SOURCE, { build: { library: true, dynamicCore: true } });
    assert.equal(refused.ok, false, "the unlisted generic export refuses");
    assert.ok(
      refused.diagnostics.some(
        (d) => d.code === "E0201" && d.message.includes("[lib.instantiate]"),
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
});
