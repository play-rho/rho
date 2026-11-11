// examples/browser-counter/main.js — instantiate the rho-built
// module with the wasi imports stubbed (pure exports never call
// them; the kernel only reaches the host on io) and drive the
// counter through the exported `step`.
const wasi = {
  args_sizes_get: () => 0, args_get: () => 0,
  environ_sizes_get: () => 0, environ_get: () => 0,
  clock_time_get: () => 0, random_get: () => 0,
  fd_write: () => 0, fd_read: () => 0, fd_close: () => 0,
  proc_exit: () => 0,
};
const importObject = {
  wasi_snapshot_preview1: wasi,
  // the kernel's env imports (the deterministic shims' names)
  env: { ext_clock_ms: () => 0 },
};
const { instance } = await WebAssembly.instantiateStreaming(
  fetch("./counter.wasm"), importObject);
const { step } = instance.exports;
let count = 0;
const el = document.getElementById("count");
const render = () => { el.textContent = String(count); };
document.getElementById("up").onclick = () => { count = step(count, 1); render(); };
document.getElementById("down").onclick = () => { count = step(count, -1); render(); };
document.getElementById("reset").onclick = () => { count = step(count, -count); render(); };
render();
