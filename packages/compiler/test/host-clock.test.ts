import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  compileProject,
  instantiateRho,
  rhoClockGroupFor,
  rhoClockImports,
} from "../src/index.js";

/**
 * Coverage gap (positive-path): the host side of the `rho_clock` extern
 * namespace — `rhoClockImports` and `rhoClockGroupFor` — was never exercised
 * in this suite; only the CLI's own tests drove it. These tests pin the
 * binding law the API documents: the default table binds each declared clock
 * import by exact field name, an import declared in an imported unit arrives
 * qualified (`unit::name`) and still binds through the `::` fallback, a
 * module that reads no clock merges nothing, and unreadable bytes answer
 * undefined instead of throwing.
 */

const PLAIN_CLOCK = `extern "rho_clock" fn monotonicMs() -> f64;
fn main() -> i32 { let t = monotonicMs(); return 0; }
`;

const IMPORTED_CLOCK_MAIN = `import "tick.rho";
fn main() -> i32 { let t = tick::elapsed(1.0); return t as i32; }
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

  it("binds an import declared in an imported unit through the '::' fallback", async () => {
    const project = compileProject(IMPORTED_CLOCK_MAIN, {
      resolve: (name) => (name === "tick.rho" ? IMPORTED_CLOCK_UNIT : null),
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    // The import section spells the qualified name; the group binds it anyway.
    const mod = new WebAssembly.Module(project.result.wasm!.slice());
    const imports = WebAssembly.Module.imports(mod).filter((i) => i.module === "rho_clock");
    assert.ok(
      imports.some((i) => i.name.includes("::")),
      `an imported unit's extern arrives qualified: ${JSON.stringify(imports)}`,
    );
    const group = rhoClockGroupFor(project.result.wasm!);
    assert.ok(group !== undefined, "the qualified clock import is bound by the fallback");
    // The table binds under the section's exact field name (qualified); the
    // `::` fallback is how the default table's function was FOUND.
    const clockGroup = group!["rho_clock"] as Record<string, () => number>;
    const bound = clockGroup["tick::monotonicMs"] ?? clockGroup["monotonicMs"];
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
