// Diagnostic preload: samples this process's memory every 200ms into a JSONL
// log given by RHO_MEM_LOG, and appends a final resourceUsage().maxRSS row on
// exit. Loaded via NODE_OPTIONS="--require ..." into node --test children.
const path = process.env.RHO_MEM_LOG;
const pidPath = path ? `${path}.${process.pid}` : undefined;
// Optional external RSS poller (a Worker keeps ticking while this thread is
// blocked in synchronous compiles).
if (process.env.RHO_POLL_LOG) {
  const { Worker } = require("node:worker_threads");
  const workerPath = process.env.RHO_POLLER_PATH;
  if (workerPath) {
    new Worker(workerPath, {
      env: { ...process.env, RHO_MAIN_PID: String(process.pid) },
    }).unref();
  }
}
if (path) {
  const fs = require("node:fs");
  const t0 = Date.now();
  const v8 = require("node:v8");
  // Write-through: append every row so a SIGKILLed process still leaves its
  // timeline (the exit rows below go through the same fd).
  const fd = fs.openSync(pidPath, "w");
  const write = (row) => fs.writeSync(fd, JSON.stringify(row) + "\n");
  const timer = setInterval(() => {
    const mu = process.memoryUsage();
    write({ t: Date.now() - t0, pid: process.pid, rss: mu.rss, heapUsed: mu.heapUsed, heapTotal: mu.heapTotal, external: mu.external, arrayBuffers: mu.arrayBuffers });
  }, 200);
  timer.unref(); // never keep the test process alive for the sampler
  process.on("exit", () => {
    clearInterval(timer);
    const ru = process.resourceUsage();
    write({ t: Date.now() - t0, pid: process.pid, event: "exit", maxRss: ru.maxRSS });
    const hs = v8.getHeapStatistics();
    write({ t: Date.now() - t0, pid: process.pid, event: "heapstats", totalHeap: hs.total_heap_size, usedHeap: hs.used_heap_size, externalMemory: hs.external_memory });
    fs.closeSync(fd);
  });
}
