/**
 * The `<name>.abi.json` generator (abijson.ts): the JSON document a host
 * reads instead of the wasm — chapter 1's identity block, chapter 3's memory
 * law for a dynamic artifact, chapter 5's boundary, and the import walk's
 * three-way split (the declared externs, the WASI plumbing, the rho.core
 * group). Every pin below reads a real compiled module through the
 * generator; the static/dynamic split, the field omission laws and the
 * no-section refusal are each pinned against their own build.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  generateAbiJson,
  readRhoAbi,
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
  RHO_CORE_MAJOR,
  RHO_CORE_MINOR,
} from "../src/index.js";

/** Compile `source`, failing loudly on anything but clean wasm bytes. */
function compileOk(
  source: string,
  build?: {
    library?: boolean;
    dynamicCore?: boolean;
    compilerVersion?: string;
    buildId?: string;
  },
): Uint8Array {
  const result = compile(source, build !== undefined ? { build } : {});
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm bytes");
  return result.wasm;
}

/** The header-only module: no custom sections at all. */
const EMPTY_MODULE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
]);

describe("abijson: the generator's refusals", () => {
  it("answers undefined for a module whose bytes carry no rho_abi section", () => {
    assert.equal(generateAbiJson(EMPTY_MODULE), undefined);
    assert.equal(generateAbiJson(new Uint8Array(0)), undefined);
  });
});

describe("abijson: the identity block (chapter 1)", () => {
  it("spells the section's version pair, the build id and the compiler version", () => {
    const wasm = compileOk("pub fn ping(v: i64) -> i64 { v }", {
      buildId: "abi-json-fixture",
      compilerVersion: "9.9.9-test",
    });
    const json = JSON.parse(generateAbiJson(wasm)!);
    assert.deepEqual(json.abi, {
      name: "rho-abi-1",
      formatVersion: `${RHO_ABI_MAJOR}.${RHO_ABI_MINOR}`,
      buildId: "abi-json-fixture",
      compilerVersion: "9.9.9-test",
    });
    assert.deepEqual(json.core, {
      major: RHO_CORE_MAJOR,
      minor: RHO_CORE_MINOR,
    });
    assert.equal(json.link, "static");
  });

  it("the module name rides the options: present when named, absent otherwise", () => {
    const wasm = compileOk("pub fn ping(v: i64) -> i64 { v }");
    const named = JSON.parse(generateAbiJson(wasm, { moduleName: "mylib" })!);
    assert.equal(named.module, "mylib");
    const unnamed = JSON.parse(generateAbiJson(wasm)!);
    assert.equal(unnamed.module, undefined);
  });
});

describe("abijson: the link shapes", () => {
  it("a static artifact names no import key and carries neither the memory law nor the core wiring", () => {
    const wasm = compileOk("pub fn ping(v: i64) -> i64 { v }");
    const json = JSON.parse(generateAbiJson(wasm)!);
    assert.equal(json.link, "static");
    assert.equal(json.core.importKey, undefined);
    assert.equal(json.coreImports, undefined);
    assert.equal(json.memory, undefined);
  });

  it("a dynamic artifact spells the relocation facts and the exact rho.core wiring", () => {
    const wasm = compileOk("pub fn twice(x: i32) -> i32 { x * 2 }", {
      library: true,
      dynamicCore: true,
    });
    const dynamic = { staticDataBase: 1048576, heapStart: 2097152 };
    const json = JSON.parse(generateAbiJson(wasm, { dynamic })!);
    assert.equal(json.link, "dynamic");
    assert.equal(json.core.importKey, "rho.core");
    assert.deepEqual(json.memory, {
      staticDataBase: 1048576,
      heapStart: 2097152,
    });
    // The core wiring is the module's own rho.core import table, split by
    // the field's shape: the runtime helpers, the `g_` globals, and the
    // shared memory import. The three together are the exact field set the
    // loader wires — nothing more, nothing less.
    const coreImports = WebAssembly.Module.imports(
      new WebAssembly.Module(wasm.slice()),
    )
      .filter((imp) => imp.module === "rho.core")
      .map((imp) => imp.name);
    assert.ok(
      coreImports.length > 0,
      "the dynamic module imports rho.core helpers",
    );
    const spelled = [
      ...json.coreImports.functions,
      ...json.coreImports.globals,
      ...(json.coreImports.memory ? ["memory"] : []),
    ];
    assert.deepEqual(
      spelled.sort(),
      [...coreImports].sort(),
      "the wiring mirrors the import section exactly",
    );
    assert.ok(
      json.coreImports.functions.length > 0,
      "the runtime helpers are listed as functions",
    );
    for (const name of json.coreImports.functions) {
      assert.ok(
        !name.startsWith("g_") && name !== "memory",
        `${name} is a function import`,
      );
    }
    assert.ok(
      json.coreImports.globals.length > 0,
      "the runtime globals are listed",
    );
    for (const name of json.coreImports.globals) {
      assert.ok(name.startsWith("g_"), `${name} is a global import`);
    }
    assert.equal(
      json.coreImports.memory,
      true,
      "the shared linear memory rides the rho.core key",
    );
  });
});

describe("abijson: the import walk's three-way split", () => {
  it("the externs carry the declared hosts; the wasi list carries the module's own preview1 plumbing", () => {
    const wasm = compileOk(
      [
        'extern "env" fn host_log(s: string) -> i32;',
        "fn main() -> i32 {",
        '  println("hi");',
        '  host_log("x");',
        "  0",
        "}",
      ].join("\n"),
    );
    const json = JSON.parse(generateAbiJson(wasm)!);
    // The declared extern rides the section's import table; the status
    // main's proc_exit and the printer's fd_write are the runtime's own
    // plumbing — wasi fields, never externs.
    assert.deepEqual(json.externs, [{ module: "env", field: "host_log" }]);
    assert.deepEqual(json.wasi, ["fd_write", "proc_exit"]);
    // The split follows the module's bytes: the declared extern is not a
    // wasi field and the plumbing is not an extern.
    assert.ok(!json.wasi.includes("host_log"));
  });

  it("a module with no imports spells empty lists", () => {
    const wasm = compileOk("pub fn ping(v: i64) -> i64 { v }");
    const json = JSON.parse(generateAbiJson(wasm)!);
    assert.deepEqual(json.externs, []);
    assert.deepEqual(json.wasi, []);
  });
});

describe("abijson: the boundary (chapter 5)", () => {
  it("the export rows are the section's table verbatim, with the omission laws", () => {
    const wasm = compileOk(
      [
        'pub fn greet(name: string = "world") -> string { name }',
        "pub fn add(a: i32, b: i32) -> i32 { a + b }",
      ].join("\n"),
    );
    const abi = readRhoAbi(wasm)!;
    const json = JSON.parse(generateAbiJson(wasm)!);
    // Every section row answers through the JSON with the same shape law:
    // the unit result is absent rather than spelled, and the defaults ride
    // only where the section carries them.
    assert.deepEqual(
      json.exports,
      abi.exports.map((exp) => ({
        name: exp.name,
        kind: exp.kind,
        params: exp.params,
        paramNames: exp.paramNames,
        ...(exp.paramDefaults !== undefined
          ? { paramDefaults: exp.paramDefaults }
          : {}),
        ...(exp.result !== undefined ? { result: exp.result } : {}),
      })),
    );
    const greet = json.exports.find(
      (e: { name: string }) => e.name === "greet",
    );
    assert.ok(greet, "the module's own export is in the boundary");
    assert.deepEqual(
      greet.paramDefaults,
      [{ kind: "string", value: "world" }],
      "the default rides the row",
    );
    // A unit result is absent rather than spelled: the plumbing's free door
    // takes one pointer and answers nothing.
    const free = json.exports.find(
      (e: { name: string }) => e.name === "rho_abi_free",
    );
    assert.ok(free, "the plumbing row is in the boundary");
    assert.equal(
      free.result,
      undefined,
      "a unit result is absent, not spelled",
    );
    assert.equal(
      json.exports.find((e: { name: string }) => e.name === "add")
        .paramDefaults,
      undefined,
    );
  });

  it("the exported types ride the section's shape records", () => {
    const wasm = compileOk(
      "#[export]\npub struct P { x: i32, y: i32 }\npub fn area(p: P) -> i32 { p.x * p.y }",
    );
    const abi = readRhoAbi(wasm)!;
    const json = JSON.parse(generateAbiJson(wasm)!);
    assert.deepEqual(json.types, abi.types);
    assert.ok(json.types.length > 0, "the exported struct's record rides");
  });

  it("the handle face rides one row per handle-exported struct with its method table; a plain module spells none", () => {
    const plain = JSON.parse(
      generateAbiJson(compileOk("pub fn ping(v: i64) -> i64 { v }"))!,
    );
    assert.equal(plain.handles, undefined, "no handle face, no handles block");
    const handleWasm = compileOk(
      [
        "#[export(handle)]",
        "pub struct Counter { value: i32 }",
        "impl Counter { pub fn read(self) -> i32 { self.value } }",
        "#[export] pub fn make() -> Counter { Counter { value: 3 } }",
      ].join("\n"),
    );
    const abi = readRhoAbi(handleWasm)!;
    const json = JSON.parse(generateAbiJson(handleWasm)!);
    assert.ok(abi.handles.length > 0, "the section carries the handle row");
    // One row per handle-exported struct: the type name and the method
    // table's signature rows (the section row's kind byte is not part of
    // the JSON's method shape).
    assert.deepEqual(
      json.handles,
      abi.handles.map(
        ({
          typeName,
          methods,
        }: {
          typeName: string;
          methods: {
            name: string;
            params: unknown;
            paramNames: unknown;
            result?: unknown;
          }[];
        }) => ({
          typeName,
          methods: methods.map((m) => ({
            name: m.name,
            params: m.params,
            paramNames: m.paramNames,
            ...(m.result !== undefined ? { result: m.result } : {}),
          })),
        }),
      ),
    );
    assert.equal(json.handles[0].typeName, "Counter");
    assert.deepEqual(
      json.handles[0].methods.map((m: { name: string }) => m.name),
      ["Counter.read"],
    );
    assert.ok(
      json.handles[0].methods[0].params[0].kind === "handle",
      "the receiver's row spells the handle kind",
    );
  });
});

describe("abijson: the document's own law", () => {
  it("the text is canonical two-space JSON with a trailing newline, stable across reads", () => {
    const wasm = compileOk("pub fn ping(v: i64) -> i64 { v }");
    const first = generateAbiJson(wasm)!;
    const second = generateAbiJson(wasm)!;
    assert.equal(first, second, "the same module answers the same bytes");
    assert.ok(first.endsWith("\n"), "the document ends with a newline");
    assert.equal(
      first,
      JSON.stringify(JSON.parse(first), null, 2) + "\n",
      "the spelling is canonical JSON",
    );
  });
});
