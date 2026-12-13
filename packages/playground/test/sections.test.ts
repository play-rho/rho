/**
 * The wasm section reader: what a real compiled module's table says (every
 * section a rho build emits, named and sized), the summary the size readout
 * groups it into, and the malformed fixtures the reader refuses quietly.
 * Plus the download blob the module button hands to the browser.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "@play-rho/compiler";
import { readWasmSections, summarizeWasmSections } from "../src/sections.js";
import { wasmBlob } from "../src/download.js";

/** Compile `source`, failing loudly on anything but clean wasm bytes. */
function compileOk(source: string): Uint8Array {
  const result = compile(source);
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

/**
 * One section: the id byte, the u32 LEB size of the body, then the body.
 * Sections only — `module(...)` wraps them with the header.
 */
function section(id: number, body: number[]): number[] {
  const sizeBytes: number[] = [];
  let size = body.length;
  for (;;) {
    const byte = size & 0x7f;
    size >>>= 7;
    sizeBytes.push(size === 0 ? byte : byte | 0x80);
    if (size === 0) break;
  }
  return [id, ...sizeBytes, ...body];
}

/** A custom section with a length-prefixed name and a payload. */
function customSection(name: string, payload: number[]): number[] {
  const body: number[] = [name.length];
  for (let i = 0; i < name.length; i++) body.push(name.charCodeAt(i));
  body.push(...payload);
  return section(0, body);
}

/** A whole module: the header followed by already-encoded sections. */
function module(...sections: number[][]): Uint8Array {
  return new Uint8Array([...HEADER, ...sections.flat()]);
}

describe("readWasmSections over a real module", () => {
  // A program with data (a printed string) and an export, so every section a
  // rho build can emit is present.
  const source = [
    "pub fn twice(v: i32) -> i32 {",
    "  v * 2",
    "}",
    "",
    "fn main() -> i32 {",
    '  println("sections");',
    "  0",
    "}",
    "",
  ].join("\n");
  const wasm = compileOk(source);
  const read = readWasmSections(wasm)!;

  it("accepts the module and reports its exact size", () => {
    assert.ok(read, "a compiled module must read");
    assert.equal(read.byteLength, wasm.length);
  });

  it("finds the sections a rho build emits", () => {
    const ids = read.sections.map((s) => s.id);
    // type, func, memory, export, code, data, plus the custom sections.
    for (const id of [1, 3, 5, 7, 10, 11]) {
      assert.ok(ids.includes(id), `the module must carry a section of id ${id}`);
    }
    // rho names the exports (`name`) and then describes the ABI, both near
    // the end; the code section starts the file proper.
    assert.equal(read.sections[0]!.id, 1);
    const names = read.sections.filter((s) => s.id === 0).map((s) => s.name);
    assert.deepEqual(names, ["name", "rho_abi"]);
  });

  it("sizes every section to fit the module, headers included", () => {
    let withHeaders = 8; // the binary header
    for (const s of read.sections) {
      assert.ok(s.offset >= 8 && s.offset + s.size <= wasm.length, `section ${s.id} must fit`);
      withHeaders += s.offset + s.size - s.headerOffset;
    }
    assert.equal(withHeaders, wasm.length);
  });

  it("summarizes into rows that add up to the module's size", () => {
    const rows = summarizeWasmSections(read);
    const labels = rows.map((row) => row.label);
    assert.equal(labels[0], "header");
    assert.ok(labels.includes("code"), "code must be its own row");
    assert.ok(labels.includes('custom "rho_abi"'), "rho_abi must be its own row");
    assert.ok(labels.indexOf("code") < labels.indexOf('custom "name"'), "known ids sort before customs");
    const total = rows.reduce((sum, row) => sum + row.bytes, 0);
    assert.equal(total, wasm.length);
    for (const row of rows) {
      assert.equal(row.count, 1, "each group of a clean build stands for one section");
    }
  });
});

describe("readWasmSections over synthetic fixtures", () => {
  it("reads past a multi-byte LEB size", () => {
    // A body of 200 bytes needs two LEB bytes for its size.
    const body = new Array<number>(200).fill(0);
    const read = readWasmSections(module(section(1, body)))!;
    assert.equal(read.sections.length, 1);
    assert.equal(read.sections[0]!.size, 200);
    assert.equal(read.byteLength, 8 + 1 + 2 + 200);
  });

  it("decodes custom section names", () => {
    const read = readWasmSections(
      module(customSection("rho_abi", [1]), customSection("future_thing", [9])),
    )!;
    assert.deepEqual(
      read.sections.map((s) => s.name),
      ["rho_abi", "future_thing"],
    );
    assert.deepEqual(
      summarizeWasmSections(read).map((row) => row.label),
      ["header", 'custom "rho_abi"', 'custom "future_thing"'],
    );
  });

  it("groups repeated known sections into one summed row", () => {
    const read = readWasmSections(module(section(1, [0]), section(1, [0])))!;
    const rows = summarizeWasmSections(read);
    assert.deepEqual(rows.map((row) => row.label), ["header", "type"]);
    assert.equal(rows[1]!.count, 2);
  });

  it("reads a zero-length custom name", () => {
    const read = readWasmSections(module(customSection("", [1])))!;
    assert.equal(read.sections[0]!.name, "");
    assert.equal(summarizeWasmSections(read)[1]!.label, "custom");
  });

  it("refuses non-modules and malformed tables as undefined", () => {
    assert.equal(readWasmSections(new Uint8Array(0)), undefined);
    assert.equal(readWasmSections(new Uint8Array([0x00, 0x61, 0x73, 0x6d])), undefined);
    assert.equal(readWasmSections(new Uint8Array([0x00, 0x62, 0x73, 0x6d, 1, 0, 0, 0])), undefined);
    // A section whose body overruns the module, and a truncated size LEB.
    assert.equal(readWasmSections(module(section(1, [0, 0]), [0x01, 0x7f])), undefined);
    // A custom section whose name overruns its own body.
    assert.equal(readWasmSections(module([0x00, 0x02, 0x05, 0x61, 0x62])), undefined);
  });
});

describe("wasmBlob", () => {
  it("carries the module's exact bytes as a wasm-typed blob", async () => {
    const wasm = compileOk("fn main() -> i32 {\n  6 * 7\n}\n");
    const blob = wasmBlob(wasm);
    assert.equal(blob.size, wasm.length);
    assert.equal(blob.type, "application/wasm");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    assert.deepEqual([...bytes], [...wasm]);
  });
});
