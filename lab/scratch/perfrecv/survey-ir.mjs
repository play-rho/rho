#!/usr/bin/env node
// perfrecv lane: IR survey of receiver method calls inside while loops.
//
// For every corpus program, compile through the real pipeline and walk the
// FINAL IR (post rc-insert, post hoist): find every call site on a heap
// receiver that reads a header word (+12 length, +20 data pointer) or is a
// len-shaped call, inside the body/condition of some `while`. A site the
// hoist annotated (hoistedLen / hoistedPtr / addrLocal from strength) is
// already load-free per iteration; a site with NO hoist annotation re-loads
// its header word(s) every call — that is this lane's inventory.
//
// For every un-hoisted site the survey also diagnoses the refusal: it
// re-runs the hoist.ts scan on each enclosing loop and reports the first
// instruction that poisoned it.

import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, compileProject } from "../../../packages/compiler/dist/src/index.js";
import {
  entryPath,
  loadDependencyScopes,
  loadManifest,
} from "../../../packages/cli/dist/manifest.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const STD_DIR = join(ROOT, "std");

// ---- corpus ---------------------------------------------------------------

const corpus = [];

// single-file programs compiled with the builtin std scope
function addSingle(label, path, scopesDir) {
  corpus.push({
    label,
    kind: "single",
    path,
    source: readFileSync(path, "utf8"),
    scopes: [{ dir: scopesDir, dependencies: [{ name: "std", root: STD_DIR }] }],
  });
}

const EX = join(ROOT, "examples");
for (const f of readdirSync(EX).filter((f) => f.endsWith(".rho")).sort()) {
  addSingle(`examples/${f}`, join(EX, f), EX);
}
for (const f of readdirSync(join(ROOT, "lab/kernels")).filter((f) => f.endsWith(".rho")).sort()) {
  addSingle(`lab/kernels/${f}`, join(ROOT, "lab/kernels", f), join(ROOT, "lab/kernels"));
}
for (const f of readdirSync(join(ROOT, "lab/kernels/bench")).filter((f) => f.endsWith(".rho")).sort()) {
  addSingle(`lab/kernels/bench/${f}`, join(ROOT, "lab/kernels/bench", f), join(ROOT, "lab/kernels/bench"));
}
for (const f of readdirSync(join(ROOT, "lab/iterlazy")).filter((f) => f.endsWith(".rho")).sort()) {
  addSingle(`lab/iterlazy/${f}`, join(ROOT, "lab/iterlazy", f), join(ROOT, "lab/iterlazy"));
}
// the std units themselves, compiled standalone (no imports of their own:
// files that `import` something else are skipped with a note)
for (const f of readdirSync(STD_DIR).filter((f) => f.endsWith(".rho")).sort()) {
  const src = readFileSync(join(STD_DIR, f), "utf8");
  if (/^\s*import\s+"/m.test(src)) continue; // needs a project context
  corpus.push({ label: `std/${f}`, kind: "std-unit", path: join(STD_DIR, f), source: src });
}

// projects
function listProjects(projectsDir) {
  const out = [];
  for (const e of readdirSync(projectsDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const m = join(projectsDir, e.name, "rho.toml");
    if (statSync(m, { throwIfNoEntry: false })?.isFile()) out.push(m);
  }
  return out.sort();
}
for (const manifestPath of listProjects(join(ROOT, "examples/projects"))) {
  const dir = dirname(manifestPath);
  const display = (p) => p.split(sep).join("/");
  const manifest = loadManifest(manifestPath);
  const entry = entryPath(manifest);
  const scopes = loadDependencyScopes(manifest).map((scope) => ({
    dir: display(scope.dir),
    dependencies: scope.dependencies.map((dep) => ({ name: dep.name, root: display(dep.root) })),
  }));
  if (!scopes[0].dependencies.some((dep) => dep.name === "std")) {
    scopes[0].dependencies.push({ name: "std", root: STD_DIR });
  }
  corpus.push({
    label: `project ${manifest.name}`,
    kind: "project",
    path: entry,
    source: readFileSync(entry, "utf8"),
    scopes,
  });
}

// ---- compile --------------------------------------------------------------

function diskResolver() {
  return (path, importingFile) => {
    const baseDir = dirname(resolve(importingFile === "<root>" ? process.cwd() : importingFile));
    try {
      return readFileSync(resolve(baseDir, path), "utf8");
    } catch {
      return null;
    }
  };
}
const RESOLVE = diskResolver();

const compiledUnits = [];
let failed = 0;
const failedUnits = [];
for (const unit of corpus) {
  let result;
  if (unit.kind === "project") {
    const r = compileProject(unit.source, { path: unit.path, resolve: RESOLVE, scopes: unit.scopes });
    result = r.result;
  } else {
    result = compile(unit.source, { path: unit.path, resolve: RESOLVE, scopes: unit.scopes });
  }
  if (!result.ok) {
    failed++;
    failedUnits.push(`${unit.kind} ${unit.label}: ${result.diagnostics[0]?.message?.slice(0, 90)}`);
    continue;
  }
  compiledUnits.push({ label: unit.label, ir: result.ir });
}
console.log(`compiled ${compiledUnits.length}/${corpus.length} corpus units (${failed} failed compile; imports-skipped not counted)`);
for (const f of failedUnits) console.log("  FAIL", f);

// ---- IR walk --------------------------------------------------------------

// element-access helpers whose expansion reads header words (mirrors the
// emitter's in-place shapes; `len` sites read +12 only, the rest +20, and a
// CHECKED site of any kind additionally reads +12 for the bounds compare)
const ACCESS_RE =
  /^(rho_array_|rho_bytes_|rho_str_len|rho_simd_)/;
const LEN_RE = /^(rho_array_len|rho_bytes_len|rho_str_len)/;

// (plain JS — no TS type annotations in this scratch script)


const hoistedSites = [];
const unhoistedSites = [];
const refusals = [];
const loopPoisons = [];
const stageB = { unlocked: 0, byLoc: {} };
const stageC = { unlocked: 0, byLoc: {} };

const MUTATOR_RE = /_(push|pop|insert|remove|clear|setByte|resize|append)/;
const FRESH_RE = /^(rho_array_new|rho_array_new_cap|rho_bytes_new|rho_bytes_new_cap|rho_str_chars|rho_str_concat|rho_str_concat_char|rho_str_fromChar|rho_str_repeat|rho_map_new|rho_set_new|rho_deque_new|__rho_array_fill_new\d*)/;
const READONLY_RE = /^(rho_array_(get|get8|get8f|get1|len)|rho_bytes_(get|len)|rho_str_len|rho_str_get|rho_map_get|rho_map_has|rho_set_has|rho_simd_load|rho_simd_bytes_load|rho_bytes_eq|rho_str_eq|rho_map_len|rho_set_len|rho_deque_len|rho_str_char_at|rho_str_slice|rho_str_split|rho_str_trim|rho_str_lower|rho_str_upper)/;

// resolve dup-temps: find the non-temp source of a receiver local by walking
// every dup IN THE FUNCTION (approximation: function-level dup map)
function buildDupMap(fnBody) {
  const m = new Map();
  const stack = [...fnBody];
  while (stack.length) {
    const i2 = stack.pop();
    if (i2.k === "dup") m.set(i2.dst, i2.src);
    for (const key of ["then", "else", "body", "condInstrs"]) if (i2[key]) stack.push(...i2[key]);
  }
  return m;
}

function stageScan(instrs, recv, dupMap, userFns) {
  // returns true if receiver `recv` (after dup-resolution) cannot have its
  // header words mutated: no mutator call on it, no call passing it,
  // no write/drop of it, no wild unchecked set anywhere, no callIndirect,
  // no storeField onto a receiver-aliased base (approximate: any storeField
  // whose base resolves to recv).
  const stack = [...instrs];
  while (stack.length) {
    const i2 = stack.pop();
    const resolve = (l) => { let x = l, guard = 0; while (dupMap.has(x) && guard++ < 20) x = dupMap.get(x); return x; };
    const mentions = (args) => args.some((a) => resolve(a) === recv);
    if (i2.k === "call") {
      const f = i2.func;
      const base = i2.args?.length ? resolve(i2.args[0]) : -1;
      if (base === recv && (MUTATOR_RE.test(f) || f.startsWith("rho_array_pop") || /^rho_(array|bytes|str)_set/.test(f) || /^rho_str_concat/.test(f))) return false;
      if (mentions(i2.args || []) && !READONLY_RE.test(f) && !FRESH_RE.test(f) && !HOIST_HEADER_NEUTRAL_RE.test(f)) return false;
      if (i2.func.includes("_unchecked") && i2.func.includes("set") && i2.elided !== true) return false;
      if (i2.func.startsWith("rho_simd_store") || i2.func.startsWith("rho_simd_bytes_store")) {
        // stores write element data of their own receiver only
      }
      if (i2.k === "call" && (i2.args || []).length === 0 && !userFns.has(f)) {
        // host calls (rho_print etc.) cannot touch a local they never see
      }
    } else if (i2.k === "callIndirect") {
      return false; // could call a closure that captured... closures only
                    // capture via allocClosure args; conservative: refuse
    } else if (i2.k === "storeLocal" || (typeof i2.dst === "number" && i2.k !== "loadLocal")) {
      if (typeof i2.dst === "number" && resolve(i2.dst) === recv && i2.k !== "loadLocal") return false;
    } else if (i2.k === "declareLocal" && resolve(i2.local) === recv) {
      // declared with init of recv? dupMap covers; refuse redeclare
    } else if (i2.k === "drop") {
      if (resolve(i2.local) === recv) return false;
    } else if (i2.k === "storeField") {
      if (resolve(i2.local ?? i2.base ?? -1) === recv) return false;
    }
    for (const key of ["then", "else", "body", "condInstrs"]) if (i2[key]) stack.push(...i2[key]);
  }
  return true;
}

// collect ALL distinct poisons of a loop (not just the first)
function scanPoisons(instrs, userFns) {
  const found = [];
  const seen = new Set();
  const stack = [...instrs];
  while (stack.length > 0) {
    const instr = stack.pop();
    if (instr.k === "call") {
      const f = instr.func;
      const wildUnchecked = f.includes("_unchecked") && f.includes("set") && instr.elided !== true;
      if (HOIST_HEADER_NEUTRAL_RE.test(f) && !userFns.has(f) && !wildUnchecked && instr.args.length > 0) continue;
      const reason = wildUnchecked
        ? "unchecked (unproven-index) set"
        : userFns.has(f) ? `user call '${f}'` : `call '${f}' outside the header-neutral set`;
      if (!seen.has(reason)) { seen.add(reason); found.push({ instrK: "call", reason, detail: f }); }
      continue;
    }
    if (HOIST_ALLOWED_KINDS.has(instr.k)) {
      if (instr.k === "if") stack.push(...instr.then, ...instr.else);
      else if (instr.k === "while") stack.push(...instr.condInstrs, ...instr.body);
      else if (instr.k === "blockScope") stack.push(...instr.body);
      continue;
    }
    const key = `kind:${instr.k}`;
    if (!seen.has(key)) { seen.add(key); found.push({ instrK: instr.k, reason: `instruction kind '${instr.k}' outside the hoist allow-list`, detail: instr.k }); }
  }
  return found;
}

// the hoist.ts scan, re-implemented faithfully for diagnosis: allowed
// instruction kinds, header-neutral calls with the wild-unchecked refusal,
// everything else poisons. Returns { reason, detail, instrK } or null.
const HOIST_ALLOWED_KINDS = new Set([
  "const", "loadStaticString", "loadLocal", "dup", "binop", "unop", "convert",
  "convertInt", "reinterpret", "enumTag", "loadField", "loadPayload", "dupReg",
  "return", "brk", "continue", "unreachable", "leaveBlock",
  // handled by their own cases in hoist.ts's switch (tracked, then allowed)
  "storeLocal", "declareLocal", "drop", "if", "while", "blockScope",
]);
const HOIST_HEADER_NEUTRAL_RE =
  /^(rho_array_(get|get8|get8f|get1|set|set8|set8f|set1|len)|rho_bytes_(get|set|len)|rho_str_len|rho_simd_(load|store)_(f32x4|i32x4)|rho_simd_bytes_(load|store)_(f32x4|i32x4))(_b|_unchecked|_unchecked_b)?$/;

function scanPoison(instrs, userFns) {
  const stack = [...instrs];
  while (stack.length > 0) {
    const instr = stack.pop();
    if (instr.k === "call") {
      const f = instr.func;
      const wildUnchecked = f.includes("_unchecked") && f.includes("set") && instr.elided !== true;
      if (HOIST_HEADER_NEUTRAL_RE.test(f) && !userFns.has(f) && !wildUnchecked && instr.args.length > 0) {
        continue;
      }
      return {
        instrK: "call",
        reason:
          wildUnchecked
            ? "unchecked (unproven-index) set: a wild store can clobber any header"
            : userFns.has(f)
              ? `user call '${f}' (may mutate a header through an alias)`
              : `call '${f}' outside the header-neutral set`,
        detail: f,
      };
    }
    if (HOIST_ALLOWED_KINDS.has(instr.k)) {
      if (instr.k === "if") stack.push(...instr.then, ...instr.else);
      else if (instr.k === "while") stack.push(...instr.condInstrs, ...instr.body);
      else if (instr.k === "blockScope") stack.push(...instr.body);
      continue;
    }
    // mirrors hoist.ts's default: callIndirect, alloc*, concatN, storeField,
    // dropField — and any kind not in the allow-list (group*, simd* ...)
    return {
      instrK: instr.k,
      reason: `instruction kind '${instr.k}' outside the hoist allow-list`,
      detail: JSON.stringify(instr, (_k, v) => typeof v === "bigint" ? v.toString() : v).slice(0, 100),
    };
  }
  return null;
}

// collect locals written or dropped inside a loop's instrs (mirror of
// scanLoop's dst/storeLocal/declareLocal/drop tracking)
function writtenAndDropped(instrs) {
  const written = new Set();
  const dropped = new Set();
  const dupWrites = new Map(); // dst -> src of every dup-shaped write
  const stack = [...instrs];
  while (stack.length > 0) {
    const instr = stack.pop();
    if (typeof instr.dst === "number") written.add(instr.dst);
    if (instr.k === "dup") dupWrites.set(instr.dst, instr.src);
    if (instr.k === "storeLocal") written.add(instr.dst);
    else if (instr.k === "declareLocal") written.add(instr.local);
    else if (instr.k === "drop") dropped.add(instr.local);
    else if (instr.k === "if") stack.push(...instr.then, ...instr.else);
    else if (instr.k === "while") stack.push(...instr.condInstrs, ...instr.body);
    else if (instr.k === "blockScope") stack.push(...instr.body);
  }
  return { written, dropped, dupWrites };
}

// collect call sites with heap receivers, tracking while nesting
function walk(instrs, fnName, unit, depth, out, heapOf) {
  const stack = [...instrs];
  while (stack.length > 0) {
    const instr = stack.pop();
    if (instr.k === "while") {
      walk(instr.condInstrs, fnName, unit, depth + 1, out, heapOf);
      walk(instr.body, fnName, unit, depth + 1, out, heapOf);
    } else if (instr.k === "if") {
      walk(instr.then, fnName, unit, depth, out, heapOf);
      walk(instr.else, fnName, unit, depth, out, heapOf);
    } else if (instr.k === "blockScope") {
      walk(instr.body, fnName, unit, depth, out, heapOf);
    } else if (instr.k === "call" && depth > 0 && instr.args?.length > 0) {
      const recv = instr.args[0];
      const isAccess = ACCESS_RE.test(instr.func) && !/^rho_str_(concat|slice|eq|cmp)/.test(instr.func);
      if (isAccess && heapOf.has(recv)) {
        out.push({ unit, fn: fnName, depth, instr });
      }
    }
  }
}

function heapLocalsOf(fn) {
  const set = new Set();
  for (const l of fn.locals) if (l.heap && l.wasm !== "none") set.add(l.index);
  return set;
}

for (const { label, ir } of compiledUnits) {
  const userFns = new Set(ir.funcs.map((f) => f.name));
  for (const fn of ir.funcs) {
    const heapOf = heapLocalsOf(fn);
    const sites = [];
    walk(fn.body, fn.name, label, 0, sites, heapOf);
    const loops = [];
    collectLoops(fn.body, [], loops);
    for (const s of sites) {
      const instr = s.instr;
      const hoisted = instr.hoistedLen !== undefined || instr.hoistedPtr !== undefined || instr.addrLocal !== undefined;
      const rec = { ...s, func: instr.func, hoisted };
      (hoisted ? hoistedSites : unhoistedSites).push(rec);
      if (hoisted) continue;
      // diagnose: innermost enclosing loop first
      const enclosing = loops.filter((lp) => inLoop(lp.loop, instr));
      enclosing.sort((a, b) => a.path.length - b.path.length);
      { // stage B: would the site's loop qualify if fresh/readonly calls and
        // allocs were allowed?
        const lpB = enclosing[enclosing.length - 1];
        if (lpB !== undefined) {
          const ps = scanPoisons([...lpB.loop.condInstrs, ...lpB.loop.body], userFns);
          const beyond = ps.filter((p2) =>
            !p2.reason.startsWith("instruction kind") ||
            !["allocStruct","allocEnum","allocDyn","allocClosure","concatN","storeField","dropField"].includes(p2.instrK));
          const callBeyond = beyond.filter((p2) => p2.instrK === "call" && !READONLY_RE.test(p2.detail) && !FRESH_RE.test(p2.detail));
          if (beyond.length === 0 || (callBeyond.length === 0 && beyond.every((p2) => p2.instrK === "call"))) {
            const k = `${label} ${fn.name}`;
            stageB.unlocked++;
            stageB.byLoc[k] = (stageB.byLoc[k] || 0) + 1;
          }
        }
      }
      { // stage C: per-receiver scan
        const lpC = enclosing[enclosing.length - 1];
        if (lpC !== undefined) {
          const dupMap = buildDupMap(fn.body);
          if (stageScan([...lpC.loop.condInstrs, ...lpC.loop.body], instr.args[0], dupMap, userFns)) {
            const k = `${label} ${fn.name}`;
            stageC.unlocked++;
            stageC.byLoc[k] = (stageC.byLoc[k] || 0) + 1;
          }
        }
      }
      const lp = enclosing[enclosing.length - 1];
      if (lp === undefined) continue;
      const poisons = scanPoisons([...lp.loop.condInstrs, ...lp.loop.body], userFns);
      const poison = poisons[0];
      if (poison) {
        const kinds = new Set(poisons.map((p2) => p2.instrK === "call" ? `call:${p2.detail}` : p2.instrK));
        const kindsKey = [...kinds].sort().join("|");
        const onlyAllocish = poisons.every((p2) =>
          p2.instrK === "allocStruct" || p2.instrK === "allocEnum" || p2.instrK === "allocDyn" ||
          p2.instrK === "allocClosure" || p2.instrK === "concatN" || p2.instrK === "storeField");
        loopPoisons.push({ unit: label, fn: fn.name, siteFunc: instr.func, poisons: poisons.map((p2) => p2.reason), kindsKey, onlyAllocish });
        refusals.push({
          unit: label,
          fn: fn.name,
          siteFunc: instr.func,
          depth: lp.path.length,
          reason: poison.reason,
          detail: poison.detail,
          instrK: poison.instrK,
        });
        continue;
      }
      // loop passes header-neutrality: which receiver gate failed?
      const recv = instr.args[0];
      const { written, dropped, dupWrites } = writtenAndDropped([...lp.loop.condInstrs, ...lp.loop.body]);
      const local = fn.locals[recv];
      let gate;
      if (instr.borrowRecv !== true) gate = "owned site (borrowRecv false): the call drops its receiver in the loop";
      else if (written.has(recv)) {
        // the dup-temp-of-an-invariant shape: EVERY write of the receiver in
        // the loop is a `dup` from locals the loop never writes or drops, so
        // the receiver names one invariant object all iteration long — the
        // hoist could read THAT local's header words instead.
        const dupSrcs = new Map();
        let allDup = true;
        const collect = (instrs) => {
          for (const i2 of instrs) {
            if (i2.k === "dup" && i2.dst === recv) dupSrcs.set(i2.dst, i2.src);
            else if ((typeof i2.dst === "number" && i2.dst === recv) || (i2.k === "storeLocal" && i2.dst === recv)) allDup = false;
            for (const key of ["then", "else", "body", "condInstrs"]) if (i2[key]) collect(i2[key]);
          }
        };
        collect([...lp.loop.condInstrs, ...lp.loop.body]);
        if (allDup && dupSrcs.size > 0) {
          const srcs = [...new Set(dupSrcs.values())];
          const clean = srcs.every((s2) => !written.has(s2) && !dropped.has(s2));
          gate = clean
            ? `DUP-TEMP-OF-INVARIANT: recv=${recv} is dup'd each iteration from invariant local ${srcs.join(",")} — sites could hoist THAT local's words`
            : "receiver written inside the loop (dup from a variant local)";
        } else {
          gate = "receiver local written inside the loop";
        }
      }
      else if (dropped.has(recv)) gate = "receiver local dropped inside the loop";
      else if (local === undefined || !local.heap || local.wasm === "none") gate = "receiver local is not a heap object with a wasm slot";
      else gate = "UNEXPLAINED (inner-loop claim race?)";
      refusals.push({
        unit: label,
        fn: fn.name,
        siteFunc: instr.func,
        depth: lp.path.length,
        reason: gate,
        detail: `recv=${recv}`,
        instrK: "-",
      });
    }
  }
}

function collectLoops(instrs, path, out) {
  for (let i = 0; i < instrs.length; i++) {
    const instr = instrs[i];
    if (instr.k === "while") {
      const p = [...path, i];
      out.push({ loop: instr, instrs, path: p });
      collectLoops(instr.condInstrs, p, out);
      collectLoops(instr.body, p, out);
    } else if (instr.k === "if") {
      collectLoops(instr.then, path, out);
      collectLoops(instr.else, path, out);
    } else if (instr.k === "blockScope") {
      collectLoops(instr.body, path, out);
    }
  }
}
function inLoop(loop, target) {
  return contains(loop.condInstrs, target) || contains(loop.body, target);
}
function contains(instrs, target) {
  for (const instr of instrs) {
    if (instr === target) return true;
    if (instr.k === "while" && (contains(instr.condInstrs, target) || contains(instr.body, target))) return true;
    if (instr.k === "if" && (contains(instr.then, target) || contains(instr.else, target))) return true;
    if (instr.k === "blockScope" && contains(instr.body, target)) return true;
  }
  return false;
}

// ---- report ---------------------------------------------------------------

const summarize = (sites) => {
  const byFunc = {};
  for (const s of sites) {
    const key = `${s.unit} ${s.fn} d${s.depth} ${s.func}${s.hoisted ? " [hoisted]" : ""}`;
    byFunc[key] = (byFunc[key] || 0) + 1;
  }
  return byFunc;
};

console.log(`\n=== HOISTED access sites in loops (no per-iteration header load): ${hoistedSites.length}`);
const h = summarize(hoistedSites);
for (const [k, n] of Object.entries(h).sort()) console.log(`  ${k} x${n}`);

console.log(`\n=== UN-HOISTED access sites in loops (re-load header per call): ${unhoistedSites.length}`);
const u = summarize(unhoistedSites);
for (const [k, n] of Object.entries(u).sort()) console.log(`  ${k} x${n}`);

console.log(`\n=== loop refusal diagnoses for the un-hoisted sites: ${refusals.length}`);
const r = {};
for (const x of refusals) {
  const key = `${x.reason}`;
  r[key] = (r[key] || 0) + 1;
}
for (const [k, n] of Object.entries(r).sort()) console.log(`  x${n} ${k}`);

const onlyAllocishLoops = {};
for (const lp of loopPoisons) {
  if (!lp.onlyAllocish) continue;
  const k = `${lp.unit} ${lp.fn}`;
  onlyAllocishLoops[k] = (onlyAllocishLoops[k] || 0) + 1;
}
writeFileSync(
  new URL("./out/survey-ir.json", import.meta.url).pathname,
  JSON.stringify(
    {
      units: compiledUnits.length,
      hoistedSites,
      unhoistedSites,
      refusals,
      loopPoisons,
      onlyAllocishLoops,
      stageB,
      stageC,
    },
    null,
    2,
  ),
);
console.log("\nwrote out/survey-ir.json");
