// Engines lane (wave-3 candidate 5): run the lab kernel .wasm modules under
// any JS engine that exposes the WHATWG WebAssembly + basic Node shims
// (node/V8, bun/JSC). This is NOT the committed lab runner (lab/run.mjs, V8
// only); it reuses the same compiled modules, the same goldens from
// lab/results/baseline.json, and the same "checksum line inside timed main"
// unit. Wall numbers here are provisional: the machine was contended —
// the load average is printed beside every time.
//
// Usage: node kernel-driver.mjs <dir-with-wasms> [runs]
//   runs: best-of-N after warmups (default 3 best-of like the wasmtime column)

import { readFileSync } from "node:fs";
import { loadavg } from "node:os";

const GOLDENS = {
  mandel: "99989452",
  fir: "4483884111405158",
  luma: "5266964821",
  fnv: "4282374358021653509",
};

// Minimal WASI preview1 shim: exactly the two imports rho modules make
// (fd_write, proc_exit — verified with wasm-objdump on all four kernels).
function makeWasi() {
  const out = [];
  return {
    stdout: () => Buffer.from(out.join(""), "utf8"),
    wasi_snapshot_preview1: {
      fd_write(fd, iovs, iovsLen, nwrittenPtr) {
        const view = new DataView(instance.exports.memory.buffer);
        let written = 0;
        const chunks = [];
        for (let i = 0; i < iovsLen; i++) {
          const ptr = view.getUint32(iovs + i * 8, true);
          const len = view.getUint32(iovs + i * 8 + 4, true);
          const bytes = new Uint8Array(instance.exports.memory.buffer, ptr, len);
          chunks.push(String.fromCharCode(...bytes));
          written += len;
        }
        out.push(chunks.join(""));
        view.setUint32(nwrittenPtr, written, true);
        return 0;
      },
      proc_exit(code) {
        throw new Error(`proc_exit(${code})`);
      },
    },
  };
}

let instance;
const dir = process.argv[2] ?? ".";
const bestOf = Number(process.argv[3] ?? 3);
const label = `${process.execPath.split("/").pop()} ${process.version}` +
  (process.isBun ? ` (bun ${process.versions.bun ?? ""})` : process.versions.jsc ? " (jsc)" : "");

console.log(`engine: ${label}`);
for (const [kernel, golden] of Object.entries(GOLDENS)) {
  const bytes = readFileSync(`${dir}/${kernel}.wasm`);
  const wasi = makeWasi();
  const mod = new WebAssembly.Module(bytes);
  instance = new WebAssembly.Instance(mod, { wasi_snapshot_preview1: wasi.wasi_snapshot_preview1 });
  const times = [];
  let stdout = "";
  try {
    for (let i = 0; i < bestOf + 1; i++) {
      const t0 = performance.now();
      instance.exports.main();
      const t1 = performance.now();
      stdout = wasi.stdout().toString().trim();
      if (i >= 1) times.push(t1 - t0); // first call is the warm-up
      if (i === 0) {
        if (stdout !== `checksum ${golden}`) {
          console.log(`${kernel}: FAIL got "${stdout}" want "checksum ${golden}"`);
        } else {
          console.log(`${kernel}: checksum OK (${stdout})`);
        }
      }
    }
  } catch (e) {
    console.log(`${kernel}: THREW ${e.name}: ${e.message}`);
    continue;
  }
  times.sort((a, b) => a - b);
  const best = times[0];
  console.log(
    `${kernel}: best of ${times.length} = ${best.toFixed(2)} ms ` +
    `[PROVISIONAL, loadavg ${loadavg().map((x) => x.toFixed(2)).join("/")}]`,
  );
}
