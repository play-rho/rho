// The reusable-scalar-temp pool lever's A/B: the same fixtures compiled
// through the pre-pool compiler (lab/.memdiet-old-dist) and the pooled one
// (packages/compiler/dist), one fresh child per (side, fixture), recording
// compile wall, wasm bytes, the wasm sha256 witness, instantiate+run walls
// and the child's peak RSS. The record lands in lab/results/:
//
//   node lab/memdiet-pool-ab.mjs --out lab/results/memdiet-pool-ab.json
//
// The pre-pool dist rebuild recipe (the old side never rides the working
// tree's dist): from the pool's base commit the driver's header names (the
// merge of origin/master INTO the lane — master's widelit literal cure is
// IN, the pool is not), build the compiler and copy its dist here:
//
//   git worktree add ../poolbase <base-commit-this-header-names>
//   cd ../poolbase && pnpm install --frozen-lockfile --prefer-offline \
//     && pnpm --filter @play-rho/compiler... run build
//   rm -rf lab/.memdiet-old-dist && cp -R ../poolbase/packages/compiler/dist lab/.memdiet-old-dist
//   git worktree remove ../poolbase
//
// Cell law: a cell is measured only where its instantiate DEMAND fits the
// machine (the pre-pool zone grows as merge points x locals — the wide
// match chains ask for multiple GiB of zone memory; and every budget
// watcher enforces 2048 MiB per process). Cells past demand record the skip
// with the reason — the suite's own kill at the 2048 MiB budget IS the
// observed behavior this lever removes. Rows land incrementally so a killed
// child loses nothing. The literal fixtures ride both sides as the
// widelit-cure control: master's hoisted-pair cure already owns them, so
// their bytes must be identical across the sides (the pool's match gate
// never opens on them).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEW_DIST = path.join(ROOT, "packages", "compiler", "dist");
const OLD_DIST = path.join(ROOT, "lab", ".memdiet-old-dist");

const argOf = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const outPath = argOf("--out") ?? path.join(ROOT, "lab", "results", "memdiet-pool-ab.json");

// An everyday control: a small match + small literal, far under the gates —
// its wasm must be byte-identical across the sides (the pool never opens).
const CONTROL = `fn classify(x: i32) -> i32 {
  match x {
    0 => 10,
    1 => 20,
    7 => 70,
    _ => 0 - 1,
  }
}
fn main() -> i32 {
  let xs = [3, 1, 4, 1, 5];
  let mut t = 0;
  for v in xs { t += classify(v); }
  t
}
`;

async function runChild(distDir, fixture, source) {
  let sourceArg;
  if (source !== undefined) {
    sourceArg = path.join(ROOT, "lab", ".memdiet-ab-control.rho");
    fs.writeFileSync(sourceArg, source);
  }
  const args = [path.join(ROOT, "lab", "memdiet-pool-ab-child.mjs"), distDir, fixture];
  if (sourceArg !== undefined) args.push(sourceArg);
  const child = spawn("node", args, { cwd: ROOT, env: process.env });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  const code = await new Promise((resolve) => child.on("close", resolve));
  const rows = out.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
  return { code, rows, err: err.slice(0, 300) };
}

// Which cells run. The landing sizes trace the growth curve on both sides;
// the suite-width fixtures run only where the pre-pool demand fits.
const SIDES = [
  ["before", OLD_DIST],
  ["after", NEW_DIST],
];

const CELLS = [
  ["chain-1000", true],
  ["chain-1500", true],
  ["literal-2000", true],
  ["literal-4000", true],
  ["loopmatch-3000", false],
  ["scale-2500", false],
  ["match-5000", false],
  ["literal-20000", false],
  ["literal-30000", false],
];

const results = {};
// The corpus byte-identity leg runs FIRST (it is cheap and deterministic)
// and rides every incremental record write.
const corpus = await corpusByteIdentity();
console.log(
  `corpus: ${corpus.byteIdentical}/${corpus.entries} byte-identical, changed: ${corpus.changed.join(", ") || "none"}`,
);
for (const [side, dist] of SIDES) {
  if (!fs.existsSync(dist)) {
    console.error(`${side}: dist missing at ${dist} — see the header's rebuild recipe`);
    process.exit(2);
  }
  results[side] = {};
  for (const [fixture, bothSides] of CELLS) {
    if (side === "before" && !bothSides) {
      results[side][fixture] = {
        skipped: "the pre-pool instantiate demand (the Liftoff merge-state zone, merge points x locals) crosses the 2048 MiB per-process budget every watcher enforces — and for the literals crosses the machine's free memory outright; the suite's own kill at the budget is the observed behavior this lever removes",
      };
      continue;
    }
    const { code, rows, err } = await runChild(dist, fixture);
    const row = { exit: code, ...(rows[0] ?? {}), maxRssMib: rows[1]?.maxRssMib };
    if (code !== 0) row.err = err || `exit ${code} with no measurement row (killed at a 2048 MiB budget)`;
    results[side][fixture] = row;
    console.log(`${side} ${fixture}: exit=${code} maxRSS=${rows[1]?.maxRssMib ?? "?"}MiB`);
    fs.writeFileSync(outPath, JSON.stringify({ ...record(results, corpus), date: new Date().toISOString() }, null, 1) + "\n");
  }
  // The ungated control: byte-identity witness.
  fs.writeFileSync(path.join(ROOT, "lab", ".memdiet-ab-control.rho"), CONTROL);
  const { rows } = await runChild(dist, "control-program", CONTROL);
  results[side]["control-program"] = rows[0] ?? {};
  console.log(`${side} control: sha=${rows[0]?.sha}`);
  // The ndarray suites leg (tools/ndarray-tests.test.mjs) rides this side's
  // compiler through a temporary copy of the test with the import swapped;
  // the copy dies after its run. The memory-sampling preload captures every
  // process's exit maxRSS (the runner's and its test child's).
  const ndarraySrc = fs.readFileSync(path.join(ROOT, "tools", "ndarray-tests.test.mjs"), "utf8");
  const ndarrayCopy = path.join(ROOT, "tools", `.ndarray-${side}.test.mjs`);
  const rel = "../packages/compiler/dist/src/index.js";
  const distRel = side === "before" ? "../lab/.memdiet-old-dist/src/index.js" : rel;
  fs.writeFileSync(ndarrayCopy, ndarraySrc.replace(rel, distRel));
  const memLog = path.join(ROOT, "lab", `.memdiet-ab-ndarray-${side}.jsonl`);
  const ndarray = spawn("node", ["--test", ndarrayCopy], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require ${path.join(ROOT, "lab", "memdiet-pool-ab-sampler.cjs")}`.trim(),
      RHO_MEM_LOG: memLog,
    },
  });
  let nOut = "";
  ndarray.stdout.on("data", (d) => (nOut += d));
  const nCode = await new Promise((resolve) => ndarray.on("close", resolve));
  fs.unlinkSync(ndarrayCopy);
  const nLines = nOut.split("\n");
  let maxRss = 0;
  try {
    for (const logFile of fs.readdirSync(path.join(ROOT, "lab")).filter((f) => f.startsWith(path.basename(memLog)))) {
      for (const line of fs.readFileSync(path.join(ROOT, "lab", logFile), "utf8").split("\n")) {
        if (!line.trim()) continue;
        const row = JSON.parse(line);
        if (row.event === "exit" && row.maxRss > maxRss) maxRss = row.maxRss;
      }
      fs.unlinkSync(path.join(ROOT, "lab", logFile));
    }
  } catch {
    // the sampler's log is best-effort
  }
  results[side]["ndarray-suites"] = {
    exit: nCode,
    pass: nLines.filter((l) => l.includes("✔")).length,
    fail: nLines.filter((l) => l.includes("✖")).length,
    maxRssMib: Math.round(maxRss / 1024),
  };
  console.log(`${side} ndarray-suites: exit=${nCode} maxRSS=${results[side]["ndarray-suites"].maxRssMib}MiB`);
  fs.writeFileSync(outPath, JSON.stringify({ ...record(results, corpus), date: new Date().toISOString() }, null, 1) + "\n");
}

// The four kill-prone fast-suite files, under the current compiler, each
// run through `node --test` with the sampler preload — the per-file peak
// the 2048 MiB law judges.
{
  results["fastSuiteFiles"] = {};
  for (const file of ["match.test.js", "scale-tier.test.js", "constprop.test.js", "feature-edges-audit.test.js"]) {
    const memLog = path.join(ROOT, "lab", `.memdiet-ab-file.jsonl`);
    const child = spawn("node", ["--test", `dist/test/${file}`], {
      cwd: path.join(ROOT, "packages", "compiler"),
      env: {
        ...process.env,
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require ${path.join(ROOT, "lab", "memdiet-pool-ab-sampler.cjs")}`.trim(),
        RHO_MEM_LOG: memLog,
      },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const code = await new Promise((resolve) => child.on("close", resolve));
    let maxRss = 0;
    try {
      for (const logFile of fs.readdirSync(path.join(ROOT, "lab")).filter((f) => f.startsWith(path.basename(memLog)))) {
        for (const line of fs.readFileSync(path.join(ROOT, "lab", logFile), "utf8").split("\n")) {
          if (!line.trim()) continue;
          const row = JSON.parse(line);
          if (row.event === "exit" && row.maxRss > maxRss) maxRss = row.maxRss;
        }
        fs.unlinkSync(path.join(ROOT, "lab", logFile));
      }
    } catch {
      // best-effort
    }
    results["fastSuiteFiles"][file] = {
      exit: code,
      pass: out.split("\n").filter((l) => l.includes("✔")).length,
      fail: out.split("\n").filter((l) => l.includes("✖")).length,
      maxRssMib: Math.round(maxRss / 1024),
      note: "the pre-pool file-level peaks are the suite's own observed kills: every one of the four died at the 2048 MiB per-process budget (external SIGKILL, stochastic under load) before the pool landed",
    };
    console.log(`${file}: exit=${code} maxRSS=${results["fastSuiteFiles"][file].maxRssMib}MiB`);
  }
}

// The capabilities suite's boundary datum (the nn/nn identical-results twin
// compile — gate 2's near-boundary leg), measured on the current compiler.
{
  const capLog = path.join(ROOT, "lab", ".memdiet-ab-capabilities.jsonl");
  const cap = spawn("node", ["--test", "tools/capabilities.test.mjs"], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require ${path.join(ROOT, "lab", "memdiet-pool-ab-sampler.cjs")}`.trim(),
      RHO_MEM_LOG: capLog,
    },
  });
  let capOut = "";
  cap.stdout.on("data", (d) => (capOut += d));
  await new Promise((resolve) => cap.on("close", resolve));
  let maxRss = 0;
  try {
    for (const logFile of fs.readdirSync(path.join(ROOT, "lab")).filter((f) => f.startsWith(path.basename(capLog)))) {
      for (const line of fs.readFileSync(path.join(ROOT, "lab", logFile), "utf8").split("\n")) {
        if (!line.trim()) continue;
        const row = JSON.parse(line);
        if (row.event === "exit" && row.maxRss > maxRss) maxRss = row.maxRss;
      }
      fs.unlinkSync(path.join(ROOT, "lab", logFile));
    }
  } catch {
    // best-effort
  }
  results["capabilities-suite"] = {
    note: "the nn/nn identical-results twin compile leg, measured isolated on this machine (the CI kills rode concurrency pressure, not the leg's own footprint); maxRssMib is the largest process maxRSS in the tree",
    pass: capOut.split("\n").filter((l) => l.includes("✔")).length,
    fail: capOut.split("\n").filter((l) => l.includes("✖")).length,
    maxRssMib: Math.round(maxRss / 1024),
  };
  console.log(`capabilities-suite: pass=${results["capabilities-suite"].pass} maxRSS=${results["capabilities-suite"].maxRssMib}MiB`);
  fs.writeFileSync(outPath, JSON.stringify({ ...record(results, corpus), date: new Date().toISOString() }, null, 1) + "\n");
}

function record(results, corpus) {
  return {
    record: "the reusable-scalar-temp pool lever's A/B: the four kill-prone fixtures' compile+instantiate occupancy through the pre-pool and pooled compilers, one fresh child per (side, fixture); the ungated control's wasm sha256 and the 24-entry corpus's per-entry sha256s are the byte-identity witnesses (the pool never opens under the gates)",
    date: new Date().toISOString(),
    lever: {
      name: "scalar temp pool (lowerer: beginScalarTempPool/scalarPoolMark/scalarPoolRelease in lower/core.ts)",
      gates: { MATCH_TEMP_POOL_MIN_ARMS: 256 },
      sites: ["lower/match.ts lowerMatchDispatch chain loop"],
      law: "the match chain's per-arm temps share slots instead of one local per arm; the engine's Liftoff compiler keeps a cache-state snapshot per control merge sized to the function's whole local list, so (merge points x locals) zone memory turns linear in the arm count. The literal side is master's widelit cure (the hoisted receiver/value pair), already merged when this lever landed — the literal fixtures are its control rows, identical across the sides",
    },
    sides: results,
    corpusByteIdentity: corpus,
    ndarrayBudgetShrink: {
      note: "the root test script's ndarray leg rode a 6144 MiB wrapper named over the 4131-4207 MiB runner kills (runs 52071814448, 52073188676) whose shape the wide-literal cure removed — the quadratic engine-zone demand was the killing class and the cure is machine-independent; this lane measured the leg at 1.0-1.3 GiB locally on both sides of the match-chain pool (the pool neither helps nor hurts the ndarray leg) and shrank the wrapper to the default 2048/4096 (AGENTS.md carries the sizing)",
      verification: "the runners' first post-cure ndarray run verifies the shrink; a re-named heavier ceiling with the run cited is the law's own response if the elastic class re-asserts there",
    },
    notes: [
      "before-side cells past demand record the skip with the reason; the landing sizes (chain-1000/1500, literal-2000/4000) instantiate on BOTH sides and trace the pre-pool growth curve: pre-pool peak scales as width^2 (the Liftoff merge-state law), pooled peak stays at the per-step maximum",
      "literal-30000 instantiates through the pooled compiler; the pre-pool compiler's instantiate refused it with the engine's own 'local count too large' (the boundary feature-edges-audit.test.ts used to pin — moved, documented there)",
      "the ungated control's sha256 must match across the sides; the corpus compiles every compile-speed-profile entry through both dists in-process (the pool gate's byte law: every entry without a >=256-arm match or >=256-element heap literal is byte-identical — gen/match-20000, the one gated entry, changes)",
    ],
  };
}

// The 24-entry compile-speed-profile corpus, rebuilt here (the profile's own
// builder is not exported; this mirror is verbatim) and compiled through
// both dists for the per-entry byte-identity witness.
async function corpusByteIdentity() {
  const { readFileSync } = await import("node:fs");
  const { repoDependencyTable } = await import(path.join(ROOT, "tools", "package-catalog.mjs"));
  const { diskResolver } = await import(path.join(ROOT, "tools", "import-resolver.mjs"));
  const { createHash } = await import("node:crypto");
  const STD_DIR = path.join(ROOT, "packages", "std", "src");
  const EXAMPLES_DIR = path.join(ROOT, "examples");
  const SHOWCASE_DIR = path.join(ROOT, "showcase");
  const diskResolve = diskResolver();
  const stdScope = (dir) => [{ dir, dependencies: repoDependencyTable() }];
  const loopMatchSource = (arms) => {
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
  };
  const items = [];
  const addSource = (name, source, opts) => items.push({ name, source, opts });
  const addFile = (name, file, opts) =>
    addSource(name, readFileSync(file, "utf8"), { ...(opts ?? {}), path: file });
  for (const [name, entry] of [
    ["showcase/logsum", "showcase/logsum/src/main.rho"],
    ["showcase/mathpaper", "showcase/mathpaper/main.rho"],
    ["showcase/imgkit", "showcase/imgkit/main.rho"],
  ]) {
    addFile(name, path.join(ROOT, entry), {
      resolve: diskResolve,
      scopes: stdScope(path.join(SHOWCASE_DIR, name.split("/")[1])),
    });
  }
  for (const [unit, spell] of [
    ["json", "std/json"], ["inflate", "binary/inflate"], ["regex", "std/regex"],
    ["math", "std/math"], ["text", "std/text"], ["geom", "graphics/geom"],
    ["image", "graphics/image"], ["nn", "nn/nn"], ["csv", "csv/csv"],
    ["decimal", "decimal/decimal"],
  ]) {
    addSource(`unit/${unit}`, `import "${spell}";\nfn main() -> i32 { return 0; }\n`, {
      resolve: diskResolve, scopes: stdScope(ROOT), path: path.join(ROOT, "unit_driver.rho"),
    });
  }
  for (const ex of [
    "arc-dial", "bytesio-format", "text-encodings", "heart-svg", "fixed-arrays",
    "nn-train", "video-write", "regex-log", "json-walk", "word-frequency",
  ]) {
    addFile(`examples/${ex}`, path.join(EXAMPLES_DIR, `${ex}.rho`), {
      resolve: diskResolve, scopes: stdScope(EXAMPLES_DIR),
    });
  }
  addSource("gen/match-20000", loopMatchSource(20000), {});

  const compileSide = async (distSrc, item) => {
    const mod = await import(path.join(distSrc, "index.js"));
    const result = mod.compile(item.source, { ...(item.opts ?? {}) });
    if (!result.ok) return { ok: false, diag: result.diagnostics.map((d) => d.message).join("; ").slice(0, 80) };
    return { ok: true, sha: createHash("sha256").update(result.wasm).digest("hex").slice(0, 16) };
  };

  const rows = {};
  let same = 0;
  const changed = [];
  for (const item of items) {
    const before = await compileSide(path.join(OLD_DIST, "src"), item);
    const after = await compileSide(path.join(NEW_DIST, "src"), item);
    const verdict = before.sha === after.sha ? "same" : "changed";
    if (verdict === "same") same++;
    else changed.push(item.name);
    rows[item.name] = { verdict, before: before.sha ?? before.diag, after: after.sha ?? after.diag };
  }
  return { entries: items.length, byteIdentical: same, changed, rows };
}
