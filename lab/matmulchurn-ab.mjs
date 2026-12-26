/**
 * The matmul churn A/B — the perfopt rank-7 lever (dense matmul's
 * input-side copies): the `matmul` of the f64/f32 ndarray widths rode
 * `a.toArray()` / `b.toArray()` into the kernels' gemm, two full flat
 * copies plus their heap objects churned per call, while the struct's
 * own `data` IS the contiguous row-major layout gemm spells. The lever
 * passes `a.data` / `b.data` directly; this record holds the A/B.
 *
 * The two arms are two checkouts of the same workspace compiled side by
 * side in one Node process: `--baseline <dir>` names the pre-change
 * checkout (its compiler dist, its import resolver, its rho-libs
 * sources — the resolver and the dependency table are repo-relative, so
 * the baseline arm compiles and links the baseline's own dense.rho),
 * and the post arm is the repo this harness lives in. One timed run =
 * one main() call = the fixed fill + reps matmul passes + one checksum
 * line, spelled identically in both arms; the determinism law holds
 * first (byte-identical checksum lines across arms — the lever moves
 * allocation, never arithmetic — and live objects 0 after every run);
 * 3 warm-ups, then min-of-rounds interleaved (order rotated per round)
 * with one calibrationReading() between rounds; a round whose
 * calibration ratio passes the burst bar is recorded but never counted;
 * only within-record ratios are claims, every absolute wall provisional
 * under its load.
 *
 * The allocation leg rides the same two arms without timing: a driver
 * prints its std/memory counter delta across thirty matmul calls per
 * width (answers dropped), and the harness records the printed deltas
 * beside the IR evidence — each arm's compiled `matmul` callee set
 * (the baseline's spells `copied` beside gemm; the lever's does not).
 * The i64 width is the control: its matmul never copied an input (the
 * module's own plain core took the flats directly), so its walls and
 * its allocation counts must not move.
 *
 * Usage: pnpm build && node lab/matmulchurn-ab.mjs --baseline <dir> [--rounds 5]
 */

import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    baseline: { type: "string" },
    rounds: { type: "string", default: "5" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
  },
});

if (!args.values.baseline) {
  console.error("usage: node lab/matmulchurn-ab.mjs --baseline <pre-change checkout dir> [--rounds 5]");
  process.exit(2);
}
const BASELINE = resolve(args.values.baseline);

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
/** The burst bar: a calibration ratio past it names a misbiased round
 * (sibling lanes' compile bursts), and that round's walls count for
 * nothing — recorded, never min'd. */
const CALIBRATION_BURST_FACTOR = 1.8;

const loadStart = osMod.loadavg();

// The post arm's toolchain: this repo's compiler and repo-relative
// resolver (the worktree's own dense.rho links in).
const postCompiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver: postResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable: postDeps } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);
// The pre arm's toolchain: the baseline checkout's own copies.
const preCompiler = await import(
  pathToFileURL(join(BASELINE, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver: preResolver } = await import(
  pathToFileURL(join(BASELINE, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable: preDeps } = await import(
  pathToFileURL(join(BASELINE, "tools/package-catalog.mjs")).href
);
const { calibrationReading } = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
);

/**
 * One churn config: the module under test, the element spell, and the
 * reps. The driver: two (24, 24) operands built from fixed fills, then
 * `${reps}` passes of one matmul each with the answer folded into a
 * running `sum` (a scalar reduction that allocates nothing) and
 * dropped — the nn-inference shape: small matrices, matmul in a loop,
 * every call's temporaries and answers born and freed.
 */
const CONFIGS = [
  {
    name: "churn-f64-24x24",
    reason: "the lever's shape: 24x24 f64 layers, matmul in a loop, the two toArray copies rode every call",
    module: "ndarray/dense",
    elem: "f64",
    zero: "0.0",
    sum: "dense.sum",
    matmul: "dense.matmul",
    from: "dense.from",
    reps: 20000,
  },
  {
    name: "churn-f32-24x24",
    reason: "the f32 twin: the same two copies rode gemm.matmulF32's callers",
    module: "ndarray/densef32",
    elem: "f32",
    zero: "0.0",
    sum: "densef32.sum",
    matmul: "densef32.matmul",
    from: "densef32.from",
    reps: 20000,
  },
  {
    name: "churn-i64-24x24",
    reason: "the control: i64 matmul rides its own plain core with the flats passed directly — no copies before or after, its walls must not move",
    module: "ndarray/densei64",
    elem: "i64",
    zero: "0",
    sum: "densei64.sum",
    matmul: "densei64.matmul",
    from: "densei64.from",
    reps: 20000,
  },
];

function churnDriver(config) {
  const isFloat = config.elem === "f64" || config.elem === "f32";
  const fillA = isFloat
    ? "(((i % 13) - 6) as " + config.elem + ") * 2.0 + 1.0;"
    : "(((i % 13) - 6) as i64) * 2 + 1;";
  const fillB = isFloat
    ? "(((i % 11) - 5) as " + config.elem + ") * 3.0 - 1.0;"
    : "(((i % 11) - 5) as i64) * 3 - 1;";
  return [
    `import "${config.module}";`,
    "",
    "fn main() -> i32 {",
    "  let mut af: Array[" + config.elem + "] = Array.new(576, " + config.zero + ");",
    "  let mut bf: Array[" + config.elem + "] = Array.new(576, " + config.zero + ");",
    "  for i in 0..576 {",
    "    af[i] = " + fillA,
    "    bf[i] = " + fillB,
    "  }",
    '  let a = match ' + config.from + "(af, [24, 24]) {",
    "    Ok(v) => v,",
    "    Err(_) => return 1,",
    "  };",
    '  let b = match ' + config.from + "(bf, [24, 24]) {",
    "    Ok(v) => v,",
    "    Err(_) => return 1,",
    "  };",
    "  let mut acc" + (isFloat ? " = 0.0" : " = 0i64") + ";",
    "  let mut r = 0;",
    "  while r < " + config.reps + " {",
    "    match " + config.matmul + "(a, b) {",
    "      Ok(c) => {",
    "        acc = acc + " + config.sum + "(c);",
    "      },",
    "      Err(_) => return 1,",
    "    }",
    "    r += 1;",
    "  }",
    '  println("${acc}");',
    "  0",
    "}",
    "",
  ].join("\n");
}

/** The allocation-count driver: thirty matmul calls per spelling, the
 * std/memory delta printed — the counted allocations per call, answers
 * dropped. The same source times nothing; its line IS the record. */
function allocDriver(unit, from, matmul, zero) {
  const elem = unit === "densef32" ? "f32" : unit === "dense" ? "f64" : unit === "densei32" ? "i32" : "i64";
  const cast = elem === "i32" ? "" : ` as ${elem}`;
  return [
    `import "ndarray/${unit}";`,
    'import "std/memory";',
    "",
    "fn main() -> i32 {",
    `  let mut af: Array[${elem}] = Array.new(576, ${zero});`,
    `  let mut bf: Array[${elem}] = Array.new(576, ${zero});`,
    "  for i in 0..576 {",
    `    af[i] = ((i % 13) - 6)${cast};`,
    `    bf[i] = ((i % 11) - 5)${cast};`,
    "  }",
    `  let a = match ${from}(af, [24, 24]) {`,
    "    Ok(v) => v,",
    "    Err(_) => return 1,",
    "  };",
    `  let b = match ${from}(bf, [24, 24]) {`,
    "    Ok(v) => v,",
    "    Err(_) => return 1,",
    "  };",
    `  ${matmul}(a, b);`,
    "  let before = memory.allocations();",
    "  for round in 0..30 {",
    `    ${matmul}(a, b);`,
    "  }",
    "  let after = memory.allocations();",
    '  println("${after - before}");',
    "  0",
    "}",
    "",
  ].join("\n");
}

async function compileArm(compiler, resolver, deps, source, name, dir) {
  const project = compiler.compileProject(source, {
    path: `/${dir}/${name}.rho`,
    scopes: [{ dir: `/${dir}`, dependencies: deps() }],
    resolve: resolver(),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project;
}

async function instantiateArm(compiler, project) {
  const stdout = { text: "" };
  const instance = await compiler.instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const run = () => {
    const t0 = performance.now();
    const rc = Number(instance.exports.main());
    const ms = performance.now() - t0;
    if (rc !== 0) throw new Error(`main() returned ${rc}`);
    return ms;
  };
  return {
    run,
    lastLine: () => stdout.text.trim().split("\n").pop() ?? "",
    liveObjects: () => instance.exports.__rho_live_objects(),
  };
}

/** The IR evidence: the compiled `matmul`'s package-visible callees, per
 * arm — the baseline's must spell `copied` beside gemm (the inlined
 * toArray reads), the lever's must not. */
function matmulCallees(project, unit) {
  const ir = project.ir ?? project.result.ir;
  const pkgCall = /^(dense|densef32|densei32|densei64|vector|intvector|vectorf32|gemm)\./;
  const targets = new Set();
  const walk = (instrs) => {
    for (const ins of instrs) {
      if (ins.k === "call" && pkgCall.test(ins.func ?? "")) targets.add(ins.func);
      if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  for (const f of ir.funcs) {
    if (f.name === `${unit}.matmul`) walk(f.body);
  }
  return [...targets].sort();
}

const record = {
  item: "perfopt-rank7-matmul",
  lever:
    "dense.rho/densef32.rho matmul passed a.toArray()/b.toArray() into the kernels' gemm — two full flat copies plus their heap objects churned per call — while NdArray's own data IS the contiguous row-major layout gemm spells; the lever passes a.data/b.data directly (answers byte-identical, allocation-only)",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    "lab/matmulchurn-ab.mjs — two checkouts of the same workspace compiled side by side in one Node process (--baseline names the pre-change checkout; each arm compiles and links its own dense.rho through its own repo-relative resolver). One timed run = one main() call = the fixed fill + reps matmul passes + one checksum line, spelled identically in both arms; the determinism law holds first (byte-identical checksum lines across arms — the lever moves allocation, never arithmetic — and live objects 0 after every run); 3 warm-ups, then min-of-5 interleaved rounds (order rotated per round) with one calibrationReading() between rounds; a round past the 1.8 burst bar is recorded but never counted; only within-record ratios are claims, every absolute wall provisional under its load. The allocation leg rides the same arms without timing: a driver prints its std/memory counter delta across thirty matmul calls per width (answers dropped), recorded beside each arm's compiled matmul callee set. The i64 width is the control: its matmul never copied an input, so neither its walls nor its counts may move.",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the working machine; the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers",
  allocationLeg: {},
  configs: {},
};

// ---------------------------------------------- the allocation leg --

{
  const units = [
    { unit: "dense", from: "dense.from", matmul: "dense.matmul", zero: "0.0" },
    { unit: "densef32", from: "densef32.from", matmul: "densef32.matmul", zero: "0.0" },
    { unit: "densei32", from: "densei32.from", matmul: "densei32.matmul", zero: "0" },
    { unit: "densei64", from: "densei64.from", matmul: "densei64.matmul", zero: "0" },
  ];
  for (const { unit, from, matmul, zero } of units) {
    const source = allocDriver(unit, from, matmul, zero);
    const preProject = await compileArm(preCompiler, preResolver, preDeps, source, `${unit}-alloc-pre`, "matmulchurn-pre");
    const postProject = await compileArm(postCompiler, postResolver, postDeps, source, `${unit}-alloc-post`, "matmulchurn-post");
    const pre = await instantiateArm(preCompiler, preProject);
    const post = await instantiateArm(postCompiler, postProject);
    pre.run();
    post.run();
    const prePerCall = Number(pre.lastLine()) / 30;
    const postPerCall = Number(post.lastLine()) / 30;
    const preCallees = matmulCallees(preProject, unit);
    const postCallees = matmulCallees(postProject, unit);
    record.allocationLeg[unit] = {
      countedAllocationsPerCall: { pre: prePerCall, post: postPerCall, delta: postPerCall - prePerCall },
      matmulCallees: { pre: preCallees, post: postCallees },
    };
    console.log(
      `alloc ${unit}: pre ${prePerCall}/call (${preCallees.join(", ")}) -> post ${postPerCall}/call (${postCallees.join(", ")})`,
    );
  }
}

// ------------------------------------------------ the churn walls --

for (const config of CONFIGS) {
  const source = churnDriver(config);
  const arms = {
    pre: await instantiateArm(
      preCompiler,
      await compileArm(preCompiler, preResolver, preDeps, source, `${config.name}-pre`, "matmulchurn-pre"),
    ),
    post: await instantiateArm(
      postCompiler,
      await compileArm(postCompiler, postResolver, postDeps, source, `${config.name}-post`, "matmulchurn-post"),
    ),
  };

  // The determinism law first: byte-identical checksum lines.
  const names = Object.keys(arms);
  for (const n of names) arms[n].run();
  const outs = names.map((n) => arms[n].lastLine());
  if (!outs.every((o) => o === outs[0])) {
    throw new Error(
      `${config.name}: the arms disagree — ${JSON.stringify(outs)} (a divergence is a bug, not a rounding story)`,
    );
  }

  // Warm-ups, then the interleaved min-of-rounds with the burst guard.
  for (const a of Object.values(arms)) {
    for (let w = 0; w < WARMUPS; w++) a.run();
  }
  const mins = { pre: Infinity, post: Infinity };
  const roundMs = [];
  const calibrations = [];
  let healthy = 0;
  let attempts = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 4) {
    attempts += 1;
    const order = names.slice(attempts % names.length).concat(names.slice(0, attempts % names.length));
    const times = {};
    for (const n of order) times[n] = arms[n].run();
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    roundMs.push({ times, cal: Number(cal.ratio.toFixed(2)), poisoned });
    calibrations.push({ ratio: Number(cal.ratio.toFixed(2)), verdict: cal.verdict, counted: !poisoned });
    if (poisoned) continue;
    healthy += 1;
    for (const n of order) {
      if (times[n] < mins[n]) mins[n] = times[n];
    }
  }
  if (healthy < ROUNDS) {
    record.burstNote = `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds survived the burst guard in ${attempts} attempts — its mins ride the healthy rounds alone`;
  }
  const ratio = Number((mins.pre / mins.post).toFixed(2));

  // The leak law over the whole timed story.
  for (const [name, a] of Object.entries(arms)) {
    const live = a.liveObjects();
    if (live !== 0) {
      throw new Error(`${config.name}/${name}: leaked ${live} live objects`);
    }
  }

  record.configs[config.name] = {
    reason: config.reason,
    checksum: outs[0].trim(),
    reps: config.reps,
    minMs: { pre: Number(mins.pre.toFixed(2)), post: Number(mins.post.toFixed(2)) },
    ratio,
    rounds: roundMs.map((r) => ({
      ms: Object.fromEntries(Object.entries(r.times).map(([k, v]) => [k, Number(v.toFixed(2))])),
      cal: r.cal,
      counted: !r.poisoned,
    })),
    healthyRounds: healthy,
    attempts,
    calibrationRatios: calibrations,
  };
  console.log(
    `${config.name}: pre ${mins.pre.toFixed(1)}ms post ${mins.post.toFixed(1)}ms (${ratio}x) | cal ${calibrations.map((c) => c.ratio).join("/")}`,
  );
}

const loadEnd = osMod.loadavg();
record.loadAverageAtEnd = loadEnd.map((v) => v.toFixed(2)).join(" ");

const outPath = join(args.values.outDir, "matmul-churn.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
