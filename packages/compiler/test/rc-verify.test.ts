import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  lowerModule,
  verifyRcBalance,
  rcBalanceDiagnostics,
  compileWithForcedRcVerify,
} from "../src/index.js";
import { pipelineConfigOf, runPassPipeline } from "../src/pipeline.js";
import type { IrFunc, IrInstr } from "../src/index.js";
import type { RcVerifyResult } from "../src/index.js";

/**
 * The RC balance verifier is the internal invariant check over the deterministic
 * RC pass: for a program that went through `insertRc` it must stay silent, and
 * when it does fire it must produce usable diagnostics — a function name, a
 * message, and an `E9000` diagnostic with a whole-module span through
 * `rcBalanceDiagnostics`. These tests exercise the failure side by feeding the
 * verifier IR that deliberately did not go through RC insertion (every heap
 * load is then missing its dup), so the contract is pinned without waiting for
 * an actual RC-pass bug to produce it.
 */
describe("rc: balance verifier failure contract", () => {
  it("accepts the output of the real pipeline (insertRc then verify)", () => {
    const res = check('fn main() -> i32 { let s = "x"; return s.len(); }');
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const ir = lowerModule(res);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: ["rc-insert"],
    });
    const verify = verifyRcBalance(ir);
    assert.deepEqual(verify.diagnostics, [], "a balanced module must verify cleanly");
    assert.equal(verify.ok, true);
  });

  it("flags pre-RC IR (heap loads without dup) with named, per-function diagnostics", () => {
    const res = check('fn main() -> i32 { let s = "x"; return s.len(); }');
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const ir = lowerModule(res);
    const verify = verifyRcBalance(ir);
    assert.equal(verify.ok, false, "IR without rc-insert cannot balance");
    assert.ok(verify.diagnostics.length > 0, "expected at least one verifier diagnostic");
    for (const d of verify.diagnostics) {
      assert.equal(d.func, "main", "verifier diagnostics name the function");
      assert.equal(typeof d.message, "string");
      assert.ok(d.message.length > 0);
    }
    assert.ok(
      verify.diagnostics.some((d) => d.message.includes("heap loadLocal survived rc-insert")),
      `expected the missing-dup diagnostic, got: ${JSON.stringify(verify.diagnostics)}`,
    );
  });

  it("rcBalanceDiagnostics maps verifier failures to E9000 errors at the function's span", () => {
    const res = check('fn main() -> i32 { let s = "x"; return s.len(); }');
    const ir = lowerModule(res);
    const verify = verifyRcBalance(ir);
    const mapped = rcBalanceDiagnostics(verify);
    assert.equal(mapped.length, verify.diagnostics.length, "one E9000 per verifier diagnostic");
    for (let i = 0; i < mapped.length; i++) {
      const d = mapped[i]!;
      const v = verify.diagnostics[i]!;
      assert.equal(d.code, "E9000");
      assert.equal(d.severity, "error");
      // The lowerer records each function's declaration span, so the mapped
      // diagnostic points at the offending function; the (0, 0) file-start
      // fallback applies only when no span was recorded (pinned in
      // compiler.test.ts).
      assert.equal(d.start, v.span?.start ?? 0);
      assert.equal(d.end, v.span?.end ?? 0);
      assert.ok(d.message.startsWith("internal RC balance error in 'main': "), d.message);
      assert.ok(d.message.endsWith(v.message), "the verifier text is quoted");
    }
  });

  it("compile's tripwire branch returns ok:false with E9000 diagnostics merged in", () => {
    // No rho source can drive `compile` into the tripwire: the deterministic
    // RC pass must balance, so the verifier firing means a compiler bug. The
    // failure shape is pinned through the test-only injection point, using a
    // genuinely failing verifier result (the verifier run over pre-RC IR,
    // which cannot balance).
    const source = 'struct W {} fn main() -> i32 { let s = "x"; return s.len(); }';
    const clean = compile(source);
    assert.equal(clean.ok, true, JSON.stringify(clean.diagnostics));
    assert.ok(
      clean.diagnostics.some((d) => d.severity === "warning"),
      "the source carries a field-less-struct warning, so the merge below is real",
    );

    const checked = check(source);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    const failing = verifyRcBalance(lowerModule(checked));
    assert.equal(failing.ok, false, "pre-RC IR cannot balance, so this is a real failure result");

    const result = compileWithForcedRcVerify(checked, failing);
    assert.equal(result.ok, false, "the tripwire must fail the compile");
    assert.equal(result.wasm, undefined, "no wasm is emitted past the tripwire");
    assert.equal(result.rcVerify, failing);
    assert.ok(result.ir, "the IR is still returned for debugging");

    // The checker's own diagnostics (here: the warning) come first, then one
    // E9000 per verifier diagnostic, with the documented message shape.
    assert.equal(result.diagnostics.length, checked.diagnostics.length + failing.diagnostics.length);
    const e0900 = result.diagnostics.filter((d) => d.code === "E9000");
    assert.equal(e0900.length, failing.diagnostics.length);
    for (const d of e0900) {
      assert.equal(d.severity, "error");
      assert.ok(d.message.startsWith("internal RC balance error in 'main': "), d.message);
    }
    assert.ok(
      result.diagnostics
        .slice(0, checked.diagnostics.length)
        .every((d, i) => d === checked.diagnostics[i]),
      "the checker's own diagnostics precede the E9000s, in order",
    );
    assert.equal(result.diagnostics[checked.diagnostics.length]!.code, "E9000");
  });
});

// ---------------------------------------------------------------------------
// The verifier's error branches, one per crafted-IR shape. No rho source can
// reach these (the deterministic pass balances by construction, and the
// checker rejects the malformed shapes upstream), so each test lowers a real
// program, runs the real RC insertion, then surgically breaks the IR in the
// one way the branch describes. The exact verifier wording is pinned.
// ---------------------------------------------------------------------------

/**
 * Lower + insert RC, hand the mutated `main` body to `mutate`, then verify.
 * Both passes drive through the pass manager (the registered passes by name,
 * the `only` selection narrowing to the single pass each), so the fixture
 * rides the same sequence production runs — never a hand-rolled call list.
 */
function verifyAfterMutation(
  source: string,
  mutate: (body: IrInstr[], fn: IrFunc) => void,
  fnName = "main",
): RcVerifyResult {
  const res = check(source);
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  const ir = lowerModule(res);
  runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
    only: ["rc-insert"],
  });
  const fn = ir.funcs.find((f) => f.name === fnName)!;
  assert.ok(fn !== undefined, `fixture expected a function named '${fnName}'`);
  mutate(fn.body, fn);
  return runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
    only: ["rc-verify"],
  }).rcVerify!;
}

function localIndex(fn: { locals: Array<{ name?: string }> }, name: string): number {
  const found = fn.locals.findIndex((l) => l.name === name);
  assert.ok(found >= 0, `fixture expected a local named '${name}'`);
  return found;
}

/** Index of the frame-end cleanup's first instruction (the first `drop`). */
function firstDropIndex(body: IrInstr[]): number {
  const at = body.findIndex((i) => i.k === "drop");
  assert.ok(at >= 0, "fixture expected a frame-end drop");
  return at;
}

describe("rc: verifier error branches over crafted IR", () => {
  it("use after move: a call consuming a slot a previous call already consumed", () => {
    const verify = verifyAfterMutation('fn main() -> i32 { let s = "x" + "y"; return s.len(); }', (body) => {
      const call = body.find((i): i is Extract<IrInstr, { k: "call" }> => i.k === "call" && i.func === "rho_str_concat");
      assert.ok(call !== undefined, "fixture expected the consuming concat call");
      // The duplicated call sits before the frame-end cleanups, where both
      // operand temps are already `consumed` by the original.
      body.splice(firstDropIndex(body), 0, structuredClone(call));
    });
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) =>
        d.message.endsWith("is consumed after being consumed (use after move)"),
      ),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("consumed before initialization: a call consuming a slot nothing initialized", () => {
    // Pre-insertion IR: no `declareLocal` ever gave the temp a reference.
    const res = check('fn main() -> i32 { let s = "x"; return s.len(); }');
    const ir = lowerModule(res);
    const verify = verifyRcBalance(ir);
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.endsWith("is consumed before initialization")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("duplicated before initialization: a dup whose source was never written", () => {
    const verify = verifyAfterMutation('fn main() -> i32 { let s = "x"; return 0; }', (body, fn) => {
      fn.locals.push({
        index: fn.locals.length,
        name: "$crafted.dup",
        type: fn.locals[localIndex(fn, "s")]!.type,
        wasm: "i32",
        heap: true,
        isParam: false,
        isTemp: true,
      });
      // Source and destination are the same never-written slot.
      const ghost = fn.locals.length - 1;
      body.splice(firstDropIndex(body), 0, { k: "dup", dst: ghost, src: ghost });
    });
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.endsWith("is duplicated before initialization")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("overwritten while still owned: a storeLocal onto a slot that still holds a reference", () => {
    const verify = verifyAfterMutation('fn main() -> i32 { let a = "x"; let b = "y"; return 0; }', (body, fn) => {
      const a = localIndex(fn, "a");
      const b = localIndex(fn, "b");
      body.splice(firstDropIndex(body), 0, { k: "storeLocal", dst: b, src: a, wasm: "i32" });
    });
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.endsWith("is overwritten while still owned (missing drop)")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("re-declared while still owned: a declareLocal without init over an owned slot", () => {
    const verify = verifyAfterMutation('fn main() -> i32 { let s = "x"; return 0; }', (body, fn) => {
      const s = localIndex(fn, "s");
      body.splice(firstDropIndex(body), 0, { k: "declareLocal", local: s });
    });
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.endsWith("re-declared while still owned (missing drop)")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("read before initialization: an enumTag on a BOXED slot nothing initialized", () => {
    // The container read is a heap law: the crafted enumTag borrows a boxed
    // enum slot never written. An INLINE enum's tag read is a member read off
    // untracked scalar slots and carries no state to check — and a
    // one-variant-payload enum rides the guarded inline lever, so the
    // fixture spells the mask-spill face (33 heap-payload variants spill the
    // i32 guard mask) to hold the BOXED layout the crafted read needs.
    const variants = Array.from({ length: 33 }, (_, i) => `V${i}(string)`).join(", ");
    const source = `enum E { ${variants} } fn main() -> i32 { let e = E.V0("x"); return 0; }`;
    const verify = verifyAfterMutation(source, (body, fn) => {
      fn.locals.push({
        index: fn.locals.length,
        name: "$crafted.tag",
        type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
        wasm: "i32",
        heap: false,
        isParam: false,
        isTemp: true,
      });
      body.unshift({ k: "enumTag", dst: fn.locals.length - 1, local: 0 });
    });
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.endsWith("is read before initialization")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("heap loadField survived rc-insert: a heap-field read with no dupReg", () => {
    // Pre-insertion IR: the heap-field read never got its dupReg.
    const res = check('struct P { s: string } fn main() -> i32 { let p = P { s: "a" }; return p.s.len(); }');
    const ir = lowerModule(res);
    const verify = verifyRcBalance(ir);
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.includes("heap loadField survived rc-insert (missing dupReg)")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("heap loadPayload survived rc-insert: a heap variant payload read with no dupReg", () => {
    const res = check(
      'enum E { Box(string) } fn main() -> i32 { let e = E.Box("a"); let mut n = 0; match e { Box(s) => { n += s.len() as i32; } } return n; }',
    );
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const ir = lowerModule(res);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: ["rc-insert"],
    });
    for (const fn of ir.funcs) {
      const walk = (instrs: IrInstr[]): void => {
        for (const instr of instrs) {
          if (instr.k === "loadPayload") {
            // Mark the dupReg read as the raw heap load the pass exists to prevent.
            (instr as { heap?: boolean }).heap = true;
          } else if (instr.k === "if") {
            walk(instr.then);
            walk(instr.else);
          } else if (instr.k === "while") {
            walk(instr.condInstrs);
            walk(instr.body);
          }
        }
      };
      walk(fn.body);
    }
    const verify = verifyRcBalance(ir);
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.includes("heap loadPayload survived rc-insert (missing dupReg)")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("heap loadPacked survived rc-insert: a packed handle read with no dupReg", () => {
    // The direct element read's handle word (the struct-array lever's
    // `ps[j].name` over a heap field): rc-insert rewrites the loadPacked's
    // `heap: true` flag to the dupReg (the loadField law's twin), so the
    // crafted fixture flips the flag back on — a survivor is an insert-pass
    // bug the verifier refuses here the same way it refuses a heap
    // loadField or loadPayload.
    const res = check(`
      struct Named { name: string }
      fn main() -> i32 {
        let mut ps: Array[Named] = [];
        let mut i = 0;
        while i < 4 { ps.push(Named { name: "n\${i}" }); i += 1; }
        let mut t = 0;
        let mut j = 0;
        while j < 4 { t += ps[j].name.len(); j += 1; }
        t
      }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const ir = lowerModule(res);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: ["rc-insert"],
    });
    let flipped = 0;
    for (const fn of ir.funcs) {
      const walk = (instrs: IrInstr[]): void => {
        for (const instr of instrs) {
          if (instr.k === "loadPacked") {
            // Mark the packed load as the raw heap load the pass exists to
            // prevent — the flag rc-insert stripped when it inserted the dup.
            (instr as { heap?: boolean }).heap = true;
            flipped += 1;
          } else if (instr.k === "if") {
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
    }
    assert.ok(flipped >= 1, "fixture expected the lever's packed handle read");
    const verify = verifyRcBalance(ir);
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.includes("heap loadPacked survived rc-insert (missing dupReg)")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("dupReg on non-owned slot: a dupReg over a consumed slot", () => {
    const verify = verifyAfterMutation('fn main() -> i32 { let s = "x" + "y"; return s.len(); }', (body) => {
      // After the consuming concat call, `dupReg` the operand it consumed.
      const callAt = body.findIndex((i): i is Extract<IrInstr, { k: "call" }> => i.k === "call" && i.func === "rho_str_concat");
      assert.ok(callAt >= 0);
      const call = body[callAt] as Extract<IrInstr, { k: "call" }>;
      body.splice(callAt + 1, 0, { k: "dupReg", reg: call.args[call.args.length - 1]! });
    });
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.startsWith("dupReg on non-owned slot '")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("field overwritten without dropField: two stores to one place, no dropField between", () => {
    const verify = verifyAfterMutation(
      'struct P { s: string } fn main() -> i32 { let mut p = P { s: "a" }; p.s = "b"; return p.s.len(); }',
      (body) => {
        // Duplicate the whole store sequence and strip both dropFields: the
        // second storeField then finds the field still owned.
        const storeAt = body.findIndex((i): i is Extract<IrInstr, { k: "storeField" }> => i.k === "storeField");
        assert.ok(storeAt >= 0, "fixture expected a storeField");
        const dropAt = storeAt - 1;
        assert.equal(body[dropAt]!.k, "dropField", "fixture expected the store's dropField before it");
        const seqStart = dropAt - 2; // dup place + the value producer
        const seq = body.slice(seqStart, storeAt + 1).filter((i) => i.k !== "dropField");
        body.splice(storeAt + 1, 0, ...structuredClone(seq));
      },
    );
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.includes("field overwritten without dropField in '")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("double dropField: the same field released twice", () => {
    const verify = verifyAfterMutation(
      'struct P { s: string } fn main() -> i32 { let mut p = P { s: "a" }; p.s = "b"; return p.s.len(); }',
      (body) => {
        const dropAt = body.findIndex((i) => i.k === "dropField");
        assert.ok(dropAt >= 0, "fixture expected a dropField");
        body.splice(dropAt + 1, 0, structuredClone(body[dropAt]!));
      },
    );
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.startsWith("double dropField on '")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("drop of never-initialized slot: a drop over a slot nothing initialized", () => {
    const verify = verifyAfterMutation('fn main() -> i32 { let s = "x"; return 0; }', (body) => {
      body.unshift({ k: "drop", local: 0 });
    });
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.startsWith("drop of never-initialized slot '")),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("unbalanced at exit: a slot still owned when a non-terminating body falls off the end", () => {
    // The exit balance check applies only to bodies that can fall through, so
    // the mutation drops the trailing `return` along with the slot's cleanup.
    const verify = verifyAfterMutation('fn main() -> i32 { let s = "x"; return 0; }', (body, fn) => {
      const s = localIndex(fn, "s");
      for (let i = body.length - 1; i >= 0; i--) {
        if (body[i]!.k === "return" || (body[i]!.k === "drop" && (body[i] as { local?: number }).local === s)) {
          body.splice(i, 1);
        }
      }
    });
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) =>
        d.message.includes("unbalanced RC: slot 's' is never dropped or consumed at function exit"),
      ),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("unresolved ownership at exit: one branch consumed the slot, the other did not", () => {
    const verify = verifyAfterMutation(
      "fn worker(c: bool) -> i32 { let s = \"x\"; let mut n = 0; if c { n = 1; } return n; }",
      (body, fn) => {
        const s = localIndex(fn, "s");
        // Consume `s` on the then-path only, and leave the body falling off
        // the end (no trailing return, no frame-end drop) so the exit state
        // is the branch merge: `maybe`.
        const iff = body.find((i): i is Extract<IrInstr, { k: "if" }> => i.k === "if");
        assert.ok(iff !== undefined, "fixture expected the if");
        iff.then.unshift({ k: "drop", local: s });
        for (let i = body.length - 1; i >= 0; i--) {
          if (body[i]!.k === "return" || (body[i]!.k === "drop" && (body[i] as { local?: number }).local === s)) {
            body.splice(i, 1);
          }
        }
      }, "worker",
    );
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) =>
        d.message.includes("unbalanced RC: slot 's' has unresolved ownership at function exit"),
      ),
      JSON.stringify(verify.diagnostics),
    );
  });

  it("used before initialization: a storeField whose place slot was never written", () => {
    const verify = verifyAfterMutation(
      'struct P { s: string } fn main() -> i32 { let mut p = P { s: "a" }; p.s = "b"; return p.s.len(); }',
      (body, fn) => {
        const storeAt = body.findIndex((i): i is Extract<IrInstr, { k: "storeField" }> => i.k === "storeField");
        assert.ok(storeAt >= 0, "fixture expected a storeField");
        const store = body[storeAt] as Extract<IrInstr, { k: "storeField" }>;
        // An untouched place slot, straight from thin air.
        fn.locals.push({
          index: fn.locals.length,
          name: "$crafted.place",
          type: fn.locals[store.local]!.type,
          wasm: "i32",
          heap: true,
          isParam: false,
          isTemp: true,
        });
        body[storeAt] = { ...store, local: fn.locals.length - 1 };
      },
    );
    assert.equal(verify.ok, false);
    assert.ok(
      verify.diagnostics.some((d) => d.message.endsWith("is used before initialization")),
      JSON.stringify(verify.diagnostics),
    );
  });
});
