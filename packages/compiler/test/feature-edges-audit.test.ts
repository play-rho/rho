import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  instantiateRho,
  readTraceStack,
  MANUAL_INDEX_LOOP_LINT_CODE,
  MISSING_DOC_LINT_CODE,
  REDUNDANT_CAST_LINT_CODE,
  UNWRAP_OR_LINT_CODE,
} from "../src/index.js";
import type { Diagnostic } from "../src/span.js";

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

function expectError(source: string, code: string, fragment: string): void {
  const errs = errorsOf(source);
  const hit = errs.find((e) => e.code === code && e.message.includes(fragment));
  assert.ok(
    hit !== undefined,
    `expected a ${code} naming '${fragment}', got: ${JSON.stringify(errs)}`,
  );
}

/** Compile with a display path and run main through the text host. */
async function run(source: string, path = "test-edges-audit.rho"): Promise<{
  stdout: string;
  ret: unknown;
  liveObjects: number;
}> {
  const compiled = compile(source, { path });
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  let stdout = "";
  const instance = await instantiateRho(compiled.wasm.slice(), (text, fd) => {
    if (fd === 1) stdout += text;
  });
  const ret = (instance.exports.main as () => unknown)();
  const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
  return { stdout, ret, liveObjects };
}

/**
 * The negative/combination audit over the newest language surfaces (the
 * slices, the const generics, the packed layouts and the surfaces they
 * ride). Each row is a real program through the real pipeline: the cross-
 * feature edges the landing tests' laws imply but never spelled, the
 * refusal ladders' second and third rungs, and the instrumented build's
 * frames over the new spellings.
 */
describe("audit: the slice source law's second rung", () => {
  it("a fixed array, a const item and a value-struct member are no slice sources", () => {
    // A fixed array is an inline value — no heap region to view.
    expectError(
      "fn main() -> i32 {\n  let a: [i32; 3] = [1, 2, 3];\n  let s = a[0..2];\n  return s.len();\n}",
      "E0222",
      "cannot slice a value of type '[i32; 3]'",
    );
    // A `const` item's read is a value, not a binding — the same refusal.
    expectError(
      "const XS: [i32; 3] = [1, 2, 3];\nfn main() -> i32 {\n  let s = XS[0..2];\n  return s.len();\n}",
      "E0222",
      "cannot slice a value of type '[i32; 3]'",
    );
    // A value struct cannot even hold the array — the E0220 field law fires
    // beside the slice law's path law.
    const errs = errorsOf(
      "value struct V { xs: Array[i32] }\nfn main() -> i32 {\n  let v = V { xs: [1, 2] };\n  let s = v.xs[0..1];\n  return 0;\n}",
    );
    assert.ok(
      errs.some((e) => e.code === "E0222" && e.message.includes("cannot slice this expression")),
      JSON.stringify(errs),
    );
    // The inline-enum payload spelled through the constructor refuses like
    // the Option/Result twins (the payload slot lives in a heap layout).
    expectError(
      "enum Small { Empty, Held(Slice[i32]) }\nfn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let s = xs[0..0];\n  let e = Small.Held(s);\n  return 0;\n}",
      "E0222",
      "enum variants cannot carry 'Slice[i32]'",
    );
    // The worker export surface rides the export boundary's refusal.
    expectError(
      "#[export(worker)]\npub fn w(v: Slice[i32]) -> i32 { return v.len(); }\nfn main() -> i32 { return 0; }",
      "E0222",
      "exported functions cannot take or return 'Slice[i32]'",
    );
  });

  it("the zero-width windows at both edges of an f16 array are legal", async () => {
    const { ret, liveObjects } = await run(`
      fn main() -> i32 {
        let mut xs: Array[f16] = [];
        xs.push(f16.fromBits(1));
        let n = xs.len();
        let mut headLen = -1;
        let mut tailLen = -1;
        {
          let head = xs[0..0];
          headLen = head.len();
        }
        {
          let tail = xs[n..n];
          tailLen = tail.len();
        }
        return headLen * 100 + tailLen * 10 + n;
      }
    `);
    assert.equal(ret, 1);
    assert.equal(liveObjects, 0);
  });
});

describe("audit: the packed-element array's views", () => {
  it("a Slice[f16] reads and writes the two-byte slots live, owner sees every write", async () => {
    const { ret, liveObjects } = await run(`
      fn main() -> i32 {
        let mut xs: Array[f16] = [];
        let mut i = 0;
        while i < 4 { xs.push(f16.fromBits(0x3C00 + i)); i += 1; }
        let mut s = xs[0..4];
        s[1] = f16.fromBits(0x3800);
        let mut acc = 0;
        for h in s { acc += h.toBits(); }
        // 0x3C00 + 0x3800 + 0x3C02 + 0x3C03, the write visible through the
        // owner array's own slot, plus the window's length.
        return acc * 10 + xs[1].toBits() + s.len();
      }
    `);
    // 0x3C00 + 0x3800 + 0x3C02 + 0x3C03 = 60421, the write visible through
    // the owner array's own slot, plus the window's length.
    assert.equal(ret, 60421 * 10 + 14336 + 4);
    assert.equal(liveObjects, 0);
  });

  it("a Slice[bf16] reads the pattern whole", async () => {
    const { ret, liveObjects } = await run(`
      fn main() -> i32 {
        let mut xs: Array[bf16] = [];
        xs.push(bf16.fromBits(0x3F80));
        let s = xs[0..1];
        return s[0].toBits();
      }
    `);
    assert.equal(ret, 16256);
    assert.equal(liveObjects, 0);
  });

  it("the SIMD surface stays where the element families name it", () => {
    // An extended load has one carrier — the byte view — and the message
    // says so once (the pre-audit text spelled "Slice[byte] (and on
    // Slice[byte], ...)").
    expectError(
      "fn main() -> i32 {\n  let mut xs: Array[f16] = [];\n  xs.push(f16.fromBits(0));\n  let s = xs[0..1];\n  let v = s.loadI16x8(0);\n  return 0;\n}",
      "E0231",
      "SIMD method 'loadI16x8' is only defined on Slice[byte] (the byte view reinterprets every lane family), found 'Slice[f16]'",
    );
    // An element view answers its own family beside the byte view.
    expectError(
      "fn main() -> i32 {\n  let mut xs: Array[f32] = [];\n  xs.push(1.0);\n  let s = xs[0..1];\n  let v = s.loadI16x8(0);\n  return 0;\n}",
      "E0231",
      "SIMD method 'loadI16x8' is only defined on Slice[byte] (the byte view reinterprets every lane family), found 'Slice[f32]'",
    );
    // A packed-element view carries no element family of its own: the
    // f32x4 window names the family the view lacks.
    expectError(
      "#[repr(packed)] struct V { x: f32, y: f16 }\nfn main() -> i32 {\n  let mut xs: Array[V] = Array.new();\n  xs.push(V { x: 1.0, y: f16.fromBits(0) });\n  let s = xs[0..1];\n  let v = s.loadF32x4(0);\n  return 0;\n}",
      "E0231",
      "SIMD method 'loadF32x4' is only defined on Slice[f32] (and on Slice[byte], which reinterprets every lane family), found 'Slice[V]'",
    );
  });
});

describe("audit: the packed view's source and offset laws", () => {
  it("the exact boundary is legal; a byte view of either carrier is not", () => {
    const legal = check(`
      #[repr(packed)] struct V { a: byte, b: u16 }
      fn main() -> i32 {
        let hdr = b"\\x01\\x02\\x03";
        let v = V.view(hdr, 0);
        return v.b as i32;
      }
    `);
    assert.equal(legal.ok, true, JSON.stringify(legal.diagnostics));
    // A Slice[byte] is not a Bytes: the view borrows a named Bytes binding.
    expectError(
      "#[repr(packed)] struct V { a: byte }\nfn main() -> i32 {\n  let mut xs: Array[byte] = Array.new();\n  xs.push(1); xs.push(2);\n  let s = xs[0..2];\n  let v = V.view(s, 0);\n  return 0;\n}",
      "E0222",
      "'V.view' borrows a Bytes binding, and 's' is a 'Slice[byte]'",
    );
    // A heap Array[byte] is not a Bytes either.
    expectError(
      "#[repr(packed)] struct V { a: byte }\nfn main() -> i32 {\n  let mut xs: Array[byte] = Array.new();\n  xs.push(1);\n  let v = V.view(xs, 0);\n  return 0;\n}",
      "E0222",
      "'V.view' borrows a Bytes binding, and 'xs' is a 'Array[byte]'",
    );
  });

  it("an odd-offset view places the struct's own offsets at the byte offset", async () => {
    const { ret, liveObjects } = await run(`
      #[repr(packed)] struct W { pad: byte, c: u32 }
      fn main() -> i32 {
        let hdr = b"\\x00\\x11\\x22\\x33\\x44\\x55\\x66";
        // The view starts at byte 1: pad reads hdr[1], the u32 the four
        // bytes after it (2..5), little-endian: 0x55443322.
        let v = W.view(hdr, 1);
        println(v.pad);
        return v.c as i32;
      }
    `);
    assert.equal(ret, 0x55443322 | 0);
    assert.equal(liveObjects, 0);
  });

  it("a const-generic packed struct instantiates its f16 fields per N", async () => {
    const { stdout, liveObjects } = await run(`
      #[repr(packed)] struct P[const N: i32] { halves: [f16; N], tag: byte }
      fn main() -> i32 {
        let p = P[2] { halves: [f16.fromBits(0x3C00), f16.fromBits(0x4000)], tag: 9 };
        println(p.tag);
        println(p.halves[1].toBits());
        0
      }
    `);
    assert.equal(stdout, "9\n16384\n");
    assert.equal(liveObjects, 0);
  });
});

describe("audit: the const-argument grammar's edges", () => {
  it("a default parameter reads the enclosing const parameter only through a const item", async () => {
    // The const item default folds per instantiation.
    const { ret, liveObjects } = await run(`
      const BASE: i32 = 5;
      fn f[const N: i32](x: i32 = BASE) -> i32 { return x + N; }
      fn main() -> i32 { return f[2]() * 10 + f[3](1); }
    `);
    // (5+2)*10 + (1+3) = 74.
    assert.equal(ret, 74);
    assert.equal(liveObjects, 0);
    // The parameter's own const argument is no default: the default's fold
    // happens at the caller, where no N exists.
    expectError(
      "fn f[const N: i32](x: i32 = N) -> i32 { return x; }\nfn main() -> i32 { return 0; }",
      "E0208",
      "must be a constant expression",
    );
  });

  it("there are no const branches: an if at a const slot is no constant expression", () => {
    const errs = errorsOf(`
      const T: bool = true;
      struct Row[const N: i32] { xs: [f64; N] }
      fn main() -> i32 {
        let r: Row[if T { 4 } else { 8 }] = Row { xs: [0.0; 4] };
        return 0;
      }
    `);
    assert.ok(
      errs.some((e) => e.code === "E0100"),
      `expected the parser's refusal at the if, got: ${JSON.stringify(errs)}`,
    );
  });

  it("the scalar family law names the half float and drives bool and char slots", () => {
    expectError(
      "fn f[const H: f16]() -> i32 { return 0; }\nfn main() -> i32 { return f[f16.fromBits(0)](); }",
      "E0213",
      "a const parameter takes an integer type, bool or char",
    );
    // The char family drives a slice window per instantiation.
  });

  it("a char const parameter spells a slice window, per instantiation", async () => {
    const { ret, liveObjects } = await run(`
      fn cut[const K: char](xs: Array[i32]) -> i32 {
        let s = xs[K as i32..xs.len()];
        return s.len() * 10 + s[0];
      }
      fn main() -> i32 {
        let a = [1, 2, 3, 4];
        return cut['\\u{2}'](a);
      }
    `);
    assert.equal(ret, 23);
    assert.equal(liveObjects, 0);
  });

  it("two fixed const positions keep their impl dispatch per instantiation", async () => {
    const { ret, liveObjects } = await run(`
      struct Cell[const R: i32, const C: i32] { v: i32 }
      impl Cell[2, 2] {
        fn tag(self) -> i32 { return 100 + self.v; }
      }
      impl Cell[R, C] {
        fn tag(self) -> i32 { return self.v; }
      }
      fn main() -> i32 {
        let a = Cell[2, 2] { v: 1 };
        let b = Cell[2, 3] { v: 2 };
        return a.tag() * 100 + b.tag();
      }
    `);
    assert.equal(ret, 10102);
    assert.equal(liveObjects, 0);
  });

  it("a trait impl's fixed const position refuses beside the free pattern (coherence)", () => {
    expectError(
      "trait Tag { fn tag(self) -> i32; }\nstruct Tile[const N: i32] { v: i32 }\nimpl Tag for Tile[8] { fn tag(self) -> i32 { return 100; } }\nimpl Tag for Tile[N] { fn tag(self) -> i32 { return N; } }\nfn main() -> i32 { return 0; }",
      "E0208",
      "overlap",
    );
  });

  it("huge N: the width law refuses at the spelling, and the engine death is unreachable", async () => {
    // The boundary MOVED: a 100,000-element f64 frame once compiled — the
    // constant is a value, the fixed array's law only refused zero — and
    // the WASM engine refused the function's local budget at instantiate,
    // by its own voice, with no rho diagnostic, span or cure. The width law
    // (E0220, a fixed array holds at most 8192 laid-out elements — one
    // declared wasm local per element per copy, and the engines cap a
    // function at 50,000 declared locals) now refuses the spelling at
    // compile time, naming the heap cures; the frame-budget backstop
    // (E0400) refuses what several lawful arrays sum to. The pin is the
    // boundary AS IT IS: the refusal is the compiler's own named voice
    // (frame-budget.test.ts pins both faces' exact messages and spans).
    const src = `
      fn main() -> i32 {
        let a: [f64; 100000] = [1.0; 100000];
        return a[99999] as i32;
      }
    `;
    const compiled = compile(src, { path: "huge-n.rho" });
    assert.equal(compiled.ok, false);
    const errs = compiled.diagnostics.filter((d) => d.severity === "error");
    assert.ok(
      errs.some((d) => d.code === "E0220" && d.message.includes("at most 8192 laid-out elements")),
      JSON.stringify(errs),
    );
    // A frame inside the ceiling runs exact: 8,000 f64s inline (three group
    // locals x 8192 max, well under the frame budget).
    const modest = await run(`
      fn main() -> i32 {
        let a: [f64; 8000] = [1.0; 8000];
        let mut n = 0;
        for v in a { if v == 1.0 { n += 1; } }
        return n / 100;
      }
    `);
    assert.equal(modest.ret, 80);
    assert.equal(modest.liveObjects, 0);
  });

  it("huge heap literal: no engine boundary answers at any width the spelling reaches", async () => {
    // The un-annotated `[0, 1, ...]` spelling once lowered one push pair of
    // IR temps per element, and at the wide widths the engine's own local
    // budget answered at instantiate — this pin held that refusal as the
    // boundary AS IT WAS. The hoisted receiver/element pair from the cure
    // makes the spelling's declared local count width-independent, so the
    // boundary is GONE here: a 30,000-element literal compiles, runs exact
    // and ends leak-free, inside the harness's normal memory budget (the
    // merge-per-element shape stays linear and the baseline compiler holds
    // it; the sweep behind lab/results/wide-literal-liftoff-ab.json holds
    // the numbers). The heap spelling stays width-free of every local
    // budget: the `[T; N]` repeat twin above refuses at its spelling under
    // the width law, and the heap `Array` is the cure both refusals name.
    const elems = Array.from({ length: 20000 }, (_, i) => i % 97);
    const sum = elems.reduce((s, v) => s + v, 0);
    const ok = await run(`
      fn main() -> i32 {
        let a = [${elems.join(", ")}];
        let mut s = 0;
        for v in a { s += v; }
        return s;
      }
    `);
    assert.equal(ok.ret, sum);
    assert.equal(ok.liveObjects, 0);
    const wideElems = Array.from({ length: 30000 }, (_, i) => i % 97);
    const wide = await run(`
      fn main() -> i32 {
        let a = [${wideElems.join(", ")}];
        let mut s = 0;
        for v in a { s += v; }
        return s;
      }
    `);
    assert.equal(wide.ret, wideElems.reduce((s, v) => s + v, 0));
    assert.equal(wide.liveObjects, 0);
  });
});

describe("audit: the instrumented build over the new spellings", () => {
  const SRC = `
    fn win[const N: i32](xs: Array[i32]) -> Slice[i32] {
      return xs[1..1 + N];
    }
    fn main() -> i32 {
      let a = [1, 2, 3, 4, 5];
      let s = win[3](a);
      let mut acc = 0;
      for v in s { acc += v; }
      return acc * 10 + s.len();
    }
  `;

  it("the debug build answers the same value, leaks nothing, pops every frame", async () => {
    const compiled = compile(SRC, { build: { debug: true }, path: "audit-debug.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
    const ret = (instance.exports.main as () => unknown)();
    assert.equal(ret, 93);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
    // A finished run pops every shadow entry.
    assert.deepEqual(readTraceStack(instance), []);
  });

  it("the full instrumented build fires the step hook across the generic call and the view loop", async () => {
    const compiled = compile(SRC, { build: { debug: "full" }, path: "audit-full.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const steps: { frame: number; stmt: number }[] = [];
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {}, undefined, {
      imports: { rho_debug: { step: (frame: number, stmt: number) => steps.push({ frame, stmt }) } },
    });
    const ret = (instance.exports.main as () => unknown)();
    assert.equal(ret, 93, "the step hook changes no answer");
    assert.ok(steps.length >= 10, `the statement boundaries fired, got ${steps.length}`);
    assert.ok(new Set(steps.map((s) => s.frame)).size >= 2, "both frames executed");
  });

  it("a trap through a const-generic call names the call site in the shadow stack", async () => {
    const pad = (n: number): string =>
      Array.from({ length: n }, (_, k) => `  s += ${k + 1};`).join("\n");
    const src = `fn win[const N: i32](xs: Array[i32]) -> Slice[i32] {
  let mut s = 0;
${pad(40)}
  return xs[0..N];
}
fn main() -> i32 {
  let a = [1, 2];
  let s = win[5](a);
  return s.len();
}`;
    const compiled = compile(src, { build: { debug: true }, path: "audit-trap.rho" });
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
    try {
      (instance.exports.main as () => unknown)();
    } catch {
      // The trap is the point.
    }
    const frames = readTraceStack(instance);
    assert.equal(frames.length, 1, `main's call into win is the one frame in flight: ${JSON.stringify(frames)}`);
    assert.equal(frames[0]!.name, "main");
    // The site is the generic call's own spelling — the audit found the
    // offset missing (0, line 1) before the fix. Line 47 is `let s =
    // win[5](a);` (the 40 padded lines above shift main down).
    const line = src.slice(0, frames[0]!.offset).split("\n").length;
    assert.equal(line, 47, `the frame points at 'win[5](a)', got line ${line}`);
    assert.ok(src.slice(frames[0]!.offset, frames[0]!.offset + 3).startsWith("win"), src.slice(frames[0]!.offset, frames[0]!.offset + 12));
  });
});

describe("audit: the lint voice over the new spellings", () => {
  const LINTS = { all: true } as const;
  const lintCodes = (diagnostics: readonly Diagnostic[]): string[] =>
    diagnostics.map((d) => d.code ?? "").filter((c) => c.startsWith("W00"));

  it("slices, const generics and packed spellings carry no lint findings", () => {
    const src = `
      #[repr(packed)]
      struct Half { tag: byte, h: f16 }

      fn rowSum[const N: i32](xs: Array[i32]) -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < N {
          total += xs[i];
          i += 1;
        }
        return total;
      }

      fn main() -> i32 {
        let mut xs: Array[Half] = Array.new();
        xs.push(Half { tag: 1, h: f16.fromBits(0x3C00) });
        let a = [1, 2, 3, 4];
        let n = rowSum[2](a);
        let s = a[1..4];
        let mut acc = 0;
        for v in s { acc += v; }
        return acc + n + s.len() + xs[0].tag;
      }
    `;
    const result = check(src, { lints: LINTS });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(lintCodes(result.diagnostics), [], JSON.stringify(result.diagnostics));
  });

  it("the lint voice's own shapes still fire beside the new spellings", () => {
    // The manual-index-loop lint is report-only everywhere; its firing
    // shape rides a plain fn.
    const src = `
      fn rowSum(xs: Array[i32]) -> i32 {
        let mut total = 0;
        let mut i = 0;
        while i < xs.len() {
          total += xs[i];
          i += 1;
        }
        return total;
      }
      fn main() -> i32 { return 0; }
    `;
    const result = check(src, { lints: LINTS });
    assert.ok(
      result.diagnostics.some((d) => d.code === MANUAL_INDEX_LOOP_LINT_CODE),
      JSON.stringify(result.diagnostics.map((d) => d.code)),
    );
    // And the doc-coverage voice still names an undocumented pub item that
    // carries the packed mark.
    const docResult = check(
      "#[repr(packed)]\npub struct Vertex { x: f32, y: f16 }\nfn main() -> i32 { 0 }",
      { lints: LINTS },
    );
    assert.ok(
      docResult.diagnostics.some((d) => d.code === MISSING_DOC_LINT_CODE),
      JSON.stringify(docResult.diagnostics.map((d) => d.code)),
    );
    // A checker move-law error under a live view rides the lint run too
    // (the lint pass adds warnings; it never masks the checker's voice).
    const moveResult = check(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n  xs.push(2);\n  return s.len();\n}",
      { lints: LINTS },
    );
    assert.equal(moveResult.ok, false);
    assert.ok(moveResult.diagnostics.some((d) => d.code === "E0208" && d.message.includes("moved into a slice view")));
    assert.deepEqual(lintCodes(moveResult.diagnostics), []);
    // The unused constants keep the surface's row set honest.
    assert.equal(typeof REDUNDANT_CAST_LINT_CODE, "string");
    assert.equal(typeof UNWRAP_OR_LINT_CODE, "string");
  });
});
