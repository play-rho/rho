import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The bulk copy/fill rewrite's recognition edges (bulkcopy.ts), the branches
 * the accidental coverage of the main suite never walks. The pass turns a
 * bounds-proven counting loop moving bytes between byte collections into one
 * `__rho_bytes_copy` call (memory.copy, with the scalar's own order kept for
 * the one overlap direction memmove would get wrong) and a bounds-proven
 * counting loop storing one loop-invariant byte into one `__rho_bytes_fill`
 * call; every test here pins WHICH side of that law a shape lands on — the
 * helper call appearing (or not) in the IR the pass actually produced — and,
 * where it fires, the run's exact value with zero leaks.
 *
 * What moved with the substrate, and what this file now pins. The rewrite
 * consumes the bounds elision's `_unchecked` names as its proof and sits
 * after the vectorizer, so the firing set follows the substrate's proofs:
 * - the const-bound collection-to-collection row copy never reaches the
 *   rewrite — the vectorizer's byte-view offset windows take the loop
 *   first (the SIMD window pair IS the move; the runtime twins below
 *   still pin the bytes);
 * - the parameter-bounded copy now fires: the bounds step's one-time
 *   prelude renames the per-element checks, the helper takes the size
 *   and offsets at runtime, and its own `n <= 0` early return — the
 *   defensive backstop the legacy spelling could not reach — is now the
 *   reachable zero/negative-iteration law (the negative-bound pins
 *   exercise it, the runs stay exact);
 * - the overlap pair (smear/memmove) stays scalar-checked: the substrate's
 *   bounds pass does not rename the overlap sites (an overlapping
 *   destination breaks the forward-copy order the helper must keep), the
 *   rewrite refuses for lack of the proof, and the checked scalar loop
 *   answers the scalar twin exactly. The slice-window fill FIRES under the
 *   whole-window law: the bounds pass renames the slice window's checks
 *   (the snapshot tie proves the loop against the view's len word), the
 *   rewrite consumes those `_unchecked` names as its proof, and the pin
 *   rides the fired helper beside its exact run.
 */

/** Every runtime call name in the module, through nesting. */
function callsOf(ir: { funcs: Array<{ body: unknown[] }> }): string[] {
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
  for (const fn of ir.funcs) walk(fn.body);
  return out;
}

function compileOk(source: string) {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.ok(result.ir, "expected the lowered IR on the result");
  return result;
}

function fired(source: string): string[] {
  return callsOf(compileOk(source).ir!).filter((name) => name === "__rho_bytes_copy" || name === "__rho_bytes_fill");
}

/** Compile, run main(), return its value and the live-object count. */
async function runMain(source: string): Promise<{ value: number; live: number }> {
  const result = compileOk(source);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => number)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { value, live };
}

/** The std/image-shaped row copy: build two buffers, then
 * `cur[x] = inflated[rowStart + 1 + x]` — the exact idiom the pass targets. */
const rowCopy = (n: number): string => `fn main() -> i32 {
  let mut inflated = Bytes.new();
  let mut k = 0;
  while k < ${2 * n} {
    inflated.push(k as byte);
    k += 1;
  }
  let mut cur = Bytes.new();
  let mut f = 0;
  while f < ${n} {
    cur.push(0);
    f += 1;
  }
  let rowBytes = ${n};
  let rowStart = 0;
  let mut x = 0;
  while x < rowBytes {
    cur[x] = inflated[rowStart + 1 + x];
    x += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < ${n} {
    if cur[j] as i32 != j + 1 {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`;

describe("bulkcopy: the fires", () => {
  it("the std/image row-copy shape rides the vectorizer's byte windows (the rewrite never sees it)", async () => {
    // The const-bound offset copy is the vectorizer's byte-view window
    // shape: the SIMD window pair takes the loop at the vectorizer's slot,
    // before the bulk rewrite's window — the move is the window pair, and
    // the run answers the scalar twin's checksum exactly.
    const source = rowCopy(48);
    assert.deepEqual(fired(source), [], "the bulk rewrite never sees the windowed loop");
    const ir = compileOk(source).ir!;
    const names = callsOf(ir).filter((name) => name.startsWith("rho_simd_bytes_"));
    assert.ok(names.length > 0, "the byte-view windows carry the move");
    const { value, live } = await runMain(source);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("fires with a RUNTIME offset (the invariant atom rides the helper call)", async () => {
    // rowStart is param-derived — the offset form carries a loop-invariant
    // atom, materialized at the call site and added to the data pointer
    // inside the helper. The scalar twin (param-bound, rewrite refused)
    // must agree byte for byte.
    const fire = `fn main() -> i32 {
  let mut inflated = Bytes.new();
  let mut k = 0;
  while k < 128 {
    inflated.push((k * 7) as byte);
    k += 1;
  }
  let mut cur = Bytes.new();
  let mut f = 0;
  while f < 40 {
    cur.push(0);
    f += 1;
  }
  let base: i32 = 17;
  let rowStart = base * 2;
  let rowBytes = 40;
  let mut x = 0;
  while x < rowBytes {
    cur[x] = inflated[rowStart + 1 + x];
    x += 1;
  }
  let mut acc: i64 = 0;
  let mut j = 0;
  while j < 40 {
    acc += cur[j] as i64;
    j += 1;
  }
  acc as i32
}
`;
    const twin = `fn copy(inflated: Bytes, mut cur: Bytes, rowStart: i32, rowBytes: i32) -> i32 {
  let mut x = 0;
  while x < rowBytes {
    cur[x] = inflated[rowStart + 1 + x];
    x += 1;
  }
  let mut acc: i64 = 0;
  let mut j = 0;
  while j < rowBytes {
    acc += cur[j] as i64;
    j += 1;
  }
  acc as i32
}
fn main() -> i32 {
  let mut inflated = Bytes.new();
  let mut k = 0;
  while k < 128 {
    inflated.push((k * 7) as byte);
    k += 1;
  }
  let mut cur = Bytes.new();
  let mut f = 0;
  while f < 40 {
    cur.push(0);
    f += 1;
  }
  let base: i32 = 17;
  return copy(inflated, cur, base * 2, 40);
}
`;
    assert.deepEqual(fired(fire), [], "the const-bound fire shape rides the vectorizer's windows");
    assert.ok(
      callsOf(compileOk(fire).ir!).some((name) => name.startsWith("rho_simd_bytes_")),
      "the byte-view windows carry the move",
    );
    // The twin is parameter-bounded with the runtime offset on its read:
    // the bounds step's prelude renames the read (the `_unchecked` get is
    // in its IR) but the bare-counter write's check stays, so the rewrite
    // refuses the half-proven pair and the checked scalar loop stands —
    // the byte-equality twin is exactly what pins its correctness.
    assert.deepEqual(fired(twin), [], "the half-proven pair refuses the rewrite");
    const { value: fireValue } = await runMain(fire);
    const { value: twinValue } = await runMain(twin);
    assert.equal(fireValue, twinValue, "the runtime-offset move must be byte-exact");
  });

  it("fires the for-range equal-offset copy spelling (one build loop per receiver)", async () => {
    const source = `fn main() -> i32 {
  let mut a = Bytes.new();
  let mut k = 0;
  while k < 40 {
    a.push(k as byte);
    k += 1;
  }
  let mut b = Bytes.new();
  let mut m = 0;
  while m < 40 {
    b.push(0);
    m += 1;
  }
  for i in 0..40 {
    b[i] = a[i];
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 40 {
    if b[j] as i32 != j {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`;
    assert.deepEqual(fired(source), ["__rho_bytes_copy"]);
    const { value, live } = await runMain(source);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("fires the non-constant fill over Bytes and Array[byte]", async () => {
    const bytesFill = `fn main() -> i32 {
  let mut b = Bytes.new();
  let mut k = 0;
  while k < 32 {
    b.push(0);
    k += 1;
  }
  let v: i32 = 200;
  let mut i = 0;
  while i < 32 {
    b[i] = v;
    i += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 32 {
    if b[j] as i32 != 200 {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`;
    const arrayFill = `fn main() -> i32 {
  let mut a: Array[byte] = Array.new();
  let mut k = 0;
  while k < 32 {
    a.push(0);
    k += 1;
  }
  let v: i32 = 77;
  let mut i = 0;
  while i < 32 {
    a.set(i, v as byte);
    i += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 32 {
    if a.get(j) as i32 != 77 {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`;
    for (const [name, source] of [["bytes", bytesFill], ["array", arrayFill]] as const) {
      assert.deepEqual(fired(source), ["__rho_bytes_fill"], `${name} fill must fire`);
      const { value, live } = await runMain(source);
      assert.equal(value, 0, `${name} fill must paint every slot`);
      assert.equal(live, 0);
    }
  });

  it("keeps the value's low byte only (the store8 law is memory.fill's own)", async () => {
    const source = `fn main() -> i32 {
  let mut b = Bytes.new();
  let mut k = 0;
  while k < 8 {
    b.push(0);
    k += 1;
  }
  let v: i32 = 511;
  let mut i = 0;
  while i < 8 {
    b[i] = v;
    i += 1;
  }
  return b[0] as i32;
}
`;
    assert.deepEqual(fired(source), ["__rho_bytes_fill"]);
    const { value } = await runMain(source);
    assert.equal(value, 255);
  });
});

describe("bulkcopy: overlap equals the scalar twin", () => {
  it("the smear direction (dst above src, overlapping) runs the checked scalar loop and propagates in place", async () => {
    // buf[i + 2] = buf[i] over 0..9: the ascending scalar loop rewrites the
    // tail into 0,1,0,1,... — memmove would give 0,1,0,1,2,3,4,5,6,7. The
    // legacy pipeline fired the helper (which reproduces the scalar's smear
    // byte for byte); the substrate's bounds pass does not rename the
    // overlap sites yet (the flip slice's named residue — the Bytes write
    // renames), so the rewrite refuses for lack of the `_unchecked` proof
    // and the checked scalar loop stands — its answer IS the smear.
    const source = `fn main() -> i32 {
  let mut buf = Bytes.new();
  let mut k = 0;
  while k < 10 {
    buf.push(k as byte);
    k += 1;
  }
  let mut i = 0;
  while i < 8 {
    buf[i + 2] = buf[i];
    i += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 10 {
    if buf[j] as i32 != j % 2 {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`;
    assert.deepEqual(fired(source), [], "the rewrite refuses: no `_unchecked` proof over the overlap sites");
    const { value } = await runMain(source);
    assert.equal(value, 0);
  });

  it("the memmove direction (dst below src, overlapping) runs the checked scalar loop and reads originals", async () => {
    // Same residue as the smear twin: the overlap pair keeps its checks
    // under the substrate, the rewrite refuses, and the scalar loop's
    // answers are the originals-reading order exactly.
    const source = `fn main() -> i32 {
  let mut buf = Bytes.new();
  let mut k = 0;
  while k < 10 {
    buf.push(k as byte);
    k += 1;
  }
  let mut i = 0;
  while i < 8 {
    buf[i] = buf[i + 2];
    i += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 10 {
    let want: i32 = if j < 8 { j + 2 } else { j };
    if buf[j] as i32 != want {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`;
    assert.deepEqual(fired(source), [], "the rewrite refuses: no `_unchecked` proof over the overlap sites");
    const { value } = await runMain(source);
    assert.equal(value, 0);
  });
});

describe("bulkcopy: the refusals are silent and exact", () => {
  it("a parameter-bounded copy fires through the one-time prelude (the size rides the helper call)", async () => {
    // The legacy counting law refused the parameter bound; the substrate's
    // bounds step proves the loop with its one-time prelude (the
    // min-length decision chain preserving the first-trapping-site law)
    // and renames the checks, so the rewrite fires the helper with the
    // size and offsets at runtime — the same proof shape the runtime-
    // offset fire's twin carries above. The value-neutral padding keeps
    // `copy` past the inliner's body budget: the pin names the fire in
    // copy's own parameter-bounded body, and an unspliced callee keeps
    // that shape stable.
    const source = `fn copy(mut dst: Bytes, src: Bytes, n: i32) -> i64 {
  let mut i = 0;
  while i < n {
    dst[i] = src[i];
    i += 1;
  }
  let mut s: i64 = 0;
  let mut j = 0;
  while j < n {
    s += dst[j] as i64;
    j += 1;
  }
  let mut pad = 0;
  let mut k = 0;
  while k < n {
    pad += k * 5 - k * 3 - k - k;
    pad -= k * 5 - k * 3 - k - k;
    k += 1;
  }
  let mut pad2 = 0;
  let mut k2 = 0;
  while k2 < n {
    pad2 += k2 * 7 - k2 * 4 - k2 - k2 - k2;
    pad2 -= k2 * 7 - k2 * 4 - k2 - k2 - k2;
    k2 += 1;
  }
  s + pad + pad2
}
fn main() -> i32 {
  let mut a = Bytes.new();
  let mut b = Bytes.new();
  let mut k = 0;
  while k < 16 {
    a.push(k as byte);
    b.push(0);
    k += 1;
  }
  let s = copy(b, a, 16);
  if s == 120i64 {
    return 0;
  }
  return 1;
}
`;
    assert.deepEqual(fired(source), ["__rho_bytes_copy"], "the prelude's renames are the proof the rewrite consumes");
    const { value, live } = await runMain(source);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("a body with another call refuses (side effects are not a copy)", async () => {
    const source = `fn touch(mut b: Bytes, i: i32) -> i32 {
  b[i] = b[i];
  return 0;
}
fn main() -> i32 {
  let mut buf = Bytes.new();
  let mut k = 0;
  while k < 8 {
    buf.push(k as byte);
    k += 1;
  }
  let mut i = 0;
  while i < 8 {
    buf[i] = buf[i];
    touch(buf, i);
    i += 1;
  }
  return 0;
}
`;
    // The loop body carries a second call: the flat-body law refuses.
    assert.deepEqual(fired(source), []);
  });

  it("a counter read after the loop refuses (the step write is dropped)", async () => {
    const source = `fn main() -> i32 {
  let mut a = Bytes.new();
  let mut b = Bytes.new();
  let mut k = 0;
  while k < 12 {
    a.push(k as byte);
    b.push(0);
    k += 1;
  }
  let mut i = 0;
  while i < 12 {
    b[i] = a[i];
    i += 1;
  }
  return i;
}
`;
    // The counter's final value is observable: the dead-outside law refuses.
    assert.deepEqual(fired(source), []);
  });

  it("a counter starting above zero refuses (the touched range is not [off, off + n))", async () => {
    const source = `fn main() -> i32 {
  let mut buf = Bytes.new();
  let mut k = 0;
  while k < 16 {
    buf.push(k as byte);
    k += 1;
  }
  let mut i = 2;
  while i < 12 {
    buf[i] = buf[i];
    i += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 16 {
    if buf[j] as i32 != j {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`;
    assert.deepEqual(fired(source), []);
    const { value } = await runMain(source);
    assert.equal(value, 0);
  });
});

describe("bulkcopy: zero iterations never trap", () => {
  it("a zero-bound copy and fill run nothing and move nothing", async () => {
    const source = `fn main() -> i32 {
  let mut a = Bytes.new();
  let mut b = Bytes.new();
  a.push(7);
  b.push(9);
  let mut i = 0;
  while i < 0 {
    b[i] = a[i];
    i += 1;
  }
  let mut j = 0;
  while j < 0 {
    a[j] = 1;
    j += 1;
  }
  return a[0] * 10 + b[0];
}
`;
    const { value, live } = await runMain(source);
    assert.equal(value, 79);
    assert.equal(live, 0);
  });

  it("a negative-bound copy and fill fire with the size clamped at the helper (zero iterations, exact)", async () => {
    // The substrate's rewrite takes the negation-temp bound and hands the
    // size to the helper at runtime, where the helpers' own n <= 0 early
    // return — the defensive backstop the legacy spelling could not reach
    // — is now the reachable negative-size law: the helper returns before
    // any address computation touches memory, exactly the scalar loop's
    // zero iterations. The run must be the scalar's: nothing moved,
    // nothing trapped, nothing leaked.
    const negCopy = `fn main() -> i32 {
  let mut a = Bytes.new();
  let mut b = Bytes.new();
  a.push(7);
  b.push(9);
  let mut i = 0;
  while i < -3 {
    b[i] = a[i];
    i += 1;
  }
  return a[0] * 10 + b[0];
}
`;
    assert.deepEqual(fired(negCopy), ["__rho_bytes_copy"], "the rewrite fires; the helper's n <= 0 return clamps");
    const { value: copyValue, live: copyLive } = await runMain(negCopy);
    assert.equal(copyValue, 79, "the copy ran zero iterations: both slots untouched");
    assert.equal(copyLive, 0);

    const negFill = `fn main() -> i32 {
  let mut b = Bytes.new();
  b.push(9);
  let mut i = 0;
  while i < -3 {
    b[i] = 5;
    i += 1;
  }
  return b[0];
}
`;
    assert.deepEqual(fired(negFill), [], "the fill's own recognition still refuses the negation-temp bound");
    const { value: fillValue, live: fillLive } = await runMain(negFill);
    assert.equal(fillValue, 9, "the fill ran zero iterations: the slot is untouched");
    assert.equal(fillLive, 0);
  });
});

describe("bulkcopy: strides refuse, the scalar loop stands", () => {
  it("a stride-2 index (coef 2) refuses silently and moves exactly the even slots", async () => {
    // b[i * 2] = a[i] over i in [0, 6): the set's index form carries
    // coefficient 2, not the law's exact 1 — the pass refuses and the
    // checked scalar loop runs, so only the even slots are written.
    const source = `fn main() -> i32 {
  let mut a = Bytes.new();
  let mut b = Bytes.new();
  let mut k = 0;
  while k < 12 {
    a.push((k + 1) as byte);
    b.push(0);
    k += 1;
  }
  let mut i = 0;
  while i < 6 {
    b[i * 2] = a[i];
    i += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 12 {
    let want: i32 = if j % 2 == 0 { j / 2 + 1 } else { 0 };
    if b[j] as i32 != want {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`;
    assert.deepEqual(fired(source), [], "a stride-2 index must not fire");
    const { value, live } = await runMain(source);
    assert.equal(value, 0, "the scalar loop moved exactly the even slots, byte for byte");
    assert.equal(live, 0);
  });

  it("a stride-2 step (counter + 2) refuses silently and writes exactly the even slots", async () => {
    // The step must be counter + 1; `i += 2` walks [0, 2, 4, ...], which the
    // rewrite's [off, off + n) touched range would mis-copy. The pass
    // refuses and the scalar loop's own byte order stands.
    const source = `fn main() -> i32 {
  let mut a = Bytes.new();
  let mut b = Bytes.new();
  let mut k = 0;
  while k < 12 {
    a.push((k + 1) as byte);
    b.push(0);
    k += 1;
  }
  let mut i = 0;
  while i < 12 {
    b[i] = a[i];
    i += 2;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 12 {
    let want: i32 = if j % 2 == 0 { j + 1 } else { 0 };
    if b[j] as i32 != want {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`;
    assert.deepEqual(fired(source), [], "a stride-2 step must not fire");
    const { value, live } = await runMain(source);
    assert.equal(value, 0, "the scalar loop wrote exactly the even slots, byte for byte");
    assert.equal(live, 0);
  });
});

describe("bulkcopy: slice windows", () => {
  /** The 4 KB paint over a byte view whose bounds the analysis proves. */
  const sliceFill = (n: number): string => `fn main() -> i32 {
  let mut buf = Bytes.new();
  let mut k = 0;
  while k < ${n + 16} { buf.push(1); k += 1; }
  let mut s = buf[16..16 + ${n}];
  let n2 = s.len();
  let paint: i32 = 7;
  let mut i = 0;
  while i < n2 { s[i] = paint; i += 1; }
  let mut bad = 0;
  let mut j = 0;
  while j < ${n} {
    if s[j] as i32 != 7 { bad += 1; }
    if buf[16 + j] as i32 != 7 { bad += 1; }
    j += 1;
  }
  let mut head = 0;
  while head < 16 {
    if buf[head] as i32 != 1 { bad += 1; }
    head += 1;
  }
  return bad;
}
`;

  it("the 4 KB fill over a byte view fires through the renamed slice window (one memory.fill)", async () => {
    // The whole-window law renames the slice window's checks: the bounds
    // pass proves the fill loop against the view's own len word (the
    // snapshot tie; the stability stretch starts at the length read, so
    // the paint loop's window is the view's own), and the rewrite consumes
    // those `_unchecked` names as its proof — the loop becomes one
    // `__rho_bytes_fill` call. The run must stay byte-exact: every window
    // byte painted, nothing outside it.
    const source = sliceFill(4096);
    assert.deepEqual(fired(source), ["__rho_bytes_fill"], "the renamed slice window is the fill's proof");
    const { value, live } = await runMain(source);
    assert.equal(value, 0, "every window byte painted exactly, the buffer outside untouched");
    assert.equal(live, 0);
  });

  it("fires the mixed shape: a view copies into a collection receiver (one memory.copy each way)", async () => {
    const n = 64;
    const source = `fn main() -> i32 {
  let mut src = Bytes.new();
  let mut k = 0;
  while k < ${n + 4} { src.push(k as byte); k += 1; }
  let mut dst = Bytes.new();
  let mut f = 0;
  while f < ${n} { dst.push(255); f += 1; }
  let a = src[2..2 + ${n}];
  let n2 = a.len();
  let mut i = 0;
  while i < n2 { dst.setUnchecked(i, a.getUnchecked(i)); i += 1; }
  let mut bad = 0;
  let mut j = 0;
  while j < ${n} {
    if dst[j] as i32 != j + 2 { bad += 1; }
    j += 1;
  }
  return bad;
}
`;
    assert.deepEqual(fired(source), ["__rho_bytes_copy"], "collection <- slice is the same one-call rewrite");
    const { value, live } = await runMain(source);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("fires view <- view through the unchecked hatch (the hatch leaves no trap promise to keep)", async () => {
    const n = 48;
    const source = `fn main() -> i32 {
  let mut src = Bytes.new();
  let mut k = 0;
  while k < 64 { src.push(k as byte); k += 1; }
  let mut dst = Bytes.new();
  let mut f = 0;
  while f < ${n} { dst.push(255); f += 1; }
  let a = src[3..3 + ${n}];
  let mut b = dst[0..${n}];
  let mut i = 0;
  while i < ${n} { b.setUnchecked(i, a.getUnchecked(i)); i += 1; }
  let mut bad = 0;
  let mut j = 0;
  while j < ${n} {
    if b[j] as i32 != j + 3 { bad += 1; }
    j += 1;
  }
  return bad;
}
`;
    assert.deepEqual(fired(source), ["__rho_bytes_copy"]);
    const { value, live } = await runMain(source);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("keeps the scalar loop when the view's words move inside the body (a rebind)", async () => {
    const n = 32;
    // The rebind spells through a helper returning a view (a second root
    // view of an outer binding refuses inside a loop — the loop rule), so
    // the moving-bound shape is exactly `s = pick(...)` inside the body: the
    // groupInit into the view slot is a write the recognition's write-set
    // sees.
    const source = `fn pick(a: Slice[byte], b: Slice[byte], t: i32) -> Slice[byte] {
  if t == 0 { a } else { b }
}
fn main() -> i32 {
  let mut buf = Bytes.new();
  let mut k = 0;
  while k < ${n + 16} { buf.push(1); k += 1; }
  let mut other = Bytes.new();
  let mut g = 0;
  while g < ${n} { other.push(9); g += 1; }
  let v = other[0..${n}];
  let v1 = v;
  let v2 = v[0..${n}];
  let mut s = buf[16..16 + ${n}];
  let n2 = s.len();
  let paint: i32 = 7;
  let mut i = 0;
  while i < n2 {
    s[i] = paint;
    if i == 4 { s = pick(v1, v2, 1); }
    i += 1;
  }
  return s[0] as i32;
}
`;
    assert.deepEqual(fired(source), [], "a view whose words move inside the loop keeps its element loop");
    const { value, live } = await runMain(source);
    // After the rebind `s` views `other`, whose slot 0 holds 9; the five
    // writes before the rebind landed in `buf`'s window (the first view).
    assert.equal(value, 9, "the scalar semantics: the rebinding view's own slot 0");
    assert.equal(live, 0);
  });

  it("keeps the checked spelling element-wise (the unchecked names ARE the proof)", async () => {
    // A bound the analysis cannot pin to the view's length keeps the checks,
    // and the checks refuse the rewrite exactly as a checked collection loop
    // does.
    const n = 32;
    const source = `fn paint(data: Bytes, start: i32, len: i32) -> i32 {
  let mut s = data[start..start + len];
  let mut i = 0;
  while i < len { s[i] = 7; i += 1; }
  return s[0] as i32;
}
fn main() -> i32 {
  let mut buf = Bytes.new();
  let mut k = 0;
  while k < 64 { buf.push(1); k += 1; }
  paint(buf, 8, 16)
}
`;
    assert.deepEqual(fired(source), [], "a parameter-bound window keeps its checks and its loop");
    const { value, live } = await runMain(source);
    assert.equal(value, 7);
    assert.equal(live, 0);
  });
});
