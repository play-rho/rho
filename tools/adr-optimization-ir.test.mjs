/**
 * The optimizer ADR's freshness pin: the errors-page pattern applied to
 * the architecture decision record. `spec/internals/optimization-ir.md`
 * states the optimizer's architecture decisions — the structured-SSA
 * substrate that is the optimizer's one pipeline, the MIR/OIR boundary
 * (MIR the lowering's own IR, OIR the optimizer's structured-SSA
 * substrate), the declared dialect laws, the migration order the record
 * executed — and every load-bearing name it uses must be
 * the tree's: every compiler module the record cites must exist, the
 * spike it cites as step 1's evidence of shape must exist with the
 * surface the record claims, the record must be discoverable from the
 * internals index and from the pipeline page, and the not-wired law
 * (the spike is dev-only; the production pipeline imports none of it)
 * must hold in the source. A change that moves the tree away from what
 * the record says — a pass module renamed without the record following,
 * the spike surface changed, the index link dropped — fails here, and
 * so does an edit that detaches the record from the tree it describes.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (p) => readFileSync(`${ROOT}/${p}`, "utf8");

const ADR_PATH = "spec/internals/optimization-ir.md";
const adr = read(ADR_PATH);

describe("the optimizer ADR's discovery and structure", () => {
  it("exists under spec/internals/ and states its decisions", () => {
    assert.ok(existsSync(`${ROOT}/${ADR_PATH}`), `${ADR_PATH} must exist`);
    for (const section of [
      "## Decision 1 — structured SSA with block arguments, region at a time",
      "## Decision 2 — the structured-SSA substrate is the one optimization pipeline; MIR stays the lowering's own IR",
      "## Decision 3 — declared laws, not lowerer spelling",
      "## Decision 4 — the migration order, gated",
      "## Decision 5 — ownership, surface, and what this record forbids",
      "## Status",
    ]) {
      assert.ok(adr.includes(section), `the record must state '${section}'`);
    }
  });

  it("is linked from the internals index and from the pipeline page", () => {
    const overview = read("spec/overview.md");
    assert.ok(
      overview.includes("optimization-ir.md"),
      "spec/overview.md's internals list must name the record",
    );
    const pipeline = read("spec/internals/pipeline.md");
    assert.ok(
      pipeline.includes("spec/internals/optimization-ir.md"),
      "spec/internals/pipeline.md must point at the record",
    );
  });
});

describe("the optimizer ADR's names are the tree's", () => {
  it("every compiler module the record cites exists", () => {
    // Every `*.ts` span in the record resolves under packages/compiler/
    // — a pass module of src/ or src/oir/, or the test tree's dev-only
    // spike — so a rename that leaves the record behind fails here.
    const cited = [...adr.matchAll(/`([a-z][a-z0-9-]*\.ts)`/g)].map((m) => m[1]);
    assert.ok(cited.length >= 5, `the record must cite its pass modules (found ${cited.length})`);
    const missing = cited.filter(
      (name) =>
        !existsSync(join(ROOT, "packages", "compiler", "src", name)) &&
        !existsSync(join(ROOT, "packages", "compiler", "src", "oir", name)) &&
        !existsSync(join(ROOT, "packages", "compiler", "test", name)),
    );
    assert.deepEqual(missing, [], "the record cites compiler modules that do not exist");
  });

  it("the migration order names the passes their modules carry", () => {
    // Each migration step's substrate driver must carry the function the
    // pipeline calls, so the record's order stays the tree's order. The
    // fallback retirement deleted the per-function MIR treatments (the
    // bail census reads zero declines over the whole corpus — the
    // substrate is the only optimizer), so no mir* row belongs here any
    // more; a mir* file returning to the tree reds the record's citation
    // pin until this table and the record move with it.
    const expectations = [
      ["oir/constprop.ts", "export function oirConstprop"],
      ["oir/bounds.ts", "export function oirBoundsElision"],
      ["oir/hoist.ts", "export function oirHoistInvariantAccess"],
      ["oir/strength.ts", "export function oirReduceInductionAddresses"],
      ["oir/unroll.ts", "export function oirCountingUnrollLoops"],
      ["oir/unroll.ts", "export function oirLcgUnrollLoops"],
      ["oir/vec.ts", "export function vectorizeOnOir"],
      ["rc.ts", "export function insertRc"],
      ["rc.ts", "export function verifyRcBalance"],
    ];
    for (const [file, symbol] of expectations) {
      const src = read(`packages/compiler/src/${file}`);
      assert.ok(src.includes(symbol), `${file} must carry ${symbol} (the record's migration order names it)`);
    }
    const retired = readdirSync(join(ROOT, "packages", "compiler", "src", "oir")).filter((n) => n.startsWith("mir"));
    assert.deepEqual(retired, [], "the retired MIR treatments must stay deleted (the fallback retirement)");
  });

  it("names the opt levels the gate rides on", () => {
    const index = read("packages/compiler/src/index.ts");
    assert.ok(
      index.includes('opt?: "none" | "size" | "speed"'),
      "ProjectOptions carries the opt levels the record's gate compares across",
    );
    assert.ok(
      read("packages/cli/src/help.ts").includes("--opt"),
      "the CLI help spells --opt (the record's `--opt none` oracle)",
    );
  });
});

describe("the spike the record cites as step 1's evidence", () => {
  const SPIKE = "packages/compiler/test/ssair.ts";
  const SPIKE_TEST = "packages/compiler/test/ssair.test.ts";

  it("the production substrate carries the surface the record claims, and the record names both", () => {
    // Step 2 productionized the spike's substance under src/oir/: the
    // production modules carry the surface the record's decisions name,
    // the test-tree spike is their compatibility spell (its suite, the
    // lab driver and this pin keep addressing the one implementation),
    // and the record cites both by name. A rename that leaves the
    // record behind fails here.
    const form = read("packages/compiler/src/oir/form.ts");
    for (const name of ["lowerToOir", "dominates", "usesOf", "immediateDominator"]) {
      assert.ok(form.includes(`export function ${name}`), `src/oir/form.ts must export ${name}`);
    }
    assert.ok(form.includes("export class OirBail"), "src/oir/form.ts must export OirBail");
    assert.ok(
      read("packages/compiler/src/oir/fold.ts").includes("export function foldAndGvn"),
      "src/oir/fold.ts must export foldAndGvn (the record's step-2 rewrite)",
    );
    assert.ok(
      read("packages/compiler/src/oir/legalize.ts").includes("export function legalizeOir"),
      "src/oir/legalize.ts must export legalizeOir",
    );
    assert.ok(
      read("packages/compiler/src/oir/constprop.ts").includes("export function oirConstprop"),
      "src/oir/constprop.ts must export the pass driver",
    );
    assert.ok(existsSync(`${ROOT}/${SPIKE}`), "the spike module must exist in the compiler test tree");
    assert.ok(existsSync(`${ROOT}/${SPIKE_TEST}`), "the spike's tests must exist");
    const spike = read(SPIKE);
    for (const name of ["toSsa", "legalize", "foldAndGvn", "dominates", "usesOf", "immediateDominator", "Bail"]) {
      assert.ok(spike.includes(name), `the spike's compatibility surface must spell ${name}`);
    }
    assert.ok(adr.includes("ssair.ts") && adr.includes("ssair.test.ts"), "the record must cite the spike by name");
    assert.ok(adr.includes("src/oir/"), "the record must name the production substrate");
  });

  it("the production pipeline imports the substrate only through the registry (the record's wiring law)", () => {
    // The wire from the structured-SSA form to the pipeline is the
    // descriptor registry — the pipeline imports the pass driver, the
    // configuration names the engine — never a hidden hook, and never
    // the test-tree spike (a src module that spells the spike's name is
    // reaching into the dev tree).
    const pipeline = read("packages/compiler/src/pipeline.ts");
    assert.ok(
      pipeline.includes('from "./oir/constprop.js"') && pipeline.includes('"oir-constprop"'),
      "the pipeline must carry the OIR step as a registered descriptor",
    );
    const offenders = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name.endsWith(".ts")) {
          const src = readFileSync(p, "utf8");
          if (src.includes("ssair")) offenders.push(p);
        }
      }
    };
    walk(join(ROOT, "packages", "compiler", "src"));
    assert.deepEqual(offenders, [], "the production pipeline must not import the test-tree spike");
  });

  it("answers the record's round-trip claim through the real emitter", async () => {
    // The spike's own suite holds the evidence; this pin keeps the
    // surface honest end to end: a converted-and-legalized body runs
    // through the production emitter and answers identically.
    const { compile, instantiateRho } = await import("../packages/compiler/dist/src/index.js");
    const { toSsa, legalize } = await import("../packages/compiler/dist/test/ssair.js");
    const { emitWasm } = await import("../packages/compiler/dist/src/wasm/emit.js");
    const source = [
      "fn main() -> i32 {",
      "  let mut a: Array[i32] = Array.new(8, 0);",
      "  a.set(0, 5);",
      "  let mut sum = 0;",
      "  let x = a.get(0) * 2;",
      "  if x > 4 {",
      "    sum += x + 1;",
      "  } else {",
      "    sum += 1;",
      "  }",
      "  print(sum);",
      "  0",
      "}",
    ].join("\n");
    const result = compile(source, { path: "adr-spike.rho", opt: "none" });
    assert.equal(result.ok, true, result.ok ? "" : result.diagnostics.map((d) => d.message).join("; "));
    const main = result.ir.funcs.find((f) => f.name === "main");
    assert.ok(main, "the module carries main");
    const ssa = toSsa(main);
    const leg = legalize(main, ssa);
    const spliced = {
      ...result.ir,
      funcs: result.ir.funcs.map((f) => (f.name === "main" ? { ...f, body: leg.body, locals: leg.locals } : f)),
    };
    const bytes = emitWasm(spliced, "adr-spike.rho", undefined);
    const runOf = async (wasm) => {
      let out = "";
      const instance = await instantiateRho(wasm.slice(), (t) => {
        out += t;
      });
      return { out, exit: instance.exports.main(), live: instance.exports.__rho_live_objects() };
    };
    const original = await runOf(result.wasm);
    const legalized = await runOf(bytes);
    assert.deepEqual(legalized, original, "the legalized body answers identically");
    assert.equal(original.live, 0, "the run leaks nothing");
  });
});
