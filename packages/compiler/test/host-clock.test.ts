import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  compileProject,
  instantiateRho,
  rhoClockGroupFor,
  rhoClockImports,
  run,
} from "../src/index.js";

/**
 * The host side of the `rho_clock` extern namespace — `rhoClockImports` and
 * `rhoClockGroupFor`. These tests pin the binding law the API documents:
 * the default table binds each declared clock import by exact field name,
 * an import declared in an imported unit arrives qualified (`unit.name`)
 * and still binds through the qualification fallback, a module that reads no clock
 * merges nothing, and unreadable bytes answer undefined instead of throwing.
 * The negative laws sit beside them: a clock extern the table does not
 * cover binds nothing (instantiate fails with the engine's named
 * shortfall), a declared-but-uncalled clock extern contributes no import
 * and no group (the tree-shaking law every extern keeps), a declared
 * signature the default fn's shape does not match still binds by NAME (the
 * engine coerces the call), and both externs together bind both.
 */

const PLAIN_CLOCK = `extern "rho_clock" fn monotonicMs() -> f64;
fn main() -> i32 { let t = monotonicMs(); return 0; }
`;

const IMPORTED_CLOCK_MAIN = `import "tick.rho";
fn main() -> i32 { let t = tick.elapsed(1.0); return t as i32; }
`;

const IMPORTED_CLOCK_UNIT = `extern "rho_clock" fn monotonicMs() -> f64;
pub fn elapsed(x: f64) -> f64 { return monotonicMs() - x; }
`;

describe("host clock: rhoClockGroupFor binding law", () => {
  it("binds a plain-name clock import and the module runs with the default table", async () => {
    const result = compile(PLAIN_CLOCK);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const group = rhoClockGroupFor(result.wasm!);
    assert.ok(group !== undefined, "a clock-reading module's group exists");
    const monotonic = (group!["rho_clock"] as Record<string, (() => number) | undefined>)["monotonicMs"];
    assert.equal(typeof monotonic, "function", "the exact field name is bound");
    assert.ok(monotonic!() >= 0, "the default monotonic reading is a non-negative ms value");
    // The bound group is exactly what instantiate needs: the clock module
    // instantiates and runs main to completion.
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: group!,
    });
    assert.equal((instance.exports["main"] as () => number)(), 0);
  });

  it("binds an import declared in an imported unit through the qualification fallback", async () => {
    const project = compileProject(IMPORTED_CLOCK_MAIN, {
      resolve: (name) => (name === "tick.rho" ? IMPORTED_CLOCK_UNIT : null),
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    // The import section spells the qualified name; the group binds it anyway.
    const mod = new WebAssembly.Module(project.result.wasm!.slice());
    const imports = WebAssembly.Module.imports(mod).filter((i) => i.module === "rho_clock");
    assert.ok(
      imports.some((i) => i.name.includes(".")),
      `an imported unit's extern arrives qualified: ${JSON.stringify(imports)}`,
    );
    const group = rhoClockGroupFor(project.result.wasm!);
    assert.ok(group !== undefined, "the qualified clock import is bound by the fallback");
    // The table binds under the section's exact field name (qualified); the
    // qualification fallback is how the default table's function was FOUND.
    const clockGroup = group!["rho_clock"] as Record<string, () => number>;
    const bound = clockGroup["tick.monotonicMs"] ?? clockGroup["monotonicMs"];
    assert.equal(typeof bound, "function");
  });

  it("answers undefined for a module that imports no clock at all", () => {
    const result = compile("fn main() -> i32 { return 7; }");
    assert.equal(result.ok, true);
    assert.equal(rhoClockGroupFor(result.wasm!), undefined);
  });

  it("answers undefined for bytes that are not a module", () => {
    assert.equal(rhoClockGroupFor(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])), undefined);
  });

  it("rhoClockImports exposes both default clock functions", () => {
    const group = rhoClockImports()["rho_clock"] as Record<string, () => number>;
    assert.equal(typeof group["monotonicMs"], "function");
    assert.equal(typeof group["wallEpochMs"], "function");
    // The wall clock reads whole milliseconds since the Unix epoch.
    assert.ok(group["wallEpochMs"]!() > 1_000_000_000_000, "wall epoch reading is past 2001");
  });
});

describe("host clock: the negative and edge laws", () => {
  it("a rho_clock extern the default table does not cover binds nothing, and the shortfall is named", async () => {
    // The law host.ts spells: an import NEITHER name covers is left
    // unbound — the group carries no partial binding for it, and a host
    // that merges nothing fails at instantiate with the engine's own
    // missing-import error naming the pair. `run` resolves that into the
    // one-line missing-import text naming `rho_clock.hiccups`.
    const UNKNOWN_CLOCK = `extern "rho_clock" fn hiccups() -> f64;
fn main() -> i32 { let t = hiccups(); return 0; }
`;
    const result = compile(UNKNOWN_CLOCK);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    assert.equal(
      rhoClockGroupFor(result.wasm!),
      undefined,
      "an uncovered clock name binds no group at all — never a partial one",
    );
    const run1 = await run(UNKNOWN_CLOCK);
    assert.equal(run1.ok, false, "the uncovered import fails the run");
    assert.match(run1.error ?? "", /rho_clock\.hiccups/);
  });

  it("a rho_clock extern named like an inherited Object.prototype member binds nothing, never a prototype function", async () => {
    // `toString` is a legal identifier, so this extern declaration
    // compiles — and the clock table binds by exact name: an uncovered
    // name binds no group at all. A bare member lookup over the table
    // would answer Object.prototype.toString here and bind a bogus clock
    // instead of leaving the shortfall to the engine's named refusal.
    const PROTO_CLOCK = `extern "rho_clock" fn toString() -> f64;
fn main() -> i32 { let t = toString(); return 0; }
`;
    const result = compile(PROTO_CLOCK);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    assert.equal(
      rhoClockGroupFor(result.wasm!),
      undefined,
      "an inherited-member-named clock binds no group — never a prototype function",
    );
    const run1 = await run(PROTO_CLOCK);
    assert.equal(run1.ok, false, "the uncovered import fails the run");
    assert.match(run1.error ?? "", /rho_clock\.toString/);
  });

  it("a declared but never-called clock extern contributes no import and no group", async () => {
    // The tree-shaking law every extern keeps, crossing the clock
    // namespace: the declaration alone is not the import — the reachable
    // call is. The module instantiates with no clock group whatsoever.
    const UNCALLED_CLOCK = `extern "rho_clock" fn monotonicMs() -> f64;
fn main() -> i32 { return 5; }
`;
    const result = compile(UNCALLED_CLOCK);
    assert.equal(result.ok, true);
    const mod = new WebAssembly.Module(result.wasm!.slice());
    const clockImports = WebAssembly.Module.imports(mod).filter((i) => i.module === "rho_clock");
    assert.deepEqual(clockImports, [], "an uncalled clock extern is no import");
    assert.equal(rhoClockGroupFor(result.wasm!), undefined);
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null);
    assert.equal((instance.exports["main"] as () => number)(), 5);
  });

  it("a declared signature the default fn's shape does not match still binds, by name", async () => {
    // Binding is by NAME only: the table's fn is bound under the section's
    // field whatever parameter list the declaration spells, and the engine
    // adapts the call (the extra f64 argument is passed, the default fn
    // answers its own reading). The compile never shapes the host fn.
    const WRONG_SIG = `extern "rho_clock" fn monotonicMs(scale: f64) -> f64;
fn main() -> i32 { let t = monotonicMs(2.0); return 0; }
`;
    const result = compile(WRONG_SIG);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const group = rhoClockGroupFor(result.wasm!)!["rho_clock"] as Record<string, () => number>;
    assert.equal(typeof group["monotonicMs"], "function", "the exact field name binds regardless of shape");
    const run1 = await run(WRONG_SIG);
    assert.equal(run1.ok, true, `the name-bound module runs: ${run1.error}`);
    assert.equal(run1.exit, 0);
  });

  it("a module declaring both clock externs binds both, and both answer", async () => {
    const BOTH_CLOCKS = `extern "rho_clock" fn monotonicMs() -> f64;
extern "rho_clock" fn wallEpochMs() -> f64;
fn main() -> i32 {
  let m = monotonicMs();
  let w = wallEpochMs();
  if m < 0.0 { return 1; }
  if w < 1000000000000.0 { return 2; }
  if m > w { return 3; }
  return 0;
}
`;
    const result = compile(BOTH_CLOCKS);
    assert.equal(result.ok, true);
    const group = rhoClockGroupFor(result.wasm!)!["rho_clock"] as Record<string, () => number>;
    assert.equal(typeof group["monotonicMs"], "function");
    assert.equal(typeof group["wallEpochMs"], "function");
    const run1 = await run(BOTH_CLOCKS);
    assert.equal(run1.ok, true, `both clocks answer through one run: ${run1.error}`);
    assert.equal(run1.exit, 0, "monotonic is a non-negative reading, wall an epoch past 2001");
  });
});
