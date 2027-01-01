/**
 * The JavaScript side of the export boundary: the panel rows a `rho_abi`
 * section turns into, the argument texts it accepts and refuses, and the
 * calls themselves — real compiled modules, run through the same trap-record
 * machinery the program path uses.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as api from "@play-rho/compiler";
import type { RhoAbiExport } from "@play-rho/compiler";
import { callRhoExport, runProgram } from "../src/core.js";
import {
  exportRows,
  formatSignature,
  isCallableExport,
  parseScalarArgument,
  scalarInputKind,
  type ExportRow,
} from "../src/scalars.js";

/** Compile `source`, failing loudly on anything but clean wasm bytes. */
function compileOk(source: string): Uint8Array {
  const result = api.compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm bytes");
  return result.wasm;
}

/** A program with one export of every boundary scalar, plus main. */
const ALL_SCALARS = [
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
  "pub fn clampByte(b: byte) -> byte {",
  "  b",
  "}",
  "",
  "pub fn toggle(flag: bool) -> bool {",
  "  !flag",
  "}",
  "",
  "pub fn mix(i: i32, l: i64, f: f32, d: f64, b: byte, flag: bool) -> f64 {",
  "  d",
  "}",
  "",
  "pub fn mark() {",
  "}",
  "",
  "fn main() -> i32 {",
  "  0",
  "}",
  "",
].join("\n");

describe("exportRows", () => {
  const rows = exportRows(api.readRhoAbi(compileOk(ALL_SCALARS)));

  it("lists the pub fns in declaration order, without the module's plumbing", () => {
    assert.deepEqual(
      rows.map((row) => row.name),
      ["add", "widen", "halve", "clampByte", "toggle", "mix", "mark"],
    );
    // The fixture's module really carries the trap law's specification
    // export, and the panel filters it with the rest of the plumbing: the
    // mirror of the compiler's INTERNAL_EXPORTS cannot lag the emitter.
    const abiNames = api.readRhoAbi(compileOk(ALL_SCALARS))!.exports.map((exp) => exp.name);
    assert.ok(abiNames.includes("__rho_trap_leaked"), "the module exports the trap law's leak answer");
    assert.ok(!rows.some((row) => row.name === "__rho_trap_leaked"), "the leak answer is not a panel row");
  });

  it("carries the exact signature the abi records, unit results included", () => {
    assert.deepEqual(
      rows.map((row) => row.signature),
      [
        "add(i32, i32) -> i32",
        "widen(i32) -> i64",
        "halve(f64) -> f64",
        "clampByte(byte) -> byte",
        "toggle(bool) -> bool",
        "mix(i32, i64, f32, f64, byte, bool) -> f64",
        "mark()",
      ],
    );
    const mix = rows.find((row) => row.name === "mix") as ExportRow;
    assert.deepEqual(mix.params, ["i32", "i64", "f32", "f64", "byte", "bool"]);
    assert.equal(mix.result, "f64");
    const mark = rows.find((row) => row.name === "mark") as ExportRow;
    assert.deepEqual(mark.params, []);
    assert.equal(mark.result, undefined);
  });

  it("answers an absent section and a main-only module with empty rows", () => {
    assert.deepEqual(exportRows(undefined), []);
    assert.deepEqual(exportRows(api.readRhoAbi(compileOk("fn main() -> i32 {\n  0\n}\n"))), []);
  });

  it("renders the rich boundary kinds with their rho spellings", () => {
    // The v2 section records string/Bytes/Array[byte] as kind bytes with no
    // prim name; the rows show the type's rho spelling, and the panel's
    // scalar inputs classify them as unsupported (the glue is the caller
    // that handles them).
    const rows = exportRows(
      api.readRhoAbi(
        compileOk(`pub fn echo(s: string) -> string {
  s
}
pub fn sizes(b: Bytes) -> i32 {
  b.len() as i32
}
pub fn flip(xs: Array[byte]) -> Array[byte] {
  xs
}
fn main() -> i32 {
  0
}
`),
      ),
    );
    assert.deepEqual(
      rows.map((row) => row.signature),
      ["echo(string) -> string", "sizes(Bytes) -> i32", "flip(Array[byte]) -> Array[byte]"],
    );
    assert.deepEqual(rows[2]!.params, ["Array[byte]"]);
    assert.equal(rows[2]!.result, "Array[byte]");
    for (const row of rows) {
      for (const param of row.params) {
        assert.equal(scalarInputKind(param), "unsupported", `${row.name}(${param})`);
      }
    }
  });

  it("formats a signature without and with a result", () => {
    assert.equal(formatSignature("mark", []), "mark()");
    assert.equal(formatSignature("add", ["i32", "i32"], "i32"), "add(i32, i32) -> i32");
  });
});

describe("scalarInputKind", () => {
  it("classifies every boundary scalar and nothing else", () => {
    assert.equal(scalarInputKind("i32"), "integer");
    assert.equal(scalarInputKind("i64"), "integer");
    assert.equal(scalarInputKind("f32"), "float");
    assert.equal(scalarInputKind("f64"), "float");
    assert.equal(scalarInputKind("byte"), "byte");
    assert.equal(scalarInputKind("char"), "char");
    assert.equal(scalarInputKind("bool"), "boolean");
    assert.equal(scalarInputKind("string"), "unsupported");
  });
});

describe("char arguments", () => {
  it("reads code points inside the Unicode scalar range, astral included", () => {
    assert.deepEqual(parseScalarArgument("char", "65"), { ok: true, value: 65 });
    assert.deepEqual(parseScalarArgument("char", "128512"), { ok: true, value: 128512 });
    assert.deepEqual(parseScalarArgument("char", "1114111"), { ok: true, value: 1114111 });
  });

  it("rejects surrogates and out-of-range values with the scalar law", () => {
    for (const text of ["-1", "1114112", "55296", "57343", "1.5", "x"]) {
      const parsed = parseScalarArgument("char", text);
      assert.equal(parsed.ok, false, `'${text}' must not parse as a char`);
      if (!parsed.ok) assert.match(parsed.message, /out of char range|not an integer/);
    }
  });
});

describe("parseScalarArgument", () => {
  it("reads signed integers within each type's range", () => {
    assert.deepEqual(parseScalarArgument("i32", " -42 "), { ok: true, value: -42 });
    assert.deepEqual(parseScalarArgument("i32", "+7"), { ok: true, value: 7 });
    assert.deepEqual(parseScalarArgument("i32", "-2147483648"), { ok: true, value: -2147483648 });
    assert.deepEqual(parseScalarArgument("i32", "2147483647"), { ok: true, value: 2147483647 });
    const i64 = parseScalarArgument("i64", "9007199254740993");
    assert.deepEqual(i64, { ok: true, value: 9007199254740993n });
    assert.equal(typeof (i64.ok ? i64.value : 0), "bigint");
    assert.deepEqual(parseScalarArgument("i64", "-9223372036854775808"), {
      ok: true,
      value: -9223372036854775808n,
    });
    assert.deepEqual(parseScalarArgument("byte", "0"), { ok: true, value: 0 });
    assert.deepEqual(parseScalarArgument("byte", "255"), { ok: true, value: 255 });
  });

  it("rejects bad integers with a clear message", () => {
    for (const text of ["", "  ", "12abc", "1.5", "0x10", "1_000", "five"]) {
      const parsed = parseScalarArgument("i32", text);
      assert.equal(parsed.ok, false, `'${text}' must not parse as an integer`);
      if (!parsed.ok) assert.match(parsed.message, /not an integer/);
    }
  });

  it("rejects out-of-range integers with the range named", () => {
    const i32 = parseScalarArgument("i32", "2147483648");
    assert.equal(i32.ok, false);
    if (!i32.ok) assert.match(i32.message, /out of i32 range/);
    const i64 = parseScalarArgument("i64", "9223372036854775808");
    assert.equal(i64.ok, false);
    if (!i64.ok) assert.match(i64.message, /out of i64 range/);
    const byte = parseScalarArgument("byte", "256");
    assert.equal(byte.ok, false);
    if (!byte.ok) assert.match(byte.message, /out of byte range/);
    const negative = parseScalarArgument("byte", "-1");
    assert.equal(negative.ok, false);
  });

  it("reads floats, NaN and the infinity spellings", () => {
    assert.deepEqual(parseScalarArgument("f64", "1.5"), { ok: true, value: 1.5 });
    assert.deepEqual(parseScalarArgument("f64", "-2e3"), { ok: true, value: -2000 });
    assert.deepEqual(parseScalarArgument("f64", ".5"), { ok: true, value: 0.5 });
    assert.deepEqual(parseScalarArgument("f64", "1."), { ok: true, value: 1 });
    assert.deepEqual(parseScalarArgument("f32", "NaN"), { ok: true, value: Number.NaN });
    assert.deepEqual(parseScalarArgument("f64", "inf"), { ok: true, value: Number.POSITIVE_INFINITY });
    assert.deepEqual(parseScalarArgument("f64", "-inf"), { ok: true, value: Number.NEGATIVE_INFINITY });
    assert.deepEqual(parseScalarArgument("f64", "+Infinity"), {
      ok: true,
      value: Number.POSITIVE_INFINITY,
    });
  });

  it("rejects bad floats with a clear message", () => {
    for (const text of ["", "1,5", "nan2", "infinity plus", "1e", ".", "--3"]) {
      const parsed = parseScalarArgument("f64", text);
      assert.equal(parsed.ok, false, `'${text}' must not parse as a float`);
      if (!parsed.ok) assert.match(parsed.message, /not a number/);
    }
  });

  it("reads booleans and refuses everything else", () => {
    assert.deepEqual(parseScalarArgument("bool", "true"), { ok: true, value: true });
    assert.deepEqual(parseScalarArgument("bool", "FALSE"), { ok: true, value: false });
    const bad = parseScalarArgument("bool", "yes");
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.message, /not true or false/);
  });

  it("refuses a type outside the boundary set", () => {
    const parsed = parseScalarArgument("string", "hello");
    assert.equal(parsed.ok, false);
    if (!parsed.ok) assert.match(parsed.message, /cannot cross the JavaScript boundary/);
  });
});

describe("callRhoExport", () => {
  const wasm = compileOk(ALL_SCALARS);

  it("calls an export and reports the value in JavaScript terms", async () => {
    const result = await callRhoExport(wasm, { name: "add", params: ["i32", "i32"], result: "i32" }, [6, 7]);
    assert.equal(result.ok, true);
    assert.equal(result.value, "13");
    assert.equal(result.liveObjects, 0);
    assert.ok((result.runMs ?? Number.NaN) >= 0);
  });

  it("returns i64 exactly, bools as booleans and unit as ()", async () => {
    const wide = await callRhoExport(wasm, { name: "widen", params: ["i32"], result: "i64" }, [2147483647]);
    assert.equal(wide.value, "2147483647");
    const flag = await callRhoExport(wasm, { name: "toggle", params: ["bool"], result: "bool" }, [true]);
    assert.equal(flag.value, "false");
    const unit = await callRhoExport(wasm, { name: "mark", params: [] }, []);
    assert.equal(unit.value, "()");
    const mixed = await callRhoExport(
      wasm,
      { name: "mix", params: ["i32", "i64", "f32", "f64", "byte", "bool"], result: "f64" },
      [1, 2n, 0.5, 0.25, 8, true],
    );
    assert.equal(mixed.value, "0.25");
  });

  it("byte arithmetic wraps to the low 8 bits, the way rho's byte law says", async () => {
    const byteWasm = compileOk([
      "pub fn wrapUp(b: byte) -> byte {",
      "  b + 1",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
      "",
    ].join("\n"));
    const result = await callRhoExport(byteWasm, { name: "wrapUp", params: ["byte"], result: "byte" }, [255]);
    assert.equal(result.value, "0");
  });

  it("collects what the export prints", async () => {
    const wasm2 = compileOk([
      "pub fn greet(n: i32) -> i32 {",
      '  println("hello times ${n}");',
      "  n",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
      "",
    ].join("\n"));
    const result = await callRhoExport(wasm2, { name: "greet", params: ["i32"], result: "i32" }, [3]);
    assert.equal(result.ok, true);
    assert.equal(result.printed, "hello times 3\n");
    assert.equal(result.value, "3");
  });

  it("reports a trap with the program path's located message", async () => {
    const trapWasm = compileOk([
      "pub fn divide(a: i32, b: i32) -> i32 {",
      "  a / b",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
      "",
    ].join("\n"));
    const result = await callRhoExport(
      trapWasm,
      { name: "divide", params: ["i32", "i32"], result: "i32" },
      [7, 0],
      "pub fn divide(a: i32, b: i32) -> i32 {\n  a / b\n}\n",
    );
    assert.equal(result.ok, false);
    assert.match(result.runtimeError ?? "", /integer division fault \(divisor 0\) at 2:3/);
  });

  it("runs on a fresh instance each time, so calls are repeatable", async () => {
    const signature = { name: "add", params: ["i32", "i32"], result: "i32" };
    const first = await callRhoExport(wasm, signature, [1, 2]);
    const second = await callRhoExport(wasm, signature, [1, 2]);
    assert.equal(first.value, "3");
    assert.equal(second.value, "3");
    // And the program path still runs after export calls touched nothing of its own.
    const program = await runProgram(api, "fn main() -> i32 {\n  6 * 7\n}\n");
    assert.equal(program.value, "42");
  });

  it("answers a call to a name the module does not export", async () => {
    const result = await callRhoExport(wasm, { name: "missing", params: [] }, []);
    assert.equal(result.ok, false);
    assert.match(result.runtimeError ?? "", /no function named 'missing'/);
  });
});

describe("isCallableExport", () => {
  /** An ABI entry of the given name and kind (the fields the filter reads). */
  const entry = (name: string, kind: "fn" | "memory" | "global" | "table" = "fn"): RhoAbiExport =>
    ({ name, kind, params: [], paramNames: [] }) as RhoAbiExport;

  it("accepts a pub fn whose name is none of the plumbing exports", () => {
    assert.equal(isCallableExport(entry("add")), true);
    assert.equal(isCallableExport(entry("widen")), true);
    assert.equal(isCallableExport(entry("main2")), true, "only the exact 'main' is plumbing");
  });

  it("refuses every plumbing name the module itself carries, spelled exactly", () => {
    const plumbing = [
      "main",
      "_start",
      "memory",
      "__rho_live_objects",
      "__rho_trap_leaked",
      "rho_trap",
      "rho_abi_alloc",
      "rho_abi_free",
      "rho_abi_alloc_obj",
      "__rho_stats_allocs",
      "__rho_stats_frees",
      "__rho_stats_live_bytes",
      "__rho_stats_high_water",
      "__rho_stats_pages",
      "__rho_stats_hist",
    ];
    for (const name of plumbing) {
      assert.equal(isCallableExport(entry(name)), false, name);
    }
  });

  it("refuses a non-fn kind whatever its name — a table is not a row", () => {
    assert.equal(isCallableExport(entry("add", "memory")), false);
    assert.equal(isCallableExport(entry("rho_optional", "table")), false);
    assert.equal(isCallableExport(entry("g_heap_ptr", "global")), false);
  });
});
