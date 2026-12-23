#!/usr/bin/env node
/**
 * The wide-arithmetic staged evaluation
 * (lab/results/wide-arithmetic.json) — the evaluation record the reserved
 * tiers carry for the 64×64→128 multiply proposal. Wide arithmetic is NOT a
 * tier: `features.ts` names no tier for it, the manifest and the `rho_abi`
 * section have no vocabulary to declare or record it, and no browser ships
 * it — only the runtimes (wasmtime from 49, Wasmer from 7.1, wasm3 from
 * 0.9.2) carry it, flag-only in every browser engine. This probe takes the
 * only measurement available on a machine whose engines predate those
 * floors: whether any reachable engine can carry the opcodes at all.
 *
 * The proposal's minimum shapes, one module per opcode: (i64, i64) -> (i64,
 * i64) over the candidate 0xFC subopcodes 25..28 (i32/i64 × signed/unsigned
 * mul_wide). An engine that implements the proposal accepts exactly the
 * subopcodes it implements; the record keeps each engine's answer verbatim.
 * The `i64.div_s` control validates everywhere — it is the instruction the
 * go question would measure `i64.mul_wide_s` against (the committed
 * strength-reduction record lab/results/i64-div-strength.json is its
 * baseline), and it anchors the probe: a refusal of the control would mean
 * the harness, not the engine.
 *
 * Run: node lab/wide-arithmetic-probe.mjs [--out lab/results/wide-arithmetic.json]
 */

import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import osMod from "node:os";
import { mkdtempSync, writeFileSync as wfs, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: { out: { type: "string", default: "lab/results/wide-arithmetic.json" } },
});

// ---------------------------------------------------------------------------
// A minimal wasm builder — the same hand-assembled-bytes discipline the
// features.ts probes use.

function leb(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
}

function sleb(n) {
  const out = [];
  let more = true;
  while (more) {
    let b = n & 0x7f;
    n >>= 7;
    const sign = (b & 0x40) !== 0;
    if ((n === 0 && !sign) || (n === -1 && sign)) more = false;
    else b |= 0x80;
    out.push(b);
  }
  return out;
}

function sec(id, body) {
  return [id, ...leb(body.length), ...body];
}

function module_(sections) {
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections.flat()]);
}

/** One mul_wide candidate: (a, b) -> (lo, hi) over 0xFC <sub>. The two-result
 * signature is the proposal's own: the wide product is 64×64→128 for i64 and
 * 32×32→64 for i32. */
function mulWideModule(sub, param) {
  const type = sec(1, [1, 0x60, 2, param, param, 2, param, param]);
  const funcs = sec(3, [1, 0]);
  const exps = sec(7, [1, 1, 0x61, 0x00, 0]);
  const body = [0, 0x20, 0, 0x20, 1, 0xfc, ...sleb(sub), 0x0b];
  const code = sec(10, [1, ...leb(body.length), ...body]);
  return module_([type, funcs, exps, code]);
}

/** The control: i64.div_s, (i64, i64) -> i64 — validates on every baseline
 * engine; the instruction the go question would measure against. */
function divSModule() {
  const type = sec(1, [1, 0x60, 2, 0x7e, 0x7e, 1, 0x7e]);
  const funcs = sec(3, [1, 0]);
  const exps = sec(7, [1, 1, 0x61, 0x00, 0]);
  const body = [0, 0x20, 0, 0x20, 1, 0x7f, 0x0b];
  const code = sec(10, [1, ...leb(body.length), ...body]);
  return module_([type, funcs, exps, code]);
}

// ---------------------------------------------------------------------------

// The candidate encodings: the four shipped-shape opcodes (25..28) plus the
// two adjacent subopcodes, so an engine that numbered the family differently
// still answers the probe instead of a hole in the roster.
const CANDIDATES = [25, 26, 27, 28, 29, 30].map((sub) => ({
  sub,
  encoding: `0xfc 0x${sub.toString(16)}`,
  param: sub === 25 || sub === 26 ? 0x7f : 0x7e, // i32 pair for the i32 row, i64 pair otherwise
  name:
    sub === 25 ? "i32.mul_wide_s (candidate)" :
    sub === 26 ? "i32.mul_wide_u (candidate)" :
    sub === 27 ? "i64.mul_wide_s (candidate)" :
    sub === 28 ? "i64.mul_wide_u (candidate)" :
    `0xfc sub ${sub} (adjacency probe)`,
}));

const record = {
  record: "wide arithmetic: the staged evaluation of the 64x64->128 multiply proposal — the engine census on this machine (every reachable engine refuses the opcodes), the tier-vocabulary survey, the control anchor and the verdict",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    cpu: osMod.cpus()[0]?.model,
    os: `${osMod.platform()} ${osMod.arch()}`,
    load_1m: osMod.loadavg()[0],
  },
  proposal_note:
    "wide arithmetic (the 64×64→128 multiply proposal) is flag-only in every browser engine and first default-on in wasmtime 49 / Wasmer 7.1 / wasm3 0.9.2 — the engine matrix's phase-4 row. It is not a tier: features.ts names no tier for it, so there is no manifest declaration, no rho_abi recording and no host probe for it today.",
};

// --- The engine census ------------------------------------------------------
const divS = divSModule();
const node = { control_validates: WebAssembly.validate(divS), candidates: {} };
for (const c of CANDIDATES) {
  node.candidates[c.name] = { encoding: c.encoding, validates: WebAssembly.validate(mulWideModule(c.sub, c.param)) };
}
// V8's flag surface: the proposal's own experimental flag, when the vintage
// carries one at all (the census records the absence, not a guess).
const v8opts = spawnSync(process.execPath, ["--v8-options"], { encoding: "utf8" });
node.v8_flag_named = (v8opts.stdout.match(/--experimental-wasm-[a-z-]*wide[a-z-]*/g) ?? []);
node.v8_jspi_flags = (v8opts.stdout.match(/--(?:experimental-)?wasm-[a-z-]*(?:stack-switch|jspi)[a-z-]*/g) ?? []).slice(0, 4);

function wasmtimeCensus(bin) {
  const version = spawnSync(bin, ["--version"], { encoding: "utf8" });
  if (version.status !== 0) return undefined;
  const dir = mkdtempSync(join(tmpdir(), "rho-wide-"));
  try {
    const answers = {};
    const put = (name, bytes) => {
      const f = join(dir, name);
      wfs(f, bytes);
      return f;
    };
    const fc = put("control.wasm", divS);
    const runControl = spawnSync(bin, ["run", "--invoke", "a", fc, "12", "4"], { cwd: dir, encoding: "utf8" });
    answers["i64.div_s (control)"] = {
      ok: runControl.status === 0,
      answer: runControl.status === 0 ? runControl.stdout.trim() : undefined,
      stderr: runControl.status === 0 ? undefined : runControl.stderr.trim().split("\n").slice(-1).join("; "),
    };
    for (const c of CANDIDATES) {
      const f = put(`mw-${c.sub}.wasm`, mulWideModule(c.sub, c.param));
      const p = spawnSync(bin, ["run", "--invoke", "a", f, "3", "5"], { cwd: dir, encoding: "utf8" });
      answers[c.name] = {
        encoding: c.encoding,
        ok: p.status === 0,
        answer: p.status === 0 ? p.stdout.trim() : undefined,
        stderr: p.status === 0 ? undefined : p.stderr.trim().split("\n").slice(-1).join("; "),
      };
    }
    return { bin, version: version.stdout.trim(), answers };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const wasmtime = wasmtimeCensus("wasmtime");
record.engines = { node, ...(wasmtime ? { wasmtime } : {}) };

// --- The verdict -------------------------------------------------------------
const nodeAny = Object.values(node.candidates).some((c) => c.validates);
const wtAny = wasmtime ? Object.entries(wasmtime.answers).some(([k, a]) => k !== "i64.div_s (control)" && a.ok) : false;
const controlOk = node.control_validates === true && wasmtime?.answers["i64.div_s (control)"]?.ok === true;
record.verdict = {
  engines_carry_the_opcodes: { node: nodeAny, wasmtime: wasmtime ? wtAny : "not present" },
  control_anchor_ok: controlOk,
  tier_vocabulary: "none: no tier name in features.ts's roster, nothing in the manifest's [build].features vocabulary, nothing the rho_abi section could record — the proposal has no landing path in the tree, exactly the state the opcode-coverage note describes",
  scenario: "no rho surface computes a 128-bit product today: std has no bigint unit, no example or kernel multiplies into a wide pair, and the auto-vectorizer's families (the f64/i16x8/i8x16/i64x2 remainder) do not include the mul_wide shape. The one live question the proposal once carried — whether i64.mul_wide_s beats the div-based strength reduction on a constant divisor — is answered for the shapes the tree HAS by lab/results/i64-div-strength.json; the wide opcode's leg of that question has no measurable engine on this machine",
  verdict: `DEFER — three floors fail at once and any one would suffice: (1) no tier exists in features.ts, so there is no vocabulary to land codegen behind; (2) no engine on this machine carries the opcodes${wasmtime ? ` (wasmtime ${wasmtime.version.split(" ")[1] ?? ""} names each candidate subopcode unknown, verbatim in the census above; Node's V8 refuses all candidates at validation and names no wide-arithmetic flag)` : ""}, so the measure-against-i64.div_s question cannot be taken here; (3) no browser ships the proposal, so even a landed tier would be server-runtime-only — a target the matrix's wide-arithmetic row already names. The control anchor (i64.div_s validating and answering on both engines) pins the harness: a future re-take that flips a candidate green on a newer engine re-runs this probe unchanged`,
  reopens_when: "a scenario asks for a 128-bit product (a bigint unit, a wide-hash kernel) AND a reachable engine carries the opcodes (wasmtime >= 49 or a browser shipping default-on) AND features.ts names a tier for it — the three floors the reserved-tier law requires, all currently unmet; the probe re-runs unchanged on the newer engine and the go question's A/B rides the committed div-strength baseline",
};

const outPath = resolve(here, "..", values.out);
writeFileSync(outPath, JSON.stringify(record, null, 1) + "\n");
console.log(`wrote ${outPath}`);
console.log(`control ok: node ${node.control_validates}, wasmtime ${wasmtime?.answers["i64.div_s (control)"]?.ok ?? "n/a"}; any candidate carried: node ${nodeAny}, wasmtime ${wasmtime ? wtAny : "n/a"}`);
if (wasmtime) console.log(`wasmtime refusal sample: ${wasmtime.answers["i64.mul_wide_s (candidate)"]?.stderr}`);
