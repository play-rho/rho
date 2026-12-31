import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, lowerCheckedForTest } from "../src/index.js";
import type { IrFunc, IrInstr } from "../src/index.js";
import { buildPipeline, pipelineConfigOf, runPassPipeline } from "../src/pipeline.js";
import { createPassDev } from "../src/pipeline-dev.js";
import { verifyRcBalance } from "../src/rc.js";
import { INLINE_BODY_BUDGET, inlineFunctions, instrCount } from "../src/inline.js";
import { lowerModule } from "../src/lower.js";
import type { IrModule } from "../src/ir.js";

/**
 * The inliner's own suite (inline.ts): the fires, the budget law, the
 * declared refusals, the site edges, and the interaction guards. Every shape
 * claim reads the IR the pass actually produced — driven through the pass
 * manager's single-pass selection (`runPassPipeline(..., { only: [...] })`),
 * or through the pass's own exported entry when a pin needs a budget scale
 * the levels do not spell — and every behavioral claim runs the whole
 * compile in the real engine, asserting the computed value and the
 * zero-live-objects law.
 *
 * The pass's other dedicated legs live beside this file: the declared-locals
 * ceiling and its graceful degradation in locals-ceiling.test.ts, and the
 * spliced region's RC landing-state shapes in rc-inline-region.test.ts.
 */

/** Child instruction lists of one instruction, in walk order. */
function kids(instr: IrInstr): IrInstr[][] {
  if (instr.k === "if") return [instr.then, instr.else];
  if (instr.k === "while") return [instr.condInstrs, instr.body];
  if (instr.k === "switch") return [...instr.cases.map((c) => c.body), instr.fallback];
  if (instr.k === "blockScope") return [instr.body];
  return [];
}

/** Depth-first walk in source order (parents before their nested lists). */
function walkOrdered(instrs: IrInstr[], visit: (instr: IrInstr) => void): void {
  for (const instr of instrs) {
    visit(instr);
    for (const child of kids(instr)) walkOrdered(child, visit);
  }
}

/** Direct calls a function body spells to a given target name. */
function callsTo(fn: IrFunc, name: string): number {
  let n = 0;
  walkOrdered(fn.body, (instr) => {
    if (instr.k === "call" && instr.func === name) n++;
  });
  return n;
}

/** Spliced regions in a function body (every site the inliner took). */
function regionCount(fn: IrFunc): number {
  let n = 0;
  walkOrdered(fn.body, (instr) => {
    if (instr.k === "blockScope") n++;
  });
  return n;
}

/** Regions nested inside a `while` body (sites the pass took in a loop). */
function regionsInsideLoops(fn: IrFunc): number {
  let n = 0;
  const visit = (instrs: IrInstr[], inLoop: boolean): void => {
    for (const instr of instrs) {
      if (instr.k === "blockScope" && inLoop) n++;
      for (const child of kids(instr)) visit(child, inLoop || instr.k === "while");
    }
  };
  visit(fn.body, false);
  return n;
}

function fnByName(ir: IrModule, name: string): IrFunc {
  const fn = ir.funcs.find((f) => f.name === name);
  assert.ok(fn !== undefined, `expected the function ${name}`);
  return fn;
}

/** Check and lower one source — the pre-pass module the drives start from. */
function lowerOf(source: string): IrModule {
  const checked = check(source);
  assert.equal(checked.ok, true, `check failed: ${JSON.stringify(checked.diagnostics, null, 2)}`);
  return lowerCheckedForTest(checked);
}

/** Lower, then run exactly the named passes through the manager. */
function drive(source: string, only: readonly string[], level: "speed" | "size" = "speed"): IrModule {
  const ir = lowerOf(source);
  runPassPipeline(ir, pipelineConfigOf({ opt: level }), undefined, undefined, { only });
  return ir;
}

/** Compile, run `main`, and assert balance plus the zero-live-object law. */
async function runMain(
  source: string,
  opts?: Parameters<typeof compile>[1],
): Promise<{ value: number | bigint; live: number }> {
  const result = compile(source, opts);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
  assert.ok(result.wasm, "expected wasm output");
  const instance = await instantiateRho(result.wasm.slice());
  const main = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = main();
  return { value, live: live() };
}

/**
 * The budget-law shape: one tiny callee, many uniform sites. The callee's
 * body is 7 mapped instructions at today's lowering, so a splice costs
 * `siteSize = 1 + movable + bodySize`; the tests derive every expectation
 * from that measured size rather than a spelled constant.
 */
const budgetProgram = (sites: number): string => `
fn addk(a: i32, b: i32) -> i32 {
  let t = a + b;
  return t + 1;
}
fn main() -> i32 {
  let mut acc = 0;
${Array.from({ length: sites }, (_, i) => `  acc = acc + addk(1, ${i});`).join("\n")}
  return acc;
}
`;

/** One splice's cost in the pass's own metric, measured off the lowered IR. */
function addkSiteSize(ir: IrModule): number {
  const callee = fnByName(ir, "addk");
  const movable = callee.params.filter((p) => p.wasm !== "none").length;
  // One per site: the blockScope region, the per-parameter binding stores,
  // and the callee's mapped body (a plain trailing `return` maps 1:1).
  return 1 + movable + instrCount(callee.body);
}

/** The fires: sites that splice, with the run staying exact. */
describe("inline: the fires", () => {
  it("a small callee's single site splices into a region and the run stays exact", async () => {
    const source = `
      fn dup(x: i32) -> i32 {
        return x * 3 + x;
      }
      fn main() -> i32 {
        dup(4)
      }
    `;
    const ir = drive(source, ["inline"]);
    const main = fnByName(ir, "main");
    assert.equal(callsTo(main, "dup"), 0, "the single site spliced: no call remains");
    assert.equal(regionCount(main), 1, "the site became one region");
    const { value, live } = await runMain(source);
    assert.equal(value, 16, "the spliced body computed 4 * 3 + 4");
    assert.equal(live, 0);
  });

  it("every site of a hot callee splices, including the sites inside a loop body", async () => {
    const source = `
      fn step(x: i32) -> i32 {
        return x + 2;
      }
      fn main() -> i32 {
        let a = step(1);
        let mut acc = 0;
        let mut i = 0;
        while i < 6 {
          acc = acc + step(i);
          i += 1;
        }
        let b = step(10);
        return a + acc + b;
      }
    `;
    const ir = drive(source, ["inline"]);
    const main = fnByName(ir, "main");
    assert.equal(callsTo(main, "step"), 0, "all three sites spliced");
    assert.equal(regionCount(main), 3, "one region per site");
    assert.equal(regionsInsideLoops(main), 1, "the loop-body site spliced inside the while");
    const { value, live } = await runMain(source);
    const loopSum = (() => {
      let acc = 0;
      for (let i = 0; i < 6; i++) acc += i + 2;
      return acc;
    })();
    assert.equal(value, 3 + loopSum + 12, "each site computed x + 2 at its own argument");
    assert.equal(live, 0);
  });

  it("argument binding: a parameter read several times, a heap parameter consumed, a composite returned", async () => {
    const source = `
      struct Pair { a: i32, b: i32 }
      fn dup(x: i32) -> i32 {
        return x * 3 + x;
      }
      fn greet(s: string) -> i32 {
        return s.len() + 1;
      }
      fn mk(x: i32) -> Pair {
        return Pair { a: x, b: x + 1 };
      }
      fn main() -> i32 {
        let d = dup(4);
        let g = greet("abcd");
        let p = mk(5);
        return d + g + p.a * 100 + p.b * 10;
      }
    `;
    const ir = drive(source, ["inline"]);
    const main = fnByName(ir, "main");
    for (const name of ["dup", "greet", "mk"]) {
      assert.equal(callsTo(main, name), 0, `${name}'s site spliced`);
    }
    assert.equal(regionCount(main), 3);
    const { value, live } = await runMain(source);
    // d = dup(4) = 16, g = greet("abcd") = 5, p = mk(5) = { a: 5, b: 6 }.
    assert.equal(value, 16 + 5 + 5 * 100 + 6 * 10, "the bindings read each parameter the way the call passed it");
    assert.equal(live, 0, "the composite the callee allocated released at the caller's scope end");
  });
});

/** The budget law: the per-module instruction budget bounds the splice count. */
describe("inline: the budget law", () => {
  it("a tiny global budget admits exactly floor(budget / siteSize) sites, earliest first", () => {
    const sites = 40;
    const ir = lowerOf(budgetProgram(sites));
    const siteSize = addkSiteSize(ir);
    assert.ok(siteSize <= INLINE_BODY_BUDGET, "the precondition: the callee itself is eligible");
    // GLOBAL_INSTR_BUDGET (inline.ts) scaled to 50: the pass admits a site
    // while the remaining budget covers its whole splice, in body order.
    const scale = 0.002;
    const budget = Math.floor(25_000 * scale);
    const expectedSites = Math.floor(budget / siteSize);
    assert.ok(expectedSites > 0 && expectedSites < sites, `the shape: a partial cutoff (${expectedSites} of ${sites})`);
    const result = inlineFunctions(ir, scale);
    assert.equal(result.sites, expectedSites, "exactly the budget-covered sites landed");
    assert.equal(
      result.iterations,
      expectedSites * siteSize === budget ? 1 : 2,
      "the fixpoint stops the iteration after the budget closed",
    );
    const main = fnByName(ir, "main");
    assert.equal(regionCount(main), expectedSites, "the admitted sites became regions");
    assert.equal(callsTo(main, "addk"), sites - expectedSites, "the later sites kept their calls");
    // Module order and body order: every kept call sits after every region.
    const marks: string[] = [];
    walkOrdered(main.body, (instr) => {
      if (instr.k === "blockScope") marks.push("R");
      if (instr.k === "call" && instr.func === "addk") marks.push("C");
    });
    assert.equal(
      marks.join(""),
      "R".repeat(expectedSites) + "C".repeat(sites - expectedSites),
      "the earliest sites inlined and the tail stayed calls",
    );
  });

  it("the speed level's budget covers every site; the size level's half budget cuts the tail", async () => {
    const sites = 1500;
    const source = budgetProgram(sites);
    const siteSize = addkSiteSize(lowerOf(source));
    const speed = drive(source, ["inline"], "speed");
    const speedMain = fnByName(speed, "main");
    assert.equal(regionCount(speedMain), sites, "the full budget spliced every site");
    assert.equal(callsTo(speedMain, "addk"), 0);
    const size = drive(source, ["inline"], "size");
    const sizeMain = fnByName(size, "main");
    const expectedSpliced = Math.floor(Math.floor(25_000 * 0.5) / siteSize);
    assert.ok(expectedSpliced > 0 && expectedSpliced < sites, "the shape: the halved budget cuts mid-module");
    assert.equal(regionCount(sizeMain), expectedSpliced, "the size level spliced exactly its budget's worth");
    assert.equal(callsTo(sizeMain, "addk"), sites - expectedSpliced, "the tail kept its calls");
    // Exactness: whichever sites the budgets admit, the run computes the sum.
    const expected = (() => {
      let acc = 0;
      for (let i = 0; i < sites; i++) acc += 1 + i + 1;
      return acc;
    })();
    const atSpeed = await runMain(source);
    assert.equal(atSpeed.value, expected);
    assert.equal(atSpeed.live, 0);
    const atSize = await runMain(source, { opt: "size" });
    assert.equal(atSize.value, expected, "the degraded build computes the same sum");
    assert.equal(atSize.live, 0);
  });
});

/** The entry-frozen eligibility: the body budget measures the pass-entry
 * body, so the fixpoint's own cascade (a wrapper splicing into its callee)
 * never un-admits a callee whose entry measured inside the gate. */
describe("inline: the entry-frozen eligibility", () => {
  it("a core callee the cascade grows past the gate still splices into the caller's loop", async () => {
    // The measured shape that forced the law (the ndarray census driver):
    // `core` enters within the budget, but iteration 1 splices `mix`'s
    // sites into it — the re-measure would read it over the gate in
    // iteration 2 and refuse the very splice into main the entry budget
    // admitted, leaving the core call the chain exists to answer. The
    // grown body stays bounded by the site-time gates (the caller's
    // doubling cap, the global instruction budget, the locals ceiling),
    // and the over-budget `big` helper inside core keeps its calls: the
    // gate moves WHO is admitted (entry sizes), never the site-time cost
    // accounting.
    const source = `
      fn mix(x: i32) -> i32 {
        let a = x * 3;
        let b = a + x;
        let c = b - a / 2;
        let d = c ^ (x + 5);
        let e = d + c - b;
        let f = e * 2 - d;
        return f + e - c;
      }
      fn core(a: i32, b: i32) -> i32 {
        let t = mix(a) + mix(b);
        let u = t * 2 - a + mix(a + b);
        let v = u ^ (b + 7) + mix(u - 1) + mix(t + 2);
        return v + t - u;
      }
      fn wrap(a: i32, b: i32) -> i32 {
        let p = core(a, b);
        let q = p * 3 - a;
        return q + p - b;
      }
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 5 {
          acc += wrap(i, 7);
          i += 1;
        }
        acc
      }
    `;
    const lowered = lowerOf(source);
    const core = fnByName(lowered, "core");
    const wrap = fnByName(lowered, "wrap");
    // The preconditions: both chain callees measure within the gate at
    // pass entry, and core's own body carries enough `mix` sites that
    // their splices grow it past the gate mid-fixpoint (the measured
    // cascade: the mapped mix bodies sum far over the gate).
    const coreEntry = instrCount(core.body);
    assert.ok(coreEntry <= INLINE_BODY_BUDGET, `the precondition: core enters within the gate (got ${coreEntry})`);
    assert.ok(instrCount(wrap.body) <= INLINE_BODY_BUDGET, "the precondition: wrap enters within the gate");
    assert.ok(callsTo(core, "mix") >= 4, "the precondition: core carries the cascade's food");
    const ir = drive(source, ["inline"]);
    const main = fnByName(ir, "main");
    assert.equal(callsTo(main, "wrap"), 0, "the wrapper spliced into main's loop");
    assert.equal(callsTo(main, "core"), 0, "the core call the entry budget admitted landed with it");
    assert.equal(callsTo(main, "mix"), 0, "the helper's sites folded inside the spliced core");
    const { value, live } = await runMain(source);
    // The same sum, computed beside the pass: mix and core spelled out.
    const mix = (x: number): number => {
      const a = x * 3;
      const b = a + x;
      const c = b - Math.trunc(a / 2);
      const d = (c ^ (x + 5)) | 0;
      const e = d + c - b;
      const f = e * 2 - d;
      return f + e - c;
    };
    let expected = 0;
    for (let i = 0; i < 5; i++) {
      const t = mix(i) + mix(7);
      const u = t * 2 - i + mix(i + 7);
      // rho's `^` binds looser than `+` (the precedence probe named it):
      // the source line groups as u ^ ((b + 7) + mix(u - 1) + mix(t + 2)).
      const v = (u ^ ((7 + 7 + mix(u - 1) + mix(t + 2)) | 0)) | 0;
      const core = v + t - u;
      // wrap's own layer on core's answer: q = p * 3 - a; q + p - b.
      expected += 4 * core - i - 7;
    }
    assert.equal(Number(value), expected, "the folded chain computes the wrapped sum");
    assert.equal(live, 0);
  });
});

/** The refusals: every declared reason the source can reach. */
describe("inline: the refusals", () => {
  it("a self-recursive callee keeps its calls and the program runs", async () => {
    const source = `
      fn fib(n: i32) -> i32 {
        if n < 2 { n } else { fib(n - 1) + fib(n - 2) }
      }
      fn main() -> i32 {
        fib(10)
      }
    `;
    const ir = drive(source, ["tailrec", "inline"]);
    const main = fnByName(ir, "main");
    const fib = fnByName(ir, "fib");
    assert.equal(callsTo(main, "fib"), 1, "the caller's site kept its call");
    assert.equal(callsTo(fib, "fib"), 2, "the callee's self-calls kept their calls: no self-splice");
    assert.equal(regionCount(main), 0);
    const { value, live } = await runMain(source);
    assert.equal(value, 55);
    assert.equal(live, 0);
  });

  it("a mutually recursive pair keeps both sides' calls", async () => {
    // The `+ 0` keeps each call out of tail position, so tailrec leaves the
    // cycle's call edges standing for the SCC rule to see. ping steps n mod 2.
    const source = `
      fn ping(n: i32) -> i32 {
        if n == 0 { 0 } else { pong(n - 1) + 0 }
      }
      fn pong(n: i32) -> i32 {
        if n == 0 { 1 } else { ping(n - 1) + 0 }
      }
      fn main() -> i32 {
        if ping(10) == 0 && pong(10) == 1 && ping(7) == 1 && pong(7) == 0 { 0 } else { 1 }
      }
    `;
    const ir = drive(source, ["tailrec", "inline"]);
    const ping = fnByName(ir, "ping");
    const pong = fnByName(ir, "pong");
    const main = fnByName(ir, "main");
    assert.ok(callsTo(main, "ping") > 0, "main kept its ping sites");
    assert.ok(callsTo(main, "pong") > 0, "main kept its pong sites");
    assert.equal(callsTo(ping, "pong"), 1, "the cycle's edge kept its call");
    assert.equal(callsTo(pong, "ping"), 1, "the cycle's other edge kept its call");
    assert.equal(regionCount(main), 0);
    const { value, live } = await runMain(source);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("a callee over the body budget keeps its call while the small twin splices", async () => {
    const pad = Array.from({ length: 16 }, (_, i) => `  s += ${i + 1};`).join("\n");
    const source = `
      fn big(k: i32) -> i32 {
        let mut s = 0;
${pad}
        return s + k;
      }
      fn small(k: i32) -> i32 {
        let s = k + 1;
        return s;
      }
      fn main() -> i32 {
        let b = big(10);
        let s = small(5);
        return b + s;
      }
    `;
    const lowered = lowerOf(source);
    assert.ok(
      instrCount(fnByName(lowered, "big").body) > INLINE_BODY_BUDGET,
      "the precondition: the big callee measures over the gate",
    );
    assert.ok(
      instrCount(fnByName(lowered, "small").body) <= INLINE_BODY_BUDGET,
      "the precondition: the twin measures under it",
    );
    const ir = drive(source, ["inline"]);
    const main = fnByName(ir, "main");
    assert.equal(callsTo(main, "big"), 1, "the over-budget callee kept its call");
    assert.equal(callsTo(main, "small"), 0, "the under-budget twin spliced");
    assert.equal(regionCount(main), 1);
    const { value, live } = await runMain(source);
    assert.equal(value, 146 + 6);
    assert.equal(live, 0);
  });

  it("an extern callee keeps its call, and the host function still runs", async () => {
    const source = `
      extern "env" fn scale(x: i32) -> i32;
      fn main() -> i32 {
        scale(4)
      }
    `;
    const ir = drive(source, ["inline"]);
    const main = fnByName(ir, "main");
    assert.equal(callsTo(main, "scale"), 1, "the import's call site stayed a call");
    assert.equal(regionCount(main), 0, "nothing spliced: an extern has no body to inline");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { env: { scale: (x: number) => x * 3 } },
    });
    assert.equal((instance.exports.main as () => number)(), 12, "the kept call reached the host");
  });

  it("a noInline callee keeps its calls even inside the body budget", async () => {
    // main returning Result materializes the Err epilogue's Show printer and
    // the lowering marks it noInline (lower/functions.ts). The printer's body
    // measures inside the gate, so the flag alone is what keeps its call.
    const source = `
      enum Fail { Bad(i32) }
      fn main() -> Result[i32, Fail] {
        Err(Fail.Bad(7))
      }
    `;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics, null, 2));
    assert.ok(result.rcVerify?.ok);
    const ir = result.ir!;
    const printers = ir.funcs.filter((f) => f.noInline === true);
    assert.equal(printers.length, 1, "the Err epilogue's Show printer carries the flag");
    const printer = printers[0]!;
    assert.ok(
      instrCount(printer.body) <= INLINE_BODY_BUDGET,
      "the precondition: the printer is inside the body budget, so only the flag keeps the call",
    );
    let kept = 0;
    for (const fn of ir.funcs) kept += callsTo(fn, printer.name);
    assert.ok(kept > 0, "the printer's call survived the pass: noInline callees are never spliced");
  });

  it("a callee with a return inside its loop beside a mid-body return keeps its calls", async () => {
    // The relay shape the OIR seal's loop-leave hand-off does not model:
    // an in-loop `return` and a non-loop, non-trailing `return` elsewhere
    // in the same body. Splicing the measured member of the class (the
    // match-arm relay — std/toml's TomlValue__findEntry spelling) refuses
    // the balance verifier with E9000, and master's own dist refuses
    // identically at the same admission, so the refusal is the splice
    // machinery's latent edge — such callees keep their calls until the
    // hand-off is re-derived. The gate is the whole class, not one layout:
    // the guard-first twin (its mid-body return before the loop) keeps its
    // calls too, though a splice of that layout alone verifies clean
    // today — the verdict reads the shape, never the scan order.
    const source = `
      enum Tag { Yes, No }
      fn findTagged(t: Tag, xs: Array[Bytes], key: Bytes) -> Option[Bytes] {
        match t {
          Tag.Yes => {
            for x in xs {
              if x == key { return Some(x); }
            }
            None
          },
          _ => None,
        }
      }
      fn findGuard(xs: Array[Bytes], key: Bytes) -> Option[Bytes] {
        if key == "".intoBytes() { return None; }
        for x in xs {
          if x == key { return Some(x); }
        }
        None
      }
      fn main() -> i32 {
        let xs = ["a".intoBytes(), "b".intoBytes()];
        let mut hits = 0;
        if findTagged(Tag.Yes, xs, "b".intoBytes()).isSome() { hits += 1; }
        if findGuard(xs, "b".intoBytes()).isSome() { hits += 2; }
        hits
      }
    `;
    const lowered = lowerOf(source);
    for (const name of ["findTagged", "findGuard"]) {
      assert.ok(
        instrCount(fnByName(lowered, name).body) <= INLINE_BODY_BUDGET,
        `the precondition: ${name} measures inside the body budget, so only the shape gate keeps its call`,
      );
    }
    const ir = drive(source, ["inline"]);
    const main = fnByName(ir, "main");
    assert.ok(callsTo(main, "findTagged") > 0, "the match-arm relay kept its calls");
    assert.ok(callsTo(main, "findGuard") > 0, "the guard-first relay kept its calls");
    assert.equal(regionCount(main), 0, "neither site spliced: no region anywhere in the caller");
    const { value, live } = await runMain(source);
    assert.equal(value, 3);
    assert.equal(live, 0);
  });

  it("the twin shape stays admitted: a return inside its loop beside only the trailing return splices", async () => {
    // The gate's boundary: the same find loop with nothing but the
    // trailing return beside it — the one mid-loop return is not the
    // refusal. This is the boxed-layout find's shape (inline-enums.test.ts
    // pins its bytes); here the splice itself is the claim.
    const source = `
      fn find(xs: Array[Bytes], key: Bytes) -> Option[Bytes] {
        for x in xs {
          if x == key { return Some(x); }
        }
        None
      }
      fn main() -> i32 {
        let xs = ["a".intoBytes(), "b".intoBytes()];
        if find(xs, "b".intoBytes()).isSome() { 1 } else { 0 }
      }
    `;
    const lowered = lowerOf(source);
    assert.ok(
      instrCount(fnByName(lowered, "find").body) <= INLINE_BODY_BUDGET,
      "the precondition: the twin measures inside the body budget",
    );
    const ir = drive(source, ["inline"]);
    assert.equal(callsTo(fnByName(ir, "main"), "find"), 0, "the trailing-only twin spliced");
    const { value, live } = await runMain(source);
    assert.equal(value, 1);
    assert.equal(live, 0);
  });

  it("the instrumented build's step-stamped callee keeps its call; the plain build splices it", () => {
    const source = `
      fn add2(x: i32) -> i32 {
        let y = x + 1;
        return y + 1;
      }
      fn main() -> i32 {
        add2(1)
      }
    `;
    // debug: "full" stamps a step-hook call at every statement boundary; a
    // stamped callee is refused (the splice would run under the caller's
    // frame id). The stamp precondition is asserted on the lowered body.
    const instrumented = lowerModule(check(source), { debug: "full" });
    let stamped = 0;
    walkOrdered(fnByName(instrumented, "add2").body, (instr) => {
      if (instr.k === "call" && instr.debugStep !== undefined) stamped++;
    });
    assert.ok(stamped > 0, "the precondition: the lowered callee carries step stamps");
    const baseline = regionCount(fnByName(instrumented, "main"));
    runPassPipeline(instrumented, pipelineConfigOf({ opt: "speed" }), undefined, undefined, { only: ["inline"] });
    const main = fnByName(instrumented, "main");
    assert.equal(regionCount(main), baseline, "no site spliced under the instrumented lowering");
    assert.equal(callsTo(main, "add2"), 1, "the stamped callee kept its call");
    // The plain twin: the same source splices.
    const plain = drive(source, ["inline"]);
    const plainMain = fnByName(plain, "main");
    assert.equal(regionCount(plainMain), 1);
    assert.equal(callsTo(plainMain, "add2"), 0);
  });

  it("the unwind build's pad-carrying callee keeps its call; the abort build splices it", async () => {
    const source = `
      fn logged(x: i32) -> i32 {
        defer println("logged");
        return x + 1;
      }
      fn main() -> i32 {
        logged(1)
      }
    `;
    // panic: true allocates the defer registration's pad facts on the
    // function (compileChecked maps build.panic === "unwind" to it); the
    // precondition is asserted on the lowered function.
    const unwinding = lowerModule(check(source), { panic: true });
    const logged = fnByName(unwinding, "logged");
    assert.ok((logged.padDefers?.length ?? 0) > 0, "the precondition: the callee carries pad facts");
    runPassPipeline(unwinding, pipelineConfigOf({ opt: "speed" }), undefined, undefined, { only: ["inline"] });
    const main = fnByName(unwinding, "main");
    assert.equal(regionCount(main), 0, "the pad-carrying callee's site stayed a call");
    assert.equal(callsTo(main, "logged"), 1, "its own try_table wrapper is what makes its defers run");
    const abort = drive(source, ["inline"]);
    const abortMain = fnByName(abort, "main");
    assert.equal(regionCount(abortMain), 1, "without the pads the same callee splices");
    const { value, live } = await runMain(source, { build: { panic: "unwind" } });
    assert.equal(value, 2, "the kept call still runs and the defer fires on the natural exit");
    assert.equal(live, 0);
  });

  it("a value-struct mut self method keeps its writeback calls", async () => {
    const source = `
      value struct V { a: i32, b: i32 }
      impl V {
        fn bump(mut self, k: i32) -> V {
          self.a += k;
          self.b += k * 2;
          self
        }
      }
      fn main() -> i32 {
        let mut v = V { a: 1, b: 2 };
        v = v.bump(3);
        let w = v.bump(1);
        return w.a * 100 + w.b;
      }
    `;
    const lowered = lowerOf(source);
    const bump = lowered.funcs.find((f) => f.extraResult !== undefined);
    assert.ok(bump !== undefined, "the precondition: the method carries the writeback channel");
    let dst2Sites = 0;
    walkOrdered(fnByName(lowered, "main").body, (instr) => {
      if (instr.k === "call" && instr.dst2 !== undefined) dst2Sites++;
    });
    assert.ok(dst2Sites > 0, "the precondition: the sites carry the writeback destination");
    runPassPipeline(lowered, pipelineConfigOf({ opt: "speed" }), undefined, undefined, { only: ["inline"] });
    const main = fnByName(lowered, "main");
    assert.equal(callsTo(main, bump.name), dst2Sites, "every writeback site kept its call");
    assert.equal(regionCount(main), 0);
    const { value, live } = await runMain(source);
    assert.equal(value, 510, "the writebacks landed member-wise: a = 5, b = 10");
    assert.equal(live, 0);
  });
});

/** The edges: the site shapes the eligibility law has to decide cleanly. */
describe("inline: the edges", () => {
  it("an empty callee, a bare statement call, and a single-return callee all splice", async () => {
    const source = `
      fn nothing() {}
      fn seven() -> i32 {
        return 7;
      }
      fn main() -> i32 {
        nothing();
        seven();
        seven()
      }
    `;
    const ir = drive(source, ["inline"]);
    const main = fnByName(ir, "main");
    assert.equal(callsTo(main, "nothing"), 0, "the empty body spliced");
    assert.equal(callsTo(main, "seven"), 0, "the single-return callee spliced at both sites");
    assert.equal(regionCount(main), 3, "one region per site, the unused result's site included");
    const { value, live } = await runMain(source);
    assert.equal(value, 7);
    assert.equal(live, 0);
  });

  it("a call in a condition, a zero-iteration loop's call, and a callee with its own break splice", async () => {
    const source = `
      fn dup(x: i32) -> i32 {
        return x * 3 + x;
      }
      fn pick(k: i32) -> i32 {
        if k > 2 { return 9; }
        1
      }
      fn stopAt3(n: i32) -> i32 {
        let mut i = 0;
        while i < n {
          if i == 3 { break; }
          i += 1;
        }
        i
      }
      fn main() -> i32 {
        let mut c = 0;
        if pick(3) == 9 { c = 1; }
        let lb = stopAt3(10);
        let mut zi = 0;
        let mut d = 0;
        while zi < 0 {
          d = dup(zi);
          zi += 1;
        }
        return c * 100 + lb * 10 + d;
      }
    `;
    const ir = drive(source, ["inline"]);
    const main = fnByName(ir, "main");
    for (const name of ["pick", "stopAt3", "dup"]) {
      assert.equal(callsTo(main, name), 0, `${name}'s site spliced`);
    }
    assert.equal(regionCount(main), 3);
    // The early-return pick spliced too: the region law maps `return 9` to a
    // carrier store plus leaveBlock, and the run judges it.
    const { value, live } = await runMain(source);
    assert.equal(value, 130, "c = 1, the break stopped at 3, the zero-iteration loop moved nothing");
    assert.equal(live, 0);
  });

  it("nested callees chase to a fixpoint: a shallow chain splices whole", async () => {
    const source = `
      fn g2(x: i32) -> i32 {
        return x + 2;
      }
      fn g1(x: i32) -> i32 {
        return g2(x) + 1;
      }
      fn main() -> i32 {
        g1(1)
      }
    `;
    const ir = drive(source, ["inline"]);
    const main = fnByName(ir, "main");
    assert.equal(callsTo(main, "g1"), 0);
    assert.equal(callsTo(main, "g2"), 0, "the inner site arrived inside g1's splice and was chased");
    assert.equal(regionCount(main), 2, "one region per original site, both in the caller now");
    const { value, live } = await runMain(source);
    assert.equal(value, 4);
    assert.equal(live, 0);
  });

  it("a chain deeper than the fixpoint leaves exactly one frontier call, and the run stays exact", async () => {
    const depth = 40;
    const fns: string[] = [];
    for (let i = depth; i >= 2; i--) {
      fns.push(`fn f${i}(x: i32) -> i32 { return f${i - 1}(x) + 1; }`);
    }
    fns.push(`fn f1(x: i32) -> i32 { return x + 1; }`);
    const source = [...fns, `fn main() -> i32 { f${depth}(0) }`].join("\n");
    const ir = drive(source, ["inline"]);
    const main = fnByName(ir, "main");
    const frontier: number[] = [];
    for (let i = 1; i <= depth; i++) {
      if (callsTo(main, `f${i}`) > 0) frontier.push(i);
    }
    assert.equal(frontier.length, 1, "the chain truncated at one frontier");
    assert.ok(frontier[0]! >= 2, "the fixpoint peeled at least the outermost callee");
    assert.ok(frontier[0]! <= depth - 1, "the cap held: the chain did not inline whole");
    assert.ok(regionCount(main) >= 1, "the peeled levels spliced");
    const { value, live } = await runMain(source);
    assert.equal(value, depth, "the truncated chain computes the same depth sum");
    assert.equal(live, 0);
  });

  it("the tailrec-produced loop shape splices and deep recursion stays constant-stack", async () => {
    const source = `
      fn sumTo(n: i32, acc: i32) -> i32 {
        if n == 0 { acc } else { sumTo(n - 1, acc + n) }
      }
      fn main() -> i32 {
        sumTo(50000, 0)
      }
    `;
    const ir = drive(source, ["tailrec", "inline"]);
    const main = fnByName(ir, "main");
    const sumTo = fnByName(ir, "sumTo");
    assert.equal(callsTo(sumTo, "sumTo"), 0, "tailrec replaced the self-call with a loop");
    assert.equal(callsTo(main, "sumTo"), 0, "the rewritten loop spliced into the caller");
    assert.equal(regionCount(main), 1, "the splice's region holds the loop");
    const { value, live } = await runMain(source);
    assert.equal(value, 1_250_025_000, "50,000-deep tail recursion ran as the spliced loop");
    assert.equal(live, 0);
  });
});

/** The interaction guards: the manager's checks over the pass's output. */
describe("inline: the interaction guards", () => {
  it("the manager's verify-each runs the control-shape law over the spliced module", () => {
    const source = `
      fn pick(x: i32) -> i32 {
        if x > 10 { return 10; }
        x
      }
      fn main() -> i32 {
        let mut seen = Array.new[i32]();
        let mut i = 0;
        while i < 8 {
          seen.push(pick(i));
          i += 1;
        }
        let mut t = 0;
        for x in seen { t += x; }
        t
      }
    `;
    // The pass declares rewritesControlFlow, so the manager's verify-each
    // checks the control shape after it — over early-return regions, loop
    // sites, and the collector call. A shape violation throws naming the
    // pass; a clean run reaches the asserts.
    const ir = lowerOf(source);
    const dev = createPassDev({ verifyEach: true });
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, dev, { only: ["inline"] });
    assert.deepEqual(dev.report.passes.map((r) => r.name), ["inline"]);
    const main = fnByName(ir, "main");
    assert.equal(callsTo(main, "pick"), 0);
    assert.ok(regionCount(main) >= 1);
  });

  it("rc-insert after inline balances: the combined drive verifies clean through verify-each", () => {
    const source = `
      fn pick(x: i32) -> i32 {
        if x > 10 { return 10; }
        x
      }
      fn main() -> i32 {
        let mut seen = Array.new[i32]();
        let mut i = 0;
        while i < 8 {
          seen.push(pick(i));
          i += 1;
        }
        let mut t = 0;
        for x in seen { t += x; }
        t
      }
    `;
    // With the insert phase in the selection, the manager's verify-each runs
    // the balance verifier over the merged bodies after rc-insert — the same
    // law the shipped verifier applies to every full compile.
    const ir = lowerOf(source);
    const dev = createPassDev({ verifyEach: true });
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, dev, {
      only: ["inline", "rc-insert"],
    });
    assert.deepEqual(dev.report.passes.map((r) => r.name), ["inline", "rc-insert"]);
    assert.equal(verifyRcBalance(ir).ok, true, "the merged module balances");
    assert.equal(
      callsTo(fnByName(ir, "main"), "pick"),
      0,
      "the spliced shape the balance held on",
    );
    assert.ok(regionCount(fnByName(ir, "main")) >= 1);
  });

  it("the manager's inclusion law: inline rides the optimizing levels after tailrec, and none stands it down", () => {
    const speedNames = buildPipeline(pipelineConfigOf({ opt: "speed" })).map((p) => p.name);
    assert.ok(speedNames.includes("inline"), "the speed level includes the pass");
    assert.ok(
      speedNames.indexOf("inline") > speedNames.indexOf("tailrec"),
      "after tailrec: rewritten loops are never re-inlined through",
    );
    assert.ok(
      speedNames.indexOf("inline") < speedNames.indexOf("rc-insert"),
      "before rc-insert: the merged body receives its RC operations like hand-written code",
    );
    assert.ok(
      buildPipeline(pipelineConfigOf({ opt: "size" })).map((p) => p.name).includes("inline"),
      "the size level runs the same pass at the halved budgets",
    );
    assert.ok(
      !buildPipeline(pipelineConfigOf({ opt: "none" })).map((p) => p.name).includes("inline"),
      "the none level stands the pass down: no A/B switch re-arms it, the level is the off law",
    );
  });
});

/**
 * The numeric stack's dtype shape: a per-element
 * call through a monomorphized trait method with array arguments
 * (`d.store(y, i, d.load(x, i) + ...)`) used to keep its call at about
 * 2.3 ns per element — the order of a call that did not inline. The cure:
 * the trait leaf with array arguments inlines at its borrowed-receiver
 * site, its parameters substituting the caller's own slots (the flat leaf
 * path — no frame, no region), and rc-insert's borrowed-receiver selection
 * moves the access helpers onto the borrowed reads. The hot loop then
 * carries only what the direct spelling carries: the runtime access
 * helpers over borrowed receivers, no leaf call, no RC traffic.
 */
describe("inline: the monomorphized trait leaf rides the borrowed ABI", () => {
  const traitProgram = `
trait Dtype {
  fn load(mut self, a: Array[f32], i: i32) -> f32;
  fn store(mut self, mut a: Array[f32], i: i32, v: f32);
}

struct F32D {
  pad: i32,
}

impl Dtype for F32D {
  fn load(mut self, a: Array[f32], i: i32) -> f32 {
    return a[i];
  }

  fn store(mut self, mut a: Array[f32], i: i32, v: f32) {
    a[i] = v;
  }
}

fn axpyD[Dt: Dtype](mut y: Array[f32], x: Array[f32], alpha: f32, n: i32, mut d: Dt) {
  let mut i = 0;
  while i < n {
    d.store(y, i, d.load(y, i) + alpha * d.load(x, i));
    i += 1;
  }
}

fn main() -> i32 {
  let n = 1024;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y: Array[f32] = Array.new(n, 1.25);
  let alpha: f32 = 1.25;
  let d = F32D { pad: 0 };
  axpyD(y, x, alpha, n, d);
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ck = ck + (y[i].toBits() as i64);
    i += 1;
  }
  (ck % 97) as i32
}`;

  it("the instance's hot loops carry no leaf call, no region and no RC traffic — only the borrowed access helpers", () => {
    const r = compile(traitProgram);
    assert.equal(r.ok, true, `compile failed: ${JSON.stringify(r.diagnostics, null, 2)}`);
    assert.ok(r.rcVerify?.ok, "the shipped balance verifier holds");
    const ir = r.ir!;
    const instance = fnByName(ir, "axpyD__F32D");
    assert.equal(callsTo(instance, "F32D__load"), 0, "the load leaf folded: no call anywhere in the instance");
    assert.equal(callsTo(instance, "F32D__store"), 0, "the store leaf folded: no call anywhere in the instance");
    assert.equal(regionCount(instance), 0, "the flat leaf path splices no blockScope region");
    // Inside every loop: no dup/drop (no RC traffic), and every call is a
    // runtime access or window helper taken on a borrowed receiver.
    const loopBodies: IrInstr[][] = [];
    walkOrdered(instance.body, (instr) => {
      if (instr.k === "while") loopBodies.push(instr.condInstrs, instr.body);
    });
    assert.ok(loopBodies.length >= 1, "the instance carries its hot loop");
    for (const list of loopBodies) {
      walkOrdered(list, (instr) => {
        assert.ok(instr.k !== "dup" && instr.k !== "drop", `no RC traffic in the hot loop: ${instr.k}`);
        if (instr.k === "call") {
          assert.equal(instr.borrowRecv, true, `the loop's helper ${instr.func} rides the borrowed ABI`);
          assert.ok(
            /^(rho_(array|bytes)_(get|set|len)|rho_simd_)/.test(instr.func),
            `the loop's call is a runtime access or window helper, not a leaf: ${instr.func}`,
          );
        }
      });
    }
  });

  it("the trait spelling answers what the direct spelling answers, leak-free", async () => {
    const direct = `
fn axpyDirect(mut y: Array[f32], x: Array[f32], alpha: f32, n: i32) {
  let mut i = 0;
  while i < n {
    y[i] = y[i] + alpha * x[i];
    i += 1;
  }
}

fn checksum(y: Array[f32], n: i32) -> i32 {
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ck = ck + (y[i].toBits() as i64);
    i += 1;
  }
  (ck % 97) as i32
}

fn main() -> i32 {
  let n = 1024;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y: Array[f32] = Array.new(n, 1.25);
  axpyDirect(y, x, 1.25, n);
  checksum(y, n)
}`;
    const trait = traitProgram;
    const a = await runMain(trait);
    const b = await runMain(direct);
    assert.equal(a.value, b.value, "the trait spelling answers the direct spelling's checksum");
    assert.equal(a.live, 0, "the trait spelling runs leak-free");
    assert.equal(b.live, 0, "the direct spelling runs leak-free");
  });
});
