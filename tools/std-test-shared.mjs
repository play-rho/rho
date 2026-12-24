// The shared drivers and oracles for the std library tests: every
// std-tests-*.test.mjs file compiles
// and runs its drivers through the real pipeline (multi-file projects
// importing the std sources and the @rho-libs packages through the full
// package dependency table — a driver's `import "binary/codec";` routes
// exactly the way a manifest project's does), runs them in wasm, and
// checks the results from the Node side. The group files import these
// helpers by name; the
// float-spelling and alpha-compositing oracles at the bottom serve
// several groups (rhoFloat backs f32str and the font/parse/scale pins,
// the alpha twins back both image and design).

import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { loadGateSkip } from "./load-gate.mjs";
import { describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
  rhoClockGroupFor,
} from "../packages/compiler/dist/src/index.js";

// The load gate (tools/load-gate.mjs): one pre-flight per test file, paid
// when the file's child process loads this module. The driver describes
// ride `gatedDescribe` so a saturated machine skips the compile-and-run
// storms with a named line instead of killing the runner; the pure file
// censuses stay on plain `describe` — they spawn nothing.
export const loadSkip = loadGateSkip();

export const gatedDescribe = (name, fn) => describe(name, { skip: loadSkip }, fn);

export const root = fileURLToPath(new URL("../", import.meta.url));
// The canonical homes: @play-rho/std's source root (packages/std/src) and
// the std test drivers' directory beside it (packages/std/tests) — the
// trees the package's rho.toml declares, the root `std/` copy retired.
export const stdDir = join(root, "packages", "std", "src");
export const testsDir = join(root, "packages", "std", "tests");

/**
 * The poll tier's blocking wait, the shared driver runner's own shim — the
 * process host binds the wait unconditionally, exactly the way `rho run`
 * does (a Node main thread may spend this one synchronous block; a browser
 * page cannot, and binds no shim instead). One shared-array word
 * `Atomics.wait` sleeps on; the subscriptions are walked in order (each 48
 * bytes: userdata u64@0, tag u8@8, the clock union at 16 — the timeout u64
 * ns at 24); an fd subscription answers ready immediately, the clock
 * subscriptions block ONCE for the earliest timeout, and every
 * subscription then writes its event record (32 bytes: userdata u64@0,
 * errno u16@8, type u8@10, the fd payload at 16) answering errno 0. The
 * memory box is filled between instantiate and the first main call — the
 * only moment a shim's calls can arrive. The spans the drivers ask for are
 * test-sized (tens of milliseconds), the ceiling keeping a saturating span
 * inside the wait's range.
 */
export function pollOneoffShim(memoryBox) {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  return function poll_oneoff(inPtr, outPtr, nsubs, nevents) {
    if (memoryBox.memory === undefined) return 8;
    const view = new DataView(memoryBox.memory.buffer);
    const size = memoryBox.memory.buffer.byteLength;
    if (inPtr < 0 || nsubs < 0 || nsubs > 4096 || inPtr + nsubs * 48 > size) return 28;
    if (outPtr < 0 || outPtr + nsubs * 32 > size) return 28;
    let clockNs = -1n;
    for (let i = 0; i < nsubs; i++) {
      const sub = inPtr + i * 48;
      if (view.getUint8(sub + 8) === 1) {
        const ns = view.getBigUint64(sub + 24, true);
        if (clockNs < 0n || ns < clockNs) clockNs = ns;
      }
    }
    if (clockNs > 0n) {
      let ms = Math.ceil(Number(clockNs) / 1e6);
      if (ms > 2147483647) ms = 2147483647;
      while (Atomics.wait(cell, 0, 0, ms) === "ok") {
        // A wake nobody could have sent: the floor is re-served whole.
      }
    }
    for (let i = 0; i < nsubs; i++) {
      const sub = inPtr + i * 48;
      const ev = outPtr + i * 32;
      view.setBigUint64(ev, view.getBigUint64(sub, true), true);
      const tag = view.getUint8(sub + 8);
      view.setUint16(ev + 8, 0, true);
      view.setUint8(ev + 10, tag);
      if (tag !== 1) view.setBigUint64(ev + 16, 0n, true);
    }
    view.setUint32(nevents, nsubs, true);
    return 0;
  };
}

/**
 * Compile + run one driver (or generated source) through the real pipeline.
 * `withClock` binds the built-in host clock (`rhoClockGroupFor` — the exact
 * `rho_clock` group the wasm declares) for the drivers whose units read it;
 * every other driver instantiates from the plain shim, exactly as before.
 * The poll tier's wait binds unconditionally (the process host's own law —
 * `rho run`'s), so a driver calling `clock.sleep` runs here as it runs
 * there. `extraOpts` merges additional instantiateRho options; its
 * `imports` MERGE over the runner's groups (a namespace the extra object
 * spells wins its own functions back), so a driver may bind the clock and
 * a second group in one run.
 */
export async function runDriver(source, entryPath, withClock = false, extraOpts = undefined) {
  const project = compileProject(source, {
    path: entryPath,
    scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  const clockImports = withClock ? rhoClockGroupFor(project.result.wasm) : undefined;
  const pollMemory = { memory: undefined };
  const mergedImports = {
    ...clockImports,
    ...extraOpts?.imports,
    wasi_snapshot_preview1: {
      poll_oneoff: pollOneoffShim(pollMemory),
      ...extraOpts?.imports?.wasi_snapshot_preview1,
    },
  };
  const opts = { ...extraOpts, imports: mergedImports };
  const stdout = { text: "" };
  const instance = await instantiateRho(
    project.result.wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    },
    undefined,
    opts,
  );
  pollMemory.memory = instance.exports.memory;
  instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
  return stdout.text;
}

export function driverLines(name, withClock = false, extraOpts = undefined) {
  return runDriver(readFileSync(join(testsDir, name), "utf8"), join(testsDir, name), withClock, extraOpts);
}

/**
 * The std/test suite drivers (the exit-code style): a `std/tests/*.rho`
 * program whose in-code `std/test` checks pin the unit's laws, judged by
 * its run's exit status. Compiles under the std tests' resolver, asserts
 * the compile and the RC balance, runs `main` once, and answers
 * `{ rc, live, stdout, source }` — rc 0 only when every check passed,
 * live the leak census the caller pins at 0.
 */
export async function suiteDriver(name) {
  const source = readFileSync(join(testsDir, name), "utf8");
  const project = compileProject(source, {
    path: join(testsDir, name),
    scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  const stdout = { text: "" };
  const instance = await instantiateRho(
    project.result.wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    },
  );
  const rc = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { rc, live, stdout: stdout.text, source };
}

/** rho's float printing is the shortest round-trip form; parse it back. */
export function toNum(line) {
  if (line === "inf") return Infinity;
  if (line === "-inf") return -Infinity;
  if (line === "nan") return NaN;
  return Number(line);
}

const f64 = new Float64Array(2);
const u32 = new Uint32Array(f64.buffer);
export function toBits(v) {
  f64[0] = v;
  return (BigInt(u32[1] >>> 0) << 32n) | BigInt(u32[0] >>> 0);
}
/** ulp distance between two doubles (0 when identical incl. signed zeros). */
export function ulpDiff(a, b) {
  if (Object.is(a, b)) return 0;
  if (a !== a && b !== b) return 0;
  if (a === 0 && b === 0) return 0;
  let ba = toBits(a);
  let bb = toBits(b);
  if (ba < 0n) ba = -ba;
  if (bb < 0n) bb = -bb;
  return Number(ba > bb ? ba - bb : bb - ba);
}

// Deterministic LCG so the seeded grids never flake.
export function makeRandom(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x80000000;
  };
}


// The alpha laws' JS twins (the exact integer model the compositor runs):
// round-half-up quantize, the (a*b + 127) / 255 compose, and the one
// source-over channel step.
export const jsAlphaOf = (op) => Math.trunc(op * 255 + 0.5);
export const jsCombineAlpha = (a, b) => Math.floor((a * b + 127) / 255);
export const jsBlendChannel = (s, d, ea) => Math.floor((s * ea + d * (255 - ea) + 127) / 255);

// rho's f32 printer answers the shortest decimal that reads back as the
// same f32; this reproduces that spelling from the f64 view of the value
// (String() of the f64 alone would carry f32-invisible digits).
export function f32str(v) {
  const f = Math.fround(v);
  for (let p = 1; p <= 9; p++) {
    const s = f.toPrecision(p);
    if (Math.fround(Number(s)) === f) {
      return rhoFloat(Number(s));
    }
  }
  return rhoFloat(f);
}

// rho's float text — the compiler's fmt_float law: shortest round-trip
// digits; an integral value spells with a trailing ".0"; the scientific
// layout d[.ddd]e[-]exp (no '+', no zero padding) takes over when the
// decimal exponent of the leading digit sits below -4 or at 16 and
// beyond. The JS shortest form agrees digit for digit except in
// exponent territory, which the expansion below unwinds into plain
// digits before the layout law re-applies.
export function rhoFloat(v) {
  if (Object.is(v, -0)) return "-0.0";
  if (v === 0) return "0.0";
  let s = String(v);
  if (s.includes("e")) {
    const m = s.match(/^(-?)(\d+\.?\d*)e([+-])(\d+)$/);
    const digits = m[2].replace(".", "");
    const dotAt = m[2].indexOf(".");
    const frac = dotAt < 0 ? 0 : m[2].length - dotAt - 1;
    // The value is `digits` × 10^k: the mantissa's own point rides in
    // the exponent, and the plain spelling places all -k digits after
    // the point when k is negative (the old spelling dropped the
    // mantissa's width here — 6.626e-34 spelled as 6.626e-37).
    const k = Number(m[4]) * (m[3] === "+" ? 1 : -1) - frac;
    const body = k >= 0 ? digits + "0".repeat(k) : "0." + "0".repeat(-k - digits.length) + digits;
    s = m[1] + body;
  }
  const neg = s.startsWith("-");
  const body = neg ? s.slice(1) : s;
  const dot = body.indexOf(".");
  let digits;
  let exp;
  if (dot < 0) {
    digits = body;
    exp = body.length - 1;
  } else if (body.startsWith("0.")) {
    const stripped = body.slice(2).replace(/^0+/, "");
    exp = -1 - (body.length - 2 - stripped.length);
    digits = stripped;
  } else {
    digits = body.replace(".", "");
    exp = body.slice(0, dot).length - 1;
  }
  if (exp >= 16 || exp < -4) {
    let mant = digits.replace(/0+$/, "");
    if (mant.length === 0) mant = "0";
    const head = mant.length === 1 ? mant : `${mant[0]}.${mant.slice(1)}`;
    return `${neg ? "-" : ""}${head}e${exp}`;
  }
  // Fixed layout from digits + decimal exponent: the point sits after
  // exp+1 digits; the value is integral when every digit is left of it.
  let text;
  if (exp < 0) {
    text = `0.${"0".repeat(-exp - 1)}${digits}`;
  } else if (digits.length > exp + 1) {
    text = `${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`;
  } else {
    text = digits + "0".repeat(exp + 1 - digits.length);
  }
  return (neg ? "-" : "") + text + (text.includes(".") ? "" : ".0");
}
