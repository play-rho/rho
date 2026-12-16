import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compile, instantiateRho } from "../src/index.js";
/** The hoist annotations anywhere in a function body, counted. */
function countHoisted(body) {
    let n = 0;
    const walk = (instrs) => {
        for (const instr of instrs) {
            if (instr.k === "call") {
                if (instr.hoistedLen !== undefined || instr.hoistedPtr !== undefined)
                    n++;
            }
            else if (instr.k === "if") {
                walk(instr.then);
                walk(instr.else);
            }
            else if (instr.k === "while") {
                walk(instr.condInstrs);
                walk(instr.body);
            }
            else if (instr.k === "blockScope") {
                walk(instr.body);
            }
        }
    };
    walk(body);
    return n;
}
/** Compile a program and hand back main's body (ok and RC-verified). */
function mainBody(source) {
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; "));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    return result.ir.funcs.find((f) => f.name === "main").body;
}
describe("loop-invariant access hoisting", () => {
    it("a summing loop over a locally built array hoists its sites", () => {
        // The canonical shape: the build loop pins the length, the read loop
        // cannot change any header (gets only, no calls but the runtime reads),
        // so both sites annotate.
        const body = mainBody(`fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}
`);
        assert.ok(countHoisted(body) >= 1, "the read loop's get carries a hoist annotation");
    });
    it("a user-facing setUnchecked refuses the hoist for its whole loop", () => {
        // The soundness gate: an unchecked store can write anywhere inside the
        // sandbox — including the hoisted header words themselves — so one wild
        // set in the loop refuses the hoist for every site in that loop.
        const body = mainBody(`fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    a.setUnchecked(j, s);
    s += a.get(j);
    j += 1;
  }
  s
}
`);
        assert.equal(countHoisted(body), 0, "the wild set refuses the loop's hoist");
    });
    it("a user-facing bytes setUnchecked refuses the hoist for its whole loop", () => {
        // The same gate on the Bytes spelling: b.setUnchecked(i, v) lowers to
        // the same unchecked store name a bounds.ts rename produces, so the
        // header-neutrality scan cannot tell it apart from a wild Array store
        // — and refuses the loop the same way.
        const body = mainBody(`fn main() -> i32 {
  let n = 100;
  let mut b = bytes_new();
  let mut i = 0;
  while i < n {
    b.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    b.setUnchecked(j, s);
    s += b.get(j);
    j += 1;
  }
  s
}
`);
        assert.equal(countHoisted(body), 0, "the wild bytes set refuses the loop's hoist");
    });
    it("a foreign call in the loop refuses the hoist", () => {
        // A call may allocate, grow a buffer, or drop the receiver — every
        // header word is suspect after one, so the loop keeps per-access loads.
        // The call must survive to the hoist scan: the inliner folds small
        // direct calls (a len-only helper disappears into rho_array_len_b,
        // leaving the loop legitimately clean) and self-recursion rides the
        // tail-call rewrite, so the callee here is past the 30-instruction
        // static body budget — three loops of its own the pass cannot fold.
        const body = mainBody(`fn touch(x: Array[i32], k: i32) -> i32 {
  let mut t = 0;
  let mut i = 0;
  while i < 8 {
    t += i * k;
    i += 1;
  }
  while i < 16 {
    t += i + k;
    i += 1;
  }
  while i < 24 {
    t += i - k;
    i += 1;
  }
  t + x.len() as i32
}
fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += touch(a, j) + a.get(j);
    j += 1;
  }
  s
}
`);
        assert.equal(countHoisted(body), 0, "the call refuses the loop's hoist");
    });
    it("a compound index assignment in a loop compiles and refuses the hoist on its loop-variant receiver temp", () => {
        // `a[i] += 1` lowers the receiver to a dup into a fresh temp INSIDE the
        // loop; hoisting that temp's header words before the loop reads a local
        // the balance verifier sees as uninitialized. The scan must count the
        // dup (every dst write) as a write, so the compound form's loop keeps
        // per-access header loads — while the same read loop over an outer
        // local (the next loop) still hoists.
        const body = mainBody(`fn main() -> i32 {
  let n = 100;
  let mut a: Array[i32] = array_new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  let mut k = 0;
  while k < n {
    a[k] += 1;
    k += 1;
  }
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a[j];
    j += 1;
  }
  s
}
`);
        assert.ok(countHoisted(body) >= 1, "the plain-read loop over the outer local still hoists");
    });
    it("a compound index assignment is exact at every width and element kind", async () => {
        // The value law behind the lowering: `a[i] op= v` is exactly
        // `a.set(i, a.get(i) op v)` — pinned here for i64 element arithmetic
        // and byte masking, inside loops (the shape that tripped the hoist).
        const run = async (source) => {
            const result = compile(source);
            assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; "));
            assert.ok(result.rcVerify?.ok, "RC balance must verify");
            const instance = await instantiateRho(result.wasm.slice());
            return instance.exports.main();
        };
        assert.equal(String(await run(`fn main() -> i64 {
  let mut a: Array[i64] = array_new();
  a.push(5);
  a.push(6);
  let mut i = 0;
  while i < 2 {
    a[i] *= a[i];
    i += 1;
  }
  a[0] + a[1]
}`)), "61", "i64 element squares itself in place");
        assert.equal(String(await run(`fn main() -> i32 {
  let mut v: Array[i32] = array_new();
  v.push(90);
  v.push(7);
  v[1] -= 2;
  v[0] += v[1];
  return v[0] * 100 + v[1];
}`)), "9505", "i32 compound subtract and a cross-element add stay exact");
        // The Bytes flavor: `b[i] op= v` is exactly `b.set(i, b.get(i) op v)` —
        // the read answers i32, the store keeps the low eight bits, and the
        // receiver is borrowed for the read and consumed by the write-back, so
        // the loop-carried shape that tripped the array hoist must stay exact
        // (and leak-free) here too: 250 + 8 stores 2, 10 + 8 stores 18.
        assert.equal(String(await run(`fn main() -> i32 {
  let mut b = bytes_new();
  b.push(250);
  b.push(10);
  let mut i = 0;
  while i < 2 {
    b[i] += 8;
    i += 1;
  }
  b[0] * 100 + b[1]
}`)), "218", "Bytes compound add wraps at the byte edge in a loop");
    });
});
//# sourceMappingURL=hoist.test.js.map