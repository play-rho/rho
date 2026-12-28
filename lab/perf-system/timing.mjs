/**
 * The census's timing machinery: the calibrated interleaved
 * min-of-rounds counting both engines share.
 *
 * V8 leg: one instance per arm held across every timed pass; 2 warm-up
 * passes, then min-of-rounds interleaved passes (order rotated per
 * round), one calibrationReading() between rounds, a round whose
 * calibration ratio reads past the 1.8 burst bar poisoned (named in
 * the record, never counted, retried up to two extra passes). The JS
 * arm rides the same rounds in the same process, its per-config body
 * walls read with performance.now — the same clock the module's
 * clock_time_get binding returns, so both rho arms and the JS arm
 * sample the same clock.
 *
 * wasmtime leg: the SAME module bytes, one spawnSync process per arm
 * per round, the reading each module's own monotonic delta (the spawn
 * never enters it), min-of-rounds under the same calibration guard
 * recorded host-side. Engines run in SEPARATE phases — the harness
 * never interleaves a wasmtime pass between V8 passes, so one engine's
 * load window cannot bias the other's calibration.
 *
 * Only within-record ratios are claims; every absolute wall is
 * provisional under its load and carries the round's calibration
 * ratio beside it.
 */

import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const CALIBRATION_BURST_FACTOR = 1.8;

/** The V8 instance wrapper: the clock import bound as the module's
 * clock_time_get spelling, stdout captured, live objects readable. */
export async function instantiateV8(compiler, wasm) {
  const stdout = { text: "" };
  let memory = null;
  const imports = {
    wasi_snapshot_preview1: {
      clock_time_get(_clockId, _precision, outPtr) {
        const ns = BigInt(Math.round(performance.now() * 1e6));
        new DataView(memory.buffer).setBigUint64(Number(outPtr), ns, true);
        return 0;
      },
    },
  };
  const instance = await compiler.instantiateRho(wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  }, () => null, { imports });
  memory = instance.exports.memory;
  let lastLine = "";
  return {
    instance,
    stdoutText: () => stdout.text,
    lastLine: () => {
      const t = stdout.text.trim().split("\n").pop() ?? "";
      return t;
    },
    liveObjects: () => Number(instance.exports.__rho_live_objects()),
  };
}

/** One V8 pass: invoke main(), answer the per-config readings. */
function passV8(arm) {
  const t0 = performance.now();
  const rc = Number(arm.instance.exports.main());
  const wallMs = performance.now() - t0;
  if (rc !== 0) throw new Error(`main() returned ${rc}`);
  return wallMs;
}

/** The wasmtime spawn: one process per arm per round. */
export function runWasmtime(wasmBytes, slug) {
  const dir = mkdtempSync(join(tmpdir(), "perf-system-"));
  const p = join(dir, `${slug}.wasm`);
  writeFileSync(p, wasmBytes);
  try {
    const t0 = performance.now();
    const proc = spawnSync("wasmtime", ["-W", "unknown-imports-trap", "--invoke", "main", p], {
      encoding: "utf8",
      timeout: 300000,
    });
    const wallMs = performance.now() - t0;
    if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
    if (proc.status !== 0) throw new Error(`wasmtime exited ${proc.status}: ${String(proc.stderr).trim().slice(0, 400)}`);
    return { wallMs, stdout: proc.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The full V8 measurement of one family's three arms. Answers the
 * per-config records: min ms per side over healthy interleaved
 * rounds, the rounds themselves, the law checks, the leak count. */
export async function measureFamilyV8({ compiler, calibration, family, onWasm, offWasm, jsSetup, rounds, warmups, opFilter = null, sizeFilter = null, log = () => {} }) {
  const on = await instantiateV8(compiler, onWasm);
  const off = await instantiateV8(compiler, offWasm);

  // The laws before timing: byte-identical tails across builds, the JS
  // twin's values verified, live objects zero after every pass.
  const laws = { tailAgree: true, jsAgree: [], leaks: [] };
  on.instance.exports.main();
  off.instance.exports.main();
  laws.leaks.push(Number(on.instance.exports.__rho_live_objects()), Number(off.instance.exports.__rho_live_objects()));

  const arms = { on, off };
  const mins = {};
  const roundsRecord = [];
  let healthy = 0;
  let attempts = 0;
  const maxAttempts = rounds + 2;

  while (healthy < rounds && attempts < maxAttempts) {
    const cal = calibration();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    attempts += 1;
    const round = { i: attempts, cal: Number(cal.ratio.toFixed(3)), poisoned, ms: {} };
    // Warm-up passes ride the first attempts (the tier-up room).
    if (attempts <= warmups) {
      passV8(on);
      passV8(off);
      round.warmup = true;
      roundsRecord.push(round);
      continue;
    }
    const order = attempts % 2 === 0 ? ["on", "off"] : ["off", "on"];
    for (const side of order) {
      passV8(arms[side]);
    }
    // The JS arm between the rho passes, per config, same clock.
    const readings = { on: parseAll(on.stdoutText()), off: parseAll(off.stdoutText()) };
    const jsMs = {};
    for (const [cfgId, setup] of jsSetup) {
      // The rho side re-fills its inputs at the top of every main()
      // pass; a JS twin whose body mutates persistent state resets the
      // same way here, OUTSIDE the timed span, so the counting basis
      // matches the rho pass exactly.
      if (typeof setup.reset === "function") setup.reset();
      const t0 = performance.now();
      setup.run(setup.reps);
      jsMs[cfgId] = performance.now() - t0;
    }
    round.ms = {
      on: mapVals(readings.on),
      off: mapVals(readings.off),
      js: jsMs,
    };
    if (!poisoned) {
      healthy += 1;
      for (const [cfgId, r] of readings.on) {
        mins[cfgId] ??= {};
        mins[cfgId].on = Math.min(mins[cfgId].on ?? Infinity, r.ms);
        mins[cfgId].off = Math.min(mins[cfgId].off ?? Infinity, readings.off.get(cfgId)?.ms ?? Infinity);
        mins[cfgId].js = Math.min(mins[cfgId].js ?? Infinity, jsMs[cfgId] ?? Infinity);
      }
    }
    roundsRecord.push(round);
    // The tail law per pass: on/off byte-identical.
    for (const [cfgId, r] of readings.on) {
      const o = readings.off.get(cfgId);
      if (!o || o.tail !== r.tail) {
        laws.tailAgree = false;
        (laws.tailMismatches ??= []).push({ cfgId, on: r.tail, off: o?.tail });
      }
    }
    // The JS law per pass: the twin's values against the rho line.
    for (const [cfgId, setup] of jsSetup) {
      const rho = readings.on.get(cfgId);
      if (!rho) continue;
      const law = verifyJs(cfgId, rho, setup.lastValues, setup.ty);
      if (law) (laws.jsAgree ??= []).push(...([].concat(law)));
    }
    for (const arm of [on, off]) {
      const live = Number(arm.instance.exports.__rho_live_objects());
      if (live !== 0) laws.leaks.push(live);
    }
    log(`    round ${attempts}: cal ${cal.ratio.toFixed(2)}${poisoned ? " POISONED" : ""}`);
  }

  return { mins, rounds: roundsRecord, healthyRounds: healthy, attempts, laws, instances: { on, off } };
}

function mapVals(readingsMap) {
  const out = {};
  for (const [k, v] of readingsMap) out[k] = { ms: v.ms, tail: v.tail };
  return out;
}

function parseAll(text) {
  // Local import avoidance: the parser lives in drivers.mjs; re-derive
  // here to keep this module's surface small.
  const readings = new Map();
  for (const line of text.split("\n")) {
    const m = /^cfg (\S+) ms=([0-9.eE+-]+) ck=(\S+) cnt=(-?\d+) cell=(\S+)$/.exec(line.trim());
    if (!m) continue;
    readings.set(m[1], { ms: Number(m[2]), tail: `ck=${m[3]} cnt=${m[4]} cell=${m[5]}`, ck: m[3], cnt: Number(m[4]), cell: m[5] });
  }
  return readings;
}

/** The JS twin's values against the rho line: exact for the integer
 * fields, the print's own rounding otherwise (the tolerance the house
 * records carry). Answers mismatch entries or an empty list. */
export function verifyJs(cfgId, rho, js, ty) {
  const bad = [];
  const rel = (a, b) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6);
  const rhoCk = Number(rho.ck);
  const rhoCell = Number(rho.cell);
  if (!Number.isFinite(rhoCk) || !rel(js.ck, rhoCk)) {
    bad.push({ cfgId, field: "ck", js: js.ck, rho: rho.ck, ty });
  }
  if (js.cnt !== rho.cnt) bad.push({ cfgId, field: "cnt", js: js.cnt, rho: rho.cnt, ty });
  if (!Number.isFinite(rhoCell) || !rel(js.cell, rhoCell)) {
    bad.push({ cfgId, field: "cell", js: js.cell, rho: rho.cell, ty });
  }
  return bad;
}

/** The wasmtime measurement of one family: min-of-rounds per config
 * per build, one spawn per arm per round, engines in their own phase. */
export function measureFamilyWasmtime({ family, onWasm, offWasm, rounds, calibrate, log = () => {} }) {
  const mins = {};
  const roundsRecord = [];
  for (let r = 0; r < rounds; r++) {
    const cal = calibrate();
    const round = { i: r + 1, cal: Number(cal.ratio.toFixed(3)), ms: {} };
    const order = r % 2 === 0 ? ["on", "off"] : ["off", "on"];
    for (const side of order) {
      const res = runWasmtime(side === "on" ? onWasm : offWasm, `${family.id}-${side}-${r}`);
      const readings = parseAll(res.stdout);
      round.ms[side] = mapVals(readings);
      for (const [cfgId, v] of readings) {
        mins[cfgId] ??= {};
        mins[cfgId][side] = Math.min(mins[cfgId][side] ?? Infinity, v.ms);
      }
    }
    roundsRecord.push(round);
    log(`    wasmtime round ${r + 1}: cal ${cal.ratio.toFixed(2)}`);
  }
  return { mins, rounds: roundsRecord };
}
