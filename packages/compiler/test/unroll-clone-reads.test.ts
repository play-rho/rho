import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { compile, compileProject, instantiateRho, type ProjectScope } from "../src/index.js";
import { diskModuleResolver } from "./disk-module-resolver.js";

const STD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/std/src");

const resolveStd = diskModuleResolver((rooted) => rooted.startsWith(STD_ROOT + "/"));

const STD_SCOPES: ProjectScope[] = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  { dir: STD_ROOT, dependencies: [] },
];

/**
 * The RC-balance refusals the website's deep-link sweep caught on the
 * structured-SSA pipeline, pinned at both ends: the program compiles clean
 * (the E0900 tripwire silent) and runs with the exact answer, leak-free.
 *
 * Two independent cures live under these pins:
 *
 * - The counting unroll's per-copy clone (`cloneInto`) renamed every temp
 *   write but mapped the read operands only for the legacy MIR-scalar kind
 *   list, so a loop body carrying a fn-value call — the closure shape every
 *   generic `fold` spells — kept its `loadField` container and its
 *   `callIndirect` callee/slot pointing at the ORIGINAL's rows the copy
 *   never writes. The balance verifier refused the copy's reads as
 *   read-before-initialization. The read map is total now; the loop must
 *   compile, run both its group copies and its remainder tail, and fold to
 *   the exact sum.
 *
 * - A match whose one arm always traps (the `dead` helper spelling:
 *   `trap.raise` then `return unreachable(...)`) ends its blockScope in a
 *   terminator, so control never lands after the block — but the balance
 *   verifier's scopeBody resume kept walking the enclosing frame's residual
 *   (the dead arm's carrier reads) as reachable and refused the carrier as
 *   consumed-before-initialization. The terminated law the always-
 *   terminating loop body already carried now covers the scope body too.
 */

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain(source: string): Promise<{ value: number; liveObjects: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.equal(
    result.rcVerify?.ok,
    true,
    `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics, null, 2)}`,
  );
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const main = instance.exports["main"] as () => number;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  return { value, liveObjects: live() };
}

/** Compile a std-importing project the trap-entry suite's way, then run main. */
async function runProj(source: string): Promise<{ value: number | undefined; liveObjects: number; trapped: boolean }> {
  const project = compileProject(source, { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES });
  assert.equal(
    project.result.ok,
    true,
    `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
  );
  assert.equal(
    project.result.rcVerify?.ok,
    true,
    `RC verify failed: ${JSON.stringify(project.result.rcVerify?.diagnostics, null, 2)}`,
  );
  const instance = await instantiateRho(project.result.wasm!.slice(), () => {});
  const main = instance.exports["main"] as () => number;
  const live = instance.exports["__rho_live_objects"] as () => number;
  let value: number | undefined;
  let trapped = false;
  try {
    value = main();
  } catch {
    trapped = true;
  }
  return { value, liveObjects: live(), trapped };
}

describe("rc: the unroll clone's per-copy reads and the trap-ended scope carrier", () => {
  it("a fn-value call inside a counting loop unrolls, balances, and folds exactly", async () => {
    // The monomorphic fold body: the for-over-array loop the oir counting
    // unroll rewrites into the 2x group + verbatim tail. Odd length, so the
    // group loop and the remainder loop both run.
    const { value, liveObjects } = await runMain(`
      fn fold(xs: Array[i32], init: i32, combine: (i32, i32) -> i32) -> i32 {
        let mut acc = init;
        for v in xs {
          acc = combine(acc, v);
        }
        acc
      }

      fn main() -> i32 {
        fold([10, 20, 30], 0, fn(a: i32, b: i32) -> i32 { a + b })
      }
    `);
    assert.equal(value, 60, "the fold must answer the exact left-to-right sum");
    assert.equal(liveObjects, 0, "the folded array must free");
  });

  it("the generic fold spelling (the api page's own doc fence) compiles and runs", async () => {
    // The generic spelling instantiates fold__i32__i32 — the name the
    // deep-link sweep's first refusal named. Two calls: over a literal
    // array and over an empty one (combine never called).
    const { value, liveObjects } = await runMain(`
      fn fold[T, A](xs: Array[T], init: A, combine: (A, T) -> A) -> A {
        let mut acc = init;
        for v in xs {
          acc = combine(acc, v);
        }
        acc
      }

      fn main() -> i32 {
        let full = fold([10, 20, 30], 0, fn(acc: i32, v: i32) -> i32 { acc + v });
        let none: Array[i32] = Array.new();
        let empty = fold(none, 5, fn(acc: i32, v: i32) -> i32 { acc + v });
        full + empty
      }
    `);
    assert.equal(value, 65, "60 from the elements, 5 from the empty fold");
    assert.equal(liveObjects, 0);
  });

  it("a match arm that always traps leaves its carrier to the live arm", async () => {
    // The `dead` helper shape: the Err arm never returns, so the arm's
    // result carrier is only ever written on paths that do not exist. The
    // Ok arm's value must flow, and the trap must stay silent here.
    const { value, liveObjects, trapped } = await runProj(`
      import "std/trap";

      enum Fail {
        Bad,
      }

      fn boom(e: Fail) -> Array[i32] {
        trap.raise(TrapKind.InvariantFailed, 0, 0, 0);
        return unreachable("the trap raised");
      }

      fn produce(fail: bool) -> Result[Array[i32], Fail] {
        if fail {
          Err(Fail.Bad)
        } else {
          Ok([1, 2])
        }
      }

      fn main() -> i32 {
        let out = match produce(false) {
          Ok(v) => v,
          Err(e) => boom(e),
        };
        out.len()
      }
    `);
    assert.equal(trapped, false, "the Ok arm must run to completion");
    assert.equal(value, 2, "the Ok arm's array flows through the match");
    assert.equal(liveObjects, 0);
  });

  it("the trapping arm still traps when it is the one that runs", async () => {
    // The same shape with the Err arm taken: the module must not refuse at
    // compile time, and the run must raise the trap (the host sees the
    // failure, not a silent wrong answer).
    const { trapped, value } = await runProj(`
      import "std/trap";

      enum Fail {
        Bad,
      }

      fn boom(e: Fail) -> Array[i32] {
        trap.raise(TrapKind.InvariantFailed, 0, 0, 0);
        return unreachable("the trap raised");
      }

      fn produce(fail: bool) -> Result[Array[i32], Fail] {
        if fail {
          Err(Fail.Bad)
        } else {
          Ok([1, 2])
        }
      }

      fn main() -> i32 {
        let out = match produce(true) {
          Ok(v) => v,
          Err(e) => boom(e),
        };
        out.len()
      }
    `);
    assert.equal(trapped, true, "the trapping arm raises");
    assert.equal(value, undefined, "no value crosses the trap");
  });
});
