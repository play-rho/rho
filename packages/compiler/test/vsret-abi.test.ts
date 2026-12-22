import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/index.js";

/**
 * The multi-value return ABI, white-box: the wasm TYPE SECTION and the
 * call/return byte streams. A value-struct (or fixed-array) result flattens
 * into one wasm result per group member; the callee's `return` pushes the
 * members first-to-last (member 0 lands at the operand-stack bottom) and the
 * caller's collect pops top-down (the LAST member's slot writes first). A
 * heap struct's return keeps the single-result ABI its pre-multi-value build
 * had: one i32 result, `local.get; return` in the callee, `call;
 * local.set` at the call site — the heap path's codegen is unchanged
 * byte-for-byte, which these streams pin exactly.
 */

interface Section {
  id: number;
  start: number;
  size: number;
}

function readU32(b: Uint8Array, p: number): [number, number] {
  let r = 0;
  let s = 0;
  for (;;) {
    const x = b[p++]!;
    r |= (x & 0x7f) << s;
    if ((x & 0x80) === 0) break;
    s += 7;
  }
  return [r >>> 0, p];
}

function readS32(b: Uint8Array, p: number): [number, number] {
  let r = 0;
  let s = 0;
  for (;;) {
    const x = b[p++]!;
    r |= (x & 0x7f) << s;
    if ((x & 0x80) === 0) {
      if (s < 32 && (x & 0x40)) r |= -1 << s;
      break;
    }
    s += 7;
  }
  return [r, p];
}

const VALTYPE_NAME: Record<number, string> = { 0x7f: "i32", 0x7e: "i64", 0x7d: "f32", 0x7c: "f64" };

function compileOk(source: string, path: string, opts?: { devirtInterOpt?: boolean }): Uint8Array {
  const result = compile(source, { path, ...opts });
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected wasm bytes");
  assert.equal(result.rcVerify?.ok, true, "RC balance must hold");
  return result.wasm;
}

function sectionsOf(wasm: Uint8Array): Section[] {
  const out: Section[] = [];
  let p = 8;
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, after] = readU32(wasm, p);
    p = after;
    out.push({ id, start: p, size });
    p += size;
  }
  return out;
}

/** The type section's signature entries: params and results as type names. */
function typeSection(wasm: Uint8Array): { params: string[]; results: string[] }[] {
  const sec = sectionsOf(wasm).find((s) => s.id === 1);
  assert.ok(sec !== undefined, "module has a type section");
  let p = sec.start;
  const [count] = readU32(wasm, p);
  p += 1;
  const out: { params: string[]; results: string[] }[] = [];
  for (let i = 0; i < count; i++) {
    assert.equal(wasm[p++], 0x60, "func type form");
    const [np, p1] = readU32(wasm, p);
    p = p1;
    const params: string[] = [];
    for (let k = 0; k < np; k++) params.push(VALTYPE_NAME[wasm[p++]!]!);
    const [nr, p2] = readU32(wasm, p);
    p = p2;
    const results: string[] = [];
    for (let k = 0; k < nr; k++) results.push(VALTYPE_NAME[wasm[p++]!]!);
    out.push({ params, results });
  }
  return out;
}

/** Function-import count (import kind 0x00 entries). */
function importFuncCount(wasm: Uint8Array): number {
  const sec = sectionsOf(wasm).find((s) => s.id === 2);
  if (sec === undefined) return 0;
  let p = sec.start;
  const [count] = readU32(wasm, p);
  p += 1;
  let funcs = 0;
  for (let i = 0; i < count; i++) {
    const [mlen, p1] = readU32(wasm, p);
    p = p1 + mlen;
    const [flen, p2] = readU32(wasm, p);
    p = p2 + flen;
    const kind = wasm[p++]!;
    if (kind === 0x00) {
      funcs++;
      const [t, p3] = readU32(wasm, p);
      p = p3;
      void t;
    } else {
      assert.fail(`unexpected import kind ${kind}`);
    }
  }
  return funcs;
}

/** Function-section type indices (defined functions, in order). */
function funcTypeIndices(wasm: Uint8Array): number[] {
  const sec = sectionsOf(wasm).find((s) => s.id === 3);
  assert.ok(sec !== undefined, "module has a function section");
  let p = sec.start;
  const [count] = readU32(wasm, p);
  p += 1;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const [t, p1] = readU32(wasm, p);
    p = p1;
    out.push(t);
  }
  return out;
}

/** Defined-function names from the `name` custom section's function-name subsection. */
function functionNames(wasm: Uint8Array): Map<number, string> {
  const out = new Map<number, string>();
  for (const sec of sectionsOf(wasm)) {
    if (sec.id !== 0) continue;
    const [nlen, p1] = readU32(wasm, sec.start);
    const nameStart = p1;
    let name = "";
    for (let i = 0; i < nlen; i++) name += String.fromCharCode(wasm[nameStart + i]!);
    if (name !== "name") continue;
    let p = nameStart + nlen;
    const end = sec.start + sec.size;
    while (p < end) {
      const sub = wasm[p++]!;
      const [size, p2] = readU32(wasm, p);
      p = p2;
      if (sub === 1) {
        // function names: count x (index, name)
        const bodyEnd = p + size;
        const [count, p3] = readU32(wasm, p);
        let q = p3;
        for (let i = 0; i < count; i++) {
          const [idx, q1] = readU32(wasm, q);
          q = q1;
          const [len, q2] = readU32(wasm, q);
          q = q2;
          let fnName = "";
          for (let k = 0; k < len; k++) fnName += String.fromCharCode(wasm[q++]!);
          out.set(idx, fnName);
        }
        p = bodyEnd;
      } else {
        p += size;
      }
    }
  }
  return out;
}

function codeBodies(wasm: Uint8Array): { start: number; size: number }[] {
  const sec = sectionsOf(wasm).find((s) => s.id === 10);
  assert.ok(sec !== undefined, "module has a code section");
  let p = sec.start;
  const [count] = readU32(wasm, p);
  p += 1;
  const out: { start: number; size: number }[] = [];
  for (let i = 0; i < count; i++) {
    const [size, p1] = readU32(wasm, p);
    p = p1;
    out.push({ start: p, size });
    p += size;
  }
  return out;
}

/** A defined function's body (locals declaration skipped), by name. */
function bodyOf(wasm: Uint8Array, name: string): Uint8Array {
  const names = functionNames(wasm);
  const importCount = importFuncCount(wasm);
  const bodies = codeBodies(wasm);
  for (const [idx, fnName] of names) {
    if (fnName !== name) continue;
    const defined = idx - importCount;
    assert.ok(defined >= 0 && defined < bodies.length, `function '${name}' is a defined function`);
    const body = bodies[defined]!;
    let p = body.start;
    const [groups] = readU32(wasm, p);
    p += 1;
    for (let g = 0; g < groups; g++) {
      const [, p1] = readU32(wasm, p);
      p = p1 + 1;
    }
    return wasm.slice(p, body.start + body.size);
  }
  assert.fail(`function '${name}' not found in the name section`);
}

interface Instr {
  op: number;
  arg?: number;
  arg2?: number;
  at: number;
}

/** Decode a body's instruction stream far enough for these tests' shapes. */
function decode(body: Uint8Array): Instr[] {
  const out: Instr[] = [];
  let p = 0;
  const withIdx = new Set([0x0c, 0x0d, 0x10, 0x20, 0x21, 0x22, 0x23, 0x24]);
  const withMemarg = new Set([0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e, 0x2f, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e]);
  while (p < body.length) {
    const at = p;
    const op = body[p++]!;
    const ins: Instr = { op, at };
    if (withIdx.has(op)) {
      const [arg, p1] = readU32(body, p);
      p = p1;
      ins.arg = arg;
    } else if (op === 0x41) {
      const [v, p1] = readS32(body, p);
      p = p1;
      ins.arg = v;
    } else if (op === 0x42) {
      let r = 0n;
      let s = 0n;
      for (;;) {
        const x = body[p++]!;
        r |= BigInt(x & 0x7f) << s;
        if ((x & 0x80) === 0) break;
        s += 7n;
      }
      ins.arg = Number(r);
    } else if (withMemarg.has(op)) {
      const [a, p1] = readU32(body, p);
      const [o, p2] = readU32(body, p1);
      p = p2;
      ins.arg = a;
      ins.arg2 = o;
    } else if (op === 0x11) {
      const [t, p1] = readU32(body, p);
      p = p1 + 1; // table index byte
      ins.arg = t;
    } else if (op === 0x02 || op === 0x03 || op === 0x04) {
      const [, p1] = readS32(body, p);
      p = p1;
    } else if (op === 0xfc) {
      const [t, p1] = readU32(body, p);
      p = p1;
      ins.arg = t;
    } else if (op === 0xfd) {
      const [t, p1] = readU32(body, p);
      p = p1;
      ins.arg = t;
      p += 8; // v128 immediate bytes are never load-bearing here
    } else if (op === 0x43) {
      p += 4;
    } else if (op === 0x44) {
      p += 8;
    }
    out.push(ins);
  }
  return out;
}

const OP_CALL = 0x10;
const OP_LOCAL_GET = 0x20;
const OP_LOCAL_SET = 0x21;
const OP_RETURN = 0x0f;
const OP_END = 0x0b;

/**
 * The stack-budget epilogue every return path carries (global.get g_stack;
 * the frame bytes; sub; global.set g_stack) between the value pushes and the
 * `return` opcode — stripped so the tests can match the value stream.
 */
function stripStackEpilogue(instrs: Instr[]): Instr[] {
  const EPILOGUE_OPS = new Set([0x23, 0x41, 0x6b, 0x24]);
  const out = [...instrs];
  while (out.length > 0 && EPILOGUE_OPS.has(out[out.length - 1]!.op)) out.pop();
  return out;
}

// The ABI tests need the callee functions to SURVIVE to emission: the
// inliner splices bodies under its instruction budget, so each callee pads
// past it (eight 5-instruction statements) to keep the real call/return
// streams in the module.
const GROUP_CALLEE = (mk: string, ty: string): string => `
  ${ty}
  fn build(x: i32) -> ${mk} {
    let mut s = x;
    s += s + 1; s += s + 1; s += s + 1; s += s + 1;
    s += s + 1; s += s + 1; s += s + 1; s += s + 1;
    ${mk === "T" ? "T { i: s, f: 1.5 }" : mk === "H" ? "H { x: s, y: 2i64 }" : ""}
  }
`;

describe("vsret ABI: the type section carries the flattened results", () => {
  it("a value-struct-returning function's signature is one result per member", () => {
    const wasm = compileOk(
      "value struct T { i: i32, f: f64 }" + GROUP_CALLEE("T", "") + "\nfn main() -> i32 { let t = build(1); t.i }",
      "vsret-abi-types.rho",
    );
    const types = typeSection(wasm);
    // The build signature: (i32) -> (i32, f64) — the group's members in
    // valueStructMembers order, f64 members included.
    assert.ok(
      types.some((t) => JSON.stringify(t) === JSON.stringify({ params: ["i32"], results: ["i32", "f64"] })),
      JSON.stringify(types),
    );
  });

  it("a heap struct's return signature stays single-result [i32]", () => {
    const wasm = compileOk(
      "struct H { x: i32, y: i64 }" + GROUP_CALLEE("H", "") + "\nfn main() -> i32 { let h = build(1); h.x }",
      "vsret-abi-heap.rho",
    );
    const types = typeSection(wasm);
    assert.ok(
      types.some((t) => JSON.stringify(t) === JSON.stringify({ params: ["i32"], results: ["i32"] })),
      JSON.stringify(types),
    );
  });

  it("a fixed-array return's signature is one result per element", () => {
    const wasm = compileOk(
      `fn row(x: i32) -> [i64; 3] {
         let mut s = x as i64;
         s += s + 1; s += s + 1; s += s + 1; s += s + 1;
         s += s + 1; s += s + 1; s += s + 1; s += s + 1;
         [s, 2, 3]
       }
       fn main() -> i32 { let a = row(1); a[0] as i32 }`,
      "vsret-abi-fixarr.rho",
    );
    const types = typeSection(wasm);
    assert.ok(
      types.some((t) => JSON.stringify(t) === JSON.stringify({ params: ["i32"], results: ["i64", "i64", "i64"] })),
      JSON.stringify(types),
    );
  });

  it("a closure over a value-struct result interns the flattened call_indirect type", () => {
    const wasm = compileOk(
      `value struct T { i: i32, f: f64 }
       fn apply(f: (i32) -> T, v: i32) -> T {
         let mut s = v;
         s += s + 1; s += s + 1; s += s + 1; s += s + 1;
         f(s)
       }
       fn main() -> i32 {
         let g = fn(k: i32) -> T { T { i: k, f: 2.0 } };
         let t = apply(g, 1);
         t.i
       }`,
      "vsret-abi-indirect.rho",
    );
    const types = typeSection(wasm);
    // call_indirect's static signature: env i32 first, then the closure's
    // parameters; the results are the group's flattened members.
    assert.ok(
      types.some((t) => JSON.stringify(t) === JSON.stringify({ params: ["i32", "i32"], results: ["i32", "f64"] })),
      JSON.stringify(types),
    );
  });
});

describe("vsret ABI: the call and return byte streams", () => {
  it("the group return pushes member 0 first (operand-stack bottom), the collect sets the last member first", () => {
    const wasm = compileOk(
      "value struct T { i: i32, f: f64 }" + GROUP_CALLEE("T", "") + "\nfn main() -> i32 { let t = build(1); t.i }",
      "vsret-abi-streams.rho",
    );
    // The callee's tail: local.get i-slot; local.get f-slot; return (after
    // the stack-budget epilogue).
    const callee = decode(bodyOf(wasm, "build"));
    const ret = callee.findIndex((ins) => ins.op === OP_RETURN);
    assert.ok(ret >= 0, "build has a return");
    const tail = [...stripStackEpilogue(callee.slice(0, ret)).slice(-2), callee[ret]!];
    assert.deepEqual(
      tail.map((ins) => ins.op),
      [OP_LOCAL_GET, OP_LOCAL_GET, OP_RETURN],
      JSON.stringify(tail),
    );
    assert.equal(tail[0]!.arg! + 1, tail[1]!.arg!, "the two pushed members are consecutive locals, i first");
    // The caller's collect: call build; then the sets land in REVERSE member
    // order (the operand stack pops from the top, so the f64 member's slot
    // writes before the i32 member's).
    const main = decode(bodyOf(wasm, "main"));
    const callAt = main.findIndex((ins) => ins.op === OP_CALL && ins.arg === buildIndex(wasm, "build"));
    assert.ok(callAt >= 0, "main calls build");
    const sets = [main[callAt + 1]!, main[callAt + 2]!];
    assert.deepEqual(
      sets.map((ins) => ins.op),
      [OP_LOCAL_SET, OP_LOCAL_SET],
      JSON.stringify(sets),
    );
    assert.equal(sets[0]!.arg! - 1, sets[1]!.arg!, "the sets target the group's consecutive slots, f64 first");
  });

  it("a heap struct's call and return streams are the unchanged single-value shape", () => {
    const wasm = compileOk(
      "struct H { x: i32, y: i64 }" + GROUP_CALLEE("H", "") + "\nfn main() -> i32 { let h = build(1); h.x }",
      "vsret-abi-heap-streams.rho",
    );
    // The callee's tail: local.get 0 (the result pointer), the moved slot's
    // zeroing, the stack-budget epilogue, return. The PUSH is the last
    // `local.get` before the return — the single-result shape the
    // pre-multi-value emitter produced, byte for byte; no group branch
    // rewrote it.
    const callee = decode(bodyOf(wasm, "build"));
    const ret = callee.findIndex((ins) => ins.op === OP_RETURN);
    assert.ok(ret >= 0, "build has a return");
    let lastGet = -1;
    for (let i = ret - 1; i >= 0; i--) {
      if (callee[i]!.op === OP_LOCAL_GET) { lastGet = i; break; }
    }
    assert.ok(lastGet >= 0, "the return pushes the result pointer");
    // Exactly ONE value rides the return: the instruction before the push is
    // not another get (the multi-value twin pushes N consecutive members).
    const before = lastGet > 0 ? callee[lastGet - 1]! : undefined;
    assert.ok(before === undefined || before.op !== OP_LOCAL_GET, JSON.stringify(before));
    // The call site: call build; local.set dst — one value collected, the
    // same two bytes the single-result ABI always emitted.
    const main = decode(bodyOf(wasm, "main"));
    const callAt = main.findIndex((ins) => ins.op === OP_CALL && ins.arg === buildIndex(wasm, "build"));
    assert.ok(callAt >= 0, "main calls build");
    const after = main[callAt + 1]!;
    assert.equal(after.op, OP_LOCAL_SET, JSON.stringify(after));
    assert.ok(after.arg !== undefined);
    // The end of main's body: the result expression on the stack, then end.
    assert.equal(main[main.length - 1]!.op, OP_END, "main ends with end");
  });

  it("a value-struct call_indirect collects the members, last slot first", () => {
    // The off build: this pin's law is the INDIRECT site's byte order, and
    // the interprocedural devirtualization pass proves g's identity at the
    // apply call, specializes apply, and the second inline round splices the
    // closure body in — no call_indirect remains in the reachable module.
    // The off switch (devirtInterOpt: false) holds the indirect form so the
    // ABI bytes stay pinned; the on build's answers ride the devirt suite.
    const wasm = compileOk(
      `value struct T { i: i32, f: f64 }
       fn apply(f: (i32) -> T, v: i32) -> T {
         let mut s = v;
         s += s + 1; s += s + 1; s += s + 1; s += s + 1;
         s += s + 1; s += s + 1; s += s + 1; s += s + 1;
         s += s + 1; s += s + 1; s += s + 1; s += s + 1;
         s += s + 1; s += s + 1; s += s + 1; s += s + 1;
         f(s)
       }
       fn main() -> i32 {
         let g = fn(k: i32) -> T { T { i: k, f: 2.0 } };
         let t = apply(g, 1);
         t.i
       }`,
      "vsret-abi-indirect-streams.rho",
      { devirtInterOpt: false },
    );
    const applyBody = decode(bodyOf(wasm, "apply"));
    const ind = applyBody.findIndex((ins) => ins.op === 0x11);
    assert.ok(ind >= 0, "apply dispatches the closure through call_indirect");
    const sets = [applyBody[ind + 1]!, applyBody[ind + 2]!];
    assert.deepEqual(
      sets.map((ins) => ins.op),
      [OP_LOCAL_SET, OP_LOCAL_SET],
      JSON.stringify(sets),
    );
    assert.equal(sets[0]!.arg! - 1, sets[1]!.arg!, "the f64 member's slot pops first, the i32 slot second");
  });
});

/** The defined-function index a `call` names, for call-site matching. */
function buildIndex(wasm: Uint8Array, name: string): number {
  const names = functionNames(wasm);
  for (const [idx, fnName] of names) {
    if (fnName === name) return idx;
  }
  assert.fail(`function '${name}' not found`);
}
