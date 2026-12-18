// renderer/app.ts
import * as compiler from "../vendor/compiler.js";
var DEMOS = [
  { file: "fibonacci.rho", blurb: "recursion and if-as-an-expression \u2014 the smallest honest program" },
  { file: "word-frequency.rho", blurb: "traits, maps and tuples together \u2014 a sorted ranking" },
  { file: "simd-lanes.rho", blurb: "four f32 lanes in one v128 \u2014 WebAssembly SIMD instructions" },
  { file: "picture-ppm.rho", blurb: "a PPM picture written to stdout, rendered to the pane" }
];
var STD_STEMS = ["bytesio", "hash", "hex", "image", "inflate", "simd", "text"];
var LIMIT_MS = 5e3;
var ROOT_PATH = "main.rho";
var stdLayer = /* @__PURE__ */ new Map();
async function loadStdLayer() {
  await Promise.all(
    STD_STEMS.map(async (stem) => {
      const response = await fetch(`../std/${stem}.rho`);
      if (!response.ok) throw new Error(`std/${stem}.rho failed to load: ${response.status}`);
      const source = await response.text();
      for (const key of [`std/${stem}.rho`, `../std/${stem}.rho`, `${stem}.rho`]) {
        if (!stdLayer.has(key)) stdLayer.set(key, source);
      }
    })
  );
}
function resolveImport(path) {
  return stdLayer.get(path) ?? null;
}
function projectMainDiagnostics(diagnostics, modules, rootSource) {
  const root = modules[0];
  const located = [];
  for (const diagnostic of diagnostics) {
    const { module: owner, local } = compiler.locateDiagnostic(diagnostic, modules);
    if (owner.path === root.path) {
      located.push(...locate(rootSource, [diagnostic]));
      continue;
    }
    if (owner.rootImportSpan !== void 0) {
      const remapped = {
        severity: diagnostic.severity,
        message: `${owner.path}: ${diagnostic.message}`,
        start: owner.rootImportSpan.start,
        end: owner.rootImportSpan.end
      };
      located.push(...locate(rootSource, [remapped]));
      continue;
    }
    located.push(...locate(owner.source, [local]));
  }
  return located;
}
function locate(source, diagnostics) {
  return diagnostics.map((diagnostic) => {
    const start = compiler.offsetToLineCol(source, diagnostic.start);
    const diag = {
      severity: diagnostic.severity,
      message: diagnostic.message,
      line: start.line,
      col: start.col
    };
    if (diagnostic.code !== void 0) diag.code = diagnostic.code;
    return diag;
  });
}
function compileCurrent() {
  const source = editor.value;
  const compileStart = performance.now();
  const compiled = compiler.compileProject(source, { path: ROOT_PATH, resolve: resolveImport });
  const compileMs = performance.now() - compileStart;
  const diagnostics = projectMainDiagnostics(compiled.result.diagnostics, compiled.modules, source);
  if (!compiled.result.ok || compiled.result.wasm === void 0) {
    return { ok: false, diagnostics, compileMs };
  }
  return {
    ok: true,
    diagnostics,
    compileMs,
    wasm: compiled.result.wasm,
    composite: compiled.composite
  };
}
function byteAt(printed, i) {
  return printed.charCodeAt(i) & 255;
}
function isWs(code) {
  return code === 32 || code >= 9 && code <= 13;
}
var MAX_MEDIA_PIXELS = 16777216;
function headerToken(printed, from, limit) {
  let at = from;
  for (; ; ) {
    if (at >= limit) return void 0;
    const c = byteAt(printed, at);
    if (c === 35) {
      while (at < limit && byteAt(printed, at) !== 10) at += 1;
      continue;
    }
    if (isWs(c)) {
      at += 1;
      continue;
    }
    break;
  }
  if (byteAt(printed, at) < 48 || byteAt(printed, at) > 57) return void 0;
  let value = 0;
  while (at < limit) {
    const c = byteAt(printed, at);
    if (c < 48 || c > 57) break;
    value = value * 10 + (c - 48);
    if (value > 1e9) return void 0;
    at += 1;
  }
  return [value, at];
}
function detectPicture(printed) {
  const magic = printed.startsWith("P6") ? "PPM" : printed.startsWith("P5") ? "PGM" : void 0;
  if (magic === void 0) return void 0;
  if (printed.length < 3 || !isWs(printed.charCodeAt(2))) return void 0;
  const width = headerToken(printed, 2, printed.length);
  if (width === void 0 || width[0] < 1) return void 0;
  const height = headerToken(printed, width[1], printed.length);
  if (height === void 0 || height[0] < 1) return void 0;
  const maxval = headerToken(printed, height[1], printed.length);
  if (maxval === void 0 || maxval[0] < 1 || maxval[0] > 65535) return void 0;
  const start = maxval[1];
  if (start >= printed.length || !isWs(printed.charCodeAt(start))) return void 0;
  const channels = magic === "PPM" ? 3 : 1;
  const wide = maxval[0] > 255;
  const need64 = width[0] * height[0] * channels * (wide ? 2 : 1);
  if (need64 > Number.MAX_SAFE_INTEGER) return void 0;
  const need = need64;
  if (printed.length - (start + 1) < need) return void 0;
  const end = start + 1 + need;
  const pixels = width[0] * height[0];
  const step = pixels > MAX_MEDIA_PIXELS ? Math.ceil(Math.sqrt(pixels / MAX_MEDIA_PIXELS)) : 1;
  const outWidth = Math.ceil(width[0] / step);
  const outHeight = Math.ceil(height[0] / step);
  const scale = 255 / maxval[0];
  const rgba = new Uint8Array(outWidth * outHeight * 4);
  let out = 0;
  for (let y = 0; y < outHeight; y += 1) {
    for (let x = 0; x < outWidth; x += 1) {
      const base = start + 1 + (y * step * width[0] + x * step) * channels * (wide ? 2 : 1);
      for (let channel = 0; channel < channels; channel += 1) {
        const at = base + channel * (wide ? 2 : 1);
        const sample = wide ? byteAt(printed, at) << 8 | byteAt(printed, at + 1) : byteAt(printed, at);
        rgba[out] = Math.round(sample * scale);
        out += 1;
      }
      rgba[out] = 255;
      out += 1;
    }
  }
  return { format: magic, width: width[0], height: height[0], rgba, step, end };
}
function byId(id) {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`#${id} is missing from index.html`);
  return el;
}
var editor = byId("editor");
var demoSelect = byId("demo-select");
var demoTitle = byId("demo-title");
var demoBlurb = byId("demo-blurb");
var runButton = byId("run");
var stopButton = byId("stop");
var statusEl = byId("status");
var statusDetail = byId("status-detail");
var diagnosticsEl = byId("diagnostics");
var stdoutPane = byId("stdout-pane");
var stderrPane = byId("stderr-pane");
var picturePane = byId("picture-pane");
var pictureCanvas = byId("picture-canvas");
var pictureCaption = byId("picture-caption");
function setStatus(state, text) {
  statusEl.dataset.state = state;
  statusEl.textContent = text;
}
function renderDiagnostics(diags) {
  diagnosticsEl.replaceChildren();
  for (const diag of diags) {
    const li = document.createElement("li");
    li.className = diag.severity;
    const at = document.createElement("span");
    at.className = "at";
    at.textContent = `${diag.line}:${diag.col}`;
    const code = document.createElement("span");
    code.className = "code";
    code.textContent = diag.code ?? "";
    const message = document.createElement("span");
    message.className = "message";
    message.textContent = diag.message;
    li.append(at, code, message);
    diagnosticsEl.append(li);
  }
}
function clearPanes() {
  stdoutPane.textContent = "";
  stderrPane.textContent = "";
  picturePane.hidden = true;
}
function appendChunk(fd, text) {
  const pane = fd === 2 ? stderrPane : stdoutPane;
  pane.textContent += text;
}
function renderPicture(picture) {
  const w = Math.ceil(picture.width / picture.step);
  const h = Math.ceil(picture.height / picture.step);
  pictureCanvas.width = w;
  pictureCanvas.height = h;
  const context = pictureCanvas.getContext("2d");
  if (context !== null) {
    context.putImageData(new ImageData(new Uint8ClampedArray(picture.rgba), w, h), 0, 0);
  }
  pictureCaption.textContent = `${picture.format} \xB7 ${picture.width}\xD7${picture.height}` + (picture.step > 1 ? ` \xB7 preview subsampled 1/${picture.step}` : "");
  picturePane.hidden = false;
}
var worker;
var workerTimer;
var runSeq = 0;
function stopRun() {
  if (worker === void 0) return;
  worker.terminate();
  worker = void 0;
  if (workerTimer !== void 0) clearTimeout(workerTimer);
  workerTimer = void 0;
  finishRun({ ok: false, timedOut: true });
}
var finishCurrent;
function finishRun(result) {
  const finish = finishCurrent;
  finishCurrent = void 0;
  runButton.disabled = false;
  stopButton.disabled = true;
  if (finish === void 0) return;
  finish({ ...result, diagnostics: lastDiagnostics, compileMs: lastCompileMs, compileOk: lastCompileOk, wasmBytes: lastWasmBytes });
}
var lastDiagnostics = [];
var lastCompileMs = 0;
var lastCompileOk = false;
var lastWasmBytes;
async function runProgram() {
  if (finishCurrent !== void 0) stopRun();
  const compiled = compileCurrent();
  lastDiagnostics = compiled.diagnostics;
  lastCompileMs = compiled.compileMs;
  lastCompileOk = compiled.ok;
  lastWasmBytes = compiled.wasm?.length;
  renderDiagnostics(compiled.diagnostics);
  if (!compiled.ok) {
    const errors = compiled.diagnostics.filter((d) => d.severity === "error").length;
    setStatus("error", errors > 0 ? `did not compile \u2014 ${errors} error${errors === 1 ? "" : "s"}` : "did not compile");
    statusDetail.textContent = `compiled in ${compiled.compileMs.toFixed(1)} ms`;
    clearPanes();
    return { ok: false, diagnostics: compiled.diagnostics, compileMs: compiled.compileMs, compileOk: false };
  }
  const wasm = compiled.wasm;
  const wasmBytes = wasm.length;
  const seq = ++runSeq;
  runButton.disabled = true;
  stopButton.disabled = false;
  clearPanes();
  setStatus("busy", "running\u2026");
  const outcome = await new Promise((resolve) => {
    let printed = "";
    let stderr = "";
    const workerUrl = new URL("./run-worker.js", import.meta.url);
    const w = new Worker(workerUrl, { type: "module" });
    worker = w;
    finishCurrent = void 0;
    w.onmessage = (event) => {
      const { id, chunk, result: result2 } = event.data;
      if (id !== seq) return;
      if (chunk !== void 0) {
        if (chunk.fd === 2) stderr += chunk.text;
        else printed += chunk.text;
        appendChunk(chunk.fd, chunk.text);
        return;
      }
      if (result2 === void 0) return;
      const merged = { ...result2 };
      if (merged.printed === void 0 && printed !== "") merged.printed = printed;
      if (merged.stderr === void 0 && stderr !== "") merged.stderr = stderr;
      finishCurrent = void 0;
      cleanupWorker();
      resolve(merged);
    };
    w.onerror = (event) => {
      event.preventDefault();
      finishCurrent = void 0;
      cleanupWorker();
      resolve({ ok: false, runtimeError: "the run worker failed to start" });
    };
    workerTimer = setTimeout(() => {
      stopRun();
    }, LIMIT_MS);
    function cleanupWorker() {
      w.terminate();
      if (workerTimer !== void 0) clearTimeout(workerTimer);
      workerTimer = void 0;
      if (worker === w) worker = void 0;
    }
    w.postMessage(
      { id: seq, wasm, source: compiled.composite },
      // Hand the module bytes over by transfer: the window keeps no copy.
      [wasm.buffer]
    );
  });
  const result = {
    ...outcome,
    diagnostics: compiled.diagnostics,
    compileMs: compiled.compileMs,
    compileOk: true,
    wasmBytes
  };
  if (result.timedOut === true) {
    setStatus("error", `stopped at the ${LIMIT_MS / 1e3} s limit`);
    statusDetail.textContent = `the worker was terminated; partial stdout stays in the pane`;
    return result;
  }
  if (result.ok === true) {
    const leaks = result.liveObjects ?? 0;
    setStatus("ok", `ok \u2014 main() -> ${result.value ?? "()"}`);
    statusDetail.textContent = `compiled in ${compiled.compileMs.toFixed(1)} ms \xB7 ran in ${(result.runMs ?? 0).toFixed(1)} ms \xB7 ${wasmBytes} wasm bytes \xB7 ${leaks} object${leaks === 1 ? "" : "s"} leaked`;
  } else if (result.noMain === true) {
    setStatus("error", "no main to run");
    statusDetail.textContent = `compiled in ${compiled.compileMs.toFixed(1)} ms \u2014 the root file defines no main`;
  } else {
    setStatus("error", `failed \u2014 ${result.runtimeError ?? "runtime error"}`);
    statusDetail.textContent = `compiled in ${compiled.compileMs.toFixed(1)} ms \xB7 stopped after ${(result.runMs ?? 0).toFixed(1)} ms`;
  }
  const picture = result.printed !== void 0 ? detectPicture(result.printed) : void 0;
  if (picture !== void 0) renderPicture(picture);
  result.picture = picture;
  return result;
}
function canvasCenterPixel() {
  if (picturePane.hidden) return void 0;
  const context = pictureCanvas.getContext("2d");
  if (context === null) return void 0;
  const data = context.getImageData(
    pictureCanvas.width / 2 | 0,
    pictureCanvas.height / 2 | 0,
    1,
    1
  ).data;
  return `${data[0]},${data[1]},${data[2]},${data[3]}`;
}
async function loadDemo(file) {
  const response = await fetch(`../demos/${file}`);
  if (!response.ok) throw new Error(`demos/${file} failed to load: ${response.status}`);
  const source = await response.text();
  editor.value = source;
  const title = /^\/\/ title: (.*)$/m.exec(source)?.[1] ?? file;
  demoTitle.textContent = title;
  demoBlurb.textContent = DEMOS.find((d) => d.file === file)?.blurb ?? "";
  clearPanes();
  renderDiagnostics([]);
  void liveCheck();
}
function parsePins(source) {
  const expect = /^\/\/ expect: (.*)$/m.exec(source)?.[1];
  const expectPrint = [...source.matchAll(/^\/\/ expect-print: (.*)$/gm)].map((m) => m[1]);
  return expect !== void 0 ? { expect, expectPrint } : { expectPrint };
}
async function runSmoke() {
  const lines = [];
  let allOk = true;
  for (const demo of DEMOS) {
    const unavailable = demo.file === "simd-lanes.rho" && !compiler.simdSupported();
    if (unavailable) {
      lines.push(`== ${demo.file} \u2014 SKIPPED: this engine lacks 128-bit SIMD (v128)`);
      continue;
    }
    await loadDemo(demo.file);
    const outcome = await runProgram();
    const pins = parsePins(editor.value);
    const printedLines = (outcome.printed ?? "").split("\n");
    const valueOk = pins.expect !== void 0 ? outcome.value === pins.expect : outcome.ok;
    const missing = pins.expectPrint.filter((pin) => !printedLines.includes(pin));
    const leaks = outcome.liveObjects ?? 0;
    const clean = outcome.ok === true && leaks === 0;
    let ok = valueOk && missing.length === 0 && clean;
    if (demo.file === "picture-ppm.rho" && outcome.picture === void 0) {
      ok = false;
      lines.push("-- picture pin FAILED: the stdout did not parse as a picture");
    }
    let canvasPixel;
    if (demo.file === "picture-ppm.rho") {
      canvasPixel = canvasCenterPixel();
      if (canvasPixel === void 0 || canvasPixel === "0,0,0,0") {
        ok = false;
        lines.push("-- picture pin FAILED: the canvas never painted");
      }
    }
    allOk &&= ok;
    lines.push(
      `== ${demo.file} \u2014 ${ok ? "ok" : "FAIL"}: main() -> ${outcome.value ?? "\u2014"} \xB7 ${(outcome.runMs ?? 0).toFixed(1)} ms \xB7 ${outcome.wasmBytes ?? 0} wasm bytes \xB7 ${leaks} leaked`
    );
    lines.push("-- stdout begin");
    lines.push(outcome.printed ?? "");
    lines.push("-- stdout end");
    if (missing.length > 0) lines.push(`-- pins missing: ${JSON.stringify(missing)}`);
    if (outcome.picture !== void 0) {
      lines.push(
        `-- picture: ${outcome.picture.format} ${outcome.picture.width}x${outcome.picture.height} rendered to the pane` + (canvasPixel !== void 0 ? ` (canvas center RGB ${canvasPixel})` : "")
      );
    }
  }
  return { lines, allOk };
}
var liveCheckTimer;
function liveCheck() {
  if (liveCheckTimer !== void 0) clearTimeout(liveCheckTimer);
  liveCheckTimer = setTimeout(() => {
    liveCheckTimer = void 0;
    const compiled = compileCurrent();
    renderDiagnostics(compiled.diagnostics);
    if (compiled.ok) {
      setStatus("idle", "compiled \u2014 ready to run");
      statusDetail.textContent = `type-checked in ${compiled.compileMs.toFixed(1)} ms \xB7 ${compiled.wasm?.length ?? 0} wasm bytes`;
    } else {
      const errors = compiled.diagnostics.filter((d) => d.severity === "error").length;
      setStatus("error", errors > 0 ? `${errors} error${errors === 1 ? "" : "s"}` : "did not compile");
      statusDetail.textContent = `type-checked in ${compiled.compileMs.toFixed(1)} ms`;
    }
  }, 250);
}
async function init() {
  await loadStdLayer();
  for (const demo of DEMOS) {
    const option = document.createElement("option");
    option.value = demo.file;
    option.textContent = demo.file.replace(/\.rho$/, "");
    demoSelect.append(option);
  }
  demoSelect.addEventListener("change", () => {
    void loadDemo(demoSelect.value);
  });
  runButton.addEventListener("click", () => void runProgram());
  stopButton.disabled = true;
  stopButton.addEventListener("click", () => stopRun());
  editor.addEventListener("input", () => liveCheck());
  editor.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void runProgram();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const { selectionStart, selectionEnd } = editor;
      editor.setRangeText("  ", selectionStart, selectionEnd, "end");
    }
  });
  setStatus("idle", "ready");
  statusDetail.textContent = `rho compiler ${compiler.VERSION} \xB7 runs in a Worker with a ${LIMIT_MS / 1e3} s stop limit`;
  await loadDemo(DEMOS[0].file);
}
var ready = init();
if (new URLSearchParams(location.search).get("smoke") === "1") {
  window.__rhoSmoke = async () => {
    await ready;
    return runSmoke();
  };
}
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiYXBwLnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyIvKipcbiAqIFRoZSBkZXNrdG9wIGRlbW8ncyB3aW5kb3c6IGEgc21hbGwgZWRpdG9yIG9uIHRoZSBsZWZ0LCB0aGUgcnVuJ3Mgb3V0cHV0IG9uXG4gKiB0aGUgcmlnaHQuIEl0IG1pcnJvcnMgdGhlIHdlYnNpdGUgcGxheWdyb3VuZCdzIHNoYXBlcyAocGFja2FnZXMvc2l0ZSksIHdpdGhcbiAqIHRoZSBkZXNrdG9wJ3MgdHdvIGRpZmZlcmVuY2VzIGNhbGxlZCBvdXQgd2hlcmUgdGhleSBoYXBwZW46XG4gKlxuICogICAtIHRoZSBjb21waWxlciBydW5zIElOIHRoZSB3aW5kb3cgKG5vIGJ1bmRsZS1vdmVyLXRoZS1uZXR3b3JrIHN0ZXAgXHUyMDE0XG4gKiAgICAgdmVuZG9yL2NvbXBpbGVyLmpzIGlzIGEgbG9jYWwgZmlsZSksIHNvIGV2ZXJ5IGtleXN0cm9rZSB0eXBlLWNoZWNrc1xuICogICAgIGFnYWluc3QgdGhlIHJlYWwgc3RkIHVuaXRzIHNoaXBwZWQgYmVzaWRlIHRoZSBhcHAsIGV4YWN0bHkgbGlrZSB0aGVcbiAqICAgICBzaXRlJ3MgcGxheWdyb3VuZDtcbiAqICAgLSB0aGUgcHJvZ3JhbSBydW5zIGluIGEgV29ya2VyIHdpdGggYSBzdG9wIGxpbWl0LCBzdGRvdXQgYW5kIHN0ZGVyclxuICogICAgIFNUUkVBTUlORyBpbnRvIHRoZWlyIHBhbmVzIHBlciBmZF93cml0ZSBjaHVuayAodGhlIHNpdGUgY29sbGVjdHMgb25lXG4gKiAgICAgc3RyaW5nIGF0IHRoZSBlbmQpLCBhbmQgYSBzdGRvdXQgdGhhdCBzdGFydHMgd2l0aCBhIFBQTSAoUDYpIG9yIFBHTVxuICogICAgIChQNSkgaGVhZGVyIHJlbmRlcnMgYXMgYSBwaWN0dXJlIFx1MjAxNCB0aGUgc2FtZSBtZWRpYSBsYXcgYXMgdGhlIHNpdGUnc1xuICogICAgIHBnLW1lZGlhLnRzLCBieXRlIHJlY29uc3RydWN0aW9uIGluY2x1ZGVkLlxuICpcbiAqIE5vIGZyYW1ld29ya3MsIG5vIGVkaXRvciBjb21wb25lbnQ6IG9uZSB0ZXh0YXJlYSB3aXRoIG1vbm9zcGFjZSBzdHlsaW5nLFxuICogdGhlIHdheSB0aGUgc2l0ZSdzIHJ1bm5lciBpcyBmcmFtZXdvcmstZnJlZSB0b28uXG4gKi9cblxuaW1wb3J0ICogYXMgY29tcGlsZXIgZnJvbSBcIi4uL3ZlbmRvci9jb21waWxlci5qc1wiO1xuaW1wb3J0IHR5cGUgeyBEaWFnbm9zdGljLCBQcm9qZWN0TW9kdWxlSW5mbyB9IGZyb20gXCIuLi92ZW5kb3IvY29tcGlsZXIuanNcIjtcblxuLyoqIE9uZSBkZW1vIHByb2dyYW0gc2hpcHBlZCBiZXNpZGUgdGhlIGFwcCwgaW4gZGVtb3MvIG9yZGVyIG9mIHRoZSBwaWNrZXIuICovXG5pbnRlcmZhY2UgRGVtb0VudHJ5IHtcbiAgZmlsZTogc3RyaW5nO1xuICAvKiogT25lIGxpbmUgb24gd2hhdCB0aGUgcHJvZ3JhbSBleGVyY2lzZXMsIHNob3duIHVuZGVyIHRoZSBwaWNrZXIuICovXG4gIGJsdXJiOiBzdHJpbmc7XG59XG5cbmNvbnN0IERFTU9TOiBEZW1vRW50cnlbXSA9IFtcbiAgeyBmaWxlOiBcImZpYm9uYWNjaS5yaG9cIiwgYmx1cmI6IFwicmVjdXJzaW9uIGFuZCBpZi1hcy1hbi1leHByZXNzaW9uIFx1MjAxNCB0aGUgc21hbGxlc3QgaG9uZXN0IHByb2dyYW1cIiB9LFxuICB7IGZpbGU6IFwid29yZC1mcmVxdWVuY3kucmhvXCIsIGJsdXJiOiBcInRyYWl0cywgbWFwcyBhbmQgdHVwbGVzIHRvZ2V0aGVyIFx1MjAxNCBhIHNvcnRlZCByYW5raW5nXCIgfSxcbiAgeyBmaWxlOiBcInNpbWQtbGFuZXMucmhvXCIsIGJsdXJiOiBcImZvdXIgZjMyIGxhbmVzIGluIG9uZSB2MTI4IFx1MjAxNCBXZWJBc3NlbWJseSBTSU1EIGluc3RydWN0aW9uc1wiIH0sXG4gIHsgZmlsZTogXCJwaWN0dXJlLXBwbS5yaG9cIiwgYmx1cmI6IFwiYSBQUE0gcGljdHVyZSB3cml0dGVuIHRvIHN0ZG91dCwgcmVuZGVyZWQgdG8gdGhlIHBhbmVcIiB9LFxuXTtcblxuLyoqIFRoZSBzdGQgdW5pdHMgc2hpcHBlZCBiZXNpZGUgdGhlIGFwcDogdGhlIGltcG9ydCBjbG9zdXJlIG9mIHRoZSBkZW1vcy4gKi9cbmNvbnN0IFNURF9TVEVNUyA9IFtcImJ5dGVzaW9cIiwgXCJoYXNoXCIsIFwiaGV4XCIsIFwiaW1hZ2VcIiwgXCJpbmZsYXRlXCIsIFwic2ltZFwiLCBcInRleHRcIl0gYXMgY29uc3Q7XG5cbi8qKiBIb3cgbG9uZyBhIHJ1biBtYXkgaG9sZCBpdHMgd29ya2VyIGJlZm9yZSB0aGUgcmVuZGVyZXIgc3RvcHMgaXQgKHRoZSBzaXRlJ3MgNSBzKS4gKi9cbmNvbnN0IExJTUlUX01TID0gNTAwMDtcblxuLyoqIFRoZSBkZW1vJ3MgZGlzcGxheSBwYXRoIGZvciB0aGUgY29tcGlsZXIgKHRoZSBwcm9qZWN0J3Mgcm9vdCBmaWxlKS4gKi9cbmNvbnN0IFJPT1RfUEFUSCA9IFwibWFpbi5yaG9cIjtcblxuLyogLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tICovXG4vKiBUeXBlcyB0aGUgYXBwIHBhc3NlcyBhcm91bmQgKG1pcnJvcmluZyB0aGUgY29tcGlsZXIvcGxheWdyb3VuZCdzKSAgICovXG4vKiAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0gKi9cblxuaW50ZXJmYWNlIExvY2F0ZWREaWFnIHtcbiAgc2V2ZXJpdHk6IFwiZXJyb3JcIiB8IFwid2FybmluZ1wiO1xuICBtZXNzYWdlOiBzdHJpbmc7XG4gIGNvZGU/OiBzdHJpbmc7XG4gIGxpbmU6IG51bWJlcjtcbiAgY29sOiBudW1iZXI7XG59XG5cbmludGVyZmFjZSBDb21waWxlT3V0Y29tZSB7XG4gIG9rOiBib29sZWFuO1xuICBkaWFnbm9zdGljczogTG9jYXRlZERpYWdbXTtcbiAgY29tcGlsZU1zOiBudW1iZXI7XG4gIHdhc20/OiBVaW50OEFycmF5O1xuICAvKiogVGhlIGNvbXBvc2l0ZSBzb3VyY2UgKHJvb3QsIHRoZW4gaW1wb3J0cykgYSB0cmFwJ3Mgb2Zmc2V0cyByZXNvbHZlIGFnYWluc3QuICovXG4gIGNvbXBvc2l0ZT86IHN0cmluZztcbn1cblxuaW50ZXJmYWNlIFJ1blJlc3VsdCB7XG4gIG9rOiBib29sZWFuO1xuICB2YWx1ZT86IHN0cmluZztcbiAgcHJpbnRlZD86IHN0cmluZztcbiAgc3RkZXJyPzogc3RyaW5nO1xuICBydW5Ncz86IG51bWJlcjtcbiAgbGl2ZU9iamVjdHM/OiBudW1iZXI7XG4gIG5vTWFpbj86IGJvb2xlYW47XG4gIHJ1bnRpbWVFcnJvcj86IHN0cmluZztcbiAgdGltZWRPdXQ/OiBib29sZWFuO1xufVxuXG5pbnRlcmZhY2UgUGljdHVyZSB7XG4gIGZvcm1hdDogXCJQUE1cIiB8IFwiUEdNXCI7XG4gIHdpZHRoOiBudW1iZXI7XG4gIGhlaWdodDogbnVtYmVyO1xuICByZ2JhOiBVaW50OEFycmF5O1xuICBzdGVwOiBudW1iZXI7XG4gIGVuZDogbnVtYmVyO1xufVxuXG4vKiAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0gKi9cbi8qIFRoZSBzdGQgbGF5ZXIgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgKi9cbi8qIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLSAqL1xuXG4vKipcbiAqIFRoZSBzdGQgc291cmNlcyBmZXRjaGVkIG9uY2UgYXQgYm9vdCwga2V5ZWQgdW5kZXIgZXZlcnkgcGF0aCBzcGVsbGluZyBhblxuICogaW1wb3J0IHByb2JlcyBcdTIwMTQgdGhlIHNpdGUncyBzdGRMYXllck9mIGxhdzogdGhlIGZpcnN0LWNsYXNzXG4gKiBgc3RkLzxzdGVtPi5yaG9gLCB0aGUgcmVwbydzIGhpc3RvcmljYWwgYC4uL3N0ZC88c3RlbT4ucmhvYCwgYW5kIGEgdW5pdCdzXG4gKiBiYXJlIHNpYmxpbmcgYDxzdGVtPi5yaG9gIChhIHVuaXQncyBvd24gaW1wb3J0cyBhcmUgc2libGluZy1zcGVsbGVkKS5cbiAqL1xuY29uc3Qgc3RkTGF5ZXIgPSBuZXcgTWFwPHN0cmluZywgc3RyaW5nPigpO1xuXG5hc3luYyBmdW5jdGlvbiBsb2FkU3RkTGF5ZXIoKTogUHJvbWlzZTx2b2lkPiB7XG4gIGF3YWl0IFByb21pc2UuYWxsKFxuICAgIFNURF9TVEVNUy5tYXAoYXN5bmMgKHN0ZW0pID0+IHtcbiAgICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYC4uL3N0ZC8ke3N0ZW19LnJob2ApO1xuICAgICAgaWYgKCFyZXNwb25zZS5vaykgdGhyb3cgbmV3IEVycm9yKGBzdGQvJHtzdGVtfS5yaG8gZmFpbGVkIHRvIGxvYWQ6ICR7cmVzcG9uc2Uuc3RhdHVzfWApO1xuICAgICAgY29uc3Qgc291cmNlID0gYXdhaXQgcmVzcG9uc2UudGV4dCgpO1xuICAgICAgZm9yIChjb25zdCBrZXkgb2YgW2BzdGQvJHtzdGVtfS5yaG9gLCBgLi4vc3RkLyR7c3RlbX0ucmhvYCwgYCR7c3RlbX0ucmhvYF0pIHtcbiAgICAgICAgaWYgKCFzdGRMYXllci5oYXMoa2V5KSkgc3RkTGF5ZXIuc2V0KGtleSwgc291cmNlKTtcbiAgICAgIH1cbiAgICB9KSxcbiAgKTtcbn1cblxuZnVuY3Rpb24gcmVzb2x2ZUltcG9ydChwYXRoOiBzdHJpbmcpOiBzdHJpbmcgfCBudWxsIHtcbiAgcmV0dXJuIHN0ZExheWVyLmdldChwYXRoKSA/PyBudWxsO1xufVxuXG4vKiAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0gKi9cbi8qIENvbXBpbGluZyAoaW4gdGhlIHdpbmRvdykgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgKi9cbi8qIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLSAqL1xuXG4vKiogVGhlIHJvb3QgdmlldyBvZiBhIHByb2plY3QncyBkaWFnbm9zdGljczogd2hhdCB0aGUgZWRpdG9yJ3MgZmlsZSBzaG93cy4gKi9cbmZ1bmN0aW9uIHByb2plY3RNYWluRGlhZ25vc3RpY3MoXG4gIGRpYWdub3N0aWNzOiByZWFkb25seSBEaWFnbm9zdGljW10sXG4gIG1vZHVsZXM6IFByb2plY3RNb2R1bGVJbmZvW10sXG4gIHJvb3RTb3VyY2U6IHN0cmluZyxcbik6IExvY2F0ZWREaWFnW10ge1xuICBjb25zdCByb290ID0gbW9kdWxlc1swXSE7XG4gIGNvbnN0IGxvY2F0ZWQ6IExvY2F0ZWREaWFnW10gPSBbXTtcbiAgZm9yIChjb25zdCBkaWFnbm9zdGljIG9mIGRpYWdub3N0aWNzKSB7XG4gICAgY29uc3QgeyBtb2R1bGU6IG93bmVyLCBsb2NhbCB9ID0gY29tcGlsZXIubG9jYXRlRGlhZ25vc3RpYyhkaWFnbm9zdGljLCBtb2R1bGVzKTtcbiAgICBpZiAob3duZXIucGF0aCA9PT0gcm9vdC5wYXRoKSB7XG4gICAgICBsb2NhdGVkLnB1c2goLi4ubG9jYXRlKHJvb3RTb3VyY2UsIFtkaWFnbm9zdGljXSkpO1xuICAgICAgY29udGludWU7XG4gICAgfVxuICAgIGlmIChvd25lci5yb290SW1wb3J0U3BhbiAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICAvLyBTb21lb25lIGVsc2UncyBwcm9ibGVtLCBzdXJmYWNlZCBvbiB0aGUgaW1wb3J0IGxpbmUgdGhhdCBwdWxsZWQgdGhlXG4gICAgICAvLyBtb2R1bGUgaW4gXHUyMDE0IHRoZSBsYW5ndWFnZSBzZXJ2ZXIncyBzaGFwZSwgbGlrZSB0aGUgc2l0ZSdzIHBsYXlncm91bmQuXG4gICAgICBjb25zdCByZW1hcHBlZCA9IHtcbiAgICAgICAgc2V2ZXJpdHk6IGRpYWdub3N0aWMuc2V2ZXJpdHksXG4gICAgICAgIG1lc3NhZ2U6IGAke293bmVyLnBhdGh9OiAke2RpYWdub3N0aWMubWVzc2FnZX1gLFxuICAgICAgICBzdGFydDogb3duZXIucm9vdEltcG9ydFNwYW4uc3RhcnQsXG4gICAgICAgIGVuZDogb3duZXIucm9vdEltcG9ydFNwYW4uZW5kLFxuICAgICAgfTtcbiAgICAgIGxvY2F0ZWQucHVzaCguLi5sb2NhdGUocm9vdFNvdXJjZSwgW3JlbWFwcGVkXSkpO1xuICAgICAgY29udGludWU7XG4gICAgfVxuICAgIGxvY2F0ZWQucHVzaCguLi5sb2NhdGUob3duZXIuc291cmNlLCBbbG9jYWxdKSk7XG4gIH1cbiAgcmV0dXJuIGxvY2F0ZWQ7XG59XG5cbi8qKiBHaXZlIGRpYWdub3N0aWNzIDEtYmFzZWQgbGluZSBhbmQgY29sdW1uIG51bWJlcnMgZm9yIGRpc3BsYXkuICovXG5mdW5jdGlvbiBsb2NhdGUoc291cmNlOiBzdHJpbmcsIGRpYWdub3N0aWNzOiByZWFkb25seSB7IHNldmVyaXR5OiBcImVycm9yXCIgfCBcIndhcm5pbmdcIjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlPzogc3RyaW5nOyBzdGFydDogbnVtYmVyOyBlbmQ6IG51bWJlciB9W10pOiBMb2NhdGVkRGlhZ1tdIHtcbiAgcmV0dXJuIGRpYWdub3N0aWNzLm1hcCgoZGlhZ25vc3RpYykgPT4ge1xuICAgIGNvbnN0IHN0YXJ0ID0gY29tcGlsZXIub2Zmc2V0VG9MaW5lQ29sKHNvdXJjZSwgZGlhZ25vc3RpYy5zdGFydCk7XG4gICAgY29uc3QgZGlhZzogTG9jYXRlZERpYWcgPSB7XG4gICAgICBzZXZlcml0eTogZGlhZ25vc3RpYy5zZXZlcml0eSxcbiAgICAgIG1lc3NhZ2U6IGRpYWdub3N0aWMubWVzc2FnZSxcbiAgICAgIGxpbmU6IHN0YXJ0LmxpbmUsXG4gICAgICBjb2w6IHN0YXJ0LmNvbCxcbiAgICB9O1xuICAgIGlmIChkaWFnbm9zdGljLmNvZGUgIT09IHVuZGVmaW5lZCkgZGlhZy5jb2RlID0gZGlhZ25vc3RpYy5jb2RlO1xuICAgIHJldHVybiBkaWFnO1xuICB9KTtcbn1cblxuZnVuY3Rpb24gY29tcGlsZUN1cnJlbnQoKTogQ29tcGlsZU91dGNvbWUge1xuICBjb25zdCBzb3VyY2UgPSBlZGl0b3IudmFsdWU7XG4gIGNvbnN0IGNvbXBpbGVTdGFydCA9IHBlcmZvcm1hbmNlLm5vdygpO1xuICBjb25zdCBjb21waWxlZCA9IGNvbXBpbGVyLmNvbXBpbGVQcm9qZWN0KHNvdXJjZSwgeyBwYXRoOiBST09UX1BBVEgsIHJlc29sdmU6IHJlc29sdmVJbXBvcnQgfSk7XG4gIGNvbnN0IGNvbXBpbGVNcyA9IHBlcmZvcm1hbmNlLm5vdygpIC0gY29tcGlsZVN0YXJ0O1xuICBjb25zdCBkaWFnbm9zdGljcyA9IHByb2plY3RNYWluRGlhZ25vc3RpY3MoY29tcGlsZWQucmVzdWx0LmRpYWdub3N0aWNzLCBjb21waWxlZC5tb2R1bGVzLCBzb3VyY2UpO1xuICBpZiAoIWNvbXBpbGVkLnJlc3VsdC5vayB8fCBjb21waWxlZC5yZXN1bHQud2FzbSA9PT0gdW5kZWZpbmVkKSB7XG4gICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBkaWFnbm9zdGljcywgY29tcGlsZU1zIH07XG4gIH1cbiAgcmV0dXJuIHtcbiAgICBvazogdHJ1ZSxcbiAgICBkaWFnbm9zdGljcyxcbiAgICBjb21waWxlTXMsXG4gICAgd2FzbTogY29tcGlsZWQucmVzdWx0Lndhc20sXG4gICAgY29tcG9zaXRlOiBjb21waWxlZC5jb21wb3NpdGUsXG4gIH07XG59XG5cbi8qIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLSAqL1xuLyogVGhlIHBpY3R1cmUgcGFuZSAodGhlIHNpdGUncyBwZy1tZWRpYS50cyBpbWFnZSBsYXcsIHBvcnRlZCkgICAgICAgICAgKi9cbi8qIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLSAqL1xuXG4vKiogVGhlIGJ5dGUgYXQgb2Zmc2V0IGBpYCBvZiB0aGUgY2FwdHVyZWQgc3Rkb3V0IFx1MjAxNCBzZWUgdGhlIGJ5dGUgcnVsZSBiZWxvdy4gKi9cbmZ1bmN0aW9uIGJ5dGVBdChwcmludGVkOiBzdHJpbmcsIGk6IG51bWJlcik6IG51bWJlciB7XG4gIHJldHVybiBwcmludGVkLmNoYXJDb2RlQXQoaSkgJiAweGZmO1xufVxuXG4vKiogUFBNL1BHTSB3aGl0ZXNwYWNlOiBzcGFjZSwgVEFCLCBDUiwgTEYsIFZULCBGRi4gKi9cbmZ1bmN0aW9uIGlzV3MoY29kZTogbnVtYmVyKTogYm9vbGVhbiB7XG4gIHJldHVybiBjb2RlID09PSAweDIwIHx8IChjb2RlID49IDB4MDkgJiYgY29kZSA8PSAweDBkKTtcbn1cblxuLyoqIEEgcGljdHVyZSBiZXlvbmQgdGhpcyBtYW55IHBpeGVscyBpcyBzdWJzYW1wbGVkIGZvciB0aGUgcGFuZSwgYXMgb24gdGhlIHNpdGUuICovXG5jb25zdCBNQVhfTUVESUFfUElYRUxTID0gMTZfNzc3XzIxNjtcblxuLyoqXG4gKiBUaGUgbmV4dCB1bnNpZ25lZCBkZWNpbWFsIHRva2VuIGluIGEgbWVkaWEgaGVhZGVyLCBza2lwcGluZyB3aGl0ZXNwYWNlIGFuZFxuICogYCNgLXRvLWVuZC1vZi1saW5lIGNvbW1lbnRzIChib3RoIHRoZSBzcGVjIGFsbG93cyBiZXR3ZWVuIHRva2VucykuXG4gKi9cbmZ1bmN0aW9uIGhlYWRlclRva2VuKHByaW50ZWQ6IHN0cmluZywgZnJvbTogbnVtYmVyLCBsaW1pdDogbnVtYmVyKTogW251bWJlciwgbnVtYmVyXSB8IHVuZGVmaW5lZCB7XG4gIGxldCBhdCA9IGZyb207XG4gIGZvciAoOzspIHtcbiAgICBpZiAoYXQgPj0gbGltaXQpIHJldHVybiB1bmRlZmluZWQ7XG4gICAgY29uc3QgYyA9IGJ5dGVBdChwcmludGVkLCBhdCk7XG4gICAgaWYgKGMgPT09IDB4MjMpIHtcbiAgICAgIHdoaWxlIChhdCA8IGxpbWl0ICYmIGJ5dGVBdChwcmludGVkLCBhdCkgIT09IDB4MGEpIGF0ICs9IDE7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG4gICAgaWYgKGlzV3MoYykpIHtcbiAgICAgIGF0ICs9IDE7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG4gICAgYnJlYWs7XG4gIH1cbiAgaWYgKGJ5dGVBdChwcmludGVkLCBhdCkgPCAweDMwIHx8IGJ5dGVBdChwcmludGVkLCBhdCkgPiAweDM5KSByZXR1cm4gdW5kZWZpbmVkO1xuICBsZXQgdmFsdWUgPSAwO1xuICB3aGlsZSAoYXQgPCBsaW1pdCkge1xuICAgIGNvbnN0IGMgPSBieXRlQXQocHJpbnRlZCwgYXQpO1xuICAgIGlmIChjIDwgMHgzMCB8fCBjID4gMHgzOSkgYnJlYWs7XG4gICAgdmFsdWUgPSB2YWx1ZSAqIDEwICsgKGMgLSAweDMwKTtcbiAgICBpZiAodmFsdWUgPiAxXzAwMF8wMDBfMDAwKSByZXR1cm4gdW5kZWZpbmVkO1xuICAgIGF0ICs9IDE7XG4gIH1cbiAgcmV0dXJuIFt2YWx1ZSwgYXRdO1xufVxuXG4vKipcbiAqIFBhcnNlIGEgUFBNIChQNikgb3IgUEdNIChQNSkgaGVhZGVyIG9mZiB0aGUgZnJvbnQgb2YgYHByaW50ZWRgIGFuZCBidWlsZFxuICogdGhlIFJHQkEgcGljdHVyZSBcdTIwMTQgdGhlIHNpdGUncyBsYXc6IG1hZ2ljLCB3aWR0aCwgaGVpZ2h0IGFuZCBtYXh2YWwgYXNcbiAqIGRlY2ltYWwgdG9rZW5zLCBvbmUgd2hpdGVzcGFjZSBieXRlLCB0aGVuIHRoZSByYXN0ZXIgKG9uZSBzYW1wbGUgcGVyIHBpeGVsXG4gKiBmb3IgUEdNLCB0aHJlZSBmb3IgUFBNOyAxIGJ5dGUgZWFjaCB3aGVuIG1heHZhbCA8IDI1NiwgMiBiaWctZW5kaWFuIGJ5dGVzXG4gKiBvdGhlcndpc2UpLiByaG8gd3JpdGVzIGJpbmFyeSBzdGRvdXQgdGhlIG9uZSB3YXkgdGhlIGxhbmd1YWdlIG9mZmVycyBcdTIwMTRcbiAqIGB2YWx1ZSBhcyBieXRlIGFzIGNoYXJgLCBvbmUgTGF0aW4tMS1yYW5nZSBjaGFyYWN0ZXIgcGVyIGJ5dGUgXHUyMDE0IGFuZCB0aGVcbiAqIFVURi04IHJvdW5kIHRyaXAgaGFuZHMgaXQgYmFjayBhcyB0aGUgc2FtZSBjb2RlIHBvaW50LCBzb1xuICogYGNoYXJDb2RlQXQoaSkgJiAweGZmYCBpcyBleGFjdC4gVHJhaWxpbmcgdGV4dCBhZnRlciB0aGUgcmFzdGVyIGlzIG5vdCBwYXJ0XG4gKiBvZiB0aGUgcGljdHVyZTsgYSByYXN0ZXIgU0hPUlRFUiB0aGFuIHRoZSBoZWFkZXIgcHJvbWlzZXMgaXMgcmVmdXNlZC5cbiAqL1xuZnVuY3Rpb24gZGV0ZWN0UGljdHVyZShwcmludGVkOiBzdHJpbmcpOiBQaWN0dXJlIHwgdW5kZWZpbmVkIHtcbiAgY29uc3QgbWFnaWMgPSBwcmludGVkLnN0YXJ0c1dpdGgoXCJQNlwiKSA/IFwiUFBNXCIgOiBwcmludGVkLnN0YXJ0c1dpdGgoXCJQNVwiKSA/IFwiUEdNXCIgOiB1bmRlZmluZWQ7XG4gIGlmIChtYWdpYyA9PT0gdW5kZWZpbmVkKSByZXR1cm4gdW5kZWZpbmVkO1xuICBpZiAocHJpbnRlZC5sZW5ndGggPCAzIHx8ICFpc1dzKHByaW50ZWQuY2hhckNvZGVBdCgyKSkpIHJldHVybiB1bmRlZmluZWQ7XG4gIGNvbnN0IHdpZHRoID0gaGVhZGVyVG9rZW4ocHJpbnRlZCwgMiwgcHJpbnRlZC5sZW5ndGgpO1xuICBpZiAod2lkdGggPT09IHVuZGVmaW5lZCB8fCB3aWR0aFswXSA8IDEpIHJldHVybiB1bmRlZmluZWQ7XG4gIGNvbnN0IGhlaWdodCA9IGhlYWRlclRva2VuKHByaW50ZWQsIHdpZHRoWzFdLCBwcmludGVkLmxlbmd0aCk7XG4gIGlmIChoZWlnaHQgPT09IHVuZGVmaW5lZCB8fCBoZWlnaHRbMF0gPCAxKSByZXR1cm4gdW5kZWZpbmVkO1xuICBjb25zdCBtYXh2YWwgPSBoZWFkZXJUb2tlbihwcmludGVkLCBoZWlnaHRbMV0sIHByaW50ZWQubGVuZ3RoKTtcbiAgaWYgKG1heHZhbCA9PT0gdW5kZWZpbmVkIHx8IG1heHZhbFswXSA8IDEgfHwgbWF4dmFsWzBdID4gNjU1MzUpIHJldHVybiB1bmRlZmluZWQ7XG4gIGNvbnN0IHN0YXJ0ID0gbWF4dmFsWzFdO1xuICBpZiAoc3RhcnQgPj0gcHJpbnRlZC5sZW5ndGggfHwgIWlzV3MocHJpbnRlZC5jaGFyQ29kZUF0KHN0YXJ0KSkpIHJldHVybiB1bmRlZmluZWQ7XG4gIGNvbnN0IGNoYW5uZWxzID0gbWFnaWMgPT09IFwiUFBNXCIgPyAzIDogMTtcbiAgY29uc3Qgd2lkZSA9IG1heHZhbFswXSA+IDI1NTtcbiAgY29uc3QgbmVlZDY0ID0gd2lkdGhbMF0gKiBoZWlnaHRbMF0gKiBjaGFubmVscyAqICh3aWRlID8gMiA6IDEpO1xuICBpZiAobmVlZDY0ID4gTnVtYmVyLk1BWF9TQUZFX0lOVEVHRVIpIHJldHVybiB1bmRlZmluZWQ7XG4gIGNvbnN0IG5lZWQgPSBuZWVkNjQgYXMgbnVtYmVyO1xuICBpZiAocHJpbnRlZC5sZW5ndGggLSAoc3RhcnQgKyAxKSA8IG5lZWQpIHJldHVybiB1bmRlZmluZWQ7XG4gIGNvbnN0IGVuZCA9IHN0YXJ0ICsgMSArIG5lZWQ7XG5cbiAgY29uc3QgcGl4ZWxzID0gd2lkdGhbMF0gKiBoZWlnaHRbMF07XG4gIGNvbnN0IHN0ZXAgPSBwaXhlbHMgPiBNQVhfTUVESUFfUElYRUxTID8gTWF0aC5jZWlsKE1hdGguc3FydChwaXhlbHMgLyBNQVhfTUVESUFfUElYRUxTKSkgOiAxO1xuICBjb25zdCBvdXRXaWR0aCA9IE1hdGguY2VpbCh3aWR0aFswXSAvIHN0ZXApO1xuICBjb25zdCBvdXRIZWlnaHQgPSBNYXRoLmNlaWwoaGVpZ2h0WzBdIC8gc3RlcCk7XG4gIGNvbnN0IHNjYWxlID0gMjU1IC8gbWF4dmFsWzBdO1xuICBjb25zdCByZ2JhID0gbmV3IFVpbnQ4QXJyYXkob3V0V2lkdGggKiBvdXRIZWlnaHQgKiA0KTtcbiAgbGV0IG91dCA9IDA7XG4gIGZvciAobGV0IHkgPSAwOyB5IDwgb3V0SGVpZ2h0OyB5ICs9IDEpIHtcbiAgICBmb3IgKGxldCB4ID0gMDsgeCA8IG91dFdpZHRoOyB4ICs9IDEpIHtcbiAgICAgIGNvbnN0IGJhc2UgPSBzdGFydCArIDEgKyAoeSAqIHN0ZXAgKiB3aWR0aFswXSArIHggKiBzdGVwKSAqIGNoYW5uZWxzICogKHdpZGUgPyAyIDogMSk7XG4gICAgICBmb3IgKGxldCBjaGFubmVsID0gMDsgY2hhbm5lbCA8IGNoYW5uZWxzOyBjaGFubmVsICs9IDEpIHtcbiAgICAgICAgY29uc3QgYXQgPSBiYXNlICsgY2hhbm5lbCAqICh3aWRlID8gMiA6IDEpO1xuICAgICAgICBjb25zdCBzYW1wbGUgPSB3aWRlID8gKGJ5dGVBdChwcmludGVkLCBhdCkgPDwgOCkgfCBieXRlQXQocHJpbnRlZCwgYXQgKyAxKSA6IGJ5dGVBdChwcmludGVkLCBhdCk7XG4gICAgICAgIHJnYmFbb3V0XSA9IE1hdGgucm91bmQoc2FtcGxlICogc2NhbGUpO1xuICAgICAgICBvdXQgKz0gMTtcbiAgICAgIH1cbiAgICAgIHJnYmFbb3V0XSA9IDI1NTtcbiAgICAgIG91dCArPSAxO1xuICAgIH1cbiAgfVxuICByZXR1cm4geyBmb3JtYXQ6IG1hZ2ljLCB3aWR0aDogd2lkdGhbMF0sIGhlaWdodDogaGVpZ2h0WzBdLCByZ2JhLCBzdGVwLCBlbmQgfTtcbn1cblxuLyogLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tICovXG4vKiBET00gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICovXG4vKiAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0gKi9cblxuZnVuY3Rpb24gYnlJZDxUIGV4dGVuZHMgSFRNTEVsZW1lbnQ+KGlkOiBzdHJpbmcpOiBUIHtcbiAgY29uc3QgZWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZChpZCk7XG4gIGlmIChlbCA9PT0gbnVsbCkgdGhyb3cgbmV3IEVycm9yKGAjJHtpZH0gaXMgbWlzc2luZyBmcm9tIGluZGV4Lmh0bWxgKTtcbiAgcmV0dXJuIGVsIGFzIFQ7XG59XG5cbmNvbnN0IGVkaXRvciA9IGJ5SWQ8SFRNTFRleHRBcmVhRWxlbWVudD4oXCJlZGl0b3JcIik7XG5jb25zdCBkZW1vU2VsZWN0ID0gYnlJZDxIVE1MU2VsZWN0RWxlbWVudD4oXCJkZW1vLXNlbGVjdFwiKTtcbmNvbnN0IGRlbW9UaXRsZSA9IGJ5SWQoXCJkZW1vLXRpdGxlXCIpO1xuY29uc3QgZGVtb0JsdXJiID0gYnlJZChcImRlbW8tYmx1cmJcIik7XG5jb25zdCBydW5CdXR0b24gPSBieUlkPEhUTUxCdXR0b25FbGVtZW50PihcInJ1blwiKTtcbmNvbnN0IHN0b3BCdXR0b24gPSBieUlkPEhUTUxCdXR0b25FbGVtZW50PihcInN0b3BcIik7XG5jb25zdCBzdGF0dXNFbCA9IGJ5SWQoXCJzdGF0dXNcIik7XG5jb25zdCBzdGF0dXNEZXRhaWwgPSBieUlkKFwic3RhdHVzLWRldGFpbFwiKTtcbmNvbnN0IGRpYWdub3N0aWNzRWwgPSBieUlkKFwiZGlhZ25vc3RpY3NcIik7XG5jb25zdCBzdGRvdXRQYW5lID0gYnlJZDxIVE1MUHJlRWxlbWVudD4oXCJzdGRvdXQtcGFuZVwiKTtcbmNvbnN0IHN0ZGVyclBhbmUgPSBieUlkPEhUTUxQcmVFbGVtZW50PihcInN0ZGVyci1wYW5lXCIpO1xuY29uc3QgcGljdHVyZVBhbmUgPSBieUlkPEhUTUxFbGVtZW50PihcInBpY3R1cmUtcGFuZVwiKTtcbmNvbnN0IHBpY3R1cmVDYW52YXMgPSBieUlkPEhUTUxDYW52YXNFbGVtZW50PihcInBpY3R1cmUtY2FudmFzXCIpO1xuY29uc3QgcGljdHVyZUNhcHRpb24gPSBieUlkKFwicGljdHVyZS1jYXB0aW9uXCIpO1xuXG4vKiAtLS0tIHN0YXR1cyAtLS0tICovXG5cbmZ1bmN0aW9uIHNldFN0YXR1cyhzdGF0ZTogXCJpZGxlXCIgfCBcImJ1c3lcIiB8IFwib2tcIiB8IFwiZXJyb3JcIiwgdGV4dDogc3RyaW5nKTogdm9pZCB7XG4gIHN0YXR1c0VsLmRhdGFzZXQuc3RhdGUgPSBzdGF0ZTtcbiAgc3RhdHVzRWwudGV4dENvbnRlbnQgPSB0ZXh0O1xufVxuXG4vKiAtLS0tIGRpYWdub3N0aWNzIC0tLS0gKi9cblxuZnVuY3Rpb24gcmVuZGVyRGlhZ25vc3RpY3MoZGlhZ3M6IExvY2F0ZWREaWFnW10pOiB2b2lkIHtcbiAgZGlhZ25vc3RpY3NFbC5yZXBsYWNlQ2hpbGRyZW4oKTtcbiAgZm9yIChjb25zdCBkaWFnIG9mIGRpYWdzKSB7XG4gICAgY29uc3QgbGkgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwibGlcIik7XG4gICAgbGkuY2xhc3NOYW1lID0gZGlhZy5zZXZlcml0eTtcbiAgICBjb25zdCBhdCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJzcGFuXCIpO1xuICAgIGF0LmNsYXNzTmFtZSA9IFwiYXRcIjtcbiAgICBhdC50ZXh0Q29udGVudCA9IGAke2RpYWcubGluZX06JHtkaWFnLmNvbH1gO1xuICAgIGNvbnN0IGNvZGUgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwic3BhblwiKTtcbiAgICBjb2RlLmNsYXNzTmFtZSA9IFwiY29kZVwiO1xuICAgIGNvZGUudGV4dENvbnRlbnQgPSBkaWFnLmNvZGUgPz8gXCJcIjtcbiAgICBjb25zdCBtZXNzYWdlID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcInNwYW5cIik7XG4gICAgbWVzc2FnZS5jbGFzc05hbWUgPSBcIm1lc3NhZ2VcIjtcbiAgICBtZXNzYWdlLnRleHRDb250ZW50ID0gZGlhZy5tZXNzYWdlO1xuICAgIGxpLmFwcGVuZChhdCwgY29kZSwgbWVzc2FnZSk7XG4gICAgZGlhZ25vc3RpY3NFbC5hcHBlbmQobGkpO1xuICB9XG59XG5cbi8qIC0tLS0gcGFuZXMgLS0tLSAqL1xuXG5mdW5jdGlvbiBjbGVhclBhbmVzKCk6IHZvaWQge1xuICBzdGRvdXRQYW5lLnRleHRDb250ZW50ID0gXCJcIjtcbiAgc3RkZXJyUGFuZS50ZXh0Q29udGVudCA9IFwiXCI7XG4gIHBpY3R1cmVQYW5lLmhpZGRlbiA9IHRydWU7XG59XG5cbi8qKiBBcHBlbmQgYSBzdHJlYW1lZCBjaHVuayB0byBpdHMgcGFuZTsgY2FsbGVkIHBlciBmZF93cml0ZSBhcyB0aGUgcHJvZ3JhbSB3cml0ZXMuICovXG5mdW5jdGlvbiBhcHBlbmRDaHVuayhmZDogbnVtYmVyLCB0ZXh0OiBzdHJpbmcpOiB2b2lkIHtcbiAgY29uc3QgcGFuZSA9IGZkID09PSAyID8gc3RkZXJyUGFuZSA6IHN0ZG91dFBhbmU7XG4gIHBhbmUudGV4dENvbnRlbnQgKz0gdGV4dDtcbn1cblxuZnVuY3Rpb24gcmVuZGVyUGljdHVyZShwaWN0dXJlOiBQaWN0dXJlKTogdm9pZCB7XG4gIGNvbnN0IHcgPSBNYXRoLmNlaWwocGljdHVyZS53aWR0aCAvIHBpY3R1cmUuc3RlcCk7XG4gIGNvbnN0IGggPSBNYXRoLmNlaWwocGljdHVyZS5oZWlnaHQgLyBwaWN0dXJlLnN0ZXApO1xuICBwaWN0dXJlQ2FudmFzLndpZHRoID0gdztcbiAgcGljdHVyZUNhbnZhcy5oZWlnaHQgPSBoO1xuICBjb25zdCBjb250ZXh0ID0gcGljdHVyZUNhbnZhcy5nZXRDb250ZXh0KFwiMmRcIik7XG4gIGlmIChjb250ZXh0ICE9PSBudWxsKSB7XG4gICAgLy8gVGhlIGVsZW1lbnQgY29weSByZS13cmFwcyB0aGUgUkdCQSBhcyBhbiBBcnJheUJ1ZmZlci1iYWNrZWQgdmlldyBcdTIwMTQgdGhlXG4gICAgLy8gc2hhcGUgSW1hZ2VEYXRhIGFjY2VwdHMgKHRoZSBzaXRlJ3Mgb3duIHdpZGVuaW5nIG5vdGUgYXBwbGllcyBoZXJlIHRvbykuXG4gICAgY29udGV4dC5wdXRJbWFnZURhdGEobmV3IEltYWdlRGF0YShuZXcgVWludDhDbGFtcGVkQXJyYXkocGljdHVyZS5yZ2JhKSwgdywgaCksIDAsIDApO1xuICB9XG4gIHBpY3R1cmVDYXB0aW9uLnRleHRDb250ZW50ID1cbiAgICBgJHtwaWN0dXJlLmZvcm1hdH0gXHUwMEI3ICR7cGljdHVyZS53aWR0aH1cdTAwRDcke3BpY3R1cmUuaGVpZ2h0fWAgK1xuICAgIChwaWN0dXJlLnN0ZXAgPiAxID8gYCBcdTAwQjcgcHJldmlldyBzdWJzYW1wbGVkIDEvJHtwaWN0dXJlLnN0ZXB9YCA6IFwiXCIpO1xuICBwaWN0dXJlUGFuZS5oaWRkZW4gPSBmYWxzZTtcbn1cblxuLyogLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tICovXG4vKiBSdW5uaW5nIChpbiB0aGUgd29ya2VyKSAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICovXG4vKiAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0gKi9cblxuaW50ZXJmYWNlIFJ1bk91dGNvbWUgZXh0ZW5kcyBSdW5SZXN1bHQge1xuICBkaWFnbm9zdGljczogTG9jYXRlZERpYWdbXTtcbiAgY29tcGlsZU1zOiBudW1iZXI7XG4gIGNvbXBpbGVPazogYm9vbGVhbjtcbiAgd2FzbUJ5dGVzPzogbnVtYmVyO1xuICBwaWN0dXJlPzogUGljdHVyZTtcbn1cblxubGV0IHdvcmtlcjogV29ya2VyIHwgdW5kZWZpbmVkO1xubGV0IHdvcmtlclRpbWVyOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRUaW1lb3V0PiB8IHVuZGVmaW5lZDtcbmxldCBydW5TZXEgPSAwO1xuXG4vKiogU3RvcCB0aGUgY3VycmVudCBydW4ncyB3b3JrZXIsIGlmIG9uZSBpcyBhbGl2ZS4gVGhlIFN0b3AgYnV0dG9uJ3MgbGF3LiAqL1xuZnVuY3Rpb24gc3RvcFJ1bigpOiB2b2lkIHtcbiAgaWYgKHdvcmtlciA9PT0gdW5kZWZpbmVkKSByZXR1cm47XG4gIHdvcmtlci50ZXJtaW5hdGUoKTtcbiAgd29ya2VyID0gdW5kZWZpbmVkO1xuICBpZiAod29ya2VyVGltZXIgIT09IHVuZGVmaW5lZCkgY2xlYXJUaW1lb3V0KHdvcmtlclRpbWVyKTtcbiAgd29ya2VyVGltZXIgPSB1bmRlZmluZWQ7XG4gIGZpbmlzaFJ1bih7IG9rOiBmYWxzZSwgdGltZWRPdXQ6IHRydWUgfSk7XG59XG5cbmxldCBmaW5pc2hDdXJyZW50OiAoKG91dGNvbWU6IFJ1bk91dGNvbWUpID0+IHZvaWQpIHwgdW5kZWZpbmVkO1xuXG5mdW5jdGlvbiBmaW5pc2hSdW4ocmVzdWx0OiBSdW5SZXN1bHQpOiB2b2lkIHtcbiAgY29uc3QgZmluaXNoID0gZmluaXNoQ3VycmVudDtcbiAgZmluaXNoQ3VycmVudCA9IHVuZGVmaW5lZDtcbiAgcnVuQnV0dG9uLmRpc2FibGVkID0gZmFsc2U7XG4gIHN0b3BCdXR0b24uZGlzYWJsZWQgPSB0cnVlO1xuICBpZiAoZmluaXNoID09PSB1bmRlZmluZWQpIHJldHVybjtcbiAgZmluaXNoKHsgLi4ucmVzdWx0LCBkaWFnbm9zdGljczogbGFzdERpYWdub3N0aWNzLCBjb21waWxlTXM6IGxhc3RDb21waWxlTXMsIGNvbXBpbGVPazogbGFzdENvbXBpbGVPaywgd2FzbUJ5dGVzOiBsYXN0V2FzbUJ5dGVzIH0pO1xufVxuXG5sZXQgbGFzdERpYWdub3N0aWNzOiBMb2NhdGVkRGlhZ1tdID0gW107XG5sZXQgbGFzdENvbXBpbGVNcyA9IDA7XG5sZXQgbGFzdENvbXBpbGVPayA9IGZhbHNlO1xubGV0IGxhc3RXYXNtQnl0ZXM6IG51bWJlciB8IHVuZGVmaW5lZDtcblxuLyoqXG4gKiBDb21waWxlIHdoYXQgdGhlIGVkaXRvciBob2xkcyBhbmQgcnVuIGl0IGluIGEgZnJlc2ggd29ya2VyLiBUaGUgY29tcGlsZVxuICogaGFwcGVucyBoZXJlICh0aGUgd2luZG93IG93bnMgdGhlIGNvbXBpbGVyKSwgdGhlIHJ1biBvZmYgdGhlIHdpbmRvdydzXG4gKiB0aHJlYWQ7IHN0ZG91dCBhbmQgc3RkZXJyIHN0cmVhbSBwZXIgZmRfd3JpdGUgY2h1bmsgd2hpbGUgdGhlIHByb2dyYW1cbiAqIHJ1bnMsIGFuZCB0aGUgcnVuIGlzIHN0b3BwZWQgYXQgYExJTUlUX01TYCBieSB0ZXJtaW5hdGluZyB0aGUgd29ya2VyIFx1MjAxNFxuICogdGhlIHNpdGUncyBsYXcsIGJlY2F1c2UgYSB3YXNtIGNhbGwgY2Fubm90IGJlIGludGVycnVwdGVkLCBvbmx5IHRoZSB0aHJlYWRcbiAqIGNhcnJ5aW5nIGl0IGtpbGxlZC5cbiAqL1xuYXN5bmMgZnVuY3Rpb24gcnVuUHJvZ3JhbSgpOiBQcm9taXNlPFJ1bk91dGNvbWU+IHtcbiAgaWYgKGZpbmlzaEN1cnJlbnQgIT09IHVuZGVmaW5lZCkgc3RvcFJ1bigpO1xuXG4gIGNvbnN0IGNvbXBpbGVkID0gY29tcGlsZUN1cnJlbnQoKTtcbiAgbGFzdERpYWdub3N0aWNzID0gY29tcGlsZWQuZGlhZ25vc3RpY3M7XG4gIGxhc3RDb21waWxlTXMgPSBjb21waWxlZC5jb21waWxlTXM7XG4gIGxhc3RDb21waWxlT2sgPSBjb21waWxlZC5vaztcbiAgbGFzdFdhc21CeXRlcyA9IGNvbXBpbGVkLndhc20/Lmxlbmd0aDtcbiAgcmVuZGVyRGlhZ25vc3RpY3MoY29tcGlsZWQuZGlhZ25vc3RpY3MpO1xuICBpZiAoIWNvbXBpbGVkLm9rKSB7XG4gICAgY29uc3QgZXJyb3JzID0gY29tcGlsZWQuZGlhZ25vc3RpY3MuZmlsdGVyKChkKSA9PiBkLnNldmVyaXR5ID09PSBcImVycm9yXCIpLmxlbmd0aDtcbiAgICBzZXRTdGF0dXMoXCJlcnJvclwiLCBlcnJvcnMgPiAwID8gYGRpZCBub3QgY29tcGlsZSBcdTIwMTQgJHtlcnJvcnN9IGVycm9yJHtlcnJvcnMgPT09IDEgPyBcIlwiIDogXCJzXCJ9YCA6IFwiZGlkIG5vdCBjb21waWxlXCIpO1xuICAgIHN0YXR1c0RldGFpbC50ZXh0Q29udGVudCA9IGBjb21waWxlZCBpbiAke2NvbXBpbGVkLmNvbXBpbGVNcy50b0ZpeGVkKDEpfSBtc2A7XG4gICAgY2xlYXJQYW5lcygpO1xuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgZGlhZ25vc3RpY3M6IGNvbXBpbGVkLmRpYWdub3N0aWNzLCBjb21waWxlTXM6IGNvbXBpbGVkLmNvbXBpbGVNcywgY29tcGlsZU9rOiBmYWxzZSB9O1xuICB9XG5cbiAgY29uc3Qgd2FzbSA9IGNvbXBpbGVkLndhc20hO1xuICAvLyBDYXB0dXJlZCBCRUZPUkUgdGhlIHRyYW5zZmVyOiBwb3N0aW5nIHRoZSBtb2R1bGUgYnl0ZXMgZGV0YWNoZXMgdGhlXG4gIC8vIHJlbmRlcmVyJ3MgdmlldyBvZiB0aGUgYnVmZmVyICh0aGUgd29ya2VyIG93bnMgaXQgZnJvbSB0aGVuIG9uKSwgc28gdGhlXG4gIC8vIGJ5dGUgY291bnQgaXMgcmVhZCBvZmYgdGhlIGxpdmUgdmlldyBvbmNlLCBoZXJlLlxuICBjb25zdCB3YXNtQnl0ZXMgPSB3YXNtLmxlbmd0aDtcbiAgY29uc3Qgc2VxID0gKytydW5TZXE7XG4gIHJ1bkJ1dHRvbi5kaXNhYmxlZCA9IHRydWU7XG4gIHN0b3BCdXR0b24uZGlzYWJsZWQgPSBmYWxzZTtcbiAgY2xlYXJQYW5lcygpO1xuICBzZXRTdGF0dXMoXCJidXN5XCIsIFwicnVubmluZ1x1MjAyNlwiKTtcblxuICBjb25zdCBvdXRjb21lID0gYXdhaXQgbmV3IFByb21pc2U8UnVuUmVzdWx0PigocmVzb2x2ZSkgPT4ge1xuICAgIGxldCBwcmludGVkID0gXCJcIjtcbiAgICBsZXQgc3RkZXJyID0gXCJcIjtcbiAgICBjb25zdCB3b3JrZXJVcmwgPSBuZXcgVVJMKFwiLi9ydW4td29ya2VyLmpzXCIsIGltcG9ydC5tZXRhLnVybCk7XG4gICAgY29uc3QgdyA9IG5ldyBXb3JrZXIod29ya2VyVXJsLCB7IHR5cGU6IFwibW9kdWxlXCIgfSk7XG4gICAgd29ya2VyID0gdztcbiAgICBmaW5pc2hDdXJyZW50ID0gdW5kZWZpbmVkO1xuXG4gICAgdy5vbm1lc3NhZ2UgPSAoZXZlbnQ6IE1lc3NhZ2VFdmVudDx7IGlkOiBudW1iZXI7IGNodW5rPzogeyBmZDogbnVtYmVyOyB0ZXh0OiBzdHJpbmcgfTsgcmVzdWx0PzogUnVuUmVzdWx0IH0+KSA9PiB7XG4gICAgICBjb25zdCB7IGlkLCBjaHVuaywgcmVzdWx0IH0gPSBldmVudC5kYXRhO1xuICAgICAgaWYgKGlkICE9PSBzZXEpIHJldHVybjtcbiAgICAgIGlmIChjaHVuayAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICAgIGlmIChjaHVuay5mZCA9PT0gMikgc3RkZXJyICs9IGNodW5rLnRleHQ7XG4gICAgICAgIGVsc2UgcHJpbnRlZCArPSBjaHVuay50ZXh0O1xuICAgICAgICBhcHBlbmRDaHVuayhjaHVuay5mZCwgY2h1bmsudGV4dCk7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICAgIGlmIChyZXN1bHQgPT09IHVuZGVmaW5lZCkgcmV0dXJuO1xuICAgICAgY29uc3QgbWVyZ2VkOiBSdW5SZXN1bHQgPSB7IC4uLnJlc3VsdCB9O1xuICAgICAgaWYgKG1lcmdlZC5wcmludGVkID09PSB1bmRlZmluZWQgJiYgcHJpbnRlZCAhPT0gXCJcIikgbWVyZ2VkLnByaW50ZWQgPSBwcmludGVkO1xuICAgICAgaWYgKG1lcmdlZC5zdGRlcnIgPT09IHVuZGVmaW5lZCAmJiBzdGRlcnIgIT09IFwiXCIpIG1lcmdlZC5zdGRlcnIgPSBzdGRlcnI7XG4gICAgICBmaW5pc2hDdXJyZW50ID0gdW5kZWZpbmVkO1xuICAgICAgY2xlYW51cFdvcmtlcigpO1xuICAgICAgcmVzb2x2ZShtZXJnZWQpO1xuICAgIH07XG4gICAgdy5vbmVycm9yID0gKGV2ZW50KSA9PiB7XG4gICAgICBldmVudC5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgZmluaXNoQ3VycmVudCA9IHVuZGVmaW5lZDtcbiAgICAgIGNsZWFudXBXb3JrZXIoKTtcbiAgICAgIHJlc29sdmUoeyBvazogZmFsc2UsIHJ1bnRpbWVFcnJvcjogXCJ0aGUgcnVuIHdvcmtlciBmYWlsZWQgdG8gc3RhcnRcIiB9KTtcbiAgICB9O1xuICAgIHdvcmtlclRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICAvLyBUaGUgbGltaXQ6IHRlcm1pbmF0ZSB0aGUgd29ya2VyLCByZXBvcnQgdGhlIHJ1biBhcyBzdG9wcGVkLiBUaGVcbiAgICAgIC8vIHBhcnRpYWwgc3Rkb3V0IGFscmVhZHkgc3RyZWFtZWQgaW50byB0aGUgcGFuZSBzdGF5cyB0aGVyZS5cbiAgICAgIHN0b3BSdW4oKTtcbiAgICB9LCBMSU1JVF9NUyk7XG5cbiAgICBmdW5jdGlvbiBjbGVhbnVwV29ya2VyKCk6IHZvaWQge1xuICAgICAgdy50ZXJtaW5hdGUoKTtcbiAgICAgIGlmICh3b3JrZXJUaW1lciAhPT0gdW5kZWZpbmVkKSBjbGVhclRpbWVvdXQod29ya2VyVGltZXIpO1xuICAgICAgd29ya2VyVGltZXIgPSB1bmRlZmluZWQ7XG4gICAgICBpZiAod29ya2VyID09PSB3KSB3b3JrZXIgPSB1bmRlZmluZWQ7XG4gICAgfVxuXG4gICAgdy5wb3N0TWVzc2FnZShcbiAgICAgIHsgaWQ6IHNlcSwgd2FzbSwgc291cmNlOiBjb21waWxlZC5jb21wb3NpdGUgfSxcbiAgICAgIC8vIEhhbmQgdGhlIG1vZHVsZSBieXRlcyBvdmVyIGJ5IHRyYW5zZmVyOiB0aGUgd2luZG93IGtlZXBzIG5vIGNvcHkuXG4gICAgICBbd2FzbS5idWZmZXJdLFxuICAgICk7XG4gIH0pO1xuXG4gIGNvbnN0IHJlc3VsdDogUnVuT3V0Y29tZSA9IHtcbiAgICAuLi5vdXRjb21lLFxuICAgIGRpYWdub3N0aWNzOiBjb21waWxlZC5kaWFnbm9zdGljcyxcbiAgICBjb21waWxlTXM6IGNvbXBpbGVkLmNvbXBpbGVNcyxcbiAgICBjb21waWxlT2s6IHRydWUsXG4gICAgd2FzbUJ5dGVzLFxuICB9O1xuXG4gIGlmIChyZXN1bHQudGltZWRPdXQgPT09IHRydWUpIHtcbiAgICBzZXRTdGF0dXMoXCJlcnJvclwiLCBgc3RvcHBlZCBhdCB0aGUgJHtMSU1JVF9NUyAvIDEwMDB9IHMgbGltaXRgKTtcbiAgICBzdGF0dXNEZXRhaWwudGV4dENvbnRlbnQgPSBgdGhlIHdvcmtlciB3YXMgdGVybWluYXRlZDsgcGFydGlhbCBzdGRvdXQgc3RheXMgaW4gdGhlIHBhbmVgO1xuICAgIHJldHVybiByZXN1bHQ7XG4gIH1cbiAgaWYgKHJlc3VsdC5vayA9PT0gdHJ1ZSkge1xuICAgIGNvbnN0IGxlYWtzID0gcmVzdWx0LmxpdmVPYmplY3RzID8/IDA7XG4gICAgc2V0U3RhdHVzKFwib2tcIiwgYG9rIFx1MjAxNCBtYWluKCkgLT4gJHtyZXN1bHQudmFsdWUgPz8gXCIoKVwifWApO1xuICAgIHN0YXR1c0RldGFpbC50ZXh0Q29udGVudCA9XG4gICAgICBgY29tcGlsZWQgaW4gJHtjb21waWxlZC5jb21waWxlTXMudG9GaXhlZCgxKX0gbXMgXHUwMEI3IHJhbiBpbiAkeyhyZXN1bHQucnVuTXMgPz8gMCkudG9GaXhlZCgxKX0gbXMgXHUwMEI3IGAgK1xuICAgICAgYCR7d2FzbUJ5dGVzfSB3YXNtIGJ5dGVzIFx1MDBCNyAke2xlYWtzfSBvYmplY3Qke2xlYWtzID09PSAxID8gXCJcIiA6IFwic1wifSBsZWFrZWRgO1xuICB9IGVsc2UgaWYgKHJlc3VsdC5ub01haW4gPT09IHRydWUpIHtcbiAgICBzZXRTdGF0dXMoXCJlcnJvclwiLCBcIm5vIG1haW4gdG8gcnVuXCIpO1xuICAgIHN0YXR1c0RldGFpbC50ZXh0Q29udGVudCA9IGBjb21waWxlZCBpbiAke2NvbXBpbGVkLmNvbXBpbGVNcy50b0ZpeGVkKDEpfSBtcyBcdTIwMTQgdGhlIHJvb3QgZmlsZSBkZWZpbmVzIG5vIG1haW5gO1xuICB9IGVsc2Uge1xuICAgIHNldFN0YXR1cyhcImVycm9yXCIsIGBmYWlsZWQgXHUyMDE0ICR7cmVzdWx0LnJ1bnRpbWVFcnJvciA/PyBcInJ1bnRpbWUgZXJyb3JcIn1gKTtcbiAgICBzdGF0dXNEZXRhaWwudGV4dENvbnRlbnQgPSBgY29tcGlsZWQgaW4gJHtjb21waWxlZC5jb21waWxlTXMudG9GaXhlZCgxKX0gbXMgXHUwMEI3IHN0b3BwZWQgYWZ0ZXIgJHsocmVzdWx0LnJ1bk1zID8/IDApLnRvRml4ZWQoMSl9IG1zYDtcbiAgfVxuXG4gIC8vIFRoZSBtZWRpYSBsYXc6IHN0ZG91dCB0aGF0IGJlZ2lucyB3aXRoIGEgcmVjb2duaXplZCByYXN0ZXIgcmVuZGVycyBhcyBhXG4gIC8vIHBpY3R1cmUgYmVzaWRlIHRoZSBwYW5lcyAodGhlIHRleHQga2VlcHMgYWxsIG9mIGl0LCBsaWtlIHRoZSBzaXRlIGRvZXMpLlxuICBjb25zdCBwaWN0dXJlID0gcmVzdWx0LnByaW50ZWQgIT09IHVuZGVmaW5lZCA/IGRldGVjdFBpY3R1cmUocmVzdWx0LnByaW50ZWQpIDogdW5kZWZpbmVkO1xuICBpZiAocGljdHVyZSAhPT0gdW5kZWZpbmVkKSByZW5kZXJQaWN0dXJlKHBpY3R1cmUpO1xuICByZXN1bHQucGljdHVyZSA9IHBpY3R1cmU7XG4gIHJldHVybiByZXN1bHQ7XG59XG5cbi8qKlxuICogVGhlIGNlbnRlciBwaXhlbCBvZiB0aGUgcmVuZGVyZWQgcGljdHVyZSBjYW52YXMsIGFzIHRleHQgXHUyMDE0IHRoZSBzbW9rZSBydW4nc1xuICogcHJvb2YgdGhhdCB0aGUgY2FudmFzIGFjdHVhbGx5IHBhaW50ZWQgKGEgYHB1dEltYWdlRGF0YWAgdGhhdCBuZXZlciBsYW5kZWRcbiAqIHdvdWxkIGxlYXZlIHRyYW5zcGFyZW50IGJsYWNrLCBhbmQgdGhlIHBpbiB3b3VsZCBmYWlsKS5cbiAqL1xuZnVuY3Rpb24gY2FudmFzQ2VudGVyUGl4ZWwoKTogc3RyaW5nIHwgdW5kZWZpbmVkIHtcbiAgaWYgKHBpY3R1cmVQYW5lLmhpZGRlbikgcmV0dXJuIHVuZGVmaW5lZDtcbiAgY29uc3QgY29udGV4dCA9IHBpY3R1cmVDYW52YXMuZ2V0Q29udGV4dChcIjJkXCIpO1xuICBpZiAoY29udGV4dCA9PT0gbnVsbCkgcmV0dXJuIHVuZGVmaW5lZDtcbiAgY29uc3QgZGF0YSA9IGNvbnRleHQuZ2V0SW1hZ2VEYXRhKFxuICAgIChwaWN0dXJlQ2FudmFzLndpZHRoIC8gMikgfCAwLFxuICAgIChwaWN0dXJlQ2FudmFzLmhlaWdodCAvIDIpIHwgMCxcbiAgICAxLFxuICAgIDEsXG4gICkuZGF0YTtcbiAgcmV0dXJuIGAke2RhdGFbMF19LCR7ZGF0YVsxXX0sJHtkYXRhWzJdfSwke2RhdGFbM119YDtcbn1cblxuLyogLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tICovXG4vKiBEZW1vIGxvYWRpbmcsIHBpbnMsIHRoZSBzbW9rZSBoYXJuZXNzICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICovXG4vKiAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0gKi9cblxuYXN5bmMgZnVuY3Rpb24gbG9hZERlbW8oZmlsZTogc3RyaW5nKTogUHJvbWlzZTx2b2lkPiB7XG4gIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYC4uL2RlbW9zLyR7ZmlsZX1gKTtcbiAgaWYgKCFyZXNwb25zZS5vaykgdGhyb3cgbmV3IEVycm9yKGBkZW1vcy8ke2ZpbGV9IGZhaWxlZCB0byBsb2FkOiAke3Jlc3BvbnNlLnN0YXR1c31gKTtcbiAgY29uc3Qgc291cmNlID0gYXdhaXQgcmVzcG9uc2UudGV4dCgpO1xuICBlZGl0b3IudmFsdWUgPSBzb3VyY2U7XG4gIGNvbnN0IHRpdGxlID0gL15cXC9cXC8gdGl0bGU6ICguKikkL20uZXhlYyhzb3VyY2UpPy5bMV0gPz8gZmlsZTtcbiAgZGVtb1RpdGxlLnRleHRDb250ZW50ID0gdGl0bGU7XG4gIGRlbW9CbHVyYi50ZXh0Q29udGVudCA9IERFTU9TLmZpbmQoKGQpID0+IGQuZmlsZSA9PT0gZmlsZSk/LmJsdXJiID8/IFwiXCI7XG4gIGNsZWFyUGFuZXMoKTtcbiAgcmVuZGVyRGlhZ25vc3RpY3MoW10pO1xuICB2b2lkIGxpdmVDaGVjaygpO1xufVxuXG4vKiogVGhlIHBpbnMgYSBkZW1vJ3MgaGVhZGVyIGNhcnJpZXMsIHBhcnNlZCBsaWtlIHRvb2xzL2V4YW1wbGVzLnRlc3QubWpzIHJlYWRzIHRoZW0uICovXG5mdW5jdGlvbiBwYXJzZVBpbnMoc291cmNlOiBzdHJpbmcpOiB7IGV4cGVjdD86IHN0cmluZzsgZXhwZWN0UHJpbnQ6IHN0cmluZ1tdIH0ge1xuICBjb25zdCBleHBlY3QgPSAvXlxcL1xcLyBleHBlY3Q6ICguKikkL20uZXhlYyhzb3VyY2UpPy5bMV07XG4gIGNvbnN0IGV4cGVjdFByaW50ID0gWy4uLnNvdXJjZS5tYXRjaEFsbCgvXlxcL1xcLyBleHBlY3QtcHJpbnQ6ICguKikkL2dtKV0ubWFwKChtKSA9PiBtWzFdKTtcbiAgcmV0dXJuIGV4cGVjdCAhPT0gdW5kZWZpbmVkID8geyBleHBlY3QsIGV4cGVjdFByaW50IH0gOiB7IGV4cGVjdFByaW50IH07XG59XG5cbi8qKlxuICogVGhlIHNtb2tlIGhhcm5lc3M6IGBlbGVjdHJvbiAuIC0tc21va2VgIGxvYWRzIHRoZSB3aW5kb3cgaGlkZGVuIHdpdGhcbiAqID9zbW9rZT0xIGFuZCB0aGUgbWFpbiBwcm9jZXNzIGNhbGxzIHRoaXMgb25jZS4gRXZlcnkgYnVpbHQtaW4gZGVtbyBydW5zXG4gKiB0aHJvdWdoIHRoZSBTQU1FIHBhdGggdGhlIFJ1biBidXR0b24gdXNlcyBcdTIwMTQgY29tcGlsZSBpbiB0aGUgd2luZG93LCBydW4gaW5cbiAqIHRoZSB3b3JrZXIsIHN0cmVhbSwgdGhlbiBwaW46IHRoZSBgLy8gZXhwZWN0OmAgdmFsdWUgYW5kIGV2ZXJ5XG4gKiBgLy8gZXhwZWN0LXByaW50OmAgbGluZSBtdXN0IGFwcGVhciwgYW5kIGEgY2xlYW4gcnVuIG11c3QgbGVhayAwIG9iamVjdHMuXG4gKiBUaGUgY2FwdHVyZWQgcmVwb3J0IGdvZXMgdG8gdGhlIHRlcm1pbmFsOyB0aGUgd2luZG93IHN0YXlzIHJlbmRlcmVkIHNvIHRoZVxuICogbWFpbiBwcm9jZXNzIGNhbiBzY3JlZW5zaG90IGl0IGFmdGVyd2FyZHMuXG4gKi9cbmFzeW5jIGZ1bmN0aW9uIHJ1blNtb2tlKCk6IFByb21pc2U8eyBsaW5lczogc3RyaW5nW107IGFsbE9rOiBib29sZWFuIH0+IHtcbiAgY29uc3QgbGluZXM6IHN0cmluZ1tdID0gW107XG4gIGxldCBhbGxPayA9IHRydWU7XG4gIGZvciAoY29uc3QgZGVtbyBvZiBERU1PUykge1xuICAgIGNvbnN0IHVuYXZhaWxhYmxlID0gZGVtby5maWxlID09PSBcInNpbWQtbGFuZXMucmhvXCIgJiYgIWNvbXBpbGVyLnNpbWRTdXBwb3J0ZWQoKTtcbiAgICBpZiAodW5hdmFpbGFibGUpIHtcbiAgICAgIGxpbmVzLnB1c2goYD09ICR7ZGVtby5maWxlfSBcdTIwMTQgU0tJUFBFRDogdGhpcyBlbmdpbmUgbGFja3MgMTI4LWJpdCBTSU1EICh2MTI4KWApO1xuICAgICAgY29udGludWU7XG4gICAgfVxuICAgIGF3YWl0IGxvYWREZW1vKGRlbW8uZmlsZSk7XG4gICAgY29uc3Qgb3V0Y29tZSA9IGF3YWl0IHJ1blByb2dyYW0oKTtcbiAgICBjb25zdCBwaW5zID0gcGFyc2VQaW5zKGVkaXRvci52YWx1ZSk7XG4gICAgY29uc3QgcHJpbnRlZExpbmVzID0gKG91dGNvbWUucHJpbnRlZCA/PyBcIlwiKS5zcGxpdChcIlxcblwiKTtcbiAgICBjb25zdCB2YWx1ZU9rID0gcGlucy5leHBlY3QgIT09IHVuZGVmaW5lZCA/IG91dGNvbWUudmFsdWUgPT09IHBpbnMuZXhwZWN0IDogb3V0Y29tZS5vaztcbiAgICBjb25zdCBtaXNzaW5nID0gcGlucy5leHBlY3RQcmludC5maWx0ZXIoKHBpbikgPT4gIXByaW50ZWRMaW5lcy5pbmNsdWRlcyhwaW4pKTtcbiAgICBjb25zdCBsZWFrcyA9IG91dGNvbWUubGl2ZU9iamVjdHMgPz8gMDtcbiAgICBjb25zdCBjbGVhbiA9IG91dGNvbWUub2sgPT09IHRydWUgJiYgbGVha3MgPT09IDA7XG4gICAgbGV0IG9rID0gdmFsdWVPayAmJiBtaXNzaW5nLmxlbmd0aCA9PT0gMCAmJiBjbGVhbjtcbiAgICBpZiAoZGVtby5maWxlID09PSBcInBpY3R1cmUtcHBtLnJob1wiICYmIG91dGNvbWUucGljdHVyZSA9PT0gdW5kZWZpbmVkKSB7XG4gICAgICBvayA9IGZhbHNlO1xuICAgICAgbGluZXMucHVzaChcIi0tIHBpY3R1cmUgcGluIEZBSUxFRDogdGhlIHN0ZG91dCBkaWQgbm90IHBhcnNlIGFzIGEgcGljdHVyZVwiKTtcbiAgICB9XG4gICAgLy8gVGhlIHBpY3R1cmUgbXVzdCBiZSBvbiB0aGUgY2FudmFzIHRvbzogYSBjZW50ZXIgcGl4ZWwgdGhhdCBpcyBub3RcbiAgICAvLyB0cmFuc3BhcmVudCBibGFjayBwcm92ZXMgcHV0SW1hZ2VEYXRhIGxhbmRlZCBpbiB0aGUgcGFuZS5cbiAgICBsZXQgY2FudmFzUGl4ZWw6IHN0cmluZyB8IHVuZGVmaW5lZDtcbiAgICBpZiAoZGVtby5maWxlID09PSBcInBpY3R1cmUtcHBtLnJob1wiKSB7XG4gICAgICBjYW52YXNQaXhlbCA9IGNhbnZhc0NlbnRlclBpeGVsKCk7XG4gICAgICBpZiAoY2FudmFzUGl4ZWwgPT09IHVuZGVmaW5lZCB8fCBjYW52YXNQaXhlbCA9PT0gXCIwLDAsMCwwXCIpIHtcbiAgICAgICAgb2sgPSBmYWxzZTtcbiAgICAgICAgbGluZXMucHVzaChcIi0tIHBpY3R1cmUgcGluIEZBSUxFRDogdGhlIGNhbnZhcyBuZXZlciBwYWludGVkXCIpO1xuICAgICAgfVxuICAgIH1cbiAgICBhbGxPayAmJj0gb2s7XG4gICAgbGluZXMucHVzaChcbiAgICAgIGA9PSAke2RlbW8uZmlsZX0gXHUyMDE0ICR7b2sgPyBcIm9rXCIgOiBcIkZBSUxcIn06IG1haW4oKSAtPiAke291dGNvbWUudmFsdWUgPz8gXCJcdTIwMTRcIn0gXHUwMEI3IGAgK1xuICAgICAgICBgJHsob3V0Y29tZS5ydW5NcyA/PyAwKS50b0ZpeGVkKDEpfSBtcyBcdTAwQjcgJHtvdXRjb21lLndhc21CeXRlcyA/PyAwfSB3YXNtIGJ5dGVzIFx1MDBCNyAke2xlYWtzfSBsZWFrZWRgLFxuICAgICk7XG4gICAgbGluZXMucHVzaChcIi0tIHN0ZG91dCBiZWdpblwiKTtcbiAgICBsaW5lcy5wdXNoKG91dGNvbWUucHJpbnRlZCA/PyBcIlwiKTtcbiAgICBsaW5lcy5wdXNoKFwiLS0gc3Rkb3V0IGVuZFwiKTtcbiAgICBpZiAobWlzc2luZy5sZW5ndGggPiAwKSBsaW5lcy5wdXNoKGAtLSBwaW5zIG1pc3Npbmc6ICR7SlNPTi5zdHJpbmdpZnkobWlzc2luZyl9YCk7XG4gICAgaWYgKG91dGNvbWUucGljdHVyZSAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICBsaW5lcy5wdXNoKFxuICAgICAgICBgLS0gcGljdHVyZTogJHtvdXRjb21lLnBpY3R1cmUuZm9ybWF0fSAke291dGNvbWUucGljdHVyZS53aWR0aH14JHtvdXRjb21lLnBpY3R1cmUuaGVpZ2h0fSByZW5kZXJlZCB0byB0aGUgcGFuZWAgK1xuICAgICAgICAgIChjYW52YXNQaXhlbCAhPT0gdW5kZWZpbmVkID8gYCAoY2FudmFzIGNlbnRlciBSR0IgJHtjYW52YXNQaXhlbH0pYCA6IFwiXCIpLFxuICAgICAgKTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIHsgbGluZXMsIGFsbE9rIH07XG59XG5cbi8qIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLSAqL1xuLyogV2lyaW5nICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAqL1xuLyogLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tICovXG5cbmxldCBsaXZlQ2hlY2tUaW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0VGltZW91dD4gfCB1bmRlZmluZWQ7XG5cbi8qKiBUeXBlLWNoZWNrIG9uIGVhY2gga2V5c3Ryb2tlIChkZWJvdW5jZWQpOiBjb21waWxlIG9ubHksIG5ldmVyIHJ1bi4gKi9cbmZ1bmN0aW9uIGxpdmVDaGVjaygpOiB2b2lkIHtcbiAgaWYgKGxpdmVDaGVja1RpbWVyICE9PSB1bmRlZmluZWQpIGNsZWFyVGltZW91dChsaXZlQ2hlY2tUaW1lcik7XG4gIGxpdmVDaGVja1RpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XG4gICAgbGl2ZUNoZWNrVGltZXIgPSB1bmRlZmluZWQ7XG4gICAgY29uc3QgY29tcGlsZWQgPSBjb21waWxlQ3VycmVudCgpO1xuICAgIHJlbmRlckRpYWdub3N0aWNzKGNvbXBpbGVkLmRpYWdub3N0aWNzKTtcbiAgICBpZiAoY29tcGlsZWQub2spIHtcbiAgICAgIHNldFN0YXR1cyhcImlkbGVcIiwgXCJjb21waWxlZCBcdTIwMTQgcmVhZHkgdG8gcnVuXCIpO1xuICAgICAgc3RhdHVzRGV0YWlsLnRleHRDb250ZW50ID1cbiAgICAgICAgYHR5cGUtY2hlY2tlZCBpbiAke2NvbXBpbGVkLmNvbXBpbGVNcy50b0ZpeGVkKDEpfSBtcyBcdTAwQjcgJHtjb21waWxlZC53YXNtPy5sZW5ndGggPz8gMH0gd2FzbSBieXRlc2A7XG4gICAgfSBlbHNlIHtcbiAgICAgIGNvbnN0IGVycm9ycyA9IGNvbXBpbGVkLmRpYWdub3N0aWNzLmZpbHRlcigoZCkgPT4gZC5zZXZlcml0eSA9PT0gXCJlcnJvclwiKS5sZW5ndGg7XG4gICAgICBzZXRTdGF0dXMoXCJlcnJvclwiLCBlcnJvcnMgPiAwID8gYCR7ZXJyb3JzfSBlcnJvciR7ZXJyb3JzID09PSAxID8gXCJcIiA6IFwic1wifWAgOiBcImRpZCBub3QgY29tcGlsZVwiKTtcbiAgICAgIHN0YXR1c0RldGFpbC50ZXh0Q29udGVudCA9IGB0eXBlLWNoZWNrZWQgaW4gJHtjb21waWxlZC5jb21waWxlTXMudG9GaXhlZCgxKX0gbXNgO1xuICAgIH1cbiAgfSwgMjUwKTtcbn1cblxuYXN5bmMgZnVuY3Rpb24gaW5pdCgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgYXdhaXQgbG9hZFN0ZExheWVyKCk7XG4gIGZvciAoY29uc3QgZGVtbyBvZiBERU1PUykge1xuICAgIGNvbnN0IG9wdGlvbiA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJvcHRpb25cIik7XG4gICAgb3B0aW9uLnZhbHVlID0gZGVtby5maWxlO1xuICAgIG9wdGlvbi50ZXh0Q29udGVudCA9IGRlbW8uZmlsZS5yZXBsYWNlKC9cXC5yaG8kLywgXCJcIik7XG4gICAgZGVtb1NlbGVjdC5hcHBlbmQob3B0aW9uKTtcbiAgfVxuICBkZW1vU2VsZWN0LmFkZEV2ZW50TGlzdGVuZXIoXCJjaGFuZ2VcIiwgKCkgPT4ge1xuICAgIHZvaWQgbG9hZERlbW8oZGVtb1NlbGVjdC52YWx1ZSk7XG4gIH0pO1xuICBydW5CdXR0b24uYWRkRXZlbnRMaXN0ZW5lcihcImNsaWNrXCIsICgpID0+IHZvaWQgcnVuUHJvZ3JhbSgpKTtcbiAgc3RvcEJ1dHRvbi5kaXNhYmxlZCA9IHRydWU7XG4gIHN0b3BCdXR0b24uYWRkRXZlbnRMaXN0ZW5lcihcImNsaWNrXCIsICgpID0+IHN0b3BSdW4oKSk7XG4gIGVkaXRvci5hZGRFdmVudExpc3RlbmVyKFwiaW5wdXRcIiwgKCkgPT4gbGl2ZUNoZWNrKCkpO1xuICBlZGl0b3IuYWRkRXZlbnRMaXN0ZW5lcihcImtleWRvd25cIiwgKGV2ZW50KSA9PiB7XG4gICAgaWYgKChldmVudC5tZXRhS2V5IHx8IGV2ZW50LmN0cmxLZXkpICYmIGV2ZW50LmtleSA9PT0gXCJFbnRlclwiKSB7XG4gICAgICBldmVudC5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdm9pZCBydW5Qcm9ncmFtKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGlmIChldmVudC5rZXkgPT09IFwiVGFiXCIpIHtcbiAgICAgIGV2ZW50LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICBjb25zdCB7IHNlbGVjdGlvblN0YXJ0LCBzZWxlY3Rpb25FbmQgfSA9IGVkaXRvcjtcbiAgICAgIGVkaXRvci5zZXRSYW5nZVRleHQoXCIgIFwiLCBzZWxlY3Rpb25TdGFydCwgc2VsZWN0aW9uRW5kLCBcImVuZFwiKTtcbiAgICB9XG4gIH0pO1xuICBzZXRTdGF0dXMoXCJpZGxlXCIsIFwicmVhZHlcIik7XG4gIHN0YXR1c0RldGFpbC50ZXh0Q29udGVudCA9IGByaG8gY29tcGlsZXIgJHtjb21waWxlci5WRVJTSU9OfSBcdTAwQjcgcnVucyBpbiBhIFdvcmtlciB3aXRoIGEgJHtMSU1JVF9NUyAvIDEwMDB9IHMgc3RvcCBsaW1pdGA7XG4gIGF3YWl0IGxvYWREZW1vKERFTU9TWzBdIS5maWxlKTtcbn1cblxuLy8gVGhlIHNtb2tlIGhhcm5lc3MgaXMgcmVnaXN0ZXJlZCBhcyBzb29uIGFzIHRoZSBtb2R1bGUgZXZhbHVhdGVzIChub3QgYWZ0ZXJcbi8vIGluaXQncyBmZXRjaGVzKTogdGhlIG1haW4gcHJvY2VzcyBtYXkgY2FsbCBpdCB0aGUgbW9tZW50IHRoZSBwYWdlIHJlcG9ydHNcbi8vIGl0IGZpbmlzaGVkIGxvYWRpbmcsIGFuZCBpdCBhd2FpdHMgdGhlIHNhbWUgcmVhZGluZXNzIGV2ZXJ5b25lIGVsc2UgZ2V0cy5cbmNvbnN0IHJlYWR5ID0gaW5pdCgpO1xuaWYgKG5ldyBVUkxTZWFyY2hQYXJhbXMobG9jYXRpb24uc2VhcmNoKS5nZXQoXCJzbW9rZVwiKSA9PT0gXCIxXCIpIHtcbiAgKHdpbmRvdyBhcyB1bmtub3duIGFzIHsgX19yaG9TbW9rZTogKCkgPT4gUHJvbWlzZTx7IGxpbmVzOiBzdHJpbmdbXTsgYWxsT2s6IGJvb2xlYW4gfT4gfSkuX19yaG9TbW9rZSA9XG4gICAgYXN5bmMgKCkgPT4ge1xuICAgICAgYXdhaXQgcmVhZHk7XG4gICAgICByZXR1cm4gcnVuU21va2UoKTtcbiAgICB9O1xufVxuIl0sCiAgIm1hcHBpbmdzIjogIjtBQW1CQSxZQUFZLGNBQWM7QUFVMUIsSUFBTSxRQUFxQjtBQUFBLEVBQ3pCLEVBQUUsTUFBTSxpQkFBaUIsT0FBTyx1RUFBa0U7QUFBQSxFQUNsRyxFQUFFLE1BQU0sc0JBQXNCLE9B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
