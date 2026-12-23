#!/usr/bin/env node
/**
 * Interleaved A/B for the constprop per-arm table clones (the optsurvey's
 * finding 2): the OLD flat-table walk (a dist snapshot transpiled from the
 * pre-COW revision, copied beside the built modules so its relative
 * imports resolve — the compspeed-ab.mjs pattern) against the NEW layered
 * copy-on-write walk (dist `constprop.js`), alternating which side runs
 * first each round on a freshly lowered IR, and reporting min-of-N per
 * side. Ten agents share this machine, so the verdict order is:
 *
 * 1. byte identity — each side rides the SAME pipeline to a final module;
 *    the two sha256s must agree (the sharing law: observationally
 *    identical, fewer clones).
 * 2. clone counts — the load-independent measure. The OLD side's entries
 *    copied at splits are counted by an instrumented twin of its module
 *    (a Map subclass counting `new Map(existingTable)` sizes); the NEW
 *    side reports its own `clonedEntries` result count, cross-checked
 *    against the same instrument over its source. Both sides' folded/cse
 *    counts must agree — the pass-level observational identity.
 * 3. walls — min-of-N interleaved, recorded ONLY when tools/load-gate.mjs
 *    pre-flight says the machine may run a timing leg, with the 1-minute
 *    load average named beside every number (the recipe: a loaded
 *    machine's wall numbers are not recorded; on a merely busy machine
 *    only the ratio is the verdict, never an absolute wall).
 *
 * Both sides are the pass file at two revisions of THIS tree: the old side
 * defaults to the merge base with master (master's last flat-table walk,
 * the version the Layer rewrite replaced; CONSTPROP_OLD_REV overrides for
 * a re-take), and the record names it.
 *
 * Usage:  node lab/constprop-cow-ab.mjs [--arms N] [--rounds N] [--json out]
 *         [--bytecheck]   (the byte-identity run: no timing, sha only)
 */

import { performance } from "node:perf_hooks";
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import os from "node:os";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages/compiler/dist/src");
const OLD_URL = join(DIST, "constprop-cow-old.js");
const OLD_COUNT_URL = join(DIST, "constprop-cow-old-counted.js");
const NEW_COUNT_URL = join(DIST, "constprop-cow-new-counted.js");

const args = process.argv.slice(2);
let ARMS = 20000;
let ROUNDS = 5;
let jsonOut;
let bytecheck = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--arms") ARMS = Number(args[++i]);
  else if (args[i] === "--rounds") ROUNDS = Number(args[++i]);
  else if (args[i] === "--json") jsonOut = args[++i];
  else if (args[i] === "--bytecheck") bytecheck = true;
}

// The OLD side: the pre-COW constprop, taken from this tree's own git
// history. The merge base with master is the last flat-table walk the
// Layer rewrite replaced (after the lane merge it is exactly master's
// version — the baseline the change applies to).
const REV = process.env.CONSTPROP_OLD_REV ??
  execSync("git merge-base HEAD master", { cwd: ROOT, encoding: "utf8" }).trim();
const oldSrc = execSync(`git show ${REV}:packages/compiler/src/constprop.ts`, { cwd: ROOT, encoding: "utf8" });
const newSrc = readFileSync(join(ROOT, "packages/compiler/src/constprop.ts"), "utf8");

// Compile the snapshots beside the dist with tsc's transpile-only mode so
// the relative imports (`./ir.js`) resolve against the built modules. The
// counted twins patch `new Map(` to a size-counting subclass — the
// instrumented modules serve only the clone-count leg, and their
// folded/cse results must equal the pristine sides' (a botched patch
// shows there first).
const tsMod = await import(join(ROOT, "node_modules/typescript/lib/typescript.js"));
const ts = tsMod.ts ?? tsMod.default ?? tsMod;
const COUNT_PRELUDE =
  "const __cowCount = { clonedEntries: 0 };\n" +
  "class __CountingMap extends Map {\n" +
  "  constructor(src) {\n" +
  "    if (src === undefined) { super(); return; }\n" +
  "    super(src);\n" +
  "    __cowCount.clonedEntries += src.size;\n" +
  "  }\n" +
  "}\n";
const countPatched = (src) => COUNT_PRELUDE + src.replaceAll("new Map(", "new __CountingMap(") + "\nexport { __cowCount };\n";
const transpile = (src) => ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022, inlineSourceMap: false },
}).outputText;
writeFileSync(OLD_URL, transpile(oldSrc));
writeFileSync(OLD_COUNT_URL, transpile(countPatched(oldSrc)));
writeFileSync(NEW_COUNT_URL, transpile(countPatched(newSrc)));
process.on("exit", () => {
  for (const f of [OLD_URL, OLD_COUNT_URL, NEW_COUNT_URL]) {
    try { unlinkSync(f); } catch {}
  }
});

const { parse } = await import(join(DIST, "parser.js"));
const { checkModule } = await import(join(DIST, "checker.js"));
const { lowerModule } = await import(join(DIST, "lower.js"));
const { eliminateTailRecursion } = await import(join(DIST, "tailrec.js"));
const { inlineFunctions } = await import(join(DIST, "inline.js"));
const { devirtualizeCalls } = await import(join(DIST, "devirt.js"));
const { propagateConstants: newPass } = await import(join(DIST, "constprop.js"));
const { propagateConstants: oldPass } = await import(OLD_URL);
const { propagateConstants: oldPassCounted } = await import(OLD_COUNT_URL);
const { propagateConstants: newPassCounted } = await import(NEW_COUNT_URL);
const { elideBoundsChecks } = await import(join(DIST, "bounds.js"));
const { rewriteBulkFills } = await import(join(DIST, "bulkfill.js"));
const { rewriteBulkCopies } = await import(join(DIST, "bulkcopy.js"));
const { presizeComputedFills } = await import(join(DIST, "presize.js"));
const { unrollLcgRecurrences } = await import(join(DIST, "lcgunroll.js"));
const { unrollCountingLoops } = await import(join(DIST, "unroll.js"));
const { insertRc, verifyRcBalance } = await import(join(DIST, "rc.js"));
const { hoistInvariantAccess } = await import(join(DIST, "hoist.js"));
const { reduceInductionAddresses } = await import(join(DIST, "strength.js"));
const { coalesceTempLocals } = await import(join(DIST, "coalesce.js"));
const { emitWasm } = await import(join(DIST, "wasm/emit.js"));
const { loadGateSkip } = await import(join(ROOT, "tools/load-gate.mjs"));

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

const source = loopMatchSource(ARMS);

function pipelineToIr() {
  const parsed = parse(source);
  const checked = checkModule(parsed.module, parsed.diagnostics, {});
  if (!checked.ok) throw new Error("check failed: " + JSON.stringify(checked.diagnostics));
  const ir = lowerModule(checked, { debug: false, source });
  eliminateTailRecursion(ir);
  inlineFunctions(ir);
  devirtualizeCalls(ir);
  return ir;
}

function finish(ir) {
  elideBoundsChecks(ir);
  rewriteBulkFills(ir);
  rewriteBulkCopies(ir);
  presizeComputedFills(ir);
  unrollLcgRecurrences(ir);
  unrollCountingLoops(ir);
  insertRc(ir);
  verifyRcBalance(ir);
  hoistInvariantAccess(ir);
  reduceInductionAddresses(ir);
  coalesceTempLocals(ir);
  return emitWasm(ir, { name: "constprop-cow-ab" });
}

const sha = (b) => createHash("sha256").update(b).digest("hex");
const irOld = pipelineToIr();
const hOld = sha(finish(irOld));
const irNew = pipelineToIr();
const hNew = sha(finish(irNew));

if (bytecheck) {
  console.log(JSON.stringify({
    arms: ARMS,
    oldRev: REV,
    wasmShaOld: hOld,
    wasmShaNew: hNew,
    byteIdentical: hOld === hNew,
  }, null, 1));
  process.exit(hOld === hNew ? 0 : 1);
}

// The clone counts: one instrumented pass per side on fresh IR, plus the
// pristine sides' result counts (the observational-identity witness, and
// the new side's self-reported clonedEntries against its own instrument).
const oldCountedRes = oldPassCounted(pipelineToIr());
const oldCopied = (await import(OLD_COUNT_URL)).__cowCount.clonedEntries;
const newCountedRes = newPassCounted(pipelineToIr());
const newCopied = (await import(NEW_COUNT_URL)).__cowCount.clonedEntries;
const oldRes = oldPass(pipelineToIr());
const newRes = newPass(pipelineToIr());
const countsIdentical = oldRes.folded === newCountedRes.folded &&
  oldRes.cse === newCountedRes.cse &&
  oldRes.folded === oldCountedRes.folded && oldRes.cse === oldCountedRes.cse &&
  newRes.folded === newCountedRes.folded && newRes.cse === newCountedRes.cse;

const loadavg1m = os.loadavg()[0];
const gate = loadGateSkip();

let walls = null;
if (gate !== false) {
  console.error("walls skipped: " + gate);
} else {
  // Warm both sides once (JIT), then interleave.
  pipelineToIr();
  {
    const ir = pipelineToIr();
    oldPass(ir);
    const ir2 = pipelineToIr();
    newPass(ir2);
  }
  const wallsOld = [];
  const wallsNew = [];
  for (let r = 0; r < ROUNDS; r++) {
    for (const first of r % 2 === 0 ? ["old", "new"] : ["new", "old"]) {
      const ir = pipelineToIr();
      const t = performance.now();
      (first === "old" ? oldPass : newPass)(ir);
      (first === "old" ? wallsOld : wallsNew).push(performance.now() - t);
    }
  }
  const min = (a) => Math.min(...a);
  const med = (a) => {
    const s = [...a].sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)];
  };
  walls = {
    rounds: ROUNDS,
    old: { minMs: +min(wallsOld).toFixed(1), medianMs: +med(wallsOld).toFixed(1), all: wallsOld.map((w) => +w.toFixed(1)) },
    new: { minMs: +min(wallsNew).toFixed(1), medianMs: +med(wallsNew).toFixed(1), all: wallsNew.map((w) => +w.toFixed(1)) },
    ratioNewOverOldMin: +(min(wallsNew) / min(wallsOld)).toFixed(3),
  };
}

const record = {
  arms: ARMS,
  oldRev: REV,
  newSource: "packages/compiler/src/constprop.ts (the working tree at the record's commit)",
  wasmShaOld: hOld,
  wasmShaNew: hNew,
  byteIdentical: hOld === hNew,
  clonedEntries: {
    oldCopiedAtSplits: oldCopied,
    newCopiedAtSplits: newCopied,
    newSelfReport: newRes.clonedEntries,
    instrumentMatchesSelf: newCopied === newRes.clonedEntries,
  },
  passCounts: {
    old: { folded: oldRes.folded, cse: oldRes.cse },
    new: { folded: newRes.folded, cse: newRes.cse },
    identical: countsIdentical,
  },
  loadavg1m: +loadavg1m.toFixed(1),
  cores: os.availableParallelism(),
  loadGate: gate === false ? "ok" : gate,
  walls,
};
console.log(JSON.stringify(record, null, 1));
if (jsonOut !== undefined) {
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(jsonOut, JSON.stringify(record, null, 1) + "\n");
}
