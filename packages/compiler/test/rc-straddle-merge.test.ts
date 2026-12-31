import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, verifyRcBalance } from "../src/index.js";
import type { IrFunc, IrLocal, IrModule } from "../src/index.js";

// The inlined-callee straddle: a `?` carrier (any let-bound match result) is
// declared before its discrimination, and an inlined callee's early-exit
// landings record the enclosing region's slot states. When one landing
// predates the carrier's declare, the region's exit folded (absent, uninit)
// — two states that both hold no reference — and the old merge law read that
// pair as "present on one path only", minting a false `maybe` that survived
// to the function's exit and refused the program (E9000 internal RC balance
// error) on a perfectly balanced shape: a NON-generic unit fn whose callee
// (inlined) chains two `?`s over a boxed Result, with the caller matching the
// result in expression arms and returning early from the Err arm. The cure
// folds (absent, uninit) to uninit; every owned-versus-no-knowledge pair
// keeps the "maybe" refusal.
//
// Every program compiles through the real pipeline, runs in-process, and ends
// with zero live objects. The verifier-level twins pin the merge law itself.

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain(source: string): Promise<{ stdout: string; liveObjects: number }> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const chunks: string[] = [];
  const instance = await instantiateRho(result.wasm.slice(), (text: string) => chunks.push(text));
  const main = instance.exports["main"] as () => unknown;
  main();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { stdout: chunks.join(""), liveObjects: live() };
}

// The steps stay above the inliner's body budget, so `inner` (small: two `?`
// chains and a tail constructor) is what inlines into the caller — the
// budget's own shape keeps the two `?` leaves inside one inlined region.
const NOISE = Array.from({ length: 40 }, (_, i) => `  t += ${i + 1};`).join("\n");

function twoStepSource(tail: string): string {
  return `
struct Gift {
  note: string,
  xs: Array[i32],
}

fn step1(ok: bool) -> Result[Gift, string] {
  let mut t = 0;
${NOISE}
  if ok {
    return Ok(Gift { note: "n1", xs: [t, t + 1] });
  }
  return Err("s1");
}

fn step2(ok: bool) -> Result[Gift, string] {
  let mut t = 0;
${NOISE}
  if ok {
    return Ok(Gift { note: "n2", xs: [t, t + 1] });
  }
  return Err("s2");
}

fn inner(ok: bool) -> Result[Gift, string] {
  let a = step1(ok)?;
  let b = step2(ok)?;
  return Ok(${tail});
}

fn probe(ok: bool) {
  let r = inner(ok);
  match r {
    Ok(x) => print(x.note),
    Err(e) => {
      print(e);
      return;
    },
  }
}

fn main() -> i32 {
  probe(true);
  probe(false);
  return 0;
}
`;
}

describe("rc: the inlined-callee straddle fold holds no reference", () => {
  it("a unit fn whose inlined callee chains two ?s over a boxed Result compiles, runs and leaks nothing", async () => {
    const ran = await runMain(twoStepSource("Gift { note: a.note, xs: b.xs }"));
    assert.equal(ran.stdout, "n1s1", `unexpected output: ${JSON.stringify(ran.stdout)}`);
    assert.equal(ran.liveObjects, 0, "leaked objects");
  });

  it("the let-bound match spelling binding the struct from the arm (the tensors spelling) compiles clean", async () => {
    const source = twoStepSource("Gift { note: a.note, xs: b.xs }").replace(
      `fn probe(ok: bool) {
  let r = inner(ok);
  match r {
    Ok(x) => print(x.note),
    Err(e) => {
      print(e);
      return;
    },
  }
}`,
      `fn probe(ok: bool) {
  let back: Gift = match inner(ok) {
    Ok(x) => x,
    Err(e) => {
      print(e);
      return;
    },
  };
  print(back.note);
}`,
    );
    const ran = await runMain(source);
    assert.equal(ran.stdout, "n1s1", `unexpected output: ${JSON.stringify(ran.stdout)}`);
    assert.equal(ran.liveObjects, 0, "leaked objects");
  });

  it("the early-return spelling (bool fn, early returns) still compiles clean", async () => {
    const source = twoStepSource("Gift { note: a.note, xs: b.xs }").replace(
      `fn probe(ok: bool) {
  let r = inner(ok);
  match r {
    Ok(x) => print(x.note),
    Err(e) => {
      print(e);
      return;
    },
  }
}`,
      `fn probe(ok: bool) -> bool {
  let r = inner(ok);
  match r {
    Ok(x) => {
      print(x.note);
      return true;
    },
    Err(e) => {
      print(e);
      return false;
    },
  }
}`,
    );
    const ran = await runMain(source);
    assert.equal(ran.stdout, "n1s1", `unexpected output: ${JSON.stringify(ran.stdout)}`);
    assert.equal(ran.liveObjects, 0, "leaked objects");
  });

  it("a payload struct embedding another struct round-trips through the same shape", async () => {
    const source = twoStepSource("Gift { note: a.note, xs: b.xs }").replace(
      `struct Gift {
  note: string,
  xs: Array[i32],
}`,
      `struct Inner {
  w: i32,
}

struct Gift {
  note: string,
  deep: Inner,
  xs: Array[i32],
}`,
    )
      .replace(/Gift \{ note: "n1", xs: \[t, t \+ 1\] \}/, 'Gift { note: "n1", deep: Inner { w: 7 }, xs: [t, t + 1] }')
      .replace(/Gift \{ note: "n2", xs: \[t, t \+ 1\] \}/, 'Gift { note: "n2", deep: Inner { w: 8 }, xs: [t, t + 1] }')
      .replace("Gift { note: a.note, xs: b.xs }", "Gift { note: a.note, deep: a.deep, xs: b.xs }")
      .replace("print(x.note)", "print(x.note + \"${x.deep.w}\")");
    const ran = await runMain(source);
    assert.equal(ran.stdout, "n17s1", `unexpected output: ${JSON.stringify(ran.stdout)}`);
    assert.equal(ran.liveObjects, 0, "leaked objects");
  });

  it("an Err payload that is itself a heap struct moves cleanly through the arms", async () => {
    const source = twoStepSource("Gift { note: a.note, xs: b.xs }").replace(
      /-> Result\[Gift, string\] \{/g,
      "-> Result[Gift, Gift] {",
    )
      .replace(/return Err\("s1"\);/, 'return Err(Gift { note: "e1", xs: [0, 0] });')
      .replace(/return Err\("s2"\);/, 'return Err(Gift { note: "e2", xs: [0, 0] });')
      .replace("print(e);", "print(e.note);");
    const ran = await runMain(source);
    assert.equal(ran.stdout, "n1e1", `unexpected output: ${JSON.stringify(ran.stdout)}`);
    assert.equal(ran.liveObjects, 0, "leaked objects");
  });

  it("a generic fn spelling of the same shape compiles clean at its instantiation", async () => {
    const source = twoStepSource("Gift { note: a.note, xs: b.xs }").replace(
      `fn probe(ok: bool) {
  let r = inner(ok);
  match r {
    Ok(x) => print(x.note),
    Err(e) => {
      print(e);
      return;
    },
  }
}`,
      `fn take[T](r: Result[T, string], show: (T) -> unit) -> bool {
  match r {
    Ok(x) => {
      show(x);
      return true;
    },
    Err(e) => {
      print(e);
      return false;
    },
  }
}

fn probe(ok: bool) {
  let r = inner(ok);
  take[Gift](r, fn(x: Gift) -> unit {
    print(x.note);
  });
}`,
    );
    const ran = await runMain(source);
    assert.equal(ran.stdout, "n1s1", `unexpected output: ${JSON.stringify(ran.stdout)}`);
    assert.equal(ran.liveObjects, 0, "leaked objects");
  });
});

// The merge law itself, pinned at the verifier over post-insert-shaped IR.

function heapLocal(index: number, name: string): IrLocal {
  return { index, name, type: { kind: "bytes" }, wasm: "i32", heap: true, isParam: false, isTemp: false };
}

function scalarLocal(index: number, name: string): IrLocal {
  return { index, name, type: { kind: "prim", name: "i32", wasm: "i32", heap: false }, wasm: "i32", heap: false, isParam: false, isTemp: false };
}

function unitFn(name: string, locals: IrLocal[], body: IrFunc["body"]): IrModule {
  return {
    structs: [],
    enums: [],
    stringPool: { bytes: new Uint8Array(0), entries: new Map() },
    heapStart: 0,
    funcs: [
      {
        name,
        params: [],
        locals,
        retType: { kind: "prim", name: "unit", wasm: "none", heap: false },
        wasmRet: "none",
        body,
      },
    ],
  };
}

describe("rc: the straddle merge law at the verifier", () => {
  it("the straddling (absent, uninit) region fold verifies clean — no drop obligation on either path", () => {
    // One region, three exits, with a live slot (y) keeping the leave
    // accumulator non-empty the way a real inlined body's carrier does: the
    // first leave predates slot x's declare (absent), the second leave sees
    // it declared-but-unassigned (uninit), the fall-through consumed it.
    // Post-cure the fold is uninit then consumed; the pre-cure fold minted a
    // `maybe` that flagged the exit.
    const locals = [scalarLocal(0, "flag"), heapLocal(1, "x"), heapLocal(2, "y")];
    const mod = unitFn("straddle_clean", locals, [
      { k: "loadStaticString", dst: 2, dataOffset: 0, len: 1 },
      { k: "const", dst: 0, wasm: "i32", value: 1 },
      {
        k: "blockScope",
        body: [
          { k: "if", cond: 0, then: [{ k: "leaveBlock" }], else: [] },
          { k: "declareLocal", local: 1 },
          {
            k: "if",
            cond: 0,
            then: [{ k: "loadStaticString", dst: 1, dataOffset: 0, len: 1 }],
            else: [{ k: "leaveBlock" }],
          },
          { k: "drop", local: 1 },
          { k: "leaveBlock" },
        ],
      },
      { k: "drop", local: 2 },
    ]);
    const verdict = verifyRcBalance(mod);
    assert.deepEqual(
      verdict.diagnostics,
      [],
      `a no-reference straddle fold must verify clean: ${JSON.stringify(verdict.diagnostics)}`,
    );
    assert.equal(verdict.ok, true);
  });

  it("a slot owned on one path only still refuses — the cure relieves no-knowledge pairs, never an owned one", () => {
    // The if-join folds (owned, uninit) for slot x: one path really holds a
    // reference the other never assigned. The refusal stays, naming x's
    // unresolved ownership at the function's exit.
    const locals = [scalarLocal(0, "flag"), heapLocal(1, "x")];
    const mod = unitFn("straddle_owned_refuses", locals, [
      { k: "declareLocal", local: 1 },
      { k: "const", dst: 0, wasm: "i32", value: 1 },
      {
        k: "if",
        cond: 0,
        then: [{ k: "loadStaticString", dst: 1, dataOffset: 0, len: 1 }],
        else: [],
      },
    ]);
    const verdict = verifyRcBalance(mod);
    assert.equal(verdict.ok, false, "an owned-on-one-path slot must still refuse");
    const hit = verdict.diagnostics.find(
      (d) => d.message.includes("'x'") && d.message.includes("unresolved ownership at function exit"),
    );
    assert.ok(hit !== undefined, `expected x's unresolved-ownership diagnostic, got: ${JSON.stringify(verdict.diagnostics)}`);
  });

  it("a slot dropped on no path at a plain branch still refuses (the checker keeps its teeth)", () => {
    const locals = [scalarLocal(0, "flag"), heapLocal(1, "x")];
    const mod = unitFn("plain_leak_refuses", locals, [
      { k: "const", dst: 0, wasm: "i32", value: 1 },
      { k: "loadStaticString", dst: 1, dataOffset: 0, len: 1 },
      {
        k: "if",
        cond: 0,
        then: [],
        else: [],
      },
    ]);
    const verdict = verifyRcBalance(mod);
    assert.equal(verdict.ok, false, "an unowned-drop slot must refuse");
    assert.ok(
      verdict.diagnostics.some((d) => d.message.includes("'x'")),
      `expected x's diagnostic, got: ${JSON.stringify(verdict.diagnostics)}`,
    );
  });
});
