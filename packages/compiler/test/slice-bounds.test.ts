import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
} from "../src/index.js";
import type { IrModule } from "../src/ir.js";

/**
 * Bounds elision over slice receivers (bounds.ts's slice law). A `Slice[T]`
 * view is an anonymous value struct — three function-local words with no
 * alias — so the view's len word cannot change under a call the way a heap
 * collection's can, and the counting-loop proof admits it as a bound. The
 * elided shape is not a call rename (the slice check is inline IR, not a
 * runtime helper): the pass DELETES the check group — the len word read, the
 * two compares, the trap branch — for bare-counter, pre-step sites, leaving
 * the `*_unchecked` access the lowering already emitted. These tests pin the
 * deletion through the IR (no trap call inside the loop) and the behavior
 * through real runs, and pin every refusal the law keeps: a rebound view, a
 * foreign index, a post-step site (the pre-step gate the counting law now
 * shares with the interval analysis), and the condition-spelled bound the
 * slice law does not recognize yet.
 */

/** __rho_trap calls inside `while` bodies of the module (loop-borne checks). */
function loopTrapCalls(ir: NonNullable<ReturnType<typeof compile>["ir"]>): number {
  let n = 0;
  const walk = (instrs: any[], inLoop: boolean): void => {
    for (const instr of instrs) {
      if (instr.k === "call" && instr.func === "__rho_trap" && inLoop) n += 1;
      else if (instr.k === "if") {
        walk(instr.then, inLoop);
        walk(instr.else, inLoop);
      } else if (instr.k === "while") {
        walk(instr.condInstrs, true);
        walk(instr.body, true);
      } else if (instr.k === "blockScope") {
        walk(instr.body, inLoop);
      }
    }
  };
  for (const fn of ir.funcs) walk(fn.body, false);
  return n;
}

function allCalls(ir: IrModule): string[] {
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

/** Compile with the standard assertions and return the IR. */
function compileOk(source: string): NonNullable<ReturnType<typeof compile>["ir"]> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.ir);
  return result.ir;
}

/** Compile with the standard assertions and run main, catching traps. */
async function run(
  source: string,
): Promise<{ ret: unknown; trapped: boolean; live: number; kind: number; index: number; length: number }> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.ir);
  assert.equal(result.rcVerify?.ok, true, "RC balance must verify");
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  let ret: unknown;
  let trapped = false;
  try {
    ret = (instance.exports["main"] as () => unknown)();
  } catch {
    trapped = true;
  }
  const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
  return {
    ret,
    trapped,
    live: (instance.exports["__rho_live_objects"] as () => number)(),
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
  };
}

/** Four-element array, a window over it, the view binding and its bound. */
const SETUP = `fn main() -> i32 {
  let a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let s = a[0..4];
  let n = s.len();
  let mut i = 0;
`;

describe("slice bounds: the counting law elides the view's own check", () => {
  it("a gap-spelled user while deletes every check group and computes the same values", async () => {
    const src = `${SETUP
    }  let mut acc = 0;
  while i < n {
    acc += s[i];
    i += 1;
  }
  acc
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the loop's check group must be gone");
    assert.ok(allCalls(ir).some((n) => n.startsWith("rho_array_get_unchecked")), "the unchecked read remains");
    const r = await run(src);
    assert.equal(r.ret, 9, "3 + 1 + 4 + 1");
    assert.equal(r.trapped, false);
    assert.equal(r.live, 0);
  });

  it("a write site deletes its check group and the write lands", async () => {
    const src = `${SETUP
    }  while i < n {
    s[i] = s[i] + 10;
    i += 1;
  }
  s[0] * 1000 + s[3]
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "read and write check groups must be gone");
    const r = await run(src);
    assert.equal(r.ret, 13011, "the writes are visible through the owner array");
    assert.equal(r.live, 0);
  });

  it("the GVN-shared shape (three sites, one folded negative compare) deletes all groups", async () => {
    // constprop's block-local GVN folds the identical negative-index compares
    // of consecutive check groups into one; the matcher accepts the shared
    // compare (its producer chases to lt(counter, 0)) and the external-reader
    // gate releases the earliest group once the sharing groups are gone.
    const src = `${SETUP
    }  let mut acc = 0;
  while i < n {
    s[i] = s[i] * 2;
    acc += s[i];
    i += 1;
  }
  acc * 10 + s[0]
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "all three check groups must be gone");
    const r = await run(src);
    assert.equal(r.ret, 186, "doubled window 6+2+8+2 = 18, x10 + the doubled s[0]=6");
    assert.equal(r.live, 0);
  });

  it("for-in over a view elides the implicit element check", async () => {
    const src = `fn sum(v: Slice[i32]) -> i32 {
  let mut t = 0;
  for x in v { t += x; }
  t
}
fn main() -> i32 {
  let a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  sum(a[0..4])
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the for-in element check must be gone");
    const r = await run(src);
    assert.equal(r.ret, 9);
    assert.equal(r.live, 0);
  });

  it("a view parameter roots the law the same way a local does", async () => {
    const src = `fn doubled(v: Slice[i32]) -> i32 {
  let n = v.len();
  let mut i = 0;
  let mut acc = 0;
  while i < n {
    acc += v[i] * 2;
    i += 1;
  }
  acc
}
fn main() -> i32 {
  let a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  doubled(a[1..4])
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the parameter view's check must be gone");
    const r = await run(src);
    assert.equal(r.ret, 12, "(1 + 4 + 1) x 2");
    assert.equal(r.live, 0);
  });

  it("a foreign call taking the view does NOT refuse the law (a view is a value)", async () => {
    // The heap law refuses every foreign call in the body: a call could
    // reach the collection through an alias and change its length. A view's
    // words are function-local copies — a callee receives copies, cannot
    // write back (returns are refused) and cannot change the window — so
    // the slice law keeps the proof. This pin is the soundness contrast.
    const src = `fn take(v: Slice[i32]) -> i32 {
  let mut t = 0;
  for x in v { t += x; }
  t
}
${SETUP}
  let mut acc = 0;
  while i < n {
    acc += s[i] + take(s);
    i += 1;
  }
  acc
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the view's check must survive the foreign call");
    const r = await run(src);
    assert.equal(r.ret, 45, "each iteration: s[i] + 9 summed over 3,1,4,1");
    assert.equal(r.live, 0);
  });

  it("a byte view and an i64 view elide through their own slot helpers", async () => {
    const bytes = `fn main() -> i32 {
  let b = Bytes.new();
  b.push(10); b.push(20); b.push(30);
  let w = b[0..3];
  let n = w.len();
  let mut i = 0;
  let mut acc = 0;
  while i < n {
    acc += w[i] as i32;
    i += 1;
  }
  acc
}
`;
    assert.equal(loopTrapCalls(compileOk(bytes)), 0, "the byte view's check must be gone");
    const rb = await run(bytes);
    assert.equal(rb.ret, 60);
    assert.equal(rb.live, 0);

    const wide = `fn main() -> i64 {
  let a: Array[i64] = Array.new();
  a.push(1); a.push(2); a.push(3);
  let w = a[0..3];
  let n = w.len();
  let mut i = 0;
  let mut acc: i64 = 0;
  while i < n {
    acc += w[i];
    i += 1;
  }
  acc
}
`;
    assert.equal(loopTrapCalls(compileOk(wide)), 0, "the i64 view's check must be gone");
    const rw = await run(wide);
    assert.equal(rw.ret, 6n);
    assert.equal(rw.live, 0);
  });

  it("a nested loop's site on the outer counter elides under the outer proof", async () => {
    const src = `${SETUP
    }  let mut acc = 0;
  let mut j = 0;
  while i < n {
    while j < 2 {
      acc += s[i];
      j += 1;
    }
    i += 1;
  }
  acc * 100 + j
}
`;
    const ir = compileOk(src);
    assert.equal(loopTrapCalls(ir), 0, "the outer counter bounds the nested site");
    const r = await run(src);
    assert.equal(r.ret, 602, "s[0] twice (inner runs only while j < 2), x100 with j at 2");
    assert.equal(r.live, 0);
  });
});

describe("slice bounds: the refusals keep the check (and the trap)", () => {
  it("a post-step site keeps its check and traps at the view's edge", async () => {
    // The counting law's pre-step gate (shared with the interval analysis):
    // the step may have run before the second site, and its observed value
    // reaches the bound itself. The pre-step first site still elides.
    const src = `${SETUP
    }  let mut acc = 0;
  while i < n {
    acc += s[i];
    i += 1;
    acc += s[i];
  }
  acc
}
`;
    const names = allCalls(compileOk(src));
    assert.ok(names.some((n) => n.startsWith("rho_array_get_unchecked")), "the pre-step get elides");
    const r = await run(src);
    assert.equal(r.trapped, true, "the post-step get must trap at s[4]");
    assert.equal(r.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(r.index, 4);
    assert.equal(r.length, 4);
  });

  it("a rebound view binding inside the loop keeps every check", async () => {
    // The one writer the value semantics cannot excuse: rebinding the view
    // slot changes the words every later site reads. The re-slice (which
    // moves nothing) is the legal rebinding spelling; after it the window
    // holds two elements and the check at s[2] MUST fire — the trap twin
    // proves the kept check is the live one.
    const src = `fn main() -> i32 {
  let a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let mut s = a[0..4];
  let n = s.len();
  let mut i = 0;
  let mut acc = 0;
  while i < n {
    acc += s[i];
    if i == 0 { s = s[0..2]; }
    i += 1;
  }
  acc
}
`;
    const ir = compileOk(src);
    assert.ok(loopTrapCalls(ir) > 0, "the rebound view keeps its checks");
    const r = await run(src);
    assert.equal(r.trapped, true);
    assert.equal(r.index, 2);
    assert.equal(r.length, 2);
  });

  it("a foreign index (the counter minus one) keeps its check", async () => {
    const src = `${SETUP
    }  let mut acc = 0;
  while i < n {
    acc += s[i - 1];
    i += 1;
  }
  acc
}
`;
    assert.ok(loopTrapCalls(compileOk(src)) > 0, "s[i - 1] is not the bare counter");
  });

  it("the condition-spelled bound keeps its checks (the slice law's documented v1 refusal)", async () => {
    const src = `fn main() -> i32 {
  let a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let s = a[0..4];
  let mut i = 0;
  let mut acc = 0;
  while i < s.len() {
    acc += s[i];
    i += 1;
  }
  acc
}
`;
    assert.ok(loopTrapCalls(compileOk(src)) > 0, "while i < s.len() is a future lane's shape");
    const r = await run(src);
    assert.equal(r.ret, 9);
  });

  it("a site outside any proven loop keeps its check", async () => {
    const src = `fn main() -> i32 {
  let a: Array[i32] = Array.new();
  a.push(3); a.push(1); a.push(4); a.push(1);
  let s = a[0..4];
  s[2]
}
`;
    // The creation check and the bare s[2] check are both top-level: two
    // trap calls, neither loop-borne.
    const total = allCalls(compileOk(src)).filter((n) => n === "__rho_trap").length;
    assert.ok(total >= 2, "no counting proof, no deletion");
    const r = await run(src);
    assert.equal(r.ret, 4);
  });
});
