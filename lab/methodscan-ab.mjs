#!/usr/bin/env node
/**
 * Interleaved A/B for the generic-method template lookup's per-call-site
 * impl scan (the complexity-audit finding: every method call on a generic
 * instance ran `matchingGenericImpls` — a filter and a most-specific sort
 * over the base's whole impl-variant table — inside `findMethodTemplate`,
 * BEFORE the eager `methods` table ever got a chance to answer, and
 * `instantiateGenericMethod` re-ran the identical scan again per
 * materialization; the template resolution itself is a pure function of the
 * frozen impl/ext tables and the interned instance, so it now memoizes per
 * (instance, method) with the ambiguity answer never stored).
 *
 * One process, two compiler trees:
 *
 *   NEW — packages/compiler/dist (the cured build);
 *   OLD — lab/.methodold-dist (the pre-fix build: identical sources except
 *         the two checker files, copied before the cure was compiled in).
 *
 * The pre-fix tree's regeneration recipe (dist/ is untracked, so a clean
 * build wipes it): from the lane with the cure in the working tree,
 * `git stash push -- packages/compiler/src/checker/core.ts
 * packages/compiler/src/checker/genmethods.ts`, `pnpm --filter
 * @play-rho/compiler build`, `cp -r packages/compiler/dist
 * lab/.methodold-dist`, `git stash pop`, `pnpm --filter @play-rho/compiler
 * build` again.
 *
 * Legs:
 *
 *   diff — the compile pipeline through both trees on real inputs (the
 *          showcase programs, the std/graphic units' import closures, the
 *          instance-heavy examples) and on the generated kernel; the wasm
 *          bytes must be byte-identical and a clean compile's diagnostics
 *          empty on both sides;
 *   diag — errorful sources (the equally-specific ambiguity with two call
 *          sites, a no-method call) must produce IDENTICAL diagnostic lists
 *          (code, message, span) on both sides — this pins the discipline
 *          that a diagnostic-bearing template resolution never stores;
 *   ab   — the generated instance-heavy kernel compiled through the whole
 *          pipeline, attempts interleaved with the order alternating per
 *          attempt, each attempt's ratio (old/new) the load-robust unit
 *          (uniform inflation moves both sides of a back-to-back pair
 *          alike); the quiet set bands post-hoc around the quietest
 *          attempt's mean (the 1.5x house churn-recheck band) and the
 *          headline is the median ratio over it with the min per side
 *          beside it. The timed unit is the full pipeline (parse .. emit);
 *          the checker leg is timed separately inside the same attempt.
 *          NO absolute wall claims: the machine may carry parallel load —
 *          the record names the observed 1-minute load average, only the
 *          within-process ratios speak.
 *
 * Usage: node lab/methodscan-ab.mjs [--pairs N] [--probe] [--json out]
 */

import { performance } from "node:perf_hooks";
import os from "node:os";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const NEW_DIST = join(ROOT, "packages/compiler/dist/src");
const OLD_DIST = join(ROOT, "lab/.methodold-dist/src");

function loadSide(dist) {
  return {
    parse: null, // filled below per side (each side parses its own text)
    async init() {
      const { parse } = await import(join(dist, "parser.js"));
      const { checkModule } = await import(join(dist, "checker.js"));
      const { buildProject } = await import(join(dist, "project.js"));
      const { lowerModule } = await import(join(dist, "lower.js"));
      const { eliminateTailRecursion } = await import(join(dist, "tailrec.js"));
      const { inlineFunctions } = await import(join(dist, "inline.js"));
      const { devirtualizeCalls } = await import(join(dist, "devirt.js"));
      const { propagateConstants } = await import(join(dist, "constprop.js"));
      const { elideBoundsChecks } = await import(join(dist, "bounds.js"));
      const { rewriteBulkFills } = await import(join(dist, "bulkfill.js"));
      const { rewriteBulkCopies } = await import(join(dist, "bulkcopy.js"));
      const { presizeComputedFills } = await import(join(dist, "presize.js"));
      const { unrollLcgRecurrences } = await import(join(dist, "lcgunroll.js"));
      const { unrollCountingLoops } = await import(join(dist, "unroll.js"));
      const { insertRc, verifyRcBalance } = await import(join(dist, "rc.js"));
      const { hoistInvariantAccess } = await import(join(dist, "hoist.js"));
      const { coalesceTempLocals } = await import(join(dist, "coalesce.js"));
      const { emitWasm } = await import(join(dist, "wasm/emit.js"));
      this.parse = parse;

      /** Parse + check; returns { ok, diagnostics, checked }. */
      this.check = (source, opts) => {
        const parsed = parse(source);
        const checked = opts?.resolve === undefined
          ? checkModule(parsed.module, parsed.diagnostics, {})
          : buildProject(source, opts).check;
        return checked;
      };

      /** The full pipeline; returns { checkMs, restMs, bytes, diagnostics }. */
      this.compile = (source, opts) => {
        const t0 = performance.now();
        const checked = this.check(source, opts);
        const t1 = performance.now();
        if (!checked.ok) {
          return { checkMs: t1 - t0, restMs: 0, bytes: undefined, diagnostics: checked.diagnostics };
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
        coalesceTempLocals(ir);
        const ok = verifyRcBalance(ir);
        if (!ok.ok) throw new Error("rc verify failed");
        const bytes = emitWasm(ir, cOpts?.modulePath ?? cOpts?.path, cOpts?.build);
        return { checkMs: t1 - t0, restMs: performance.now() - t1, bytes, diagnostics: checked.diagnostics };
      };
      return this;
    },
  };
}

const sameBytes = (a, b) =>
  a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => v === b[i]);

const sameDiags = (a, b) =>
  JSON.stringify(a.map((d) => ({ code: d.code, message: d.message, span: d.span }))) ===
  JSON.stringify(b.map((d) => ({ code: d.code, message: d.message, span: d.span })));

// ------------------------------------------------------------- kernel -----

/**
 * The instance-heavy shape the finding names: one generic base with a table
 * of impl variants (k entries over the fixed/free masks of its two
 * parameters), hundreds of interned instances over a literal pool, and
 * thousands of static call sites — every one of them a method call on a
 * generic instance, so the pre-fix path ran the full filter+sort before the
 * eager methods table read, per site. Every entry declares a borrowed
 * receiver (`mut self`, so repeated calls on one binding stay legal) whose
 * body calls its sibling, which makes every materialized instance body
 * carry call sites of its own — the per-pending-instance leg.
 */
function methodKernel({ callsPer = 12 }) {
  const fixedTypes = ["i32", "f64", "bool", "string", "Point"];
  // The impl-variant table: [fixedT, fixedU], null = the parameter stays free.
  const variants = [[null, null]];
  for (const t of fixedTypes) variants.push([t, null]);
  for (const u of fixedTypes) variants.push([null, u]);

  const src = [];
  src.push(`struct Point { x: f64, y: f64 }`);
  src.push(`struct Pair[T, U] { a: T, b: U }`);
  src.push(`struct Cell[T] { v: T }`);
  for (let v = 0; v < variants.length; v++) {
    const [ft, fu] = variants[v];
    const header =
      ft === null && fu === null ? "impl Pair[T, U]" : ft === null ? `impl Pair[T, ${fu}]` : fu === null ? `impl Pair[${ft}, U]` : `impl Pair[${ft}, ${fu}]`;
    src.push(`${header} {`);
    src.push(`  fn tag${v}(mut self) -> i32 { ${v} }`);
    src.push(`  fn deep${v}(mut self) -> i32 { self.tag${v}() + self.tag${v}() }`);
    src.push(`}`);
  }
  src.push(`impl Cell[T] {`);
  src.push(`  fn ctag(mut self) -> i32 { 0 }`);
  src.push(`  fn cdeep(mut self) -> i32 { self.ctag() + self.ctag() }`);
  src.push(`}`);

  // The instance pool: every Pair combination over the literal pool, plus
  // one Cell per member. The spellings double as the match test's names.
  const pool = ["i32", "f64", "bool", "string", "Point", "Cell[i32]", "Cell[string]", "Pair[i32, string]"];
  const lit = (t) =>
    t === "i32" ? "1" : t === "f64" ? "1.5" : t === "bool" ? "true" : t === "string" ? '"x"' : t === "Point" ? "Point { x: 1.0, y: 2.0 }" : t === "Cell[i32]" ? "Cell { v: 1 }" : t === "Cell[string]" ? 'Cell { v: "s" }' : 'Pair { a: 1, b: "p" }';
  const matches = (variant, arg) =>
    variant.every((fixed, i) => fixed === null || (arg[i] === fixed));

  const decls = [];
  const calls = [];
  let n = 0;
  for (const a of pool) {
    for (const b of pool) {
      decls.push(`  let mut p${n} = Pair { a: ${lit(a)}, b: ${lit(b)} };`);
      for (let v = 0; v < variants.length; v++) {
        if (!matches(variants[v], [a, b])) continue;
        for (let r = 0; r < callsPer; r++) {
          calls.push(`  acc = acc + p${n}.tag${v}();`);
          calls.push(`  acc = acc + p${n}.deep${v}();`);
        }
      }
      n++;
    }
  }
  for (const a of pool) {
    decls.push(`  let mut c${n} = Cell { v: ${lit(a)} };`);
    for (let r = 0; r < callsPer; r++) {
      calls.push(`  acc = acc + c${n}.ctag();`);
      calls.push(`  acc = acc + c${n}.cdeep();`);
    }
    n++;
  }
  src.push(`fn main() -> i32 {`);
  src.push(`  let mut acc = 0;`);
  src.push(...decls);
  src.push(...calls);
  src.push(`  acc`);
  src.push(`}`);
  return {
    source: src.join("\n") + "\n",
    sites: calls.length,
    instances: n,
    variants: variants.length,
  };
}

// ------------------------------------------------------ diff + diag corpus -

const { repoDependencyTable } = await import(join(ROOT, "tools", "package-catalog.mjs"));
const { diskResolver } = await import(join(ROOT, "tools", "import-resolver.mjs"));
const diskResolve = diskResolver();
const stdScope = (dir) => [{ dir, dependencies: repoDependencyTable() }];

function diffCorpus() {
  const items = [];
  const addSource = (name, source, opts) => items.push({ name, source, opts });
  const addFile = (name, file, opts) => addSource(name, readFileSync(file, "utf8"), { ...(opts ?? {}), path: file });

  for (const [name, entry] of [
    ["showcase/logsum", "showcase/logsum/src/main.rho"],
    ["showcase/mathpaper", "showcase/mathpaper/main.rho"],
    ["showcase/imgkit", "showcase/imgkit/main.rho"],
  ]) {
    addFile(name, join(ROOT, entry), { resolve: diskResolve, scopes: stdScope(join(ROOT, name.split("/")[1])) });
  }
  for (const [unit, spell] of [
    ["json", "std/json"],
    ["geom", "graphics/geom"],
    ["image", "graphics/image"],
    ["nn", "nn/nn"],
  ]) {
    addSource(
      `unit/${unit}`,
      `import "${spell}";\nfn main() -> i32 { return 0; }\n`,
      { resolve: diskResolve, scopes: stdScope(join(ROOT, "examples")), path: join(ROOT, "examples", "unit_driver.rho") },
    );
  }
  for (const ex of ["67-arc-dial", "69-json", "25-word-frequency", "45-nn-train"]) {
    addFile(`examples/${ex}`, join(ROOT, "examples", `${ex}.rho`), { resolve: diskResolve, scopes: stdScope(join(ROOT, "examples")) });
  }
  return items;
}

/** Errorful sources: the diagnostic lists must match byte for byte. */
function diagCorpus() {
  const items = [];
  // The equally-specific ambiguity, named at TWO call sites: the ambiguous
  // verdict must never store — both sites re-run and both report.
  items.push({
    name: "ambiguity-two-sites",
    source: `struct Pair[T, U] { a: T, b: U }
impl Pair[i32, U] {
  fn hit(&self) -> i32 { 1 }
}
impl Pair[T, f64] {
  fn hit(&self) -> i32 { 2 }
}
fn main() -> i32 {
  let p = Pair { a: 1, b: 2.0 };
  let x = p.hit();
  let y = p.hit();
  x + y
}
`,
  });
  // A no-method call on a generic instance (every surface misses).
  items.push({
    name: "no-method",
    source: `struct Cell[T] { v: T }
impl Cell[T] {
  fn tag(&self) -> i32 { 0 }
}
fn main() -> i32 {
  let c = Cell { v: 1 };
  c.missing()
}
`,
  });
  // A generic method with own type parameters called twice with different
  // explicit bindings (the law that keeps the template probe ahead of the
  // eager table), plus a bind-failure refusal.
  items.push({
    name: "own-params",
    source: `struct Cell[T] { v: T }
impl Cell[T] {
  fn wrap[V](&self, v: V) -> Cell[V] { Cell { v } }
}
fn main() -> i32 {
  let c = Cell { v: 1 };
  let a = c.wrap(1.5);
  let b = c.wrap("s");
  a.v.y;
  b
}
`,
  });
  return items;
}

// -------------------------------------------------------------- driver ----

const arg = (flag) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
};
const hasFlag = (flag) => process.argv.includes(flag);
const PAIRS = Number(arg("--pairs") ?? 24);
const PROBE = hasFlag("--probe");
const OUT = arg("--json");

const load = () => Math.round(os.loadavg()[0] * 10) / 10;
const loadStart = load();

const NEW = await loadSide(NEW_DIST).init();
const OLD = await loadSide(OLD_DIST).init();

const kernel = methodKernel({ callsPer: Number(arg("--calls-per") ?? 24) });

if (PROBE) {
  const r = NEW.compile(kernel.source);
  if (!r.bytes) {
    console.log(r.diagnostics.slice(0, 12).map((d) => `${d.code ?? "E"}: ${d.message}`).join("\n"));
    console.log(`diagnostics: ${r.diagnostics.length}`);
  } else {
    console.log(`kernel compiles: bytes=${r.bytes.length} sites=${kernel.sites} instances=${kernel.instances} variants=${kernel.variants} check=${r.checkMs.toFixed(1)}ms full=${(r.checkMs + r.restMs).toFixed(1)}ms`);
  }
  process.exit(0);
}

// ------------------------------------------------------- differential leg --

let failed = false;
const diffRows = [];
for (const item of [{ name: "kernel", source: kernel.source, opts: undefined }, ...diffCorpus()]) {
  const a = OLD.compile(item.source, item.opts);
  const b = NEW.compile(item.source, item.opts);
  const bothFail = !a.bytes && !b.bytes;
  const identical = bothFail ? sameDiags(a.diagnostics, b.diagnostics) : sameBytes(a.bytes, b.bytes) && a.diagnostics.length === 0 && b.diagnostics.length === 0;
  const row = {
    name: item.name,
    bytes: a.bytes?.length,
    sha: a.bytes ? createHash("sha256").update(a.bytes).digest("hex").slice(0, 16) : undefined,
    diagnosticsA: a.diagnostics.length,
    diagnosticsB: b.diagnostics.length,
    identical,
  };
  diffRows.push(row);
  console.log(`diff ${item.name.padEnd(24)} bytes=${row.bytes ?? "-"} identical=${identical}`);
  if (!identical) {
    if (bothFail) {
      console.error(`DIAGNOSTIC MISMATCH on ${item.name}`);
      console.error("  OLD:", JSON.stringify(a.diagnostics.slice(0, 4), null, 1));
      console.error("  NEW:", JSON.stringify(b.diagnostics.slice(0, 4), null, 1));
    } else {
      console.error(`BYTE MISMATCH on ${item.name}`);
    }
    failed = true;
  }
}

// ----------------------------------------------------------- diag leg -----

const diagRows = [];
for (const item of diagCorpus()) {
  const a = OLD.check(item.source);
  const b = NEW.check(item.source);
  const identical = sameDiags(a.diagnostics, b.diagnostics);
  diagRows.push({
    name: item.name,
    diagnostics: a.diagnostics.length,
    codes: [...new Set(a.diagnostics.map((d) => d.code))],
    identical,
  });
  console.log(`diag ${item.name.padEnd(24)} diags=${a.diagnostics.length} identical=${identical}`);
  if (!identical) {
    console.error(`DIAGNOSTIC MISMATCH on ${item.name}`);
    failed = true;
  }
}

// --------------------------------------------------------------- A/B leg --

// The machine may carry parallel load (concurrent lanes compile and test),
// so the estimator is the interleaving itself: every attempt compiles the
// kernel through both trees back to back, the order alternates per attempt,
// and each attempt's ratio (old/new) is load-robust — uniform inflation
// moves both sides of a back-to-back pair alike. The quiet set is banded
// POST-HOC: the quietest attempt's mean compile time is the floor, and the
// attempts within 1.5x of it (the house churn-recheck band) are the quiet
// set; the headline is the median per-attempt ratio over the quiet set
// with the min per side beside it. If the machine never went quiet (fewer
// quiet attempts than the quota), the record says so and the ratio median
// over ALL attempts stands as the only load-robust number.

const QUIET_FACTOR = 1.5;
const min = (arr) => Math.min(...arr);
const median = (arr) => [...arr].sort((x, y) => x - y)[Math.floor(arr.length / 2)];

const compileSide = (impl, mod) => {
  const r = mod.compile(kernel.source);
  if (!r.bytes) throw new Error(`${impl} side failed to compile the kernel`);
  return r;
};

// Warm-up (untimed), then the fixed attempt count.
for (let w = 0; w < 3; w++) {
  compileSide("old", OLD);
  compileSide("new", NEW);
}

const pairs = [];
let bytesLen;
for (let attempt = 0; attempt < PAIRS * 2; attempt++) {
  const firstIsOld = attempt % 2 === 0;
  const runs = firstIsOld ? [ ["old", OLD], ["new", NEW] ] : [ ["new", NEW], ["old", OLD] ];
  const results = {};
  let ok = true;
  for (const [impl, mod] of runs) {
    const r = compileSide(impl, mod);
    results[impl] = { check: r.checkMs, full: r.checkMs + r.restMs, bytes: r.bytes };
  }
  bytesLen = results.old.bytes.length;
  if (!sameBytes(results.old.bytes, results.new.bytes)) {
    console.error(`BYTE MISMATCH in attempt ${attempt}`);
    failed = true;
    ok = false;
  }
  const meanFull = (results.old.full + results.new.full) / 2;
  pairs.push({
    attempt,
    first: firstIsOld ? "old" : "new",
    old: { check: results.old.check, full: results.old.full },
    new: { check: results.new.check, full: results.new.full },
    mean_full: meanFull,
    ratio_full: Math.round((results.old.full / results.new.full) * 100) / 100,
    ratio_check: Math.round((results.old.check / results.new.check) * 100) / 100,
    bytes_ok: ok,
  });
}
const floor = min(pairs.map((p) => p.mean_full));
const quietPairs = pairs.filter((p) => p.bytes_ok && p.mean_full <= QUIET_FACTOR * floor);
const ratioSource = quietPairs.length >= PAIRS ? quietPairs : pairs;
const row = {
  kernel: { sites: kernel.sites, instances: kernel.instances, variants: kernel.variants, bytes: bytesLen },
  attempts: pairs.length,
  quiet_pairs: quietPairs.length,
  quiet_floor_ms: Math.round(floor * 1000) / 1000,
  quiet_factor: QUIET_FACTOR,
  quiet_set_used: ratioSource === quietPairs,
  load_1m: String(load()),
  old: {
    full_min_ms: min(quietPairs.map((p) => p.old.full)),
    check_min_ms: min(quietPairs.map((p) => p.old.check)),
  },
  new: {
    full_min_ms: min(quietPairs.map((p) => p.new.full)),
    check_min_ms: min(quietPairs.map((p) => p.new.check)),
  },
  ratio_full_median: median(ratioSource.map((p) => p.ratio_full)),
  ratio_check_median: median(ratioSource.map((p) => p.ratio_check)),
  ratio_full_min: min(ratioSource.map((p) => p.ratio_full)),
  pairs,
};
row.full_speedup = Math.round((row.old.full_min_ms / row.new.full_min_ms) * 100) / 100;
row.check_speedup = Math.round((row.old.check_min_ms / row.new.check_min_ms) * 100) / 100;
console.log(
  `kernel A/B (${quietPairs.length} quiet attempts of ${pairs.length}, floor ${row.quiet_floor_ms}ms, load ${row.load_1m}${ratioSource === quietPairs ? "" : " — NEVER QUIET, ratios over all attempts"})\n` +
    `  old: check ${row.old.check_min_ms.toFixed(1)}ms  full ${row.old.full_min_ms.toFixed(1)}ms\n` +
    `  new: check ${row.new.check_min_ms.toFixed(1)}ms  full ${row.new.full_min_ms.toFixed(1)}ms\n` +
    `  speedup: check ${row.check_speedup}x (ratio median ${row.ratio_check_median})  full ${row.full_speedup}x (ratio median ${row.ratio_full_median})`,
);

// ------------------------------------------------------------- record -----

const record = {
  date: new Date().toISOString().slice(0, 10),
  finding: "per-call-site impl scan before the eager method table on generic instances: findMethodTemplate ran matchingGenericImpls (filter + most-specific sort over the base's whole impl-variant table) and declaringEntries on EVERY method call and again per instance materialization, before the cached methods table read; cured by memoizing the template resolution per (instance, method) and the impl match+sort per (base, arguments) — the impl/ext tables freeze after collection, before any body check, so one resolution serves every reader; the ambiguity answer never stores so every call site still reports, and the eager table cannot front-run the probe because it caches the LAST materialization of a method name (a second call binding different own type arguments must resolve a fresh template)",
  machine: {
    node: process.version,
    cpu: os.cpus()[0]?.model,
    os: `${os.platform()} ${os.arch()} ${os.release()}`,
    load_1m_start: String(loadStart),
    load_1m_end: String(load()),
  },
  method: `${PAIRS * 2} interleaved compile attempts of the generated instance-heavy kernel (order alternating per attempt; three warm-up compiles per side first). The per-attempt ratio (old/new) is the load-robust unit — uniform inflation moves both sides of a back-to-back pair alike — and the headline is the median per-attempt ratio with the min per side beside it. The quiet set is banded post-hoc: the quietest attempt's mean compile time is the floor and the attempts within ${QUIET_FACTOR}x of it are the quiet set (the house churn-recheck band); when fewer attempts than the quota landed inside the band the record says so and the ratio median over all attempts stands as the only load-robust number. The timed unit is the full pipeline (parse .. emit) with the checker leg timed separately inside the same attempt; byte identity asserted per attempt; the differential leg compiles real inputs (showcase, std units, examples) through both trees and requires byte-identical wasm; the diag leg requires identical diagnostic lists on errorful sources including the equally-specific ambiguity named at two call sites`,
  differential: diffRows,
  diagnostics: diagRows,
  ab: row,
  verdict: failed
    ? "FAILED"
    : `checker min ${row.old.check_min_ms.toFixed(1)}ms -> ${row.new.check_min_ms.toFixed(1)}ms (${row.check_speedup}x, per-attempt ratio median ${row.ratio_check_median}), full pipeline min ${row.old.full_min_ms.toFixed(1)}ms -> ${row.new.full_min_ms.toFixed(1)}ms (${row.full_speedup}x, ratio median ${row.ratio_full_median}), ${row.quiet_pairs} quiet attempts of ${row.attempts} at load ${row.load_1m}, all outputs byte-identical, all diagnostic lists identical`,
};

const outPath = OUT ?? join(ROOT, "lab/results/method-scan.json");
if (OUT) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(outPath, JSON.stringify(record, null, 2) + "\n");
}
console.log(`\nverdict: ${record.verdict}`);
console.log(`record: ${outPath} ${OUT ? "(written)" : "(re-run with --json lab/results/method-scan.json to write)"}`);
if (failed) process.exitCode = 1;
