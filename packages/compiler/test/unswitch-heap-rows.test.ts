import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrModule } from "../src/ir.js";

/**
 * Loop unswitching's fresh-row law (unswitch.ts) against the RC leak it
 * cured, pinned end to end. A loop whose body declares a heap local and
 * reassigns a loop-carried one (`let mut out = ...; ...; z = out;`) with a
 * provable trip >= 2 and a hoistable invariant branch unswitches into two
 * sibling loop copies. When the copies SHARED the body's declared row, the
 * second-walked copy's row never joined its frame's slot list (rc-insert
 * homes a slot once per function walk), so that copy's per-iteration
 * frame-end release was lost: one leaked array per pass of the second copy
 * — live == reps at exit for reps >= 2, clean at reps == 1 (the trip law
 * refused to unswitch a one-iteration loop, so the poisoned shape never
 * built). The cure mints each copy its own rows; every program here
 * compiles through the real pipeline at every optimization level, runs
 * in-process, and must end with ZERO live objects.
 *
 * The controls pin the OTHER side of the law so a future rewrite cannot
 * over-drop: a call-result reassignment (`z = pick(n)`, matched or bare)
 * never leaked on this shape — the call's result moves straight into the
 * carrier — and must stay at zero, not merely at "fewer than reps".
 *
 * The structural pin reads the cure's own fingerprint (each copy's rows
 * carry the copy suffix in their debug names): the shape must still
 * unswitch, or the behavioral pins pass vacuously.
 *
 * The struct-element face: the same carried-reassignment shape over a
 * `value struct` element type leaks through the GROUP carrier the
 * legalization spells for struct traffic — the minting cure above
 * remaps the rows the body declares, but the row the legalization
 * re-initializes in BOTH sibling copies (`storeLocal` of the carrier in
 * each arm) homes once per function walk in rc-insert, and the second
 * arm's stores lost the frame-end release: one live object at exit for
 * every reps >= 2, clean at reps == 1 and at the none/size levels (the
 * unswitch is the only sibling-scope producer this shape meets). The
 * deep cure is rc-insert's own homing derivation — a slot is homed once
 * some frame ON THE STACK lists it, so a popped home never blocks the
 * sibling's re-homing (the class note
 * `lab/notes/rc-unswitch-sibling-homing.md`'s "The deep fix for rc.ts"
 * section, landed as the frame-stack `homeHas`) — and these pins hold
 * the observable law: live == 1 at reps >= 2 on the pre-fix tree, 0 on
 * the cured one, with the shape still unswitching so a stand-down
 * cannot pass them vacuously.
 */

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => undefined },
};

async function runMain(
  source: string,
  opt?: "none" | "size" | "speed",
): Promise<{ stdout: string; live: number }> {
  const result = compile(source, opt === undefined ? {} : { opt });
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ")}`,
  );
  assert.ok(result.rcVerify?.ok, `RC balance must verify: ${JSON.stringify(result.rcVerify)}`);
  const chunks: string[] = [];
  const instance = await instantiateRho(result.wasm!.slice(), (t) => chunks.push(t));
  (instance.exports["main"] as () => void)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { stdout: chunks.join(""), live };
}

/** The kernel: a heap local declared in the body, filled by an inner
 * counting loop, moved into the loop-carried `z` by a plain reassignment. */
const reassignKernel = (reps: number, n: number): string => `fn main() -> i32 {
  let n = ${n};
  let a: Array[f32] = Array.new(n, 1.25);
  let b: Array[f32] = Array.new(n, 0.5);
  let mut z: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < ${reps} {
    let mut out: Array[f32] = Array.new(n, 0.0);
    let mut i = 0;
    while i < n {
      out[i] = 1.25 * a[i] + b[i];
      i += 1;
    }
    z = out;
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut cki = 0;
  while cki < n {
    ck = ck + (z[cki].toBits() as i64);
    cki += 1;
  }
  println("ck=\${ck}");
  0
}`;

/** The same shape with the carried value read INSIDE the loop body (the
 * fill consumes `z`), the variant the leak report rode first. */
const readInsideKernel = (reps: number): string => `fn main() -> i32 {
  let n = 8;
  let mut z: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < ${reps} {
    let mut out: Array[f32] = Array.new(n, 0.0);
    let mut i = 0;
    while i < n {
      out[i] = z[i] + 1.0;
      i += 1;
    }
    z = out;
    r += 1;
  }
  if z[0] < 0.0 {
    return 1;
  }
  0
}`;

/** The break exit: the loop leaves mid-run, so the frame-end release rides
 * the brk path's frame drops instead of the body-end collection. */
const breakKernel = (reps: number): string => `fn main() -> i32 {
  let n = 8;
  let mut z: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < ${reps} {
    let mut out: Array[f32] = Array.new(n, 0.0);
    let mut i = 0;
    while i < n {
      out[i] = 1.25;
      i += 1;
    }
    z = out;
    if r == 3 {
      break;
    }
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut cki = 0;
  while cki < n {
    ck = ck + (z[cki].toBits() as i64);
    cki += 1;
  }
  println("ck=\${ck}");
  0
}`;

/** The control that never leaked: the carried reassignment takes a CALL's
 * result instead of a fresh local's — the result moves into the carrier. */
const callResultKernel = (reps: number): string => `fn pick(n: i32, v: f32) -> Array[f32] {
  return Array.new(n, v);
}

fn main() -> i32 {
  let n = 8;
  let mut z: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < ${reps} {
    z = pick(n, 1.5);
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut cki = 0;
  while cki < n {
    ck = ck + (z[cki].toBits() as i64);
    cki += 1;
  }
  println("ck=\${ck}");
  0
}`;

/** The matched-call spelling of the same control. */
const matchResultKernel = (reps: number): string => `fn pick(n: i32) -> Array[f32] {
  return Array.new(n, 2.5);
}

fn main() -> i32 {
  let n = 8;
  let mut z: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < ${reps} {
    z = match pick(n) {
      a => a,
    };
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut cki = 0;
  while cki < n {
    ck = ck + (z[cki].toBits() as i64);
    cki += 1;
  }
  println("ck=\${ck}");
  0
}`;

/** The unswitch fired on the kernel: the two specialized copies' body rows
 * carry the copy suffix the fresh-row law mints. */
function assertUnswitchedWithFreshRows(ir: IrModule): void {
  const names = ir.funcs.flatMap((f) => f.locals.map((l) => l.name ?? ""));
  const first = names.filter((n) => n.endsWith(".us1"));
  const second = names.filter((n) => n.endsWith(".us2"));
  assert.ok(
    first.length > 0 && second.length > 0,
    `the kernel must unswitch with fresh rows per copy; got rows: ${JSON.stringify(names.filter((n) => n !== ""))}`,
  );
  assert.equal(
    new Set(first).size,
    first.length,
    "the first copy's fresh rows must be distinct rows",
  );
  assert.equal(
    new Set(second).size,
    second.length,
    "the second copy's fresh rows must be distinct rows",
  );
  const overlap = first.filter((n) => second.includes(n));
  assert.deepEqual(overlap, [], "the two copies must not share a remapped row");
}

/** The struct-element face: the identical carried-reassignment shape over a
 * `value struct` element type. The leak rode the GROUP carrier row the
 * legalization re-initializes in both sibling copies, so the spelling keeps
 * the source flat (field negation, no library call) — the bare shape is the
 * repro. */
const structReassignKernel = (reps: number, n: number): string => `value struct C {
  re: f64,
  im: f64,
}

fn main() -> i32 {
  let n = ${n};
  let a: Array[C] = Array.new(n, C { re: 3.0, im: 4.0 });
  let mut z: Array[C] = Array.new(n, C { re: 1.0, im: 1.0 });
  let mut r = 0;
  while r < ${reps} {
    let mut out: Array[C] = Array.new(n, C { re: 1.0, im: 1.0 });
    let mut i = 0;
    while i < n {
      out[i] = C { re: -a[i].re, im: -a[i].im };
      i += 1;
    }
    z = out;
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut cki = 0;
  while cki < n {
    ck = ck + (z[cki].re.toBits() as i64);
    cki += 1;
  }
  println("ck=\${ck}");
  0
}`;

/** The struct face's read-inside variant: the fill consumes the carried
 * struct array while the fresh one moves into it — the shape the report
 * rode at live == reps + 1. */
const structReadInsideKernel = (reps: number, n: number): string => `value struct C {
  re: f64,
  im: f64,
}

fn main() -> i32 {
  let n = ${n};
  let mut z: Array[C] = Array.new(n, C { re: 1.0, im: 1.0 });
  let mut r = 0;
  while r < ${reps} {
    let mut out: Array[C] = Array.new(n, C { re: 1.0, im: 1.0 });
    let mut i = 0;
    while i < n {
      out[i] = C { re: z[i].re + 1.0, im: z[i].im };
      i += 1;
    }
    z = out;
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut cki = 0;
  while cki < n {
    ck = ck + (z[cki].re.toBits() as i64);
    cki += 1;
  }
  println("ck=\${ck}");
  0
}`;

describe("unswitch fresh rows: the struct-element reassignment leak (the GROUP carrier face)", () => {
  for (const opt of ["none", "size", "speed"] as const) {
    it(`the struct reassignment shape ends with zero live objects at the ${opt} level, every rep count`, async () => {
      for (const reps of [1, 2, 10, 400]) {
        const { stdout, live } = await runMain(structReassignKernel(reps, 8), opt);
        assert.equal(
          live,
          0,
          `${reps} pass(es) at the ${opt} level leaked ${live} struct-array object(s)`,
        );
        if (reps === 10) {
          assert.match(stdout, /^ck=\d+\n$/u);
        }
      }
    });
  }

  it("the struct shape still unswitches at the default level (the pins are not vacuous)", async () => {
    const result = compile(structReassignKernel(10, 8));
    assert.equal(result.ok, true);
    assertUnswitchedWithFreshRows(result.ir!);
  });

  it("the struct read-inside variant ends with zero live objects at every rep count", async () => {
    for (const reps of [2, 10, 400]) {
      const { live } = await runMain(structReadInsideKernel(reps, 8));
      assert.equal(live, 0, `${reps} pass(es) leaked ${live} struct-array object(s)`);
    }
  });

  it("the struct shape's checksum is unchanged by the homing cure", async () => {
    const { stdout, live } = await runMain(structReassignKernel(400, 8));
    assert.equal(live, 0);
    // 400 passes of `-a[i]` over 8 struct lanes at n=8: the deterministic
    // i64 wrapping sum of the final pass's raw re bit patterns (the im side
    // rides the same fill, and the checksum reads the re field only).
    assert.equal(stdout.trim(), "ck=18014398509481984");
  });
});

describe("unswitch fresh rows: the loop-carried reassignment leak", () => {
  for (const opt of ["none", "size", "speed"] as const) {
    it(`the reassignment shape ends with zero live objects at the ${opt} level, every rep count`, async () => {
      for (const reps of [1, 2, 10]) {
        const { stdout, live } = await runMain(reassignKernel(reps, 8), opt);
        assert.equal(
          live,
          0,
          `${reps} pass(es) at the ${opt} level leaked ${live} object(s)`,
        );
        if (reps === 10) {
          // The observable output pins beside the leak law: the checksum is
          // the last pass's bit-pattern sum, identical at every level.
          assert.match(stdout, /^ck=\d+\n$/u);
        }
      }
    });
  }

  it("the leaked shape still unswitches with fresh rows per copy at the default level", async () => {
    const result = compile(reassignKernel(10, 8));
    assert.equal(result.ok, true);
    assertUnswitchedWithFreshRows(result.ir!);
  });

  it("the exactness line holds on the cured shape (the checksum is unchanged by the remap)", async () => {
    const { stdout, live } = await runMain(reassignKernel(10, 8));
    assert.equal(live, 0);
    // 10 passes of `1.25 * a[i] + b[i]` over 8 lanes: the deterministic
    // i64 wrapping sum of the final pass's raw f32 bit patterns.
    assert.equal(stdout.trim(), "ck=8592031744");
  });

  it("the read-inside-the-loop variant ends with zero live objects", async () => {
    for (const reps of [2, 10]) {
      const { live } = await runMain(readInsideKernel(reps));
      assert.equal(live, 0, `${reps} pass(es) leaked ${live} object(s)`);
    }
  });

  it("the break exit's frame drops release every pass's array", async () => {
    for (const reps of [2, 10, 50]) {
      const { stdout, live } = await runMain(breakKernel(reps));
      assert.equal(live, 0, `${reps} bound leaked ${live} object(s) after the break`);
      assert.match(stdout, /^ck=\d+\n$/u);
    }
  });

  it("the call-result reassignment control stays at zero live objects (never leaked)", async () => {
    for (const opt of ["none", "speed"] as const) {
      for (const reps of [2, 10]) {
        const { live } = await runMain(callResultKernel(reps), opt);
        assert.equal(
          live,
          0,
          `the control shape leaked ${live} object(s) at the ${opt} level, ${reps} pass(es)`,
        );
      }
    }
  });

  it("the matched-call spelling of the control stays at zero live objects", async () => {
    for (const reps of [2, 10]) {
      const { live } = await runMain(matchResultKernel(reps));
      assert.equal(live, 0);
    }
  });
});

describe("unswitch fresh rows: the concat write lands in the copy's own row", () => {
  // The shape the showcase golden driver tripped: a string interpolation
  // lowers with the concat writing DIRECTLY into the body-declared row
  // (`concatN.dst` IS the declared row — the lowering coalesces the temp
  // into it), inside an arm the unswitch copies. The remap must shift that
  // write target together with the declares and the reads: with `dst`
  // unremapped, the clone wrote the shared original row while the moved
  // read consumed the fresh twin uninitialized — the balance verifier
  // refused the compile (`slot 'local…' is consumed before
  // initialization`) on any body of this shape.
  const concatWriteKernel = (reps: number): string => `fn main() -> i32 {
  let mut acc = "";
  let mut r = 0;
  let loud = true;
  while r < ${reps} {
    if loud {
      let msg = "item \${r} ready";
      acc = msg;
    }
    r += 1;
  }
  println(acc);
  0
}`;

  // The showcase's exact both-arms spelling: one arm fills the declared row
  // through an interpolation, the other through a call, both then move it
  // into the carried row.
  const bothArmsKernel = (reps: number): string => `fn pick(r: i32) -> string {
  return "alt";
}

fn main() -> i32 {
  let mut acc = "";
  let mut r = 0;
  let loud = true;
  while r < ${reps} {
    if loud {
      let idx = if r < 2 { "e\${r}" } else { pick(r) };
      acc = idx;
    }
    r += 1;
  }
  println(acc);
  0
}`;

  it("the interpolation shape compiles balanced and runs at every level, every rep count", async () => {
    for (const opt of ["none", "size", "speed"] as const) {
      for (const reps of [1, 2, 4]) {
        const { stdout, live } = await runMain(concatWriteKernel(reps), opt);
        assert.equal(live, 0, `${reps} pass(es) at the ${opt} level leaked ${live} object(s)`);
        assert.match(stdout, /^item \d+ ready\n$/u);
      }
    }
  });

  it("the both-arms spelling compiles balanced and runs at every level", async () => {
    for (const opt of ["none", "size", "speed"] as const) {
      for (const reps of [1, 2, 4]) {
        const { stdout, live } = await runMain(bothArmsKernel(reps), opt);
        assert.equal(live, 0, `${reps} pass(es) at the ${opt} level leaked ${live} object(s)`);
        // The carried string is the final pass's arm answer: r = reps - 1
        // takes the interpolation arm under 2, the call arm from 2 up.
        assert.equal(stdout, reps - 1 < 2 ? `e${reps - 1}\n` : "alt\n");
      }
    }
  });

  it("the shape still unswitches with fresh rows per copy (the pin cannot pass vacuously)", () => {
    const result = compile(concatWriteKernel(4));
    assert.equal(result.ok, true);
    assertUnswitchedWithFreshRows(result.ir!);
    const result2 = compile(bothArmsKernel(4));
    assert.equal(result2.ok, true);
    assertUnswitchedWithFreshRows(result2.ir!);
  });
});
