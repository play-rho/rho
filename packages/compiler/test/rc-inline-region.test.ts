import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, compileProject, instantiateRho, lowerCheckedForTest, type IrInstr } from "../src/index.js";
import { pipelineConfigOf, runPassPipeline } from "../src/pipeline.js";
import type { IrModule } from "../src/ir.js";

/**
 * The RC discipline over an inlined early-return region (`blockScope` +
 * `leaveBlock`): the inliner rewrites each spliced callee `return` into a
 * store plus `leaveBlock`, and control lands after the block from every such
 * exit plus the fall-through. The region's landing state is the merge of
 * those paths — a body whose every live path leaves through `leaveBlock`
 * never runs a branch merge, so the shared state map would otherwise carry
 * the last walked branch's state, and a spliced tail temp consumed on every
 * live path can read `maybe` (or a live slot read consumed) at the
 * continuation. These pins hold the balance law on the shapes that splice a
 * match-tail printer into a generic method: the checker materializes the
 * Show printer for the interpolated composite, its match-tail body splices
 * into the method's failure path, and every live path out of the region
 * leaves through `leaveBlock` while the dispatch's dead fallback is
 * `unreachable`.
 *
 * Every scenario also runs through the real runner and asserts
 * `__rho_live_objects()` reads zero after `main` — the deterministic-RC law:
 * every strong count taken is dropped on every exit path.
 */

/** Compile, run `main`, and assert balance plus the zero-live-object law. */
async function runMain(source: string): Promise<{ value: number | bigint; live: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify?.diagnostics)}`);
  assert.ok(result.wasm, "expected wasm output");
  const instance = await instantiateRho(result.wasm.slice());
  const main = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = main();
  return { value, live: live() };
}

/** The documented shape: a generic `mut self` method whose failure line
 * interpolates a composite value, over a two-variant enum the Show printer
 * renders per variant. The method returns unit, so its own walk reaches the
 * function's exit without a `return`. */
const SEED = `
      struct Suite { fails: Array[string] }

      impl Suite {
        fn eq[T](mut self, label: string, want: T, got: T) {
          self.fails.push("\${label}: want \${want}, got \${got}");
        }
      }

      enum ShapeApi {
        Circle(f64),
        Nil,
      }

      fn main() -> i32 {
        let mut s = Suite { fails: Array.new[string]() };
        s.eq("pt", ShapeApi.Circle(1.5), ShapeApi.Circle(2.5));
        if s.fails.len() != 1 { return 1; }
        if s.fails[0] != "pt: want Circle(1.5), got Circle(2.5)" { return 2; }
        0
      }
    `;

describe("rc: the inlined region's landing state", () => {
  it("a spliced printer's tail temp balances when every live path leaves the region through leaveBlock", async () => {
    // The recorded line's byte-exact compare inside `main` doubles as the
    // printer's output pin: `value` is 0 only when the spliced printer
    // rendered both sides correctly and the balance held.
    const { value, live } = await runMain(SEED);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("the same shape rides a two-module project: the method lives in module test, the caller instantiates the enum", async () => {
    const lib = `
      pub struct Suite {
        fails: Array[string],
        checks: i32,
      }

      impl Suite {
        fn record(mut self, msg: string) {
          self.fails.push(msg);
          self.checks += 1;
        }

        fn decide(mut self, ok: bool, msg: string) {
          if ok {
            self.checks += 1;
          } else {
            self.record(msg);
          }
        }

        pub fn eq[T](mut self, label: string, want: T, got: T) {
          self.decide(want == got, "\${label}: want \${want}, got \${got}");
        }
      }
    `;
    const driver = `
      import "test";

      enum ShapeApi {
        Circle(f64),
        Nil,
      }

      fn main() -> i32 {
        let mut s = test.Suite { fails: Array.new[string](), checks: 0 };
        s.eq("pt", ShapeApi.Circle(1.5), ShapeApi.Circle(2.5));
        if s.fails.len() != 1 { return 1; }
        if s.fails[0] != "pt: want Circle(1.5), got Circle(2.5)" { return 2; }
        if s.checks != 1 { return 3; }
        0
      }
    `;
    const project = compileProject(driver, {
      resolve: (path) => (path === "test.rho" ? lib : null),
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics, null, 2));
    assert.ok(project.result.rcVerify?.ok, JSON.stringify(project.result.rcVerify?.diagnostics));
    const instance = await instantiateRho(project.result.wasm!.slice());
    const main = instance.exports.main as () => number;
    const live = instance.exports.__rho_live_objects as () => number;
    assert.equal(main(), 0);
    assert.equal(live(), 0);
  });

  it("fifty failing checks through a loop end at zero live objects", async () => {
    const { value, live } = await runMain(`
      struct Suite { fails: Array[string] }

      impl Suite {
        fn eq[T](mut self, label: string, want: T, got: T) {
          self.fails.push("\${label}: want \${want}, got \${got}");
        }
      }

      enum ShapeApi {
        Circle(f64),
        Nil,
      }

      fn main() -> i32 {
        let mut s = Suite { fails: Array.new[string]() };
        let mut i = 0;
        while i < 50 {
          s.eq("pt", ShapeApi.Circle(i as f64 + 0.5), ShapeApi.Circle(i as f64 + 0.25));
          i += 1;
        }
        s.fails.len()
      }
    `);
    assert.equal(value, 50);
    assert.equal(live, 0);
  });

  it("the bool-returning sibling keeps the balance through its early return", async () => {
    const { value, live } = await runMain(`
      struct Suite { fails: Array[string] }

      impl Suite {
        fn eq[T](mut self, label: string, want: T, got: T) -> bool {
          if want == got {
            true
          } else {
            self.fails.push("\${label}: want \${want}, got \${got}");
            false
          }
        }
      }

      enum ShapeApi {
        Circle(f64),
        Nil,
      }

      fn main() -> i32 {
        let mut s = Suite { fails: Array.new[string]() };
        let bad = s.eq("pt", ShapeApi.Circle(1.5), ShapeApi.Circle(2.5));
        let ok = s.eq("pt", ShapeApi.Circle(1.5), ShapeApi.Circle(1.5));
        if bad != false { return 1; }
        if ok != true { return 2; }
        if s.fails.len() != 1 { return 3; }
        if s.fails[0] != "pt: want Circle(1.5), got Circle(2.5)" { return 4; }
        0
      }
    `);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("a leaveBlock after completed blocks resolves its region frame by stamp, not by array index", async () => {
    // The splice lands at a call site whose walk has already pushed and
    // popped frames (the early `if`, the `while`, its inner `if`): the
    // scope stamp the `leaveBlock` resolves counts every push the function
    // ever made, so indexing the frame stack by it reads past the top. The
    // boundary frame is found by its stamp; the landing state merges into
    // the continuation and the function balances.
    const { value, live } = await runMain(`
      fn pick(x: f64) -> f64 {
        if x < 0.0 {
          return -0.0;
        }
        0.0
      }

      fn calc(x: f64, n: i32) -> f64 {
        if x.isNaN() {
          return x;
        }
        let mut r: i64 = 1;
        let mut d = n;
        while d > 0 {
          r = r + r;
          if r >= 8 {
            r = r - 8;
          }
          d -= 1;
        }
        if r == 0 {
          return pick(x);
        }
        if x > 1.0 {
          return 1.5;
        }
        x
      }

      fn main() -> i32 {
        let a = calc(-2.5, 3);
        let b = calc(2.5, 2);
        if a == 0.0 && b == 1.5 {
          0
        } else {
          1
        }
      }
    `);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });
});

/**
 * The stamp law's control-flow shapes. `dropFramesUpTo` resolves its boundary
 * frame by the kind's top stamp (`frameTops`), never by an array index — the
 * walk's pop and push cycles run the two counts apart — so a `break` that
 * runs AFTER scope regions have completed inside the loop, a `break` nested
 * in interleaved loop frames of both kinds, and a `leaveBlock` fired while a
 * dozen region frames are live must each land on the right frame. The IR
 * shape assertions hold the machinery in place (the inliner's budget changes
 * could otherwise silently shrink the shape to something the stamp law never
 * exercises); the runner holds the balance law on every exit path.
 */

/** The deepest `blockScope` nesting in a function's tree. */
function regionDepth(instrs: IrInstr[]): number {
  let best = 0;
  const walk = (list: IrInstr[], depth: number): void => {
    for (const instr of list) {
      if (instr.k === "blockScope") {
        best = Math.max(best, depth + 1);
        walk(instr.body, depth + 1);
      } else if (instr.k === "if") {
        walk(instr.then, depth);
        walk(instr.else, depth);
      } else if (instr.k === "while") {
        walk(instr.body, depth);
        walk(instr.condInstrs ?? [], depth);
      } else if (instr.k === "switch") {
        for (const c of instr.cases) walk(c.body, depth);
        walk(instr.fallback ?? [], depth);
      }
    }
  };
  walk(instrs, 0);
  return best;
}

/** Whether the function's tree carries the given instruction kinds. */
function carriesKinds(instrs: IrInstr[], kinds: ReadonlySet<string>): boolean {
  const found = new Set<string>();
  const walk = (list: IrInstr[]): void => {
    for (const instr of list) {
      if (kinds.has(instr.k)) found.add(instr.k);
      if (instr.k === "blockScope") walk(instr.body);
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.body);
        walk(instr.condInstrs ?? []);
      } else if (instr.k === "switch") {
        for (const c of instr.cases) walk(c.body);
        walk(instr.fallback ?? []);
      }
    }
  };
  walk(instrs);
  return [...kinds].every((k) => found.has(k));
}

/** Lower, inline, and RC-insert one checked module — the same pass order the
 * full compile runs, driven here so a test can assert the IR's shape: the
 * registered passes through the manager's selection, never a hand-rolled
 * call list. */
function insertRcAfterInline(source: string): IrModule {
  const checked = check(source);
  assert.equal(checked.ok, true, `check failed: ${JSON.stringify(checked.diagnostics, null, 2)}`);
  const lowered = lowerCheckedForTest(checked);
  runPassPipeline(lowered, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
    only: ["inline", "rc-insert"],
  });
  return lowered;
}

describe("rc: the stamp law's control-flow shapes", () => {
  it("a loop whose body closes a scope region, then breaks, drops by the loop stamp", async () => {
    // The churn before the breaking loop pushes and pops scope and loop
    // frames, so `frameSeq` counts well past the frame stack's length by the
    // time the `break` runs: a boundary read as an array subscript lands
    // outside the stack (or on the wrong frame), and the drops either miss
    // the region's slots or release the array the break must survive.
    const source = `
      fn probe(x: i32) -> i32 {
        if x > 10 { return 10; }
        x
      }

      fn main() -> i32 {
        let mut seen = Array.new[i32]();
        let warm = probe(1);
        if warm != 1 { return 3; }
        let mut w = 0;
        while w < 2 {
          let t = probe(w);
          seen.push(t);
          w += 1;
        }
        let mut i = 0;
        while i < 20 {
          let clamped = probe(i);
          if clamped == 10 {
            seen.push(clamped);
            break;
          }
          i += 1;
        }
        if seen.len() != 3 { return 1; }
        if seen[0] != 0 || seen[1] != 1 || seen[2] != 10 { return 2; }
        0
      }
    `;
    const ir = insertRcAfterInline(source);
    const main = ir.funcs.find((fn) => fn.name === "main");
    assert.ok(main !== undefined);
    assert.ok(
      carriesKinds(main.body, new Set(["blockScope", "leaveBlock", "brk"])),
      "the shape splices an early-return region into the loop whose body then breaks",
    );
    const { value, live } = await runMain(source);
    assert.equal(value, 0);
    assert.equal(live, 0, "the break's drop walk released the region's slots and nothing else");
  });

  it("a break inside if-in-while with loop and scope frames interleaved resolves both kinds' stamps", async () => {
    // The inner `break` runs with the inner region already completed (its
    // scope frame popped) and the inner loop frame the live boundary; the
    // outer `break` runs with the inner loop frame popped too. Two kinds'
    // stamps interleave through the same walk, and the array the breaks must
    // survive is homed in the function frame above both loops.
    const source = `
      fn probe(x: i32) -> i32 {
        if x > 3 { return 3; }
        x
      }

      fn main() -> i32 {
        let mut hits = Array.new[i32]();
        let mut i = 0;
        while i < 4 {
          let outer = probe(i);
          let mut j = 0;
          while j < 4 {
            let inner = probe(j + i);
            if inner == 3 {
              hits.push(inner);
              break;
            }
            j += 1;
          }
          if outer == 3 {
            hits.push(outer);
            break;
          }
          i += 1;
        }
        // Four pushes from the inner loops (one per i) plus the fifth at
        // i=3, where the inner loop fires first and the outer break pushes
        // behind it — both exit kinds inside one iteration.
        if hits.len() != 5 { return 1; }
        if hits[0] != 3 || hits[4] != 3 { return 2; }
        0
      }
    `;
    const ir = insertRcAfterInline(source);
    const main = ir.funcs.find((fn) => fn.name === "main");
    assert.ok(main !== undefined);
    assert.ok(
      carriesKinds(main.body, new Set(["blockScope", "leaveBlock", "brk"])),
      "both breaks ride spliced regions: one per loop",
    );
    const { value, live } = await runMain(source);
    assert.equal(value, 0);
    assert.equal(live, 0);
  });

  it("a leaveBlock fires while a dozen regions are live, and every stamp resolves", async () => {
    // A chain of small early-returning callees spliced into a caller with
    // enough of its own code that the inliner's growth budget nests the
    // whole chain (the default budgets stop a bare caller at depth four).
    // The deep call walks in, and the innermost early return fires its
    // `leaveBlock` while eleven outer region frames are live; the cascade
    // unwinds one stamp at a time. Every region's slots drop on the deep
    // exit, and nothing the continuation reads is released early.
    const depth = 12;
    let chain = "";
    for (let n = depth; n >= 2; n--) {
      chain += `
        fn f${n}(x: i32) -> i32 {
          if x > ${n} { return ${100 + n}; }
          x
        }
      `;
    }
    for (let n = 2; n < depth; n++) {
      chain = chain.replace(
        `  fn f${n}(x: i32) -> i32 {
          if x > ${n} { return ${100 + n}; }
          x
        }`,
        `  fn f${n}(x: i32) -> i32 {
          let y = f${n + 1}(x);
          if y != x { return y; }
          y
        }`,
      );
    }
    let pad = "";
    for (let i = 0; i < 80; i++) pad += `    let p${i} = ${i} + 1;\n`;
    const source = `
      ${chain}
      fn f1(x: i32) -> i32 {
        let y = f2(x);
        if y != x { return y; }
        y
      }

      fn main() -> i32 {
${pad}
        let a = f1(1);
        let b = f1(200);
        if a == 1 && b == ${100 + depth} && p0 == 1 && p79 == 80 { 0 } else { 1 }
      }
    `;
    // The IR shape assertion: the chain nested past ten regions inside main.
    const ir = insertRcAfterInline(source);
    const main = ir.funcs.find((fn) => fn.name === "main");
    assert.ok(main !== undefined);
    assert.ok(regionDepth(main.body) >= 10, `the chain must nest past ten regions, found ${regionDepth(main.body)}`);
    const { value, live } = await runMain(source);
    assert.equal(value, 0, "the deep call walked in, the innermost early return cascaded out, both answers read");
    assert.equal(live, 0, "every nested region's slots released on the deep exits");
  });
});
