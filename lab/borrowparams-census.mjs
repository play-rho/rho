#!/usr/bin/env node
/**
 * Borrow-params demand census — the read-only heap parameters at positions
 * ABOVE 0 (the landed read-only rewrite, `readOnlyCallOpt`, covers position 0
 * only — the method-receiver shape). The census walks the FINAL IR of every
 * corpus unit and counts, per callee:
 *
 *   - heap params at positions >= 1 whose every mention is borrow-shaped and
 *     which the owned ABI releases (the per-callee verdict the landed law
 *     uses — `readOnlyParam0` generalized to any index);
 *   - the call sites whose argument at such a position is a dup temp over a
 *     live heap source (the site half of the rewrite's shape, first checks
 *     only — the full window law is the pass's own business);
 *
 * and classifies the refused sites by their first failing clause. The census
 * is read-only over the tree (one compiler, default switches) — it sizes the
 * lever, it does not implement it. Run:
 *
 *   node lab/borrowparams-census.mjs [--out results/borrowparams-census.json] [--pass-off]
 *
 * `--pass-off` compiles every unit with `readOnlyParamsOpt: false`, so the
 * census measures the owned-ABI baseline on the same compiler the landed
 * lever runs on; the default (both passes on) is the after side. The
 * converted (param, site) pairs are the dup-opened sites the landed pass
 * consumed: their count drops by exactly the conversion record.
 */

import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { compile } from "../packages/compiler/dist/src/index.js";
import { repoDependencyTable } from "../tools/package-catalog.mjs";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: { out: { type: "string", default: "results/borrowparams-census.json" }, "pass-off": { type: "boolean", default: false } },
});

// --- IR walk helpers (the pass's own laws, mirrored) --------------------------

function subListsOf(instr) {
  if (instr.k === "if") return [instr.then, instr.else];
  if (instr.k === "while") return [instr.condInstrs, instr.body];
  if (instr.k === "switch") return [...instr.cases.map((c) => c.body), instr.fallback];
  if (instr.k === "blockScope") return [instr.body];
  return [];
}

function allLists(fn) {
  const lists = [fn.body];
  const frames = [fn.body];
  while (frames.length > 0) {
    const list = frames.pop();
    for (const instr of list) {
      for (const sub of subListsOf(instr)) {
        lists.push(sub);
        frames.push(sub);
      }
    }
  }
  return lists;
}

function mentionsLocal(instr, local) {
  switch (instr.k) {
    case "loadField":
    case "loadPayload":
    case "enumTag":
      return instr.local === local || instr.dst === local;
    case "dropField":
      return instr.local === local;
    case "storeField":
      return instr.local === local || instr.src === local;
    case "loadLocal":
    case "storeLocal":
    case "dup":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "simdSplat":
    case "simdExtractLane":
      return instr.src === local || instr.dst === local;
    case "declareLocal":
      return instr.local === local || instr.init === local;
    case "binop":
      return instr.lhs === local || instr.rhs === local || instr.dst === local;
    case "simdReplaceLane":
      return instr.src === local || instr.value === local || instr.dst === local;
    case "simdBitSelect":
      return instr.a === local || instr.b === local || instr.mask === local || instr.dst === local;
    case "simdShuffle":
      return instr.a === local || instr.b === local || instr.dst === local;
    case "dupReg":
      return instr.reg === local;
    case "concatN":
      return instr.dst === local || instr.pieces.includes(local);
    case "allocStruct":
      return instr.dst === local || instr.fields.some((f) => f.src === local);
    case "allocEnum":
    case "enumInit":
      return instr.dst === local || instr.payloads.some((p) => p.src === local);
    case "allocClosure":
      return instr.dst === local || instr.captures.some((c) => c.src === local);
    case "allocDyn":
      return instr.dst === local || instr.payload === local;
    case "groupGet":
    case "groupSet":
      return instr.dst === local || instr.src === local;
    case "groupInit":
      return instr.dst === local || instr.fields.some((f) => f.src === local);
    case "call":
      return instr.dst === local || (instr.args !== undefined && instr.args.includes(local));
    case "callIndirect":
      return instr.dst === local || instr.callee === local || instr.args.includes(local);
    case "return":
      return instr.value === local;
    case "drop":
      return instr.local === local;
    case "if":
      return instr.cond === local;
    case "while":
      return false; // the sub-lists carry the mentions
    case "switch":
      return instr.tag === local;
    case "brk":
    case "continue":
    case "leaveBlock":
    case "unreachable":
      return false;
    default:
      return false;
  }
}

/** Every mention of `param` rides a borrow position (the pass's law). */
function paramMentionsAreBorrow(instr, param) {
  switch (instr.k) {
    case "dup":
      return instr.src === param && instr.dst !== param;
    case "loadField":
    case "loadPayload":
    case "enumTag":
      return instr.local === param && instr.dst !== param;
    case "dropField":
      return instr.local === param;
    case "storeField":
      return instr.local === param && instr.src !== param;
    case "loadLocal":
      return instr.src === param && instr.borrow === true && instr.dst !== param;
    case "call":
      if (instr.dst === param) return false;
      if (instr.borrowRecv === true) {
        return instr.args[0] === param && !instr.args.slice(1).includes(param);
      }
      if (instr.borrowArgs === true) return instr.args.includes(param);
      return false;
    case "callIndirect":
      if (instr.borrowRecv === true) {
        return instr.callee === param && !instr.args.includes(param);
      }
      return false;
    default:
      return false;
  }
}

// --- The census ---------------------------------------------------------------

function censusUnit(name, source, options) {
  const passOff = args.values["pass-off"] === true ? { readOnlyParamsOpt: false } : {};
  const r = options
    ? compile(source, { path: name, ...passOff, ...options })
    : compile(source, { path: name, ...passOff });
  if (!r.ok) return { name, error: r.diagnostics.map((d) => d.message).join("; ").slice(0, 200) };
  if (!r.rcVerify?.ok) return { name, error: "rc balance red" };
  const ir = r.ir;
  const bodies = ir.funcs.filter((f) => f.extern === undefined);
  const listsByFn = new Map(bodies.map((f) => [f, allLists(f)]));
  const indirectTargets = new Set(ir.table ?? []);

  // Index every direct call by callee.
  const sitesByCallee = new Map();
  for (const caller of bodies) {
    for (const list of listsByFn.get(caller)) {
      for (let i = 0; i < list.length; i++) {
        const instr = list[i];
        if (instr.k !== "call" || instr.args === undefined) continue;
        const arr = sitesByCallee.get(instr.func);
        if (arr !== undefined) arr.push({ caller, list, at: i });
        else sitesByCallee.set(instr.func, [{ caller, list, at: i }]);
      }
    }
  }

  const totals = { heapParamCount: 0, borrowable: 0, dupOpenedSites: 0, convertibleSites: 0, refused: {} };
  const topCallees = [];
  const refuse = (why) => {
    totals.refused[why] = (totals.refused[why] ?? 0) + 1;
  };

  for (const fn of bodies) {
    if (fn.exported === true || fn.name === "main") continue;
    if (indirectTargets.has(fn.name)) continue;
    const sites = sitesByCallee.get(fn.name) ?? [];
    if (sites.length === 0) continue; // nothing calls it through a direct site
    for (let pi = 1; pi < fn.params.length; pi++) {
      const param = fn.params[pi];
      if (param === undefined || !param.heap) continue;
      totals.heapParamCount++;
      if (param.borrowedRecv === true) {
        refuse("param already borrowed");
        continue;
      }
      // Verdict: every mention borrow-shaped, at least one owned-ABI release.
      let drops = 0;
      let ok = true;
      for (const list of listsByFn.get(fn)) {
        for (const instr of list) {
          if (instr.k === "drop" && instr.local === param.index) {
            drops++;
            continue;
          }
          if (mentionsLocal(instr, param.index) && !paramMentionsAreBorrow(instr, param.index)) {
            ok = false;
            break;
          }
        }
        if (!ok) break;
      }
      if (!ok || drops === 0) {
        refuse(ok && drops === 0 ? "no owned release to delete" : "callee mention refuses");
        continue;
      }
      totals.borrowable++;
      // The site half: a heap dup temp over a live source at this position.
      let calleeConvertible = 0;
      for (const site of sites) {
        const call = site.list[site.at];
        const t = call.args[pi];
        if (t === undefined) {
          refuse("site arg missing");
          continue;
        }
        if (call.borrowRecv === true || call.borrowArgs === true) {
          refuse("site already borrowed-marked");
          continue;
        }
        const tl = site.caller.locals[t];
        if (tl === undefined || !tl.heap) {
          refuse("site arg not heap");
          continue;
        }
        let dupAt = -1;
        let source = -1;
        for (let k = site.at - 1; k >= 0; k--) {
          const instr = site.list[k];
          if (instr.k === "if" || instr.k === "while" || instr.k === "blockScope") break;
          if (instr.k === "dup" && instr.dst === t) {
            dupAt = k;
            source = instr.src;
            break;
          }
          if (mentionsLocal(instr, t)) break;
        }
        if (dupAt === -1 || source === t) {
          refuse("site not dup-opened");
          continue;
        }
        const xl = site.caller.locals[source];
        if (xl === undefined || !xl.heap) {
          refuse("site source not heap");
          continue;
        }
        totals.dupOpenedSites++;
        // Window checks (the pass's shape, condensed): between the dup and
        // the call, no control or call, no non-borrow mention of the temp,
        // no write or consume of the source.
        let windowOk = true;
        for (let k = dupAt + 1; k < site.at; k++) {
          const instr = site.list[k];
          if (
            instr.k === "if" || instr.k === "while" || instr.k === "blockScope" ||
            instr.k === "call" || instr.k === "callIndirect"
          ) {
            windowOk = false;
            break;
          }
          const isOtherDup = instr.k === "dup" && instr.dst !== t;
          if (isOtherDup && site.caller.locals[instr.dst]?.heap) {
            windowOk = false; // another heap dup in the window: the full law decides
            break;
          }
          if (mentionsLocal(instr, t)) {
            windowOk = false;
            break;
          }
          if (instr.k === "storeLocal" && (instr.dst === source || instr.src === source)) {
            windowOk = false;
            break;
          }
          if (instr.k === "declareLocal" && (instr.local === source || instr.init === source)) {
            windowOk = false;
            break;
          }
          if (instr.k === "drop" && instr.local === source) {
            windowOk = false;
            break;
          }
        }
        if (windowOk) {
          calleeConvertible++;
          totals.convertibleSites++;
        } else {
          refuse("site window refuses");
        }
      }
      if (calleeConvertible > 0) {
        topCallees.push({ callee: fn.name, param: pi, sites: sites.length, convertible: calleeConvertible });
      }
    }
  }
  topCallees.sort((a, b) => b.convertible - a.convertible);
  return { name, ...totals, topCallees: topCallees.slice(0, 8) };
}

// --- Corpus -------------------------------------------------------------------

const EXAMPLES_DIR = join(REPO, "examples");
const KERNELS_DIR = join(LAB, "kernels");

const makeOptions = (entryPath, dir) => ({
  path: entryPath,
  resolve: (p, importingFile) => {
    const target = p.startsWith("/")
      ? p
      : `${importingFile.slice(0, importingFile.lastIndexOf("/") + 1)}${p}`;
    try {
      return readFileSync(target, "utf8");
    } catch {
      return null;
    }
  },
  scopes: [{ dir, dependencies: repoDependencyTable() }],
});

const units = [];
for (const f of readdirSync(EXAMPLES_DIR)) {
  if (f.endsWith(".rho")) {
    const p = join(EXAMPLES_DIR, f);
    if (statSync(p).isFile()) units.push({ name: `examples/${f}`, source: readFileSync(p, "utf8"), options: makeOptions(p, EXAMPLES_DIR) });
  }
}
for (const f of readdirSync(KERNELS_DIR)) {
  if (f.endsWith(".rho")) {
    const p = join(KERNELS_DIR, f);
    units.push({ name: `lab/kernels/${f}`, source: readFileSync(p, "utf8"), options: makeOptions(p, KERNELS_DIR) });
  }
}

const results = [];
const agg = { heapParamCount: 0, borrowable: 0, dupOpenedSites: 0, convertibleSites: 0, refused: {} };
for (const u of units) {
  const row = censusUnit(u.name, u.source, u.options);
  results.push(row);
  if (row.error !== undefined) continue;
  for (const k of ["heapParamCount", "borrowable", "dupOpenedSites", "convertibleSites"]) agg[k] += row[k];
  for (const [why, n] of Object.entries(row.refused)) agg.refused[why] = (agg.refused[why] ?? 0) + n;
}

const out = {
  date: new Date().toISOString().slice(0, 10),
  pass: args.values["pass-off"] === true ? "readOnlyParamsOpt: false (the owned-ABI baseline)" : "default (the landed passes on)",
  channel: "final-IR census (deterministic, load-independent; one compiler, default switches)",
  lever: "the read-only heap-parameter rewrite generalized above position 0 (readOnlyCallOpt covers the receiver shape only)",
  units: results.length,
  compileErrors: results.filter((r) => r.error !== undefined).map((r) => ({ name: r.name, error: r.error })),
  totals: agg,
  topCallees: results
    .flatMap((r) => (r.topCallees ?? []).map((c) => ({ unit: r.name, ...c })))
    .sort((a, b) => b.convertible - a.convertible)
    .slice(0, 24),
  perUnit: results.filter((r) => r.error === undefined && r.convertibleSites > 0).map((r) => ({ name: r.name, ...r })),
};
writeFileSync(resolve(LAB, args.values.out), JSON.stringify(out, null, 1) + "\n");
console.log(`units ${results.length} (errors ${out.compileErrors.length})`);
console.log(`heap params (pos>0, called)     ${agg.heapParamCount}`);
console.log(`borrowable params              ${agg.borrowable}`);
console.log(`dup-opened sites               ${agg.dupOpenedSites}`);
console.log(`window-convertible sites       ${agg.convertibleSites}`);
console.log(`refusals`, agg.refused);
