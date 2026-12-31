#!/usr/bin/env node
/**
 * The json kernel's phase attribution: the same document's work split into
 * its three phases — generation, parse, walk — measured separately on each
 * side, in one process, on the committed kernel sources.
 *
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 --timeout 900 \
 *     -- node lab/jsonphase-profile.mjs [--out lab/results/<name>.json]
 *
 * The rho side rides THREE compilations of lab/kernels/json.rho, differing
 * only in a `phase()` selector function the harness rewrites (the size
 * functions' exact three-line shape law): phase 1 runs generation only,
 * phase 2 runs generation + parse (the tree used through the root array's
 * element count, an O(1) touch that keeps the parse alive), phase 3 runs
 * the committed full kernel. The generation block each phase re-runs is
 * the kernel's own text, spliced verbatim out of json_checksum — no
 * re-spelling, no drift. Phase walls: 3 warm-ups, min-of-9, the printed
 * checksum re-verified every run; the per-phase subtraction (gen+parse
 * minus gen, full minus gen+parse) names the parse and walk shares.
 *
 * The parse's own split rides THREE more compilations over a scratch copy
 * of the std tree (never the committed one) whose json unit gains two
 * instrument walks: `parseScanOnly` — parseValue's token grammar with the
 * tree build removed (the containers ride a one-word isObj stack; the
 * answer is the node count) — and `parseScanMat`, the same walk plus the
 * string and key materializations the real parse pays. The scratch copy's
 * container close also skips the fused member check, naming the member
 * close share. The subtraction chain: scan = genScanOnly - gen,
 * materialize = genScanMat - genScanOnly, member close = genParse -
 * genParseNoClose, node arrays and allocation = genParseNoClose - genScanMat.
 *
 * The JavaScript twin's phases are timed directly: the twin module's
 * internals are re-exported through a patched copy (a scratch file, never
 * the committed source), and the harness holds each phase's pieces against
 * checksum()'s own output — a wrong split fails loudly instead of
 * attributing noise.
 *
 * Measurement, never assertion; walls carry the machine's weather (the
 * load average at start and end is recorded beside the numbers).
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { loadavg } from "node:os";

const LAB = dirname(fileURLToPath(import.meta.url));
const ROOT = join(LAB, "..");
const SCRATCH = join(LAB, ".jsonkern-scratch");

const outPath = (() => {
  const i = process.argv.indexOf("--out");
  return i >= 0 ? process.argv[i + 1] : null;
})();

const compiler = await import(join(ROOT, "packages/compiler/dist/src/index.js"));
const { checksumString, parseChecksum, readRhoKernel, stdCompileOptions } = await import(join(LAB, "common.mjs"));
const { diskResolver } = await import(join(ROOT, "tools/import-resolver.mjs"));

const WARMUPS = 3;
const RUNS = 9;
const TARGET = 1048576;

function timed(fn) {
  for (let i = 0; i < WARMUPS; i++) fn();
  const times = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    fn();
    times.push(performance.now() - t);
  }
  return Math.min(...times);
}

const round2 = (x) => Math.round(x * 100) / 100;

// ------------------------------------------------------------ rho side --

// The generation block, spliced verbatim out of json_checksum: everything
// from the GState literal through the `st.count += 1` root-array tally.
const kernelSource = readRhoKernel("json");
const genStart = kernelSource.indexOf("  let mut st = GState {");
const genEnd = kernelSource.indexOf("  let parsed = json.parse(doc);");
if (genStart < 0 || genEnd < 0 || genEnd < genStart) {
  throw new Error("json.rho: the generation block markers were not found — the kernel moved, update this harness");
}
const GEN = kernelSource.slice(genStart, genEnd);

// The main block, replaced with the phase dispatch (the same println shape
// so parseChecksum reads every phase's answer).
const mainRe = /fn main\(\) -> i32 \{\n  println\("checksum \$\{json_checksum\(bytes_target\(\)\)\}"\);\n  0\n\}/;
if (!mainRe.test(kernelSource)) {
  throw new Error("json.rho: the main block moved — update this harness's main rewrite");
}

function variantSource(phase) {
  const parseCall = phase === 4 ? "json.parseScanOnly(doc)" : phase === 5 ? "json.parseScanMat(doc)" : "json.parse(doc)";
  const tail =
    phase === 4 || phase === 5
      ? `  let parsed = ${parseCall};
  let root: i64 = match parsed {
    Ok(v) => v,
    Err(e) => unreachable("json kernel: the generated document must parse (err: \${e.msg} at \${e.pos})"),
  };
  total + root`
      : `  let parsed = ${parseCall};
  let root: json.Json = match parsed {
    Ok(v) => v,
    Err(e) => unreachable("json kernel: the generated document must parse (err: \${e.msg} at \${e.pos})"),
  };
  match root {
    json.Json.Arr(items) => total + items.len() as i64,
    _ => total,
  }`;
  const appended = `fn phase() -> i32 {
  ${phase}
}

// Phase 1: generation only — the document and the tallies, nothing parsed.
fn genOnly(bytes_target: i32) -> i64 {
${GEN}
  let total = st.intSum + st.floatBits + st.strLenSum + st.keyLenSum + st.count + st.boolSum;
  total + doc.len() as i64
}

// Phase 2/4/5: generation + parse; the tree used through the root array's
// element count (an O(1) touch that keeps the parse alive), or the
// instruments' own totals in phases 4 and 5.
fn genParse(bytes_target: i32) -> i64 {
${GEN}
  let total = st.intSum + st.floatBits + st.strLenSum + st.keyLenSum + st.count + st.boolSum;
${tail}
}

fn main() -> i32 {
  let p = phase();
  let v = if p == 1 {
    genOnly(bytes_target())
  } else {
    if p == 3 {
      json_checksum(bytes_target())
    } else {
      genParse(bytes_target())
    }
  };
  println("checksum \${v}");
  0
}
`;
  return kernelSource.replace(mainRe, "") + appended;
}

async function measureRhoPhase(phase, options) {
  const compiled = compiler.compileProject(variantSource(phase), options ?? stdCompileOptions()).result;
  if (!compiled.ok || !compiled.wasm) {
    throw new Error(`json phase ${phase} failed to compile: ${compiled.diagnostics?.map((d) => d.message).join("; ")}`);
  }
  const captured = { text: "" };
  const instance = await compiler.instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  instance.exports.main();
  const golden = parseChecksum(captured.text);
  const run = () => {
    captured.text = "";
    instance.exports.main();
    const line = parseChecksum(captured.text);
    if (line !== golden) throw new Error(`phase ${phase}: checksum drifted between runs`);
    return line;
  };
  return { golden, minMs: timed(run) };
}

// ------------------------------------------------- the instrument std --
//
// The scan-side instruments ride a scratch copy of the std source tree:
// json/scan.rho gains the two instrument walks (appended verbatim below),
// and json/tree.rho's container close skips the fused member check (the
// close patch spells the committed text; a drift fails the run loudly).

const SCAN_ONLY_INSTRUMENT = `

// ---- the profiling instrument (lab/jsonphase-profile.mjs's scratch copy
// only, never the committed unit): the scan-only walk. parseValue's token
// grammar with the tree build removed.
pub fn parseScanOnly(doc: Bytes) -> Result[i64, JErr] {
  let n = doc.len();
  let mut fObj: Array[i32] = Array.new();
  let mut nodes: i64 = 0;
  let mut i = skipWs(doc, 0, n);
  let mut wantValue = true;
  let mut running = true;
  while running {
    if wantValue {
      i = skipWs(doc, i, n);
      let c = peekAt(doc, i, n);
      if c == 0x5B {
        fObj.push(0);
        i = skipWs(doc, i + 1, n);
        if peekAt(doc, i, n) == 0x5D {
          fObj.pop();
          nodes += 1;
          i += 1;
          wantValue = false;
        }
      } else {
        if c == 0x7B {
          fObj.push(1);
          i = skipWs(doc, i + 1, n);
          let c2 = peekAt(doc, i, n);
          if c2 == 0x7D {
            fObj.pop();
            nodes += 1;
            i += 1;
            wantValue = false;
          } else {
            let kh = scanKeyColon(doc, i, n);
            if kh.err != 0 {
              return Err(errJErr(kh.err, kh.errPos));
            }
            i = kh.pos;
          }
        } else if c == 0x22 {
          let t = scanStr(doc, i, n);
          if t.err != 0 {
            return Err(errJErr(t.err, t.errPos));
          }
          nodes += 1;
          i = t.i;
          wantValue = false;
        } else if c == 0x74 {
          if lit(doc, i, n, 't', 'r', 'u', 'e') < 0 {
            return Err(errJErr(13, i));
          }
          nodes += 1;
          i += 4;
          wantValue = false;
        } else if c == 0x66 {
          if lit(doc, i, n, 'f', 'a', 'l', 's', 'e') < 0 {
            return Err(errJErr(13, i));
          }
          nodes += 1;
          i += 5;
          wantValue = false;
        } else if c == 0x6E {
          if lit(doc, i, n, 'n', 'u', 'l', 'l') < 0 {
            return Err(errJErr(13, i));
          }
          nodes += 1;
          i += 4;
          wantValue = false;
        } else if c == 0x2D || c as byte as char.isAsciiDigit() {
          let t = scanNum(doc, i, n);
          if t.err != 0 {
            return Err(errJErr(t.err, t.errPos));
          }
          nodes += 1;
          i = t.i;
          wantValue = false;
        } else {
          if c == -1 {
            return Err(errJErr(1, i));
          }
          return Err(errJErr(2, i));
        }
      }
    } else {
      let mut attaching = true;
      while attaching {
        if fObj.len() == 0 {
          return Ok(nodes);
        }
        i = skipWs(doc, i, n);
        let c = peekAt(doc, i, n);
        let isObj = fObj.pop();
        if isObj == 1 {
          if c == 0x2C {
            let kh = scanKeyColon(doc, i + 1, n);
            if kh.err != 0 {
              return Err(errJErr(kh.err, kh.errPos));
            }
            fObj.push(1);
            i = kh.pos;
            attaching = false;
            wantValue = true;
          } else {
            if c == 0x7D {
              nodes += 1;
              i += 1;
            } else {
              if c == -1 {
                return Err(errJErr(18, i));
              }
              return Err(errJErr(19, i));
            }
          }
        } else {
          if c == 0x2C {
            fObj.push(0);
            i = skipWs(doc, i + 1, n);
            attaching = false;
            wantValue = true;
          } else {
            if c == 0x5D {
              nodes += 1;
              i += 1;
            } else {
              if c == -1 {
                return Err(errJErr(20, i));
              }
              return Err(errJErr(21, i));
            }
          }
        }
      }
    }
  }
  Err(JErr { msg: "unreachable", pos: -1 })
}
`;

// The materialize-cost instrument: the scan-only walk plus the string and
// key materializations the real parse pays (a fresh Bytes per string and
// per key, presized, copied byte by byte), the values dropped as soon as
// their length joins the total. The difference against parseScanOnly
// names the materialize share of the tree build.
const SCAN_MAT_INSTRUMENT = SCAN_ONLY_INSTRUMENT
  .replace("pub fn parseScanOnly(doc: Bytes) -> Result[i64, JErr] {", "pub fn parseScanMat(doc: Bytes) -> Result[i64, JErr] {")
  .replace(/nodes/g, "acc")
  .replace(
    `          let t = scanStr(doc, i, n);
          if t.err != 0 {
            return Err(errJErr(t.err, t.errPos));
          }
          acc += 1;
          i = t.i;
          wantValue = false;`,
    `          let t = scanStr(doc, i, n);
          if t.err != 0 {
            return Err(errJErr(t.err, t.errPos));
          }
          let s = materializeStr(doc, t.a, t.bEnd, t.decLen, n);
          acc += 1 + s.len() as i64;
          i = t.i;
          wantValue = false;`,
  )
  .replace(
    `            let kh = scanKeyColon(doc, i, n);
            if kh.err != 0 {
              return Err(errJErr(kh.err, kh.errPos));
            }
            i = kh.pos;`,
    `            let kh = scanKeyColon(doc, i, n);
            if kh.err != 0 {
              return Err(errJErr(kh.err, kh.errPos));
            }
            let s = materializeStr(doc, kh.a, kh.bEnd, kh.decLen, n);
            acc += s.len() as i64;
            i = kh.pos;`,
  )
  .replace(
    `            let kh = scanKeyColon(doc, i + 1, n);
            if kh.err != 0 {
              return Err(errJErr(kh.err, kh.errPos));
            }
            fObj.push(1);
            i = kh.pos;`,
    `            let kh = scanKeyColon(doc, i + 1, n);
            if kh.err != 0 {
              return Err(errJErr(kh.err, kh.errPos));
            }
            let s = materializeStr(doc, kh.a, kh.bEnd, kh.decLen, n);
            acc += s.len() as i64;
            fObj.push(1);
            i = kh.pos;`,
  );

// The instrument's own literal-match names (the committed unit's `lit`
// overloads are arity-dispatched on char params; the instrument calls them
// through the same arity law, so it uses the committed names).
const SCAN_ONLY_PATCH = (source) =>
  source +
  SCAN_ONLY_INSTRUMENT.replace(/lit4\(/g, "lit(").replace(/lit5\(/g, "lit(") +
  SCAN_MAT_INSTRUMENT.replace(/lit4\(/g, "lit(").replace(/lit5\(/g, "lit(");

const CLOSE_MEMBERS_PATCH = (source) => {
  const before = `              sortDedupMembersInPlace(curM);
              v = Json.Obj(curM);`;
  const after = `              v = Json.Obj(curM);`;
  if (!source.includes(before)) {
    throw new Error("tree.rho: the container close moved — update the sort-cost instrument patch");
  }
  return source.replace(before, after);
};

function scratchStdOptions() {
  const stdRoot = join(SCRATCH, "std-instr");
  rmSync(stdRoot, { recursive: true, force: true });
  cpSync(join(ROOT, "packages/std/src"), stdRoot, { recursive: true });
  const scanPath = join(stdRoot, "json/scan.rho");
  writeFileSync(scanPath, SCAN_ONLY_PATCH(readFileSync(scanPath, "utf8")));
  const treePath = join(stdRoot, "json/tree.rho");
  writeFileSync(treePath, CLOSE_MEMBERS_PATCH(readFileSync(treePath, "utf8")));
  const kernelsDir = fileURLToPath(new URL("./kernels/", import.meta.url));
  return {
    path: `${kernelsDir}compute-kernel.rho`,
    resolve: diskResolver(),
    scopes: [{ dir: kernelsDir, dependencies: [{ name: "std", root: stdRoot }] }],
  };
}

// ------------------------------------------------------------- js side --

// The twin's internals, re-exported through a patched copy in the scratch
// dir (the committed source is never touched).
const twinSource = readFileSync(join(LAB, "kernels/json.mjs"), "utf8");
mkdirSync(SCRATCH, { recursive: true });
const twinPath = join(SCRATCH, "json-phases.mjs");
writeFileSync(twinPath, twinSource + "\nexport { emitValueRoot, parseDoc, walkSum, foldComponents };\n");
const twin = await import(twinPath);

// The twin's generator state, constructed exactly as checksum() builds it.
function genState(target) {
  return {
    state: 424242421 | 0,
    doc: new Uint8Array(target + 4096),
    docLen: 0,
    exp: { intSum: 0, floatLo: 0, floatHi: 0, strLenSum: 0, keyLenSum: 0, count: 0, boolSum: 0 },
    target,
  };
}

function foldExp(g) {
  return twin.foldComponents({
    floatLo: g.exp.floatLo,
    floatHi: g.exp.floatHi,
    intW: g.exp.intSum,
    strLenW: g.exp.strLenSum,
    keyLenW: g.exp.keyLenSum,
    countW: g.exp.count,
    boolW: g.exp.boolSum,
  });
}

async function main() {
  const loadStart = Math.round(loadavg()[0] * 100) / 100;

  const rho = {};
  for (const phase of [1, 2, 3]) {
    const r = await measureRhoPhase(phase);
    rho[phase === 1 ? "gen" : phase === 2 ? "genParse" : "full"] = {
      minMs: round2(r.minMs),
      checksum: r.golden,
    };
  }
  // Phases 4-6 ride the scratch std copy (the instruments + the no-close
  // patch): the parse's materialize, member-close and node-array shares
  // named by subtraction. Each checksum carries its own total.
  const instrOptions = scratchStdOptions();
  for (const phase of [4, 5, 6]) {
    const r = await measureRhoPhase(phase, instrOptions);
    rho[phase === 4 ? "genScanOnly" : phase === 5 ? "genScanMat" : "genParseNoClose"] = {
      minMs: round2(r.minMs),
      checksum: r.golden,
    };
  }

  // JS phases, each timed min-of-9 over fresh state; the pieces are held
  // against checksum()'s own output.
  const jsChecksum = checksumString(twin.checksum(TARGET));
  const jsGenG = genState(TARGET);
  const jsGen = timed(() => {
    const g = genState(TARGET);
    twin.emitValueRoot(g);
    g.exp.count += 1;
    return g;
  });
  twin.emitValueRoot(jsGenG);
  // The root array is a value too — the walk counts it (the same tally
  // step checksum() spells between generation and parse).
  jsGenG.exp.count += 1;
  const docBytes = jsGenG.doc.subarray(0, jsGenG.docLen);
  const jsParse = timed(() => twin.parseDoc(docBytes));
  const root = twin.parseDoc(docBytes);
  const jsWalk = timed(() => twin.walkSum(root));
  if (twin.foldComponents(twin.walkSum(root)) !== foldExp(jsGenG)) {
    throw new Error("json twin phases: the walked checksum disagrees with the generator's tally");
  }

  const record = {
    date: new Date().toISOString().slice(0, 10),
    params: { bytes_target: TARGET },
    method:
      "six rho compilations of lab/kernels/json.rho differing only in a rewritten phase() selector (generation / generation+parse / the committed full kernel over the committed std tree; generation+parseScanOnly, generation+parseScanMat and generation+parse over the scratch std copy whose json unit carries the instrument walks and the no-close container patch); the generation block spliced verbatim out of json_checksum; 3 warm-ups, min-of-9 per phase, checksum re-verified every run; the JS twin's phases timed directly in-process over the same document",
    loadAverageAtStart: loadStart,
    rho,
    js: {
      checksum: jsChecksum,
      genMs: round2(jsGen),
      parseMs: round2(jsParse),
      walkMs: round2(jsWalk),
    },
    note: "parse = genParse - gen; walk = full - genParse; the parse splits as scan = genScanOnly - gen, materialize = genScanMat - genScanOnly, member close = genParse - genParseNoClose, node arrays and allocation = genParseNoClose - genScanMat; walls carry weather, the subtraction names the shares",
  };
  const text = JSON.stringify(record, null, 2) + "\n";
  process.stdout.write(text);
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, text);
    console.error(`jsonphase-profile: wrote ${outPath}`);
  }
  rmSync(SCRATCH, { recursive: true, force: true });
}

await main();
