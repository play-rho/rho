import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The runtime is included on demand: a helper enters the module only when the
 * program (or an included helper, or the instruction emitter's direct
 * allocations and RC ops) can reach it. These tests pin that property through
 * the one number the binary layout makes exact — the code section's function
 * count — so a regression back to unconditional emission trips them loudly.
 */

/** Parse the code section and count its function bodies. */
function bodyCount(wasm: Uint8Array): number {
  const readU32 = (b: Uint8Array, p: number): [number, number] => {
    let r = 0, s = 0;
    for (;;) {
      const x = b[p++]!;
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  let codePayload = -1;
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, after] = readU32(wasm, p);
    p = after;
    if (id === 10) codePayload = p;
    p += size;
  }
  assert.ok(codePayload > 0, "module has a code section");
  const [count] = readU32(wasm, codePayload);
  return count;
}

function compileOk(source: string): Uint8Array {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected wasm bytes");
  assert.equal(result.rcVerify?.ok, true, "RC balance must hold");
  return result.wasm;
}

describe("emit: demand-driven runtime", () => {
  it("a pure-arithmetic module carries the leak counter, the trap writer, main and _start", () => {
    const wasm = compileOk(`fn main() -> i32 { let mut s = 0; for i in 0..100 { s += i; } return s; }`);
    // __rho_live_objects (always exported) + the trap law's __rho_trap_leaked
    // answer + the six memory-statistics getters (specification exports every
    // module carries) + __rho_trap (the budget check is on by default and
    // every prologue's overflow path calls the one shared writer) + main +
    // the _start wrapper. No allocator: nothing in the program allocates.
    // +1 on item 125 slice 2 chunk 1's `rho_trap` — the specification export
    // every module carries at ordinal 95, answering the pending record.
    assert.equal(bodyCount(wasm), 12);
  });

  it("fib compiles to six functions: leak counter, trap writer, the leak answer, fib, main, _start", () => {
    const wasm = compileOk(
      `fn fib(n: i64) -> i64 { if n < 2 { return n; } return fib(n-1) + fib(n-2); }` +
        ` fn main() -> i32 { return fib(20) as i32; }`,
    );
    // The budget check adds no function of its own — the prologues live inside
    // fib and main — but its overflow path keeps the shared __rho_trap writer
    // in every module built with the default stackBudget, and the trap law
    // appends its __rho_trap_leaked answer to every module, beside the six
    // memory-statistics getters every module carries — and, from item 125
    // slice 2 chunk 1, the `rho_trap` specification export (+1 body).
    assert.equal(bodyCount(wasm), 13);
  });

  it("printing pulls the text path, not collections", () => {
    const wasm = compileOk(`fn main() -> i32 { print("hi"); return 0; }`);
    // print + drop + the disposal walk (drop, push, child) + __rho_trap (the
    // walk's drop stack can grow) + the class-size helper the allocators bump
    // through + the leak counter + the trap law's leak answer + the
    // statistics getters and counting helpers (the print path allocates and
    // drops, pulling __rho_stats_alloc and __rho_stats_free) + main +
    // _start. The static literal allocates nothing itself. +1: the
    // `rho_trap` specification export (item 125 slice 2 chunk 1).
    assert.equal(bodyCount(wasm), 19);
  });

  it("a map program leaves out the float formatter, array, bytes and weak runtime", () => {
    const wasm = compileOk(
      `fn main() -> i32 {` +
        ` let mut m: Map[i32, i32] = Map.new(); m.set(1, 2);` +
        ` let v = match m.get(1) { Some(x) => x, None => 0 };` +
        ` return v; }`,
    );
    // The unconditional-40-helper layout ran this shape to 44+ bodies; the
    // demand-driven one needs under twenty. The byte budget moved when the
    // slot hash grew its eight-byte rounds and the disposal walk gained the
    // control-array push (5755 measured; 4906 before that), again for the
    // trap law (the leak answer's export entry, name entry and body, plus
    // main's eight-byte entry-word recording), again when the memory
    // statistics' helpers and getters joined the runtime a map-and-drop
    // module pulls, and +42 more for the rho_abi record grammar's
    // reshaping (the 8-byte prologue plus the length-framed records) —
    // 7031 measured on that composite. +166 more on item 125 slice 2
    // chunk 1's `rho_trap` (the export entry, the name-section entry and
    // body, and the entry-clear prologue stores) — 7197 measured. The
    // union since then moves it twice: the constant-time character
    // access landing's drop-walk string branch and the generic-methods
    // surface, then +13 on the [host] wasi recording — the capability
    // list records the tiers the import section carries, and this
    // module's status main carries the `_start` wrapper's `proc_exit` —
    // 7303 measured on that union. Item 130's half-array disposal branch
    // then added its +85 (the tag compare-and-push every walk-carrying
    // module carries, Array[f16]/Array[bf16] recycling at cap * 2). The
    // wide-array strand's heal added its +82 (the same compare-and-push
    // shape, the wide tag recycling Array[i64]/Array[u64]/Array[f64]
    // buffers at cap * 8) — 7474 measured now.
    assert.ok(bodyCount(wasm) < 30, `map module has ${bodyCount(wasm)} bodies`);
    assert.ok(wasm.length < 7481, `map module is ${wasm.length} bytes`);
  });

  it("float printing pulls the bignum helpers but not collections", () => {
    const wasm = compileOk(`fn main() -> i32 { let pi: f64 = 3.14159; println(pi); return 0; }`);
    // The +1 is the trap law's __rho_trap_leaked body in every module; the
    // six statistics getters ride beside it.
    assert.ok(bodyCount(wasm) < 30, `float module has ${bodyCount(wasm)} bodies`);
  });

  it("an escaping struct pulls the disposal walk but no collection runtime", () => {
    // The constructor feeds a call argument, so escape promotion refuses it
    // and the heap path stays: alloc + the disposal walk (drop, push, child)
    // + __rho_trap (the walk's drop stack can grow) + the class-size/index
    // helpers behind the recycle law + the leak counter + the trap law's
    // leak answer + the statistics getters and counting helpers (the
    // constructor allocates and the walk recycles) + sink + main + _start.
    // No collection runtime: the parameter's field reads borrow. +1: the
    // `rho_trap` specification export (item 125 slice 2 chunk 1).
    const wasm = compileOk(
      `struct P { x: i32, y: i32 } fn sink(p: P) -> i32 { p.x } fn main() -> i32 { return sink(P { x: 1, y: 2 }); }`,
    );
    assert.equal(bodyCount(wasm), 20);
  });

  it("a non-escaping struct pulls no allocator at all", () => {
    // The constructor pairs with its binding and every mention is a field
    // base, so escape promotion dissolves it into frame slots: no alloc, no
    // disposal walk, no allocator body in the module — the leak counter,
    // the trap law's leak answer, the statistics getters, __rho_trap, main
    // and _start is the whole runtime — plus the `rho_trap` specification
    // export (+1, item 125 slice 2 chunk 1).
    const wasm = compileOk(
      `struct P { x: i32, y: i32 } fn main() -> i32 { let p = P { x: 1, y: 2 }; return p.x + p.y; }`,
    );
    assert.equal(bodyCount(wasm), 12);
  });

  it("an integer interpolation formats straight into the concat buffer", () => {
    // The scalar pieces ride the concat raw: no rho_fmt_i32 temp path, no
    // read_line/array runtime. alloc + drop + the walk trio + __rho_trap (the
    // OOM abort of the allocators and the drop-stack reservation) + the
    // class-size/index helpers behind the recycle law + the leak counter +
    // the trap law's leak answer + the statistics getters and counting
    // helpers + print + the tagged concat body + main + _start.
    const wasm = compileOk(
      `fn main() -> i32 { let s = "a\${5}b\${44}"; print(s); return s.len() as i32; }`,
    );
    // +1 on item 125 slice 2 chunk 1's `rho_trap` specification export.
    assert.equal(bodyCount(wasm), 24);
  });

  it("a float interpolation keeps the format-to-string piece path", () => {
    const wasm = compileOk(
      `fn main() -> i32 { let pi: f64 = 1.5; let s = "a\${pi}b"; print(s); return s.len() as i32; }`,
    );
    // The float formatter and its bignum helpers are in; this shape stays on
    // the string-piece path deliberately.
    assert.ok(bodyCount(wasm) >= 15, `float interp module has ${bodyCount(wasm)} bodies`);
  });

  it("a weak field drags rho_weak_drop into the disposal walk", () => {
    // Without the module-dependent weak edge out of rho_drop, the disposal
    // walk would call an excluded helper (the emitter's validation throws).
    const wasm = compileOk(
      `struct N { s: Option[Weak[N]] }` +
        ` fn main() -> i32 {` +
        ` let mut n = N { s: None };` +
        ` n.s = Some(Weak.new(n));` +
        ` n = N { s: None };` +
        ` return 0; }`,
    );
    assert.ok(bodyCount(wasm) > 8, "weak module carries the weak pair");
  });

  it("float intrinsics are instructions, not runtime helpers: no body cost", () => {
    // sqrt/min/copysign/toBits each compile to exactly one wasm instruction
    // on the receiver — the module that uses them carries the same function
    // bodies as the one that does not, and no float-only runtime helper
    // exists to be pulled in.
    const bare = compileOk(`fn main() -> i64 { let x = 2.25; return x.toBits(); }`);
    const withFloat = compileOk(
      `fn main() -> i64 {` +
        ` let x = 2.25;` +
        ` let y = x.sqrt().abs().floor().ceil().trunc().nearest();` +
        ` let z = y.min(3.0).max(1.0).copysign(-1.0);` +
        ` return z.toBits(); }`,
    );
    assert.equal(bodyCount(withFloat), bodyCount(bare));
  });

  it("division by a constant is inlined arithmetic, not a helper call", () => {
    // The multiply-high + shift reduction emits plain scalar IR ops; the
    // reduced modules carry exactly the same function bodies as the
    // plain-division one (leak counter, main, _start).
    const plain = compileOk(`fn main() -> i32 { let a = 1000000; return a / 7 + a % 7; }`);
    const reduced = compileOk(`fn main() -> i32 { let a = 1000000; return a / 1000 + a % 1000; }`);
    assert.equal(bodyCount(reduced), bodyCount(plain));
    const i64 = compileOk(
      `fn main() -> i64 { let a: i64 = 5000000000i64; return a / 1000003i64 + a % 1000003i64; }`,
    );
    assert.equal(bodyCount(i64), bodyCount(plain));
  });
});

describe("emit: unreachable user functions are left out", () => {
  const MAIN = `fn main() -> i32 { let mut s = 0; for i in 0..10 { s += i; } return s; }`;

  it("dead helpers cost nothing: the body count matches the bare module's", () => {
    const plain = compileOk(MAIN);
    let withDead = MAIN;
    for (let i = 0; i < 50; i++) {
      withDead += ` fn unused_${i}(a: i32, b: i32) -> i32 { let t = a * b + ${i}; return t - a; }`;
    }
    assert.equal(bodyCount(compileOk(withDead)), bodyCount(plain));
    // The whole binary stays the same size, too: no type-section entries, no
    // code bodies, nothing.
    assert.equal(compileOk(withDead).length, plain.length);
  });

  it("a dead call chain dies with its root, a live chain inlines away", () => {
    // `helper` is called only from `alsoDead`, which nothing calls: both go.
    const deadChain = compileOk(
      `${MAIN} fn helper(n: i32) -> i32 { return n + 1; }` +
        ` fn alsoDead(a: i32) -> i32 { return helper(a) + helper(a); }`,
    );
    assert.equal(bodyCount(deadChain), bodyCount(compileOk(MAIN)));
    // The same helper reached through a real call is small enough to inline:
    // its body joins main and the standalone function leaves the module, and
    // the second-order dead caller still goes. (Before user-function inlining
    // landed this module carried one extra body — the live helper.)
    const liveChain = compileOk(
      `fn main() -> i32 { let mut s = 0; for i in 0..10 { s += i; } return s + helper(1); }` +
        ` fn helper(n: i32) -> i32 { return n + 1; }` +
        ` fn alsoDead(a: i32) -> i32 { return helper(a) + helper(a); }`,
    );
    assert.equal(bodyCount(liveChain), bodyCount(compileOk(MAIN)));
  });

  it("a small helper whose only call site was inlined leaves the module entirely", () => {
    // The function-count assertion for the inliner: `helper` is below the
    // body budget, its one caller absorbs the mapped body, and no call to it
    // remains — so the module carries exactly the bare main's bodies (leak
    // counter, main, _start). A body-count regression here means the mapped
    // call turned back into a real function.
    const withHelper = compileOk(
      `fn helper(a: i32, b: i32) -> i32 { return a * 3 + b - 1; }` +
        ` fn main() -> i32 { let mut s = 0; for i in 0..10 { s += helper(i, 2); } return s; }`,
    );
    assert.equal(bodyCount(withHelper), bodyCount(compileOk(MAIN)));
    // And the program still computes through the inlined arithmetic.
    const result = compile(
      `fn helper(a: i32, b: i32) -> i32 { return a * 3 + b - 1; }` +
        ` fn main() -> i32 { let mut s = 0; for i in 0..10 { s += helper(i, 2); } return s; }`,
    );
    assert.equal(result.ok, true);
    assert.equal(result.rcVerify?.ok, true);
  });

  it("a closure body stays when its creator is reachable and goes when it is not", async () => {
    const liveSrc = `fn main() -> i32 { let f = fn(x: i32) -> i32 { x + 1 }; return f(1); }`;
    const deadSrc =
      `fn main() -> i32 { return 1; }` +
      ` fn unused() -> i32 { let g = fn(y: i32) -> i32 { y * 2 }; return g(2); }`;
    const bare = compileOk(`fn main() -> i32 { return 1; }`);
    assert.ok(bodyCount(compileOk(liveSrc)) > bodyCount(bare), "the live closure body is in");
    // The dead module's closure body and its funcref-table slot were only
    // reachable through `unused`, so both leave with it.
    assert.equal(bodyCount(compileOk(deadSrc)), bodyCount(bare));
    // And the live module runs correctly through the (possibly compacted) table.
    const result = compile(liveSrc);
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice());
    assert.equal((instance.exports["main"] as () => number)(), 2);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});
