#!/usr/bin/env node
/**
 * Census of receiver-header access sites inside `while` loops across the rho
 * corpus, classified with hoist.ts's own refusal law — the re-runnable method
 * behind lab/results/rcvlen-*.json.
 *
 * Every corpus unit compiles through the real pipeline and the FINAL IR (post
 * rc-insert, post hoist, post strength) is walked per function: for each
 * `while`, the loop scan collects the element-access calls on heap receivers
 * and diagnoses every UNANNOTATED (site, loop) pair exactly the way
 * hoistLoop refuses them — poisoned loop, owned site, dropped or variant
 * receiver, or the one resolvable shape (a receiver temp written in the loop
 * only by dups of a single never-written, never-dropped local). Run before
 * and after a hoist change for the A/B; `--compiler` points at another dist.
 *
 * Usage: pnpm build && node lab/rcvlen-census.mjs [--compiler <distDir>] [--out <file>]
 */

import { readdirSync, readFileSync, existsSync, statSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    compiler: { type: "string", default: join(REPO, "packages/compiler/dist") },
    out: { type: "string" },
  },
});
const { compile } = await import(pathToFileURL(join(args.values.compiler, "src/index.js")).href);

// -- the law, replicated from packages/compiler/src/hoist.ts -----------------

const HEADER_NEUTRAL = new Set(
  [
    "rho_array_get",
    "rho_array_get8",
    "rho_array_get8f",
    "rho_array_get1",
    "rho_array_set",
    "rho_array_set8",
    "rho_array_set8f",
    "rho_array_set1",
    "rho_bytes_get",
    "rho_bytes_set",
    "rho_array_len",
    "rho_bytes_len",
    "rho_simd_load_f32x4",
    "rho_simd_store_f32x4",
    "rho_simd_load_i32x4",
    "rho_simd_store_i32x4",
    "rho_simd_bytes_load_f32x4",
    "rho_simd_bytes_store_f32x4",
    "rho_simd_bytes_load_i32x4",
    "rho_simd_bytes_store_i32x4",
    "rho_str_len",
  ].flatMap((base) => [base, `${base}_b`, `${base}_unchecked`, `${base}_unchecked_b`]),
);

const ALLOWED_KINDS = new Set([
  "const",
  "loadStaticString",
  "loadLocal",
  "dup",
  "binop",
  "unop",
  "convert",
  "convertInt",
  "reinterpret",
  "enumTag",
  "loadField",
  "loadPayload",
  "dupReg",
  "return",
  "brk",
  "continue",
  "unreachable",
  "leaveBlock",
  "storeLocal",
  "declareLocal",
  "drop",
  "if",
  "while",
  "blockScope",
  "call",
]);

function scanLoop(instrs, scan) {
  const stack = [...instrs];
  while (stack.length > 0 && scan.clean) {
    const instr = stack.pop();
    if ("dst" in instr && typeof instr.dst === "number") {
      scan.written.add(instr.dst);
      if (instr.k !== "dup") scan.otherWritten.add(instr.dst);
    }
    switch (instr.k) {
      case "call":
        if (
          HEADER_NEUTRAL.has(instr.func) &&
          !scan.userFns.has(instr.func) &&
          !(
            instr.func.includes("_unchecked") &&
            instr.func.includes("set") &&
            instr.elided !== true
          ) &&
          instr.args.length > 0
        ) {
          scan.sites.push(instr);
        } else {
          scan.clean = false;
          scan.poison = instr.k === "call" ? instr.func : instr.k;
        }
        break;
      case "storeLocal":
        scan.written.add(instr.dst);
        break;
      case "declareLocal":
        scan.written.add(instr.local);
        scan.otherWritten.add(instr.local);
        break;
      case "drop":
        scan.dropped.add(instr.local);
        break;
      case "dup": {
        let srcs = scan.dupSrcs.get(instr.dst);
        if (srcs === undefined) scan.dupSrcs.set(instr.dst, (srcs = new Set()));
        srcs.add(instr.src);
        break;
      }
      case "if":
        stack.push(...instr.then, ...instr.else);
        break;
      case "while":
        stack.push(...instr.condInstrs, ...instr.body);
        break;
      case "blockScope":
        stack.push(...instr.body);
        break;
      default:
        if (!ALLOWED_KINDS.has(instr.k)) {
          scan.clean = false;
          scan.poison = instr.k;
        }
        break;
    }
  }
}

/** hoist.ts's resolveDupSource: the one invariant local a dup-temp names. */
function resolveDupSource(recv, scan) {
  if (scan.otherWritten.has(recv)) return undefined;
  const srcs = scan.dupSrcs.get(recv);
  if (srcs === undefined || srcs.size !== 1) return undefined;
  const [src] = [...srcs];
  if (src === recv) return undefined;
  if (scan.written.has(src) || scan.dropped.has(src)) return undefined;
  return src;
}

// -- the walk ----------------------------------------------------------------

function collectLoops(instrs, out) {
  for (const instr of instrs) {
    if (instr.k === "while") {
      out.push(instr);
      collectLoops(instr.condInstrs, out);
      collectLoops(instr.body, out);
    } else if (instr.k === "if") {
      collectLoops(instr.then, out);
      collectLoops(instr.else, out);
    } else if (instr.k === "blockScope") {
      collectLoops(instr.body, out);
    }
  }
  return out;
}

function heapLocal(fn, index) {
  const local = fn.locals[index];
  return local !== undefined && local.heap && local.wasm !== "none" ? local : undefined;
}

/** One unit's census: annotated access sites and the refused pair taxonomy. */
function censusUnit(ir, unitName) {
  const userFns = new Set(ir.funcs.map((fn) => fn.name));
  const result = {
    unit: unitName,
    funcs: ir.funcs.length,
    loops: 0,
    served: 0,
    pairs: {}, // class -> count
    dupInvariant: [], // { fn, recv, src, sites }
  };
  const note = (cls) => {
    result.pairs[cls] = (result.pairs[cls] ?? 0) + 1;
  };
  for (const fn of ir.funcs) {
    const loops = collectLoops(fn.body, []);
    result.loops += loops.length;
    for (const loop of loops) {
      const scan = {
        sites: [],
        written: new Set(),
        otherWritten: new Set(),
        dupSrcs: new Map(),
        dropped: new Set(),
        clean: true,
        poison: undefined,
        userFns,
      };
      scanLoop(loop.condInstrs, scan);
      scanLoop(loop.body, scan);
      for (const site of scan.sites) {
        const annotated =
          site.hoistedLen !== undefined ||
          site.hoistedPtr !== undefined ||
          site.addrLocal !== undefined ||
          site.addrNoIdx === true;
        if (annotated) {
          result.served += 1;
          continue;
        }
        const recv = site.args[0];
        if (!heapLocal(fn, recv)) continue; // scalar receiver: not a pair
        if (!scan.clean) {
          note(`poisoned:${scan.poison}`);
          continue;
        }
        let pinned = recv;
        let resolved = false;
        if (scan.written.has(recv)) {
          const src = resolveDupSource(recv, scan);
          if (src === undefined) {
            note(scan.otherWritten.has(recv) ? "variant-write" : "multi-dup-source");
            continue;
          }
          pinned = src;
          resolved = true;
        }
        if (scan.dropped.has(pinned)) {
          note("dropped");
          continue;
        }
        if (!heapLocal(fn, pinned)) {
          note("non-heap-source");
          continue;
        }
        if (site.borrowRecv !== true && !resolved) {
          note("owned");
          continue;
        }
        if (resolved) {
          // The pass would now hoist this pair; in the before-compiler this
          // class is the residue (the dup-temp refusal).
          note("dup-invariant");
          const row = result.dupInvariant.find((r) => r.fn === fn.name && r.src === pinned);
          if (row === undefined) {
            result.dupInvariant.push({ fn: fn.name, recv, src: pinned, sites: [site.func] });
          } else {
            row.sites.push(site.func);
          }
          continue;
        }
        // Clean loop, invariant borrowed heap receiver, unannotated: the pass
        // must have served it (inner-loop claim carries the annotation), so
        // reaching here means the replication drifted.
        note("UNEXPLAINED");
      }
    }
  }
  return result;
}

// -- the corpus --------------------------------------------------------------

function resolveDisk(path, importingFile) {
  try {
    return readFileSync(resolve(dirname(resolve(importingFile)), path), "utf8");
  } catch {
    return null;
  }
}

const stdScopes = (dir) => [{ dir, dependencies: [{ name: "std", root: join(REPO, "packages", "std", "src") }] }];

function compileUnit(text, path, opts = {}) {
  return compile(text, { path, resolve: resolveDisk, scopes: stdScopes(dirname(path)), ...opts });
}

/** The rho.toml [dependencies] table's path entries, as {name, root}. */
function parseManifestDeps(manifestPath) {
  const deps = [];
  const text = readFileSync(manifestPath, "utf8");
  let inDeps = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#") || trimmed.length === 0) continue;
    if (trimmed === "[dependencies]") {
      inDeps = true;
      continue;
    }
    if (trimmed.startsWith("[")) inDeps = false;
    else if (inDeps) {
      const match = /^([A-Za-z0-9_.-]+)\s*=\s*"([^"]+)"/.exec(trimmed);
      if (match) deps.push({ name: match[1], root: resolve(dirname(manifestPath), match[2]) });
    }
  }
  return deps;
}

function compileProjectUnit(projectDir) {
  const manifestPath = join(projectDir, "rho.toml");
  const text = readFileSync(manifestPath, "utf8");
  const entryMatch = /^\s*entry\s*=\s*"([^"]+)"/m.exec(text);
  const entry = entryMatch ? entryMatch[1] : "src/main.rho";
  const scopes = [{ dir: projectDir, dependencies: parseManifestDeps(manifestPath) }];
  const entryPath = join(projectDir, entry);
  return compile(readFileSync(entryPath, "utf8"), {
    path: entryPath,
    resolve: resolveDisk,
    scopes,
  });
}

function listRho(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".rho"))
    .sort()
    .map((name) => join(dir, name));
}

function collectUnits() {
  const units = [];
  for (const path of listRho(join(REPO, "examples"))) units.push({ kind: "example", path });
  const projects = join(REPO, "examples/projects");
  if (existsSync(projects)) {
    for (const name of readdirSync(projects).sort()) {
      const dir = join(projects, name);
      if (statSync(dir).isDirectory() && existsSync(join(dir, "rho.toml"))) {
        units.push({ kind: "project", path: dir });
      }
    }
  }
  for (const rel of ["lab/kernels", "lab/kernels/bench", "lab/iterlazy", "lab/strhash"]) {
    const dir = join(REPO, rel);
    if (existsSync(dir)) {
      for (const path of listRho(dir)) units.push({ kind: rel, path });
    }
  }
  for (const path of listRho(join(REPO, "packages", "std", "src"))) units.push({ kind: "std", path });
  return units;
}

// -- main --------------------------------------------------------------------

const units = collectUnits();
const perUnit = [];
const totals = {
  units: units.length,
  compiled: 0,
  refusedStandalone: 0,
  funcs: 0,
  loops: 0,
  served: 0,
  pairs: {},
  dupInvariantRows: 0,
  dupInvariantSites: 0,
};
const refusals = [];
const dupRows = [];

for (const unit of units) {
  let result;
  try {
    result = unit.kind === "project" ? compileProjectUnit(unit.path) : compileUnit(readFileSync(unit.path, "utf8"), unit.path);
  } catch {
    result = { ok: false };
  }
  if (!result.ok) {
    totals.refusedStandalone += 1;
    refusals.push(unit.path.replace(`${REPO}/`, ""));
    continue;
  }
  totals.compiled += 1;
  const census = censusUnit(result.ir, unit.path.replace(`${REPO}/`, ""));
  totals.funcs += census.funcs;
  totals.loops += census.loops;
  totals.served += census.served;
  for (const [cls, n] of Object.entries(census.pairs)) {
    totals.pairs[cls] = (totals.pairs[cls] ?? 0) + n;
  }
  for (const row of census.dupInvariant) {
    totals.dupInvariantRows += 1;
    totals.dupInvariantSites += row.sites.length;
    dupRows.push({ unit: census.unit, ...row });
  }
  perUnit.push({
    unit: census.unit,
    funcs: census.funcs,
    loops: census.loops,
    served: census.served,
    pairs: census.pairs,
  });
}

const record = {
  compiler: args.values.compiler,
  totals,
  refusedStandalone: refusals,
  dupInvariant: dupRows,
  units: perUnit.filter((u) => Object.keys(u.pairs).length > 0 || u.served > 0),
};
const json = JSON.stringify(record, null, 2);
if (args.values.out) {
  writeFileSync(args.values.out, json);
  console.log(`census written to ${args.values.out}`);
} else {
  console.log(json);
}
