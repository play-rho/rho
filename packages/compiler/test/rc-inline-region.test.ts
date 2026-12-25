import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, compileProject, instantiateRho } from "../src/index.js";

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
