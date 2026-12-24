// The strength pass's per-site rescan A/B (lab-only).
//
// One process, both implementations: the pristine pre-fix pass
// (dist/src/strength-old.js, saved before the cure) and the cured pass
// (dist/src/strength.js) run side by side on identically built IRs.
//
// 1. Differential: every corpus entry (the compspeed corpus's programs plus
//    the stress shapes) compiles through both passes; both finished modules
//    (coalesce -> rc verify -> emit) must be BYTE-IDENTICAL.
// 2. Scaling: the memsurvey stress recipe — each shape at N=200 and N=2000,
//    strength timed alone (inputs built outside the timed window), rounds
//    interleaved old/new with the order alternating so uniform load and drift
//    hit both sides alike; the min per side is the load-robust estimator.
//    NO absolute wall claims: the machine runs ~20+ concurrent agents (the
//    record names the observed load); only the within-process ratios speak.
//
// Usage: node --expose-gc lab/strength-rescan-ab.mjs [--rounds R]
//        [--shapes-only] [--diff-only] [--sweep]
//
// The old side rides dist/src/strength-old.js, a build-artifact copy of the
// pre-fix pass (dist/ is untracked, so a clean build wipes it). Regenerate it
// for a re-run from the pre-cure source, eb8c5440c's
// packages/compiler/src/strength.ts: check that file out into the tree,
// `pnpm --filter @play-rho/compiler build`, copy dist/src/strength.js to
// dist/src/strength-old.js, restore the cured source, rebuild again.

import { performance } from "node:perf_hooks";
import os from "node:os";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages/compiler/dist/src");

const { parse } = await import(join(DIST, "parser.js"));
const { checkModule } = await import(join(DIST, "checker.js"));
const { buildProject } = await import(join(DIST, "project.js"));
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
const { insertRc, verifyRcBalance } = await import(join(DIST, "rc.js"));
const { hoistInvariantAccess } = await import(join(DIST, "hoist.js"));
const { coalesceTempLocals } = await import(join(DIST, "coalesce.js"));
const { emitWasm } = await import(join(DIST, "wasm/emit.js"));

// The two sides of the A/B: the saved pre-fix pass and the cured pass.
const OLD = await import(join(DIST, "strength-old.js"));
const NEW = await import(join(DIST, "strength.js"));

const { repoDependencyTable } = await import(join(ROOT, "tools", "package-catalog.mjs"));
const { diskResolver } = await import(join(ROOT, "tools", "import-resolver.mjs"));

const gcAvailable = typeof globalThis.gc === "function";
const now = () => performance.now();

// ------------------------------------------------------------- corpus -----

function stdScope(dir) {
  return [{ dir, dependencies: repoDependencyTable() }];
}
const diskResolve = diskResolver();

/** The compspeed corpus's match shape (stack-safety.test.ts's generator). */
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

// --- the stress shapes (each sizes [small, large] for the ratio pair) ---

/** N sequential counting loops, each one array read — many processed loops
 * in one entry list (the init-scan and placement-position family). */
function seqLoops(n) {
  const parts = [];
  for (let k = 0; k < n; k++) parts.push(`  let mut a${k}: Array[i32] = Array.new();\n  a${k}.push(${k});`);
  parts.push("  let mut t = 0;");
  for (let k = 0; k < n; k++) {
    parts.push(`  {
    let n${k} = a${k}.len();
    let mut i${k} = 0;
    while i${k} < n${k} {
      t += a${k}.get(i${k});
      i${k} += 1;
    }
  }`);
  }
  parts.push("  t");
  return { source: `fn main() -> i32 {\n${parts.join("\n")}\n}\n`, sizes: [200, 2000] };
}

/** One hot loop, N reads over N distinct arrays — N register groups placed
 * into one entry list (the per-group placement family). */
function manyArrays(n) {
  const decls = [];
  const gets = [];
  for (let k = 0; k < n; k++) {
    decls.push(`  let mut a${k}: Array[i32] = Array.new();`);
    decls.push(`  a${k}.push(${k});`);
    gets.push(`    t += a${k}.get(i);`);
  }
  return {
    source: `fn main() -> i32 {
${decls.join("\n")}
  let mut t = 0;
  let mut i = 0;
  let n = a0.len();
  while i < n {
${gets.join("\n")}
    i += 1;
  }
  t
}
`,
    sizes: [200, 2000],
  };
}

/** The corpus's own family scaled: a match with N arms in a counting loop,
 * every 100th arm an array read. */
function matchLoop(n) {
  return { source: loopMatchSource(n), sizes: [200, 2000] };
}

/** One hot loop, N reads over one array — the sites-collection family. */
function flatSites(n) {
  let body = "";
  for (let k = 0; k < n; k++) body += `    t += a.get(i);\n`;
  return {
    source: `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1);
  a.push(2);
  a.push(3);
  let mut t = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
${body}    i += 1;
  }
  t
}
`,
    sizes: [200, 2000],
  };
}

/** N functions each with one hot loop — the LINEARITY CONTROL: identical
 * per-function work, so both sides must read ~10x per 10x. */
function manyFuncs(n) {
  const parts = [];
  for (let k = 0; k < n; k++) {
    parts.push(`fn f${k}(a: Array[i32], n: i32) -> i32 {
  let mut t = 0;
  let mut i = 0;
  while i < n {
    t += a.get(i);
    i += 1;
  }
  t
}`);
  }
  parts.push(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1);
  let mut t = 0;
  for k in 0..${n} { t += k; }
  t + f0(a, 1)
}`);
  return { source: parts.join("\n\n"), sizes: [200, 2000] };
}

/** The differential corpus: the compspeed corpus's programs (the tree's
 * heavy real inputs) — each compiled through both passes, bytes compared. */
function diffCorpus() {
  const items = [];
  const addSource = (name, source, opts) => items.push({ name, source, opts });
  const addFile = (name, file, opts) =>
    addSource(name, readFileSync(file, "utf8"), { ...(opts ?? {}), path: file });

  for (const [name, entry] of [
    ["showcase/logsum", "showcase/logsum/src/main.rho"],
    ["showcase/mathpaper", "showcase/mathpaper/main.rho"],
    ["showcase/imgkit", "showcase/imgkit/main.rho"],
  ]) {
    const dir = join(ROOT, "showcase", name.split("/")[1]);
    addFile(name, join(ROOT, entry), { resolve: diskResolve, scopes: stdScope(dir) });
  }

  for (const [unit, spell] of [
    ["json", "std/json"],
    ["inflate", "binary/inflate"],
    ["regex", "std/regex"],
    ["math", "std/math"],
    ["text", "std/text"],
    ["geom", "graphics/geom"],
    ["image", "graphics/image"],
    ["nn", "nn/nn"],
    ["csv", "csv/csv"],
    ["decimal", "decimal/decimal"],
  ]) {
    addSource(
      `unit/${unit}`,
      `import "${spell}";\nfn main() -> i32 { return 0; }\n`,
      { resolve: diskResolve, scopes: stdScope(ROOT), path: join(ROOT, "unit_driver.rho") },
    );
  }

  for (const ex of [
    "67-arc-dial",
    "73-bytesio-format",
    "70-text-encodings",
    "64-heart-svg",
    "74-fixed-arrays",
    "45-nn-train",
    "63-video-write",
    "66-regex-log",
    "69-json",
    "25-word-frequency",
  ]) {
    const file = join(ROOT, "examples", `${ex}.rho`);
    addFile(`examples/${ex}`, file, { resolve: diskResolve, scopes: stdScope(join(ROOT, "examples")) });
  }

  addSource("gen/match-20000", loopMatchSource(20000), {});
  return items;
}

// ------------------------------------------------------------ pipeline ----

/** Pre-strength pipeline (parse .. hoist), exactly the shipped order. */
function buildIR(source, opts) {
  let checked;
  if (opts?.resolve === undefined) {
    const parsed = parse(source);
    checked = checkModule(parsed.module, parsed.diagnostics, {});
  } else {
    checked = buildProject(source, opts).check;
  }
  if (!checked.ok) {
    throw new Error(`check failed: ${checked.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ")}`);
  }
  const cOpts = { ...opts, source };
  const ir = lowerModule(checked, {
    debug: opts?.build?.debug === true,
    ...(cOpts.source !== undefined ? { source: cOpts.source } : {}),
    ...(cOpts.path !== undefined ? { path: cOpts.path } : {}),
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
  hoistInvariantAccess(ir);
  return ir;
}

/** Post-strength pipeline + emit; returns the module bytes. */
function finishIR(ir, opts) {
  const cOpts = { ...opts };
  coalesceTempLocals(ir);
  const ok = verifyRcBalance(ir);
  if (!ok.ok) throw new Error("rc verify failed");
  return emitWasm(ir, cOpts?.modulePath ?? cOpts?.path, cOpts?.build);
}

const arg = (flag) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
};
const hasFlag = (flag) => process.argv.includes(flag);
const ROUNDS = Number(arg("--rounds") ?? 5);
const SHAPES_ONLY = hasFlag("--shapes-only");
const DIFF_ONLY = hasFlag("--diff-only");
const SWEEP = hasFlag("--sweep");

const load = () => Math.round(os.loadavg()[0] * 10) / 10;
const loadStart = load();

// -------------------------------------------------------- differential ----

const diffRows = [];
if (!SHAPES_ONLY) {
  for (const item of diffCorpus()) {
    const a = buildIR(item.source, item.opts);
    const b = buildIR(item.source, item.opts);
    OLD.reduceInductionAddresses(a);
    NEW.reduceInductionAddresses(b);
    const bytesA = finishIR(a, item.opts);
    const bytesB = finishIR(b, item.opts);
    const identical =
      bytesA.length === bytesB.length && bytesA.every((v, i) => v === bytesB[i]);
    diffRows.push({ name: item.name, bytes: bytesA.length, identical });
    console.log(`diff ${item.name.padEnd(26)} bytes=${bytesA.length} identical=${identical}`);
    if (!identical) {
      console.error(`BYTE MISMATCH on ${item.name}`);
      process.exitCode = 1;
    }
  }
}

// -------------------------------------------------------- stress A/B ------

const stressShapes = [
  ["seqLoops", seqLoops],
  ["manyArrays", manyArrays],
  ["matchLoop", matchLoop],
  ["flatSites", flatSites],
  ["manyFuncs", manyFuncs],
];

const stressRows = [];
if (!DIFF_ONLY && !SWEEP) {
  for (const [name, gen] of stressShapes) {
    const { sizes } = gen(0);
    const [n1, n2] = sizes;
    const side = { old: { [n1]: [], [n2]: [] }, new: { [n1]: [], [n2]: [] } };
    for (let r = 0; r < ROUNDS; r++) {
      // Both sides' inputs are built outside the timed windows; the order
      // alternates so drift lands on both alike.
      const firstIsOld = r % 2 === 0;
      for (const n of [n1, n2]) {
        const irA = buildIR(gen(n).source, undefined);
        const irB = buildIR(gen(n).source, undefined);
        const runs = firstIsOld
          ? [["old", OLD, irA], ["new", NEW, irB]]
          : [["new", NEW, irB], ["old", OLD, irA]];
        for (const [impl, mod, ir] of runs) {
          if (gcAvailable) globalThis.gc();
          const t = now();
          mod.reduceInductionAddresses(ir);
          side[impl][n].push(Math.round((now() - t) * 1000) / 1000);
        }
      }
    }
    const min = (arr) => Math.min(...arr);
    const row = {
      shape: name,
      n1,
      n2,
      rounds: ROUNDS,
      old: { n1: min(side.old[n1]), n2: min(side.old[n2]), all: { [n1]: side.old[n1], [n2]: side.old[n2] } },
      new: { n1: min(side.new[n1]), n2: min(side.new[n2]), all: { [n1]: side.new[n1], [n2]: side.new[n2] } },
    };
    row.old.ratioPer10x = Math.round((row.old.n2 / row.old.n1) * 100) / 100;
    row.new.ratioPer10x = Math.round((row.new.n2 / row.new.n1) * 100) / 100;
    row.winAtN2 = Math.round((row.old.n2 / row.new.n2) * 100) / 100;
    // The shape's own differential at the large size: both passes must emit
    // byte-identical modules for the same input.
    {
      const irA = buildIR(gen(n2).source, undefined);
      const irB = buildIR(gen(n2).source, undefined);
      OLD.reduceInductionAddresses(irA);
      NEW.reduceInductionAddresses(irB);
      const bytesA = finishIR(irA, undefined);
      const bytesB = finishIR(irB, undefined);
      row.bytes = bytesA.length;
      row.identical = bytesA.length === bytesB.length && bytesA.every((v, i) => v === bytesB[i]);
      if (!row.identical) {
        console.error(`BYTE MISMATCH on stress shape ${name}`);
        process.exitCode = 1;
      }
    }
    stressRows.push(row);
    console.log(
      `${name.padEnd(11)} old: ${row.old.n1}ms -> ${row.old.n2}ms (x${row.old.ratioPer10x}/10x)   ` +
        `new: ${row.new.n1}ms -> ${row.new.n2}ms (x${row.new.ratioPer10x}/10x)   win@N2: ${row.winAtN2}x   identical=${row.identical}`,
    );
  }
}

// -------------------------------------------------- 4x-step exponent sweep -

// The widen-judge method: sizes in 4x steps, both implementations
// interleaved at every size (fresh IRs per run, order alternating), the min
// per side is the estimator. A linear pass reads ~4x per 4x step; the
// survey's verdict line sits at exponent 1.5 (8x per 4x).
const sweepRows = [];
if (SWEEP) {
  const shapeArg = arg("--shape");
  const sizesArg = arg("--sizes");
  for (const [name, gen] of stressShapes) {
    if (shapeArg && name !== shapeArg) continue;
    const sizes = sizesArg
      ? sizesArg.split(",").map((s) => Number(s))
      : name === "matchLoop"
        ? [500, 2000, 8000]
        : [500, 2000, 8000];
    const perSize = new Map(); // n -> { old: [], new: [] }
    for (let r = 0; r < ROUNDS; r++) {
      for (const n of sizes) {
        const irA = buildIR(gen(n).source, undefined);
        const irB = buildIR(gen(n).source, undefined);
        const firstIsOld = r % 2 === 0;
        const runs = firstIsOld
          ? [["old", OLD, irA], ["new", NEW, irB]]
          : [["new", NEW, irB], ["old", OLD, irA]];
        for (const [impl, mod, ir] of runs) {
          if (gcAvailable) globalThis.gc();
          const t = now();
          mod.reduceInductionAddresses(ir);
          let cell = perSize.get(n);
          if (cell === undefined) {
            cell = { old: [], new: [] };
            perSize.set(n, cell);
          }
          cell[impl].push(Math.round((now() - t) * 1000) / 1000);
        }
      }
    }
    const row = { shape: name, sizes, rounds: ROUNDS, old: [], new: [] };
    for (const n of sizes) {
      const cell = perSize.get(n);
      row.old.push(Math.min(...cell.old));
      row.new.push(Math.min(...cell.new));
    }
    row.oldStepsPer4x = row.old.slice(1).map((ms, i) => Math.round((ms / row.old[i]) * 100) / 100);
    row.newStepsPer4x = row.new.slice(1).map((ms, i) => Math.round((ms / row.new[i]) * 100) / 100);
    row.winPerSize = row.new.map((ms, i) => Math.round((row.old[i] / ms) * 100) / 100);
    sweepRows.push(row);
    console.log(
      `${name.padEnd(11)} old: ${row.old.map((v) => `${v}ms`).join(" -> ")} (x${row.oldStepsPer4x.join(", ")}/4x)   ` +
        `new: ${row.new.map((v) => `${v}ms`).join(" -> ")} (x${row.newStepsPer4x.join(", ")}/4x)   win: [${row.winPerSize.join(", ")}]`,
    );
  }
}

// ---------------------------------------------------------------- report --

const payload = {
  gc: gcAvailable,
  rounds: ROUNDS,
  load_1m_start: loadStart,
  load_1m_end: load(),
  cores: os.cpus().length,
  diffRows,
  stressRows,
  sweepRows,
};
console.log("\n" + JSON.stringify(payload, null, 2));
