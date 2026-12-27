/**
 * The host-boundary record: a large array in and out of the module by
 * copy and by zero-copy view, measured over the module's own ABI surface
 * (the exported functions a `#[export]` module carries: `rho_abi_alloc`/
 * `rho_abi_free`, the 24-byte array object with the length at +12, the
 * capacity at +16 and the INDIRECT data pointer at +20 — the payload is
 * its own raw block the pointer names, never the bytes at +24).
 *
 * The arms (the boundary's four directions plus the view-write cost):
 *   in-copy    — the host's own Float32Array crosses: the bulk `set()`
 *                through a view over the array's data rides the timed
 *                region beside the module call (what every glue build
 *                pays for an array parameter today). The alloc door and
 *                any earlier writes ride outside timing.
 *   in-view    — the data already lives in linear memory (the producer's
 *                fill below runs outside timing); the timed crossing is
 *                the module call alone — the zero-copy direction's cost.
 *   view-write — what the producer pass costs when it is the measured
 *                thing: the alloc door and the write through the view,
 *                plus the call that keeps the exactness law uniform.
 *   out-copy   — the module answers an array; the host copies it out into
 *                a fresh JS-owned Float32Array and releases the root.
 *   out-view   — the host constructs a Float32Array VIEW over the answer's
 *                data and reads through it (zero copy), then releases.
 *
 * The ownership law the arms obey: a rich parameter is the CALLEE's from
 * the call on — the boundary trampoline takes it at strong RC 1 and the
 * callee's frame releases it (spec/abi.md's composite law: a parameter
 * object needs no host-side free). So every pass into `total` hands over
 * a FRESH array, no arm ever re-passes a pointer it already gave the
 * module, and the live-objects counter reads 0 after the arms without a
 * manual release on the in arms' side.
 *
 * The view law: every view is built from the data pointer the object's
 * header carries, and built fresh after every allocation — `rho_abi_alloc`
 * may grow the linear memory and detach every earlier view (the runtime's
 * walk law), and the payload's address is the pointer at +20, not +24.
 *
 * V8 only — the boundary is a host-language shape (the JS host's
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
 * INDIRECT data pointer at +20 — the payload block's own address. */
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

  // The view helper: fresh per call, over the header's data pointer (the
  // alloc doors may grow the memory and detach every earlier view; the
  // payload sits where +20 names, never at +24).
  const viewOf = (ptr) => {
    const { len, data } = arrayHeader(memory, ptr);
    return new Float32Array(memory.buffer, data, len);
  };

  // The host-owned source the copy-in arm crosses (filled once, outside
  // every timed region).
  const hostSource = new Float32Array(size).fill(1.25);

  const arms = {
    "in-copy": () => {
      const p = alloc(size, 10); // 10 = the Array[f32] boundary kind
      const t0 = performance.now();
      viewOf(p).set(hostSource);
      const s = total(p);
      const ms = performance.now() - t0;
      return { ms, s };
    },
    "in-view": () => {
      const p = alloc(size, 10);
      const v = viewOf(p);
      for (let i = 0; i < size; i++) {
        v[i] = 1.25;
      }
      const t0 = performance.now();
      const s = total(p);
      const ms = performance.now() - t0;
      return { ms, s };
    },
    "view-write": () => {
      const t0 = performance.now();
      const p = alloc(size, 10);
      const v = viewOf(p);
      for (let i = 0; i < size; i++) {
        v[i] = 1.25;
      }
      const s = total(p);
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

  // The exactness law: `total` sums len cells of 1.25 — exact in f32 at
  // both sizes (every partial sum stays under 2^24) — so the in arms'
  // expected reading is arithmetic; the out arms sample the answer
  // strided (4096 reads) and their expected reading is the sample count
  // times the fill. A divergent reading is a bug (a view over the wrong
  // bytes, a double release), never a rounding story.
  const expected = Math.fround(size * 1.25);
  const stride = Math.max(1, size >> 12);
  const samples = Math.ceil(size / stride);
  const expectedSampled = Math.fround(samples * 1.25);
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
    throw new Error(`boundary: ${live} live objects after the arms (the in arms' arrays are the callee's; the answer roots were freed)`);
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
    note: "the crossing deltas: in-copy's wall minus in-view's reads the bulk-set crossing of 4 bytes per cell (both arms carry the alloc door and the producer's writes outside timing; in-copy's timed region is the bulk set beside the module call, in-view's is the call alone); view-write's wall is the whole producer pass a zero-copy consumer replaces a JS-owned buffer with; out-copy's minus out-view's reads the copy-out the default boundary answer pays. The ownership law: every pass into the module hands over a fresh array (a rich parameter is the callee's from the call on), so no arm re-passes a pointer it already gave the module. The walls are V8 walls in one process, min of rounds — machine-readable only, never a prose guarantee",
  };
}
