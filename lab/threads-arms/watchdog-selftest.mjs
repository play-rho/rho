// The watchdog's own self-test scene: boots the gate's exact wiring
// (the compiled lab driver, the shared memory, the db base, the watchdog
// worker) and then parks the main thread on the region's sequence cell —
// a wedge planted by construction, nobody ever advances the seq. The
// fixed watchdog answers within its 10s freeze window: the protocol dump
// lands on stderr (synchronously, before the kill) and the WHOLE process
// dies by SIGKILL — the named death the wedge law promises. The spawn
// pin in tools/threads-arm-gate.test.mjs holds this scene to its death:
// a watchdog that merely exits its own worker (the pre-fix bug) leaves
// this process parked past the pin's outer timeout, which is exactly
// what the pin refuses.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { compileProject, readSharedMemoryImport } from "../../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "../../tools/import-resolver.mjs";

const rootDir = fileURLToPath(new URL("../../", import.meta.url));
const DRIVER = join(rootDir, "lab", "threads-arms", "axpy.rho");
const WATCHDOG = join(rootDir, "lab", "threads-arms", "watchdog.mjs");

const source = readFileSync(DRIVER, "utf8");
const compiled = compileProject(source, {
  path: DRIVER,
  resolve: diskResolver(),
  scopes: stdScopes(join(rootDir, "lab", "threads-arms")),
  build: { features: ["threads", "simd"], sharedRegionBytes: 16777216, maxPages: 512 },
});
if (compiled.result.ok !== true) {
  console.error(`selftest: the lab driver failed to compile: ${compiled.result.diagnostics.map((d) => d.message).join("; ")}`);
  process.exit(3);
}
const bytes = compiled.result.wasm;
const limits = readSharedMemoryImport(bytes);
const memory = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });
const mod = await WebAssembly.compile(bytes);
const instance = new WebAssembly.Instance(mod, {
  rho: { memory },
  wasi_snapshot_preview1: {
    proc_exit: (code) => {
      throw new Error(`procExit ${code}`);
    },
    fd_write: () => 0,
    fd_read: () => 8,
  },
});
const db = Number(instance.exports.dbBase());
new Worker(WATCHDOG, { workerData: { memory, db } });

// The planted wedge: the seq cell (db + 64) freezes the moment this
// process stops touching it — nobody else is driving. Park the main
// thread beside it (the aligned mode cell, exactly the way benchRun
// parks during a pooled arm); only the watchdog's force-exit can end
// the process now.
const park = new Int32Array(memory.buffer, 0, 1);
const current = Atomics.load(park, 0);
Atomics.wait(park, 0, current);
// Not reached while the watchdog lives: the park ends only by the kill.
console.error("selftest: the park ended without the watchdog — the watchdog did not fire");
process.exit(5);
