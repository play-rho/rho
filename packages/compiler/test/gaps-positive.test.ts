import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
} from "../src/index.js";

/**
 * Positive-path and boundary gaps the suite never exercised end to end: a
 * call through a fn-typed local (lowered to call_indirect with a result),
 * `Bytes.new(n)`'s preallocation forms at their boundary capacities, the
 * functional `bytes_set` builtin, both receiver laws of `Map.has` (the owned
 * runtime helper and its `_b` twin were never demanded here), the window
 * bounds check's `len < width` always-trap arm (a collection too short for
 * even one window), and the range analysis's start chase (a counting loop
 * whose induction variable starts from another local still elides its
 * checks).
 */

/** Every runtime call name in the function, through nesting. */
function callsOf(fn: { body: unknown[] }): string[] {
  const out: string[] = [];
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") out.push(instr.func);
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  walk(fn.body);
  return out;
}

/** Compile and run main, asserting compilation and the RC balance first. */
async function runMain(source: string): Promise<{ value: unknown; instance: WebAssembly.Instance }> {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
  assert.ok(result.rcVerify?.ok, "RC balance must hold");
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  return { value: (instance.exports["main"] as () => unknown)(), instance };
}

/** Function names from the module's `name` custom section. */
function funcNames(wasm: Uint8Array): string[] {
  const readU32 = (b: Uint8Array, p: number): [number, number] => {
    let r = 0;
    let s = 0;
    for (;;) {
      const x = b[p++]!;
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  const names: string[] = [];
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, payload] = readU32(wasm, p);
    const end = payload + size;
    p = payload;
    if (id === 0) {
      const [nl, q1] = readU32(wasm, p);
      const dec = new TextDecoder();
      if (dec.decode(wasm.slice(q1, q1 + nl)) === "name") {
        let q = q1 + nl;
        while (q < end) {
          const sub = wasm[q++]!;
          const [ss, q2] = readU32(wasm, q);
          q = q2;
          if (sub === 1) {
            const [cnt, q3] = readU32(wasm, q);
            let r = q3;
            for (let i = 0; i < cnt; i++) {
              const [, r1] = readU32(wasm, r);
              const [l, r2] = readU32(wasm, r1);
              names.push(dec.decode(wasm.slice(r2, r2 + l)));
              r = r2 + l;
            }
          }
          q += ss;
        }
      }
    }
    p = end;
  }
  return names;
}

describe("fn-value calls (call_indirect with a result)", () => {
  it("a fn-typed local called with its result used runs to the right value", async () => {
    const { value } = await runMain(
      "fn double(x: i32) -> i32 { return x * 2; }\nfn main() -> i32 { let f = double; return f(3); }",
    );
    assert.equal(value, 6);
  });

  it("a fn value called for its side effect alone also lowers", async () => {
    const { value } = await runMain(
      "fn bump(cell: Array[i32]) -> i32 { return cell.len(); }\n" +
        "fn main() -> i32 { let a: Array[i32] = Array.new(1); let f = bump; f(a); return 0; }",
    );
    assert.equal(value, 0);
  });

  it("a fn value read out of a struct field dispatches through the callee temp (hole: non-local callee; class a)", async () => {
    // A field callee is not an ident, so the devirtualization fast path does
    // not apply; the call must lower through the callee temp's env slot.
    const { value } = await runMain(
      "struct Holder { f: (i32) -> i32 }\n" +
        "fn main() -> i32 {\n" +
        "  let h = Holder { f: fn(x: i32) -> i32 { return x + 1; } };\n" +
        "  return h.f(4);\n" +
        "}",
    );
    assert.equal(value, 5);
  });
});

describe("trait-object dispatch with a second vtable slot", () => {
  it("calling a trait's second method rides the biased vtable slot (hole: slotBias arm; class a)", async () => {
    // The vtable entry address is base + methodIndex; every dyn call in the
    // suite called slot 0, so the slot-biasing arm never lowered.
    const { value } = await runMain(
      [
        "trait Fns { fn one(self) -> i32; fn twice(self, x: i32) -> i32; }",
        "struct B { w: i32 }",
        "impl Fns for B {",
        "  fn one(self) -> i32 { return 1; }",
        "  fn twice(self, x: i32) -> i32 { return x * 2 + self.w; }",
        "}",
        "fn call2(s: dyn Fns, v: i32) -> i32 { return s.twice(v); }",
        "fn main() -> i32 {",
        "  let d: dyn Fns = B { w: 1 };",
        "  let a = d.one();",
        "  return a + call2(d, 5);",
        "}",
      ].join("\n"),
    );
    assert.equal(value, 12);
  });
});

describe("Bytes.new capacity forms", () => {
  it("Bytes.new(n) preallocates and the buffer appends normally (positive)", async () => {
    const { value } = await runMain(
      "fn main() -> i32 { let mut b: Bytes = Bytes.new(64); b.push(65); b.push(66); return b.get(1) as i32 * 100 + b.get(0) as i32; }",
    );
    assert.equal(value, 6665);
  });

  it("Bytes.new(0) and Bytes.new(negative) clamp to the same starter buffer (edge)", async () => {
    const { value } = await runMain(
      "fn main() -> i32 { let a: Bytes = Bytes.new(0); let c: Bytes = Bytes.new(0 - 3); return (a.len() + c.len()) as i32; }",
    );
    assert.equal(value, 0, "both clamped forms start empty");
    const { value: pushes } = await runMain(
      "fn main() -> i32 { let mut b: Bytes = Bytes.new(0 - 3); b.push(7); return b.get(0) as i32; }",
    );
    assert.equal(pushes, 7, "a clamped form still appends");
  });
});

describe("functional bytes_set", () => {
  it("bytes_set(b, i, v) writes and reads back (positive)", async () => {
    const { value } = await runMain(
      "fn main() -> i32 { let mut b: Bytes = Bytes.new(4); b.push(0); bytes_set(b, 0, 65); return b.get(0) as i32; }",
    );
    assert.equal(value, 65);
  });
});

describe("Map.has receiver laws materialize both runtime helpers", () => {
  it("a call-result receiver keeps the owned rho_map_has body", async () => {
    const source =
      "fn mk() -> Map[i32, i32] { let mut m: Map[i32, i32] = map_new(); m.set(1, 2); return m; }\n" +
      "fn main() -> i32 { if mk().has(1) { return 1; } return 0; }";
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    assert.ok(funcNames(result.wasm!).includes("rho_map_has"), "owned rho_map_has demanded");
    const { value } = await runMain(source);
    assert.equal(value, 1);
  });

  it("a local receiver keeps the borrowed rho_map_has_b body", async () => {
    const source =
      "fn main() -> i32 { let mut m: Map[i32, i32] = map_new(); m.set(1, 2); if m.has(1) { return 1; } return 0; }";
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    assert.ok(funcNames(result.wasm!).includes("rho_map_has_b"), "borrowed rho_map_has_b demanded");
    const { value } = await runMain(source);
    assert.equal(value, 1);
  });
});

describe("window bounds check: len < width always traps", () => {
  it("a 2-element array cannot hold one 4-wide window (edge: boundary)", async () => {
    const result = compile(
      "fn main() -> i32 { let mut xs: Array[f32] = Array.new(); xs.push(1.0); xs.push(2.0); let v = xs.loadF32x4(0); return 0; }",
    );
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_INDEX_OOB);
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 0, "the index is reported");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 2, "the too-short length is reported");
  });

  it("3 bytes cannot hold one 16-byte window over Bytes (edge: boundary)", async () => {
    const result = compile(
      "fn main() -> i32 { let mut b: Bytes = Bytes.new(); b.push(0); b.push(0); b.push(0); let v = b.loadI32x4(0); return 0; }",
    );
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_INDEX_OOB);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 8, true), 3, "the byte length is reported");
  });
});

describe("range analysis: the loop's start chases through a local", () => {
  it("a for-range loop starting from a named local still elides its checks", () => {
    // `start` is a local holding the constant 0; the analysis must chase the
    // counter's start through the declare (bounds.ts's chase arms), not give
    // up and leave every access checked.
    const result = compile(
      `fn sum(a: Array[i32]) -> i32 {
        let mut s = 0;
        let start = 0;
        for i in start..a.len() {
          s += a.get(i);
        }
        return s;
      }
      fn main() -> i32 { let mut a: Array[i32] = array_new(); a.push(10); a.push(20); return sum(a); }`,
    );
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const names = callsOf(result.ir!.funcs.find((fn) => fn.name === "sum")!);
    assert.ok(names.includes("rho_array_get_unchecked_b"), "get elided through the start chase");
    assert.ok(!names.includes("rho_array_get_b"), "no checked get left");
  });

  it("the chased loop computes the same sum at runtime", async () => {
    const { value } = await runMain(
      `fn sum(a: Array[i32]) -> i32 {
        let mut s = 0;
        let start = 0;
        for i in start..a.len() {
          s += a.get(i);
        }
        return s;
      }
      fn main() -> i32 { let mut a: Array[i32] = array_new(); a.push(10); a.push(20); a.push(30); return sum(a); }`,
    );
    assert.equal(value, 60);
  });
});
