// The arms harness's hang watchdog (run.mjs spawns it when
// RHO_ARMS_WATCHDOG is set; tools/threads-arm-gate.test.mjs boots it on
// every gate run): polls the region's sequence cell; frozen for 10s, it
// dumps the protocol cells to stderr and force-exits — the diagnosis
// harness for a wasm-level deadlock the synchronously-blocked main thread
// cannot report itself.
//
// The force-exit is process.kill(process.pid, "SIGKILL"), never
// process.exit(): inside a worker_threads worker process.exit(9)
// terminates only THIS worker — the parked main thread the watchdog
// exists to rescue keeps waiting, and the suite hangs silently past the
// "named death" the dump promises (the gate's own wedge history: the
// worker died with code 9, the process stayed). The dump rides
// fs.writeSync(2, ...) so it lands before the SIGKILL; console.error
// from a worker drains asynchronously and can be cut off by the kill.
import { workerData } from "node:worker_threads";
import { writeSync } from "node:fs";

const { memory, db } = workerData;
const dv = () => new DataView(memory.buffer);
let last = dv().getInt32(db + 64, true);
let lastChange = Date.now();
const tick = setInterval(() => {
  const now = dv().getInt32(db + 64, true);
  if (now !== last) {
    last = now;
    lastChange = Date.now();
    return;
  }
  if (Date.now() - lastChange > 10000) {
    clearInterval(tick);
    const dump = {};
    for (const [name, off] of [["mode", 0], ["n", 4], ["x", 8], ["y", 12], ["gen", 16], ["v0", 24], ["v1", 28], ["setup", 60], ["seq", 64], ["woke0", 68], ["woke1", 72], ["mismatch", 76]]) {
      dump[name] = dv().getInt32(db + off, true);
    }
    writeSync(2, `[watchdog] HANG: seq frozen at ${last}: ${JSON.stringify(dump)} trapKind=${dv().getUint32(3840, true)}\n`);
    process.kill(process.pid, "SIGKILL");
  }
}, 200);
