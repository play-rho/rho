#!/usr/bin/env node
/**
 * The RcVerifier branch-fold copy A/B (lab/results/rcverif-copies.json) —
 * the compile-side profile sweep's measured cure record.
 *
 * The compile-side --cpu-prof sweep on master 988d2a0e4 named the
 * RcVerifier's fold (`resumeChild`, dist rc.js:2629) as the top
 * non-boundary self-time site: 5.41% of a mathpaper compile, 5.23% of a
 * kernels-into compile, with `rebind` and the verifier-side `new Map`
 * copies riding the same mechanism (raw profiles summarized in the record;
 * captures in lab/profiles/perf2, gitignored). The cure removes the copies
 * that provably installed identical entries:
 *
 *   - the `if` head copied the state twice and rebound one copy back over
 *     identical content (the then branch now walks this.state itself — the
 *     entry snapshot was taken from the same map one line above);
 *   - the `switch` head did the same (armState = copy of the copy);
 *   - the ifThen fold copied the restored entry snapshot twice more
 *     (elseState, savedState) and rebound one copy back, handing the copy
 *     through — the same snapshot now rides through directly (it is
 *     read-only: every later use rebinds or reads it, never mutates);
 *   - the ifElse fold's pre-branch entry restore moved into the one branch
 *     whose answer reads this.state (the other three wholly overwrite it);
 *   - the switchArm fold's next-arm spawn did the copy + rebind dance;
 *     the final restore moved into the no-live-arm branch.
 *
 * Every fold's final map contents are the old form's byte-for-byte: the
 * differential compiles the same corpus and the modules come out
 * sha256-identical (the record carries the table), and the diagnostics the
 * two verifier versions produce are deep-equal on every entry.
 *
 * Method — the house one: one Node process, both verifier versions loaded
 * from the same dist tree (`rc-old.js` snapshot beside the built modules,
 * its relative imports resolving against the current build; the snapshot is
 * regenerated from `git show <base>:packages/compiler/src/rc.ts` through
 * the overlay tsc build spelled in .gitignore's rcverif-old row), rounds
 * interleaved with the order rotated per round, one calibrationReading()
 * between rounds, min-of-rounds per side, only within-record ratios
 * claimed. Two legs per entry:
 *
 *   - `verify` — the verifier alone on a fixed post-insert IR (the same
 *     module object both sides read; the verifier is read-only over it);
 *   - `pipeline` — the shipped phase sequence end to end (fresh IR each
 *     call, the rcverify step calling one side or the other), the
 *     user-visible wall.
 *
 * Usage: pnpm build && node lab/rcverif-copies-ab.mjs [--rounds 7]
 *   [--out <path>] [--skip-old-build]
 */

import { performance } from "node:perf_hooks";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import os from "node:os";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { calibrationReading } from "../packages/compiler/dist/src/calibration.js";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages/compiler/dist/src");

const arg = (flag, dflt) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
};
const ROUNDS = Number(arg("--rounds", "7"));
const OUT = arg("--out", "lab/results/rcverif-copies.json");

// ---------- the old-side snapshot (recipe spelled in .gitignore) ----------

const OLD_SRC_DIR = join(ROOT, "lab/.rcverif-old");
const OLD_MODULE = join(DIST, "rc-old.js");
if (!existsSync(OLD_MODULE)) {
  if (!arg("--skip-old-build") && existsSync(OLD_SRC_DIR)) {
    execSync("npx tsc -p lab/.rcverif-old/tsconfig.json", { cwd: ROOT, stdio: "inherit" });
  }
  if (!existsSync(join(OLD_SRC_DIR, "dist/rc.js"))) {
    console.error(`missing old-side snapshot: build it per .gitignore's rcverif-old row, or pass --skip-old-build with ${OLD_MODULE} in place`);
    process.exit(2);
  }
  copyFileSync(join(OLD_SRC_DIR, "dist/rc.js"), OLD_MODULE);
}
process.on("exit", () => {
  try {
    unlinkSync(OLD_MODULE);
  } catch {}
});

const { parse } = await import(join(DIST, "parser.js"));
const { checkModule } = await import(join(DIST, "checker.js"));
const { buildProject } = await import(join(DIST, "project.js"));
const { compile } = await import(join(DIST, "index.js"));
const { lowerModule } = await import(join(DIST, "lower.js"));
const { eliminateTailRecursion } = await import(join(DIST, "tailrec.js"));
const { inlineFunctions } = await import(join(DIST, "inline.js"));
const { devirtualizeCalls } = await import(join(DIST, "devirt.js"));
const { propagateConstants } = await import(join(DIST, "constprop.js"));
const { elideBoundsChecks } = await import(join(DIST, "bounds.js"));
const { rewriteBulkFills } = await import(join(DIST, "bulkfill.js"));
const { rewriteBulkCopies } = await import(join(DIST, "bulkcopy.js"));
const { presizeComputedFills } = await import(join(DIST, "presize.js"));
const { unrollLcgRecurrences } = await import(join(DIST, "lcgunroll.js"));
const { unrollCountingLoops } = await import(join(DIST, "unroll.js"));
const { insertRc } = await import(join(DIST, "rc.js"));
const { hoistInvariantAccess } = await import(join(DIST, "hoist.js"));
const { reduceInductionAddresses } = await import(join(DIST, "strength.js"));
const { coalesceTempLocals } = await import(join(DIST, "coalesce.js"));
const { emitWasm } = await import(join(DIST, "wasm/emit.js"));
const { verifyRcBalance: verifyNew } = await import(join(DIST, "rc.js"));
const { verifyRcBalance: verifyOld } = await import(join(DIST, "rc-old.js"));

// ---------- corpus (the six compile-side profile representatives) ----------

const diskResolve = diskResolver();
const scope = (dir) => [{ dir, dependencies: repoDependencyTable() }];
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** The match generator (stack-safety.test.ts's shape) at fast-suite scale. */
function loopMatchSource(arms) {
  let src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  let mut t = 0;
  let x = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    t += match x {
`;
  for (let k = 0; k < arms; k++) {
    src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
  }
  src += `      _ => 0,
    };
    i += 1;
  }
  t
}
`;
  return src;
}

const CORPUS = [
  { name: "kernels-conv", source: read("tests/kernels/conv.test.rho"), opts: { resolve: diskResolve, scopes: scope(join(ROOT, "tests/kernels")), path: join(ROOT, "tests/kernels/conv.test.rho") } },
  { name: "kernels-into", source: read("tests/kernels/into.test.rho"), opts: { resolve: diskResolve, scopes: scope(join(ROOT, "tests/kernels")), path: join(ROOT, "tests/kernels/into.test.rho") } },
  { name: "mathpaper", source: read("showcase/mathpaper/main.rho"), opts: { resolve: diskResolve, scopes: scope(join(ROOT, "showcase/mathpaper")), path: join(ROOT, "showcase/mathpaper/main.rho") } },
  { name: "nn-train", source: read("examples/nn-train.rho"), opts: { resolve: diskResolve, scopes: scope(join(ROOT, "examples")), path: join(ROOT, "examples/nn-train.rho") } },
  { name: "imgkit", source: read("showcase/imgkit/main.rho"), opts: { resolve: diskResolve, scopes: scope(join(ROOT, "showcase/imgkit")), path: join(ROOT, "showcase/imgkit/main.rho") } },
  { name: "match-5000", source: loopMatchSource(5000), opts: {} },
];

// ---------- the shipped phase sequence (compileChecked's order) ----------

function lowerThroughRc(source, opts) {
  const checked =
    opts.resolve === undefined
      ? (() => {
          const parsed = parse(source);
          return checkModule(parsed.module, parsed.diagnostics, {});
        })()
      : buildProject(source, opts).check;
  if (!checked.ok) throw new Error("check failed");
  const ir = lowerModule(checked, {
    debug: opts?.build?.debug === true,
    ...(opts.source !== undefined ? { source: opts.source } : {}),
    ...(opts.path !== undefined ? { path: opts.path } : {}),
  });
  eliminateTailRecursion(ir);
  inlineFunctions(ir);
  devirtualizeCalls(ir);
  propagateConstants(ir);
  elideBoundsChecks(ir);
  rewriteBulkFills(ir);
  rewriteBulkCopies(ir);
  presizeComputedFills(ir);
  unrollLcgRecurrences(ir);
  unrollCountingLoops(ir);
  insertRc(ir);
  return ir;
}

function pipeline(source, opts, verify) {
  const ir = lowerThroughRc(source, opts);
  hoistInvariantAccess(ir);
  reduceInductionAddresses(ir);
  coalesceTempLocals(ir);
  const rcVerify = verify(ir);
  if (!rcVerify.ok) throw new Error("rc verify failed");
  return emitWasm(ir, opts?.modulePath ?? opts?.path, opts?.build);
}

// ---------- differential gate before any timing ----------

/** The pre-cure wasm sha256 (first 16 hex) per entry, measured on the base
 * build (988d2a0e4) by lab/perf2-compile-prof.mjs --name <entry> before the
 * cure landed; the identity gate throws when the cured build's compile()
 * drifts from them. */
const BASE_WASM_SHA256 = {
  "kernels-conv": "dc11775cb5049d08",
  "kernels-into": "0b3aa8d7374a9c7c",
  mathpaper: "9803bec33f102ae9",
  "nn-train": "40cdc611eea4f965",
  imgkit: "04c60790c69251ed",
  "match-5000": "a2822edf486c77fe",
};

const identity = {};
for (const item of CORPUS) {
  const ir = lowerThroughRc(item.source, item.opts);
  const oldRes = verifyOld(ir);
  const newRes = verifyNew(ir);
  const same = JSON.stringify(oldRes) === JSON.stringify(newRes);
  // The byte-identity witness rides the REAL compile(): the shipped entry
  // point the CLI calls, not the harness's own phase mirror (its emit call
  // spells options the mirror does not carry for path-less entries).
  const compiled = compile(item.source, item.opts);
  if (!compiled.ok) throw new Error(`${item.name}: compile failed`);
  const sha = createHash("sha256").update(compiled.wasm).digest("hex").slice(0, 16);
  if (sha !== BASE_WASM_SHA256[item.name]) {
    throw new Error(`${item.name}: wasm sha ${sha} drifted from the base build's ${BASE_WASM_SHA256[item.name]}`);
  }
  identity[item.name] = {
    diagnostics_equal: same,
    ok: newRes.ok,
    wasm_sha256: sha,
    matches_base: sha === BASE_WASM_SHA256[item.name],
  };
  if (!same) throw new Error(`${item.name}: verifier diagnostics differ between old and new`);
}

// ---------- interleaved min-of-rounds ----------

const calibrations = [calibrationReading()];
const loadStart = os.loadavg();

const verifyMs = {};
const pipelineMs = {};
for (const item of CORPUS) {
  const ir = lowerThroughRc(item.source, item.opts);
  verifyMs[item.name] = { old: [], new: [] };
  pipelineMs[item.name] = { old: [], new: [] };
  for (let r = 0; r < ROUNDS; r++) {
    const oldFirst = r % 2 === 0;
    const order = oldFirst ? ["old", "new"] : ["new", "old"];
    for (const side of order) {
      const v = side === "old" ? verifyOld : verifyNew;
      const t = performance.now();
      v(ir);
      verifyMs[item.name][side].push(performance.now() - t);
    }
    // Warm the JIT with one untimed pipeline round before the timed ones
    // (round 0 only), then time the full pipeline per side, rotated.
    if (r === 0) {
      pipeline(item.source, item.opts, verifyOld);
      pipeline(item.source, item.opts, verifyNew);
      continue;
    }
    for (const side of order) {
      const v = side === "old" ? verifyOld : verifyNew;
      const t = performance.now();
      pipeline(item.source, item.opts, v);
      pipelineMs[item.name][side].push(performance.now() - t);
    }
  }
  calibrations.push(calibrationReading());
}

const loadEnd = os.loadavg();
const min = (xs) => Math.min(...xs);

const rows = {};
for (const item of CORPUS) {
  const v = verifyMs[item.name];
  const p = pipelineMs[item.name];
  rows[item.name] = {
    verify_old_min_ms: Number(min(v.old).toFixed(2)),
    verify_new_min_ms: Number(min(v.new).toFixed(2)),
    verify_ratio_new_over_old: Number((min(v.new) / min(v.old)).toFixed(3)),
    verify_old_all: v.old.map((x) => Number(x.toFixed(1))),
    verify_new_all: v.new.map((x) => Number(x.toFixed(1))),
    pipeline_old_min_ms: Number(min(p.old).toFixed(1)),
    pipeline_new_min_ms: Number(min(p.new).toFixed(1)),
    pipeline_ratio_new_over_old: Number((min(p.new) / min(p.old)).toFixed(3)),
    pipeline_old_all: p.old.map((x) => Number(x.toFixed(0))),
    pipeline_new_all: p.new.map((x) => Number(x.toFixed(0))),
  };
}

const record = {
  date: new Date().toISOString().slice(0, 10),
  record:
    "rcverif-copies — the RcVerifier's branch folds copied their slot-state snapshots three times over and rebound copies back over identical content (the `if`/`switch` heads and the ifThen/switchArm folds); the cure walks the branches against this.state itself, hands the read-only entry snapshot through, and moves the entry restores into the one branch whose answer reads the state — every fold's final map contents are the old form's, the modules come out sha256-identical, and the verifier's fold (the compile-side profile's top non-boundary self-time site: 5.41% of a mathpaper compile, 5.23% of kernels-into, plus rebind and the copy-driven GC) loses the dead copies",
  base: { rev: "988d2a0e4", note: "master at the lane's branch point; old side = git show 988d2a0e4:packages/compiler/src/rc.ts through the overlay tsc build (lab/.rcverif-old)" },
  method: {
    rounds: ROUNDS,
    interleaved: "order rotated per round, calibrationReading() between rounds, min per side",
    legs: "verify = the verifier alone on a fixed post-insert IR; pipeline = the shipped phase sequence end to end with the rcverify step calling one side (round 0 untimed warm-up)",
    identity_gate: "old vs new diagnostics deep-equal on every entry before any timing; wasm sha256 per entry in identity, asserted equal to the recorded base-build hashes (BASE_WASM_SHA256)",
    profiles_cited: "lab/results/perf2-profiles.json (the --cpu-prof sweep that named the site; raw captures in the gitignored lab/profiles/perf2)",
  },
  machine: {
    cores: os.cpus().length,
    loadavg_start: loadStart.map((x) => Number(x.toFixed(2))),
    loadavg_end: loadEnd.map((x) => Number(x.toFixed(2))),
    calibration: calibrations.map((c) => ({ verdict: c.verdict, observedMs: Number(c.observedMs.toFixed(2)), ratio: Number(c.ratio.toFixed(3)) })),
  },
  identity,
  rows,
};

mkdirSync(dirname(pathResolve(OUT)), { recursive: true });
writeFileSync(OUT, JSON.stringify(record, null, 2));

console.log("identity:", JSON.stringify(identity, null, 2));
console.log(`\n=== verify leg (min of ${ROUNDS} interleaved rounds, ms) ===`);
for (const [name, r] of Object.entries(rows)) {
  console.log(`${name.padEnd(14)} old ${String(r.verify_old_min_ms).padStart(8)}  new ${String(r.verify_new_min_ms).padStart(8)}  ratio ${r.verify_ratio_new_over_old}`);
}
console.log(`\n=== pipeline leg (min, ms) ===`);
for (const [name, r] of Object.entries(rows)) {
  console.log(`${name.padEnd(14)} old ${String(r.pipeline_old_min_ms).padStart(8)}  new ${String(r.pipeline_new_min_ms).padStart(8)}  ratio ${r.pipeline_ratio_new_over_old}`);
}
console.log(`\ncalibration: ${calibrations.map((c) => `${c.verdict}@${c.ratio.toFixed(2)}`).join(", ")}; load start ${loadStart[0].toFixed(2)} end ${loadEnd[0].toFixed(2)}`);
console.log(`wrote ${OUT}`);
