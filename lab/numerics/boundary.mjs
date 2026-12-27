/**
 * The host-boundary record: a large array in and out of the module by
 * copy and by zero-copy view, measured over the module's own ABI surface
 * (the exported functions a `#[export]` module carries: `rho_abi_alloc`/
 * `rho_abi_free`, the 24-byte array object with the length at +12 and the
 * data pointer at +20 — the layout spec/abi.md spells).
 *
 * The arms (the boundary's four directions plus the view-write cost):
 *   in-copy   — the host's own Float32Array crosses: one alloc door, one
 *               bulk `set()` through a staging view, then the module call
 *               reads it (what every glue build pays for an array
 *               parameter today).
 *   in-view   — the data already lives in linear memory (a producer
 *               wrote it through a view earlier); the crossing is the
 *               module call alone — the zero-copy direction's cost.
 *   view-write — what that producer pass pays: the JS loop writing
 *               through a view over linear memory (no JS-owned buffer
 *               exists in this direction).
 *   out-copy  — the module answers an array; the host copies it out into
 *               a fresh JS-owned Float32Array and releases the root.
 *   out-view  — the host constructs a Float32Array VIEW over the answer's
 *               data and reads through it (zero copy), then releases.
 *
 * The law the record states: a view wraps the module's own memory — the
 * borrow ends at `rho_abi_free`, and a host that keeps a view past the
 * free reads freed bytes. The copy directions are the price of
 * host-owned data today; the view directions are what `[web.views]`
 * buys. V8 only — the boundary is a host-language shape (the JS host's
 * TypedArrays over the module's linear memory); a wasmtime host would
 * measure its own ABI, a different record. Live objects must read 0
 * after every arm.
 */

import { performance } from "node:perf_hooks";

const BOUNDARY_PROGRAM = `
#[export]
pub fn fill(n: i32, v: f32) -> Array[f32] {
  let mut a: Array[f32] = Array.new(n, v);
  a
}

#[export]
pub fn total(a: Array[f32]) -> f32 {
  let n = a.len();
  let mut s: f32 = 0.0;
  let mut i = 0;
  while i < n {
    s += a[i];
    i += 1;
  }
  s
}
`;

/** The array object's layout (spec/abi.md's chapter): len at +12, the
 * data pointer at +20. */
function arrayHeader(memory, ptr) {
  const dv = new DataView(memory.buffer);
  return { len: dv.getUint32(ptr + 12, true), data: dv.getUint32(ptr + 20, true) };
}

/**
 * Take the boundary record for one size. Returns the arms' min-of-rounds
 * walls, the checksum agreement, and the live-objects law's reading.
 */
export async function takeBoundary({ size = 1 << 20, rounds = 3, warmups = 2 } = {}) {
  const { compiler, compileDriver } = await import("./harness.mjs");
  const wasm = compileDriver(BOUNDARY_PROGRAM, `boundary-${size}`);
  const stdout = { text: "" };
  const instance = await compiler.instantiateRho(wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const memory = instance.exports.memory;
  const alloc = instance.exports.rho_abi_alloc;
  const free = instance.exports.rho_abi_free;
  const fill = instance.exports.fill;
  const total = instance.exports.total;
  const liveObjects = instance.exports.__rho_live_objects;

  // The resident buffer the view arms read (allocated once outside the
  // timed regions; its producer write is the separate view-write arm).
  const resident = alloc(size, 10);
  const residentView = new Float32Array(memory.buffer, resident + 24, size);
  residentView.fill(1.25);

  // The host-owned source the copy-in arm crosses (filled once, outside).
  const hostSource = new Float32Array(size).fill(1.25);

  const arms = {
    "in-copy": () => {
      const t0 = performance.now();
      const p = alloc(size, 10);
      new Float32Array(memory.buffer, p + 24, size).set(hostSource);
      const s = total(p);
      const ms = performance.now() - t0;
      return { ms, s };
    },
    "in-view": () => {
      const t0 = performance.now();
      const s = total(resident);
      const ms = performance.now() - t0;
      return { ms, s };
    },
    "view-write": () => {
      const t0 = performance.now();
      const v = new Float32Array(memory.buffer, resident + 24, size);
      for (let i = 0; i < size; i++) {
        v[i] = 1.25;
      }
      const s = total(resident);
      const ms = performance.now() - t0;
      return { ms, s };
    },
    "out-copy": () => {
      const t0 = performance.now();
      const p = fill(size, 1.25);
      const { len, data } = arrayHeader(memory, p);
      const out = new Float32Array(len);
      out.set(new Float32Array(memory.buffer, data, len));
      free(p);
      const ms = performance.now() - t0;
      let s = 0;
      for (let i = 0; i < len; i += Math.max(1, len >> 12)) {
        s += out[i];
      }
      return { ms, s };
    },
    "out-view": () => {
      const t0 = performance.now();
      const p = fill(size, 1.25);
      const { len, data } = arrayHeader(memory, p);
      const view = new Float32Array(memory.buffer, data, len);
      let s = 0;
      for (let i = 0; i < len; i += Math.max(1, len >> 12)) {
        s += view[i];
      }
      free(p);
      const ms = performance.now() - t0;
      return { ms, s };
    },
  };

  // The exactness law: the in arms read the module's own total over the
  // same fill; the out arms sample the answer strided (4096 reads), so
  // their expected reading is the sample count times the fill.
  const expected = total(resident);
  const stride = Math.max(1, size >> 12);
  const samples = Math.ceil(size / stride);
  const expectedSampled = samples * 1.25;
  const mins = {};
  for (const [name, run] of Object.entries(arms)) {
    const want = name.startsWith("out") ? expectedSampled : expected;
    for (let w = 0; w < warmups; w++) run();
    mins[name] = Infinity;
    for (let r = 0; r < rounds; r++) {
      const { ms, s } = run();
      mins[name] = Math.min(mins[name], ms);
      if (Math.abs(s - want) > Math.abs(want) * 1e-6) {
        throw new Error(`boundary/${name}: the arm's scalar reading disagrees — ${s} vs ${want}`);
      }
    }
  }
  const live = liveObjects();
  if (live !== 0) {
    throw new Error(`boundary: ${live} live objects after the arms (the parameter objects are the module's to release; the answer roots were freed)`);
  }
  free(resident);
  if (liveObjects() !== 0) {
    throw new Error(`boundary: the resident buffer's release left ${liveObjects()} live objects`);
  }
  return {
    size,
    arms: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(4))])),
    rounds,
    checksum: expected,
  };
}

/** The whole boundary record: the sizes the record carries (the 4 MiB
 * bulk and the 4096 small shape where the crossing is the whole cost). */
export async function takeBoundaryRecord({ skip = false } = {}) {
  if (skip) {
    return { skipped: true, reason: "--skip-boundary" };
  }
  const sizes = [1 << 20, 4096];
  const configs = {};
  for (const size of sizes) {
    configs[`boundary-${size}`] = await takeBoundary({ size });
  }
  return {
    sizes: configs,
    note: "the crossing deltas: in-copy's wall minus in-view's reads the bulk-set crossing of 4 bytes per cell; view-write's wall is the producer pass a zero-copy consumer replaces a JS-owned buffer with; out-copy's minus out-view's reads the copy-out the default boundary answer pays. The walls are V8 walls in one process, min of rounds — machine-readable only, never a prose guarantee",
  };
}
