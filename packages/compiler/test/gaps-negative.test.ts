import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/index.js";
import { checkModule } from "../src/checker.js";
import { parse } from "../src/parser.js";
import type { Diagnostic } from "../src/span.js";

/**
 * Negative-path gaps (the suite never checked the refusal): checker and
 * parser diagnostics that no other file fires, each pinned to its exact
 * message, code and span — a diagnostic whose refusal shape is unpinned is
 * one refactor away from silently changing what it tells the programmer.
 */

interface Expected {
  message: string;
  code: string;
  severity?: "error" | "warning";
  start?: number;
  end?: number;
}

/** The shared pin: find `expected.message` in a report and hold it to its exact shape. */
function expectDiagInResult(diagnostics: readonly Diagnostic[], expected: Expected): void {
  const hit = diagnostics.find((d) => d.message === expected.message);
  assert.ok(
    hit !== undefined,
    `expected diagnostic '${expected.message}' in: ${JSON.stringify(
      diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
  assert.equal(hit.code, expected.code, `wrong code for '${expected.message}'`);
  if (expected.severity !== undefined) {
    assert.equal(hit.severity, expected.severity, `wrong severity for '${expected.message}'`);
  }
  if (expected.start !== undefined) {
    assert.equal(hit.start, expected.start, `wrong span start for '${expected.message}'`);
  }
  if (expected.end !== undefined) {
    assert.equal(hit.end, expected.end, `wrong span end for '${expected.message}'`);
  }
}

/** The std-rooted compile the primitive-contract pins run through. */
function expectDiagInStd(source: string, expected: Expected): Diagnostic[] {
  const result = check(source, {
    path: "/toolchain/std/unit.rho",
    scopes: [
      {
        dir: "/toolchain",
        dependencies: [{ name: "std", root: "/toolchain/std" }],
      },
    ],
  });
  expectDiagInResult(result.diagnostics, expected);
  return result.diagnostics;
}

function expectDiag(source: string, expected: Expected): Diagnostic[] {
  const result = check(source);
  expectDiagInResult(result.diagnostics, expected);
  return result.diagnostics;
}

/**
 * The intrinsic-module compile: the same checkModule the project driver
 * runs, with the `rawRanges` table the driver builds for the files the
 * loader loaded with the intrinsic mark. A source checked through it plays
 * the reserved module's own body — the only place the bare snake_case
 * primitive vocabulary resolves (RAW_PRIMITIVES).
 */
function checkIntrinsic(source: string) {
  const parsed = parse(source);
  return checkModule(parsed.module, parsed.diagnostics, {
    rawRanges: [{ start: 0, end: source.length }],
  });
}

describe("never-fired refusal diagnostics", () => {
  it("rejects an enum whose variant name is declared twice", () => {
    expectDiag("enum E { A, A }\nfn main() -> i32 { 0 }", {
      message: "duplicate variant 'A' in enum 'E'",
      code: "E0207",
      start: 12,
      end: 13,
    });
  });

  it("rejects a function with a duplicated parameter name", () => {
    const diags = expectDiag("fn f(a: i32, a: i32) -> i32 { return a; }\nfn main() -> i32 { f(1, 2) }", {
      message: "duplicate parameter name 'a'",
      code: "E0207",
      start: 13,
      end: 14,
    });
    // The duplicate also reshapes the signature: the call site refuses too.
    assert.ok(
      diags.some((d) => d.message === "function 'f' expects 1 argument(s), found 2"),
      "the call site sees the collapsed signature",
    );
  });

  it("rejects a match pattern literal past i32's range (edge: i32 boundary)", () => {
    expectDiag("fn main() -> i32 { let x = 1; match x { 4294967296 => 1, _ => 0 } }", {
      message: "integer literal 4294967296 is out of range for i32 (-2147483648..2147483647)",
      code: "E0215",
      start: 40,
      end: 50,
    });
  });

  it("rejects a match pattern literal past byte's range (edge: byte boundary)", () => {
    expectDiag("fn main() -> i32 { let b: byte = 1; match b { 256 => 1, _ => 0 } }", {
      message: "integer literal 256 is out of range for byte (0..255)",
      code: "E0215",
    });
  });

  it("array_pop refuses a non-array argument", () => {
    // The gated vocabulary's free-call law: the bare primitive refuses with
    // the twin named (the surface's voice for a wrong receiver is the
    // no-method error, pinned in the surface tests).
    expectDiag("fn main() -> i32 { array_pop(1) }", {
      message: "unknown function 'array_pop' — the runtime primitives resolve only through the compiler's 'core/raw' intrinsic module; write 'a.pop()'",
      code: "E0224",
      start: 19,
      end: 28,
    });
  });

  it("bytes_set refuses the wrong argument count under the std route too", () => {
    // The route grants nothing: the refusal is the same at a std-routed
    // path (the surface voice for `b.set(0)` is the plain no-method error).
    expectDiagInStd("fn main() -> i32 { let b: Bytes = Bytes.new(); bytes_set(b, 0); return 0; }", {
      message: "unknown function 'bytes_set' — the runtime primitives resolve only through the compiler's 'core/raw' intrinsic module; write 'b.set(i, v)'",
      code: "E0224",
    });
  });

  it("a splat of the wrong lane family names the called method's own family", () => {
    expectDiag("fn main() -> i32 { let x: f32 = 1.0; let v = x.i32x4Splat(); return 0; }", {
      message: "SIMD method 'i32x4Splat' is not defined on 'f32'; the i32x4 splat takes an i32 receiver",
      code: "E0230",
    });
  });

  it("a splat refuses arguments", () => {
    expectDiag("fn main() -> i32 { let x: f32 = 1.0; let v = x.f32x4Splat(2.0); return 0; }", {
      message: "SIMD method 'f32x4Splat' expects 0 argument(s), found 1",
      code: "E0230",
    });
  });

  it("a lane-combining SIMD method refuses the wrong arity", () => {
    expectDiag(
      "fn main() -> i32 { let x: f32 = 1.0; let v = x.f32x4Splat(); let w = v.f32x4Add(v, v); return 0; }",
      { message: "SIMD method 'f32x4Add' expects 1 argument(s), found 2", code: "E0230" },
    );
  });

  it("a window load refuses an array of the wrong element type", () => {
    expectDiag(
      "fn main() -> i32 { let a: Array[i32] = Array.new(); let v = a.loadF32x4(0); return 0; }",
      {
        message: "SIMD method 'loadF32x4' is only defined on Array[f32], found 'Array[i32]'",
        code: "E0230",
      },
    );
  });

  it("a dyn method call refuses a name outside the trait", () => {
    expectDiag(
      [
        "trait Show { fn show(self) -> string; }",
        "struct Box { }",
        "impl Show for Box { fn show(self) -> string { return \"b\"; } }",
        "fn main() -> i32 { let d: dyn Show = Box { }; let s = d.ghost(); return 0; }",
      ].join("\n"),
      { message: "trait 'Show' has no method 'ghost'", code: "E0230" },
    );
  });

  it("a dyn method call refuses the wrong argument count", () => {
    expectDiag(
      [
        "trait Show { fn show(self) -> string; }",
        "struct Box { }",
        "impl Show for Box { fn show(self) -> string { return \"b\"; } }",
        "fn main() -> i32 { let d: dyn Show = Box { }; let s = d.show(1); return 0; }",
      ].join("\n"),
      { message: "method 'Show.show' expects 0 argument(s), found 1", code: "E0230" },
    );
  });
});

// The snake_case primitives' own type contracts: the receiver half of the
// builtin-call laws ("expects Array[T]", "expects Map[K, V]", "expects
// Set[T]"). The bare names refuse with their user-surface twin everywhere
// outside the reserved intrinsic module (checker.test.ts pins that gate),
// so these contracts are the intrinsic module's own compile voice — the
// same checkModule the project driver runs, with the driver's rawRanges
// table marking the body the loader carried with the intrinsic mark. Every
// array_*/map_*/set_* receiver variant in builtin-calls.ts is pinned here
// to its exact message, code E0224, and the receiver argument's own span.
describe("never-pinned primitive receiver contracts (intrinsic vocabulary)", () => {
  it("the array primitives refuse a non-array receiver, spanned on the receiver argument", () => {
    const src = [
      "fn main() -> i32 {",
      "  array_push(11, 0);",
      "  array_pop(12);",
      "  array_get(13, 0);",
      "  array_set(14, 0, 0);",
      "  array_len(15);",
      "  return 0;",
      "}",
    ].join("\n");
    const diagnostics = checkIntrinsic(src).diagnostics;
    for (const [name, recv] of [
      ["array_push", "11"],
      ["array_pop", "12"],
      ["array_get", "13"],
      ["array_set", "14"],
      ["array_len", "15"],
    ] as [string, string][]) {
      const start = src.indexOf(recv);
      expectDiagInResult(diagnostics, {
        message: `${name} expects Array[T], found 'i32'`,
        code: "E0224",
        start,
        end: start + recv.length,
      });
    }
    assert.equal(
      diagnostics.length,
      5,
      `the five receivers are the whole report: ${JSON.stringify(diagnostics.map((d) => d.message))}`,
    );
  });

  it("the map primitives refuse a non-map receiver, spanned on the receiver argument", () => {
    const src = [
      "fn main() -> i32 {",
      "  map_set(21, 0, 0);",
      "  map_get(22, 0);",
      "  map_get_or(23, 0, 0);",
      "  map_has(24, 0);",
      "  map_len(25);",
      "  map_remove(26, 0);",
      "  map_keys(27);",
      "  map_values(28);",
      "  return 0;",
      "}",
    ].join("\n");
    const diagnostics = checkIntrinsic(src).diagnostics;
    for (const [name, recv] of [
      ["map_set", "21"],
      ["map_get", "22"],
      ["map_get_or", "23"],
      ["map_has", "24"],
      ["map_len", "25"],
      ["map_remove", "26"],
      ["map_keys", "27"],
      ["map_values", "28"],
    ] as [string, string][]) {
      const start = src.indexOf(recv);
      expectDiagInResult(diagnostics, {
        message: `${name} expects Map[K, V], found 'i32'`,
        code: "E0224",
        start,
        end: start + recv.length,
      });
    }
    assert.equal(
      diagnostics.length,
      8,
      `the eight receivers are the whole report: ${JSON.stringify(diagnostics.map((d) => d.message))}`,
    );
  });

  it("the set primitives refuse a non-set receiver, spanned on the receiver argument", () => {
    const src = [
      "fn main() -> i32 {",
      "  set_add(41, 0);",
      "  set_has(42, 0);",
      "  set_len(43);",
      "  set_remove(44, 0);",
      "  return 0;",
      "}",
    ].join("\n");
    const diagnostics = checkIntrinsic(src).diagnostics;
    for (const [name, recv] of [
      ["set_add", "41"],
      ["set_has", "42"],
      ["set_len", "43"],
      ["set_remove", "44"],
    ] as [string, string][]) {
      const start = src.indexOf(recv);
      expectDiagInResult(diagnostics, {
        message: `${name} expects Set[T], found 'i32'`,
        code: "E0224",
        start,
        end: start + recv.length,
      });
    }
    assert.equal(
      diagnostics.length,
      4,
      `the four receivers are the whole report: ${JSON.stringify(diagnostics.map((d) => d.message))}`,
    );
  });

  it("weak_upgrade refuses a non-weak argument, spanned on the argument", () => {
    // The weak observer's own type contract: the argument must already be a
    // Weak[T] (the method surface's twin `w.upgrade()` answers only on a
    // weak receiver), so an i32 is refused at the argument itself.
    const src = "fn main() -> i32 { weak_upgrade(7); return 0; }";
    const diagnostics = checkIntrinsic(src).diagnostics;
    expectDiagInResult(diagnostics, {
      message: "weak_upgrade requires a weak[T] value, found 'i32'",
      code: "E0224",
      start: src.indexOf("7"),
      end: src.indexOf("7") + 1,
    });
    assert.equal(
      diagnostics.length,
      1,
      `the refusal is the whole report: ${JSON.stringify(diagnostics.map((d) => d.message))}`,
    );
  });
});
