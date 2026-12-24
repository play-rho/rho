/**
 * The desktop demo's window: a small editor on the left, the run's output on
 * the right. It mirrors the website playground's shapes (packages/site), with
 * the desktop's two differences called out where they happen:
 *
 *   - the compiler runs IN the window (no bundle-over-the-network step —
 *     vendor/compiler.js is a local file), so every keystroke type-checks
 *     against the real std units, served live from the repository's
 *     canonical trees, exactly like the site's playground;
 *   - the program runs in a Worker with a stop limit, stdout and stderr
 *     STREAMING into their panes per fd_write chunk (the site collects one
 *     string at the end), and a stdout that starts with a PPM (P6) or PGM
 *     (P5) header renders as a picture — the same media law as the site's
 *     pg-media.ts, byte reconstruction included.
 *
 * No frameworks, no editor component: one textarea with monospace styling,
 * the way the site's runner is framework-free too.
 */

import * as compiler from "../vendor/compiler.js";
import type { Diagnostic, ProjectModuleInfo } from "../vendor/compiler.js";

/** One demo program shipped beside the app, in programs/ order of the picker. */
interface DemoEntry {
  file: string;
  /** One line on what the program exercises, shown under the picker. */
  blurb: string;
  /**
   * The run's verdict, pinned here in code (comments carry prose, never
   * machine expectations): main()'s return as text and every stdout line
   * that must appear.
   */
  pin: { value: string; lines: string[] };
}

const DEMOS: DemoEntry[] = [
  {
    file: "fibonacci.rho",
    blurb: "recursion and if-as-an-expression — the smallest honest program",
    pin: { value: "55", lines: [] },
  },
  {
    file: "word-frequency.rho",
    blurb: "traits, maps and tuples together — a sorted ranking",
    pin: { value: "1", lines: ["#1 the × 4", "#2 fox × 2", "#3 quick × 1"] },
  },
  {
    file: "simd-lanes.rho",
    blurb: "four f32 lanes in one v128 — WebAssembly SIMD instructions",
    pin: { value: "90", lines: [] },
  },
  {
    file: "picture-ppm.rho",
    blurb: "a PPM picture written to stdout, rendered to the pane",
    pin: {
      value: "203",
      lines: [
        "P6",
        "8 8",
        "255",
        "!!!,!'7!-B!3M!9X!?c!En!K!,',,-7,3B,9M,?X,Ec,Kn,Q!7-,73779B7?M7EX7Kc7Qn7W!B3,B97B?BBEMBKXBQcBWnB]!M9,M?7MEBMKMMQXMWcM]nMc!X?,XE7XKBXQMXWXX]cXcnXi!cE,cK7cQBcWMc]Xccccinco!nK,nQ7nWBn]MncXnicnonnu",
        "wrote 8x8 as a PPM: 203 bytes for the playground's canvas",
      ],
    },
  },
];

/** How long a run may hold its worker before the renderer stops it (the site's 5 s). */
const LIMIT_MS = 5000;

/** The demo's display path for the compiler (the project's root file). */
const ROOT_PATH = "main.rho";

/* ------------------------------------------------------------------ */
/* Types the app passes around (mirroring the compiler/playground's)   */
/* ------------------------------------------------------------------ */

interface LocatedDiag {
  severity: "error" | "warning";
  message: string;
  code?: string;
  line: number;
  col: number;
}

interface CompileOutcome {
  ok: boolean;
  diagnostics: LocatedDiag[];
  compileMs: number;
  wasm?: Uint8Array;
  /** The composite source (root, then imports) a trap's offsets resolve against. */
  composite?: string;
}

interface RunResult {
  ok: boolean;
  value?: string;
  printed?: string;
  stderr?: string;
  runMs?: number;
  liveObjects?: number;
  noMain?: boolean;
  runtimeError?: string;
  timedOut?: boolean;
}

interface Picture {
  format: "PPM" | "PGM";
  width: number;
  height: number;
  rgba: Uint8Array;
  step: number;
  end: number;
}

/* ------------------------------------------------------------------ */
/* The std layer                                                       */
/* ------------------------------------------------------------------ */

/**
 * The canonical library sources, fetched once at boot as one document the
 * main process reads LIVE from the repository's own trees (`std/` plus
 * every @rho-libs package — the demo carries no copy of any unit). Each
 * source sits under its one canonical display path — the site's stdLayerOf
 * law: the candidate the resolver probes for a first-class
 * `import "std/<stem>";` is `std/<stem>.rho`, a directory unit's entry is
 * `std/<dir>/mod.rho`, and an @rho-libs unit lives under its package route
 * (`graphics/image/mod.rho`). A unit's own sibling import (`import "hex";`
 * from `std/hash.rho`) probes `hex.rho` as written, which the resolver
 * below joins against the importing file's directory onto the same tree.
 */
const stdSources = new Map<string, string>();

/** The entry file name that makes a directory a module (the module law). */
const MOD_ENTRY = "mod.rho";

/** One directory of the layer: its .rho files and its sub-module directories. */
interface LayerDir {
  /** Full keys of the .rho files directly here (entries included), sorted. */
  files: string[];
  /** Full dir paths of the children that hold a `mod.rho`, sorted. */
  subdirs: string[];
}

/**
 * The layer's directory index, built once after the fetch — the shape the
 * resolver's enumeration law walks. `entryDirs` are the directories that
 * ARE modules (they hold a `mod.rho`); a directory without one is a plain
 * folder of file modules and never joins a module's namespace.
 */
const layerDirs = new Map<string, LayerDir>();
const entryDirs = new Set<string>();

function indexLayer(): void {
  layerDirs.clear();
  entryDirs.clear();
  const ensure = (dir: string): LayerDir => {
    const found = layerDirs.get(dir);
    if (found !== undefined) return found;
    const made: LayerDir = { files: [], subdirs: [] };
    layerDirs.set(dir, made);
    return made;
  };
  for (const path of stdSources.keys()) {
    const cut = path.lastIndexOf("/");
    const dir = cut === -1 ? "" : path.slice(0, cut);
    ensure(dir).files.push(path);
    if (path.slice(cut + 1) === MOD_ENTRY) entryDirs.add(dir);
  }
  for (const dir of entryDirs) {
    if (dir === "") continue;
    const cut = dir.lastIndexOf("/");
    ensure(cut === -1 ? "" : dir.slice(0, cut)).subdirs.push(dir);
  }
  const byName = (a: string, b: string) =>
    a.slice(a.lastIndexOf("/") + 1).localeCompare(b.slice(b.lastIndexOf("/") + 1));
  for (const d of layerDirs.values()) {
    d.files.sort(byName);
    d.subdirs.sort(byName);
  }
}

async function loadStdLayer(): Promise<void> {
  const response = await fetch("../std-layer.json");
  if (!response.ok) throw new Error(`std-layer.json failed to load: ${response.status}`);
  const layer = (await response.json()) as { files: { path: string; source: string }[] };
  for (const file of layer.files) {
    if (!stdSources.has(file.path)) stdSources.set(file.path, file.source);
  }
  indexLayer();
}

/** What one resolved import carries: a file module's located source, or a directory module's tree. */
type ResolvedImport =
  | { source: string; display: string }
  | { entry: string; files: { path: string; source: string }[] };

/**
 * A directory-module probe's answer: the entry first, then the module's
 * whole namespace — every `*.rho` under the entry's directory plus each
 * sub-module's tree (a subdirectory holding its own `mod.rho`), a plain
 * folder staying outside, and a probe nested inside another directory
 * module answering that tree without the enclosing entries. The same law
 * the disk hosts spell (tools/import-resolver.mjs, the CLI's resolver),
 * walked over the fetched layer's index. A bare string answer would hide
 * the siblings from the namespace merge — the entry's bare references to
 * its siblings' names would not resolve — so a host always enumerates.
 */
function resolveDirectoryModule(target: string): ResolvedImport | null {
  const entry = stdSources.get(target);
  if (entry === undefined) return null;
  const files: { path: string; source: string }[] = [{ path: target, source: entry }];
  // The topmost enclosing directory module: a sub-module probe walks that
  // tree with the entries above it left out.
  let top = target.slice(0, target.lastIndexOf("/"));
  for (;;) {
    const cut = top.lastIndexOf("/");
    const parent = cut === -1 ? "" : top.slice(0, cut);
    if (!entryDirs.has(parent)) break;
    top = parent;
  }
  const walk = (dir: string): void => {
    const d = layerDirs.get(dir);
    if (d === undefined) return;
    for (const path of d.files) {
      // The enclosing module's entry stays out; the probed entry is in
      // already (it goes first). A sibling sub-module's own entry is a
      // namespace member and stays.
      if (path.slice(path.lastIndexOf("/") + 1) === MOD_ENTRY && (dir === top || path === target)) {
        continue;
      }
      files.push({ path, source: stdSources.get(path)! });
    }
    for (const sub of d.subdirs) walk(sub);
  };
  walk(top);
  return { entry: target, files };
}

function resolveImport(path: string, importingFile: string): ResolvedImport | null {
  // A candidate under the importing file's directory arrives as written and
  // the host joins it; a rooted candidate arrives pre-joined. A dir-less
  // spelling (`hex.rho` probed from `std/hash.rho`) joins onto the
  // importing file's directory. The answer is LOCATED — `{ source, display
  // }` for a file, the whole `{ entry, files }` for a directory module — so
  // the compiler reads the module's identity from the key the host actually
  // answered instead of deriving an importing directory from its own probe
  // candidate: a bare string answer made the compiler join
  // `binary/inflate`'s siblings against `graphics/` (the importer's dir),
  // spelling `graphics/binary/...` and refusing every unit below.
  const cut = importingFile.lastIndexOf("/");
  const joined = path.includes("/") || cut === -1 ? path : `${importingFile.slice(0, cut)}/${path}`;
  if (joined.slice(joined.lastIndexOf("/") + 1) !== MOD_ENTRY) {
    const source = stdSources.get(joined);
    return source === undefined ? null : { source, display: joined };
  }
  return resolveDirectoryModule(joined);
}

/* ------------------------------------------------------------------ */
/* Compiling (in the window)                                           */
/* ------------------------------------------------------------------ */

/** The root view of a project's diagnostics: what the editor's file shows. */
function projectMainDiagnostics(
  diagnostics: readonly Diagnostic[],
  modules: ProjectModuleInfo[],
  rootSource: string,
): LocatedDiag[] {
  const root = modules[0]!;
  const located: LocatedDiag[] = [];
  for (const diagnostic of diagnostics) {
    const { module: owner, local } = compiler.locateDiagnostic(diagnostic, modules);
    if (owner.path === root.path) {
      located.push(...locate(rootSource, [diagnostic]));
      continue;
    }
    if (owner.rootImportSpan !== undefined) {
      // Someone else's problem, surfaced on the import line that pulled the
      // module in — the language server's shape, like the site's playground.
      const remapped = {
        severity: diagnostic.severity,
        message: `${owner.path}: ${diagnostic.message}`,
        start: owner.rootImportSpan.start,
        end: owner.rootImportSpan.end,
      };
      located.push(...locate(rootSource, [remapped]));
      continue;
    }
    located.push(...locate(owner.source, [local]));
  }
  return located;
}

/** Give diagnostics 1-based line and column numbers for display. */
function locate(source: string, diagnostics: readonly { severity: "error" | "warning"; message: string; code?: string; start: number; end: number }[]): LocatedDiag[] {
  return diagnostics.map((diagnostic) => {
    const start = compiler.offsetToLineCol(source, diagnostic.start);
    const diag: LocatedDiag = {
      severity: diagnostic.severity,
      message: diagnostic.message,
      line: start.line,
      col: start.col,
    };
    if (diagnostic.code !== undefined) diag.code = diagnostic.code;
    return diag;
  });
}

function compileCurrent(): CompileOutcome {
  const source = editor.value;
  const compileStart = performance.now();
  const compiled = compiler.compileProject(source, { path: ROOT_PATH, resolve: resolveImport });
  const compileMs = performance.now() - compileStart;
  const diagnostics = projectMainDiagnostics(compiled.result.diagnostics, compiled.modules, source);
  if (!compiled.result.ok || compiled.result.wasm === undefined) {
    return { ok: false, diagnostics, compileMs };
  }
  return {
    ok: true,
    diagnostics,
    compileMs,
    wasm: compiled.result.wasm,
    composite: compiled.composite,
  };
}

/* ------------------------------------------------------------------ */
/* The picture pane (the site's pg-media.ts image law, ported)          */
/* ------------------------------------------------------------------ */

/** The byte at offset `i` of the captured stdout — see the byte rule below. */
function byteAt(printed: string, i: number): number {
  return printed.charCodeAt(i) & 0xff;
}

/** PPM/PGM whitespace: space, TAB, CR, LF, VT, FF. */
function isWs(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d);
}

/** A picture beyond this many pixels is subsampled for the pane, as on the site. */
const MAX_MEDIA_PIXELS = 16_777_216;

/**
 * The next unsigned decimal token in a media header, skipping whitespace and
 * `#`-to-end-of-line comments (both the spec allows between tokens).
 */
function headerToken(printed: string, from: number, limit: number): [number, number] | undefined {
  let at = from;
  for (;;) {
    if (at >= limit) return undefined;
    const c = byteAt(printed, at);
    if (c === 0x23) {
      while (at < limit && byteAt(printed, at) !== 0x0a) at += 1;
      continue;
    }
    if (isWs(c)) {
      at += 1;
      continue;
    }
    break;
  }
  if (byteAt(printed, at) < 0x30 || byteAt(printed, at) > 0x39) return undefined;
  let value = 0;
  while (at < limit) {
    const c = byteAt(printed, at);
    if (c < 0x30 || c > 0x39) break;
    value = value * 10 + (c - 0x30);
    if (value > 1_000_000_000) return undefined;
    at += 1;
  }
  return [value, at];
}

/**
 * Parse a PPM (P6) or PGM (P5) header off the front of `printed` and build
 * the RGBA picture — the site's law: magic, width, height and maxval as
 * decimal tokens, one whitespace byte, then the raster (one sample per pixel
 * for PGM, three for PPM; 1 byte each when maxval < 256, 2 big-endian bytes
 * otherwise). rho writes binary stdout the one way the language offers —
 * `value as byte as char`, one Latin-1-range character per byte — and the
 * UTF-8 round trip hands it back as the same code point, so
 * `charCodeAt(i) & 0xff` is exact. Trailing text after the raster is not part
 * of the picture; a raster SHORTER than the header promises is refused.
 */
function detectPicture(printed: string): Picture | undefined {
  const magic = printed.startsWith("P6") ? "PPM" : printed.startsWith("P5") ? "PGM" : undefined;
  if (magic === undefined) return undefined;
  if (printed.length < 3 || !isWs(printed.charCodeAt(2))) return undefined;
  const width = headerToken(printed, 2, printed.length);
  if (width === undefined || width[0] < 1) return undefined;
  const height = headerToken(printed, width[1], printed.length);
  if (height === undefined || height[0] < 1) return undefined;
  const maxval = headerToken(printed, height[1], printed.length);
  if (maxval === undefined || maxval[0] < 1 || maxval[0] > 65535) return undefined;
  const start = maxval[1];
  if (start >= printed.length || !isWs(printed.charCodeAt(start))) return undefined;
  const channels = magic === "PPM" ? 3 : 1;
  const wide = maxval[0] > 255;
  const need64 = width[0] * height[0] * channels * (wide ? 2 : 1);
  if (need64 > Number.MAX_SAFE_INTEGER) return undefined;
  const need = need64 as number;
  if (printed.length - (start + 1) < need) return undefined;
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
        const sample = wide ? (byteAt(printed, at) << 8) | byteAt(printed, at + 1) : byteAt(printed, at);
        rgba[out] = Math.round(sample * scale);
        out += 1;
      }
      rgba[out] = 255;
      out += 1;
    }
  }
  return { format: magic, width: width[0], height: height[0], rgba, step, end };
}

/* ------------------------------------------------------------------ */
/* DOM                                                                 */
/* ------------------------------------------------------------------ */

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`#${id} is missing from index.html`);
  return el as T;
}

const editor = byId<HTMLTextAreaElement>("editor");
const demoSelect = byId<HTMLSelectElement>("demo-select");
const demoTitle = byId("demo-title");
const demoBlurb = byId("demo-blurb");
const runButton = byId<HTMLButtonElement>("run");
const stopButton = byId<HTMLButtonElement>("stop");
const statusEl = byId("status");
const statusDetail = byId("status-detail");
const diagnosticsEl = byId("diagnostics");
const stdoutPane = byId<HTMLPreElement>("stdout-pane");
const stderrPane = byId<HTMLPreElement>("stderr-pane");
const picturePane = byId<HTMLElement>("picture-pane");
const pictureCanvas = byId<HTMLCanvasElement>("picture-canvas");
const pictureCaption = byId("picture-caption");

/* ---- status ---- */

function setStatus(state: "idle" | "busy" | "ok" | "error", text: string): void {
  statusEl.dataset.state = state;
  statusEl.textContent = text;
}

/* ---- diagnostics ---- */

function renderDiagnostics(diags: LocatedDiag[]): void {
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

/* ---- panes ---- */

function clearPanes(): void {
  stdoutPane.textContent = "";
  stderrPane.textContent = "";
  picturePane.hidden = true;
}

/** Append a streamed chunk to its pane; called per fd_write as the program writes. */
function appendChunk(fd: number, text: string): void {
  const pane = fd === 2 ? stderrPane : stdoutPane;
  pane.textContent += text;
}

function renderPicture(picture: Picture): void {
  const w = Math.ceil(picture.width / picture.step);
  const h = Math.ceil(picture.height / picture.step);
  pictureCanvas.width = w;
  pictureCanvas.height = h;
  const context = pictureCanvas.getContext("2d");
  if (context !== null) {
    // The element copy re-wraps the RGBA as an ArrayBuffer-backed view — the
    // shape ImageData accepts (the site's own widening note applies here too).
    context.putImageData(new ImageData(new Uint8ClampedArray(picture.rgba), w, h), 0, 0);
  }
  pictureCaption.textContent =
    `${picture.format} · ${picture.width}×${picture.height}` +
    (picture.step > 1 ? ` · preview subsampled 1/${picture.step}` : "");
  picturePane.hidden = false;
}

/* ------------------------------------------------------------------ */
/* Running (in the worker)                                             */
/* ------------------------------------------------------------------ */

interface RunOutcome extends RunResult {
  diagnostics: LocatedDiag[];
  compileMs: number;
  compileOk: boolean;
  wasmBytes?: number;
  picture?: Picture;
}

let worker: Worker | undefined;
let workerTimer: ReturnType<typeof setTimeout> | undefined;
let runSeq = 0;

/** Stop the current run's worker, if one is alive. The Stop button's law. */
function stopRun(): void {
  if (worker === undefined) return;
  worker.terminate();
  worker = undefined;
  if (workerTimer !== undefined) clearTimeout(workerTimer);
  workerTimer = undefined;
  finishRun({ ok: false, timedOut: true });
}

let finishCurrent: ((outcome: RunOutcome) => void) | undefined;

function finishRun(result: RunResult): void {
  const finish = finishCurrent;
  finishCurrent = undefined;
  runButton.disabled = false;
  stopButton.disabled = true;
  if (finish === undefined) return;
  finish({ ...result, diagnostics: lastDiagnostics, compileMs: lastCompileMs, compileOk: lastCompileOk, wasmBytes: lastWasmBytes });
}

let lastDiagnostics: LocatedDiag[] = [];
let lastCompileMs = 0;
let lastCompileOk = false;
let lastWasmBytes: number | undefined;

/**
 * Compile what the editor holds and run it in a fresh worker. The compile
 * happens here (the window owns the compiler), the run off the window's
 * thread; stdout and stderr stream per fd_write chunk while the program
 * runs, and the run is stopped at `LIMIT_MS` by terminating the worker —
 * the site's law, because a wasm call cannot be interrupted, only the thread
 * carrying it killed.
 */
async function runProgram(): Promise<RunOutcome> {
  if (finishCurrent !== undefined) stopRun();

  const compiled = compileCurrent();
  lastDiagnostics = compiled.diagnostics;
  lastCompileMs = compiled.compileMs;
  lastCompileOk = compiled.ok;
  lastWasmBytes = compiled.wasm?.length;
  renderDiagnostics(compiled.diagnostics);
  if (!compiled.ok) {
    const errors = compiled.diagnostics.filter((d) => d.severity === "error").length;
    setStatus("error", errors > 0 ? `did not compile — ${errors} error${errors === 1 ? "" : "s"}` : "did not compile");
    statusDetail.textContent = `compiled in ${compiled.compileMs.toFixed(1)} ms`;
    clearPanes();
    return { ok: false, diagnostics: compiled.diagnostics, compileMs: compiled.compileMs, compileOk: false };
  }

  const wasm = compiled.wasm!;
  // Captured BEFORE the transfer: posting the module bytes detaches the
  // renderer's view of the buffer (the worker owns it from then on), so the
  // byte count is read off the live view once, here.
  const wasmBytes = wasm.length;
  const seq = ++runSeq;
  runButton.disabled = true;
  stopButton.disabled = false;
  clearPanes();
  setStatus("busy", "running…");

  const outcome = await new Promise<RunResult>((resolve) => {
    let printed = "";
    let stderr = "";
    const workerUrl = new URL("./run-worker.js", import.meta.url);
    const w = new Worker(workerUrl, { type: "module" });
    worker = w;
    finishCurrent = undefined;

    w.onmessage = (event: MessageEvent<{ id: number; chunk?: { fd: number; text: string }; result?: RunResult }>) => {
      const { id, chunk, result } = event.data;
      if (id !== seq) return;
      if (chunk !== undefined) {
        if (chunk.fd === 2) stderr += chunk.text;
        else printed += chunk.text;
        appendChunk(chunk.fd, chunk.text);
        return;
      }
      if (result === undefined) return;
      const merged: RunResult = { ...result };
      if (merged.printed === undefined && printed !== "") merged.printed = printed;
      if (merged.stderr === undefined && stderr !== "") merged.stderr = stderr;
      finishCurrent = undefined;
      cleanupWorker();
      resolve(merged);
    };
    w.onerror = (event) => {
      event.preventDefault();
      finishCurrent = undefined;
      cleanupWorker();
      resolve({ ok: false, runtimeError: "the run worker failed to start" });
    };
    workerTimer = setTimeout(() => {
      // The limit: terminate the worker, report the run as stopped. The
      // partial stdout already streamed into the pane stays there.
      stopRun();
    }, LIMIT_MS);

    function cleanupWorker(): void {
      w.terminate();
      if (workerTimer !== undefined) clearTimeout(workerTimer);
      workerTimer = undefined;
      if (worker === w) worker = undefined;
    }

    w.postMessage(
      { id: seq, wasm, source: compiled.composite },
      // Hand the module bytes over by transfer: the window keeps no copy.
      [wasm.buffer],
    );
  });

  const result: RunOutcome = {
    ...outcome,
    diagnostics: compiled.diagnostics,
    compileMs: compiled.compileMs,
    compileOk: true,
    wasmBytes,
  };

  if (result.timedOut === true) {
    setStatus("error", `stopped at the ${LIMIT_MS / 1000} s limit`);
    statusDetail.textContent = `the worker was terminated; partial stdout stays in the pane`;
    return result;
  }
  if (result.ok === true) {
    const leaks = result.liveObjects ?? 0;
    setStatus("ok", `ok — main() -> ${result.value ?? "()"}`);
    statusDetail.textContent =
      `compiled in ${compiled.compileMs.toFixed(1)} ms · ran in ${(result.runMs ?? 0).toFixed(1)} ms · ` +
      `${wasmBytes} wasm bytes · ${leaks} object${leaks === 1 ? "" : "s"} leaked`;
  } else if (result.noMain === true) {
    setStatus("error", "no main to run");
    statusDetail.textContent = `compiled in ${compiled.compileMs.toFixed(1)} ms — the root file defines no main`;
  } else {
    setStatus("error", `failed — ${result.runtimeError ?? "runtime error"}`);
    statusDetail.textContent = `compiled in ${compiled.compileMs.toFixed(1)} ms · stopped after ${(result.runMs ?? 0).toFixed(1)} ms`;
  }

  // The media law: stdout that begins with a recognized raster renders as a
  // picture beside the panes (the text keeps all of it, like the site does).
  const picture = result.printed !== undefined ? detectPicture(result.printed) : undefined;
  if (picture !== undefined) renderPicture(picture);
  result.picture = picture;
  return result;
}

/**
 * The center pixel of the rendered picture canvas, as text — the smoke run's
 * proof that the canvas actually painted (a `putImageData` that never landed
 * would leave transparent black, and the pin would fail).
 */
function canvasCenterPixel(): string | undefined {
  if (picturePane.hidden) return undefined;
  const context = pictureCanvas.getContext("2d");
  if (context === null) return undefined;
  const data = context.getImageData(
    (pictureCanvas.width / 2) | 0,
    (pictureCanvas.height / 2) | 0,
    1,
    1,
  ).data;
  return `${data[0]},${data[1]},${data[2]},${data[3]}`;
}

/* ------------------------------------------------------------------ */
/* Demo loading, pins, the smoke harness                               */
/* ------------------------------------------------------------------ */

async function loadDemo(file: string): Promise<void> {
  const response = await fetch(`../programs/${file}`);
  if (!response.ok) throw new Error(`programs/${file} failed to load: ${response.status}`);
  const source = await response.text();
  editor.value = source;
  const title = /^\/\/ title: (.*)$/m.exec(source)?.[1] ?? file;
  demoTitle.textContent = title;
  demoBlurb.textContent = DEMOS.find((d) => d.file === file)?.blurb ?? "";
  clearPanes();
  renderDiagnostics([]);
  void liveCheck();
}

/* ------------------------------------------------------------------ */
/* The new-surface probes                                              */
/* ------------------------------------------------------------------ */

/**
 * One probe per piece of CURRENT language surface, each shipped beside the
 * app with its CLI answer: `probes/<file>.stdout` holds the byte-exact stdout
 * `rho run` captured for the same source, and the smoke asserts the renderer's
 * captured stdout against it BYTE FOR BYTE (the demo's byte rule —
 * `charCodeAt(i) & 0xff` — reconstructs what fd_write delivered on both sides;
 * every probe keeps its stdout ASCII, so the UTF-8 text file round-trips).
 * The probe compiles in the window and runs in the worker through the same
 * path the Run button uses — the editor's value is set exactly like
 * `loadDemo` sets it.
 */
const PROBES: { file: string; blurb: string }[] = [
  { file: "probe-bytes-order.rho", blurb: "Bytes == and < — content equality, the unsigned order, the prefix tie" },
  { file: "probe-field-slices.rho", blurb: "field-path slice views over struct fields, the builtin region ==" },
  { file: "probe-lazy-sum.rho", blurb: "iter.lazy — one fused loop per terminal, the raw-element filter law, the cross-type .map" },
  { file: "probe-method-sugar.rho", blurb: "method sugar on a generic call's result whose closure carries only a style warning" },
];

/** The string's bytes under the demo's byte rule. */
function bytesOfString(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** Byte-for-byte equality of two captured stdouts. */
function bytesEqual(x: string, y: string): boolean {
  const a = bytesOfString(x);
  const b = bytesOfString(y);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Where the two captured stdouts first part ways, for the failure line. */
function firstByteDiff(x: string, y: string): string {
  const a = bytesOfString(x);
  const b = bytesOfString(y);
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    if (a[i] !== b[i]) return `first differing byte at ${i}: electron ${a[i]} vs CLI ${b[i]}`;
  }
  return `lengths differ: electron ${a.length} vs CLI ${b.length}`;
}

/**
 * The smoke harness: `electron . --smoke` loads the window hidden with
 * ?smoke=1 and the main process calls this once. Every built-in demo and
 * every new-surface probe runs through the SAME path the Run button uses —
 * compile in the window, run in the worker, stream, then pin: each demo's
 * pinned result and stdout lines come from DEMOS (in code — program comments
 * carry prose only), and a clean run must leak 0 objects; each probe's exit
 * status must be 0 and its stdout must match its captured CLI reference byte
 * for byte. The captured report goes to the terminal; the window stays
 * rendered so the main process can screenshot it afterwards.
 */
async function runSmoke(): Promise<{ lines: string[]; allOk: boolean }> {
  const lines: string[] = [];
  let allOk = true;
  for (const demo of DEMOS) {
    const unavailable = demo.file === "simd-lanes.rho" && !compiler.simdSupported();
    if (unavailable) {
      lines.push(`== ${demo.file} — SKIPPED: this engine lacks 128-bit SIMD (v128)`);
      continue;
    }
    await loadDemo(demo.file);
    const outcome = await runProgram();
    const printedLines = (outcome.printed ?? "").split("\n");
    const valueOk = outcome.value === demo.pin.value;
    const missing = demo.pin.lines.filter((pin) => !printedLines.includes(pin));
    const leaks = outcome.liveObjects ?? 0;
    const clean = outcome.ok === true && leaks === 0;
    let ok = valueOk && missing.length === 0 && clean;
    if (demo.file === "picture-ppm.rho" && outcome.picture === undefined) {
      ok = false;
      lines.push("-- picture pin FAILED: the stdout did not parse as a picture");
    }
    // The picture must be on the canvas too: a center pixel that is not
    // transparent black proves putImageData landed in the pane.
    let canvasPixel: string | undefined;
    if (demo.file === "picture-ppm.rho") {
      canvasPixel = canvasCenterPixel();
      if (canvasPixel === undefined || canvasPixel === "0,0,0,0") {
        ok = false;
        lines.push("-- picture pin FAILED: the canvas never painted");
      }
    }
    allOk &&= ok;
    lines.push(
      `== ${demo.file} — ${ok ? "ok" : "FAIL"}: main() -> ${outcome.value ?? "—"} · ` +
        `${(outcome.runMs ?? 0).toFixed(1)} ms · ${outcome.wasmBytes ?? 0} wasm bytes · ${leaks} leaked`,
    );
    lines.push("-- stdout begin");
    lines.push(outcome.printed ?? "");
    lines.push("-- stdout end");
    if (missing.length > 0) lines.push(`-- pins missing: ${JSON.stringify(missing)}`);
    if (outcome.picture !== undefined) {
      lines.push(
        `-- picture: ${outcome.picture.format} ${outcome.picture.width}x${outcome.picture.height} rendered to the pane` +
          (canvasPixel !== undefined ? ` (canvas center RGB ${canvasPixel})` : ""),
      );
    }
  }

  // The new-surface probes: the same run path, each pinned to its captured
  // CLI answer byte for byte (see PROBES).
  for (const probe of PROBES) {
    const response = await fetch(`../probes/${probe.file}`);
    if (!response.ok) throw new Error(`probes/${probe.file} failed to load: ${response.status}`);
    const source = await response.text();
    editor.value = source;
    demoTitle.textContent = probe.file;
    demoBlurb.textContent = probe.blurb;
    clearPanes();
    renderDiagnostics([]);
    const outcome = await runProgram();
    const referenceResponse = await fetch(`../probes/${probe.file}.stdout`);
    if (!referenceResponse.ok) {
      throw new Error(`probes/${probe.file}.stdout failed to load: ${referenceResponse.status}`);
    }
    const reference = await referenceResponse.text();
    const printed = outcome.printed ?? "";
    const identical = bytesEqual(printed, reference);
    const leaked = outcome.liveObjects ?? 0;
    // The verdict: exit status 0 (main returned 0), stdout byte-identical
    // to the captured CLI answer, nothing leaked.
    const ok = outcome.value === "0" && identical && outcome.ok === true && leaked === 0;
    allOk &&= ok;
    lines.push(
      `== ${probe.file} — ${ok ? "ok" : "FAIL"}: main() -> ${outcome.value ?? "—"} · ` +
        `stdout ${printed.length} chars vs CLI reference ${reference.length} · byte-identical ${identical} · ${leaked} leaked`,
    );
    if (!identical) lines.push(`-- byte compare: ${firstByteDiff(printed, reference)}`);
    lines.push("-- stdout begin");
    lines.push(printed);
    lines.push("-- stdout end");
  }

  // Leave the window on the picture demo's run state for the screenshot.
  await loadDemo(DEMOS[DEMOS.length - 1]!.file);
  await runProgram();
  return { lines, allOk };
}

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

let liveCheckTimer: ReturnType<typeof setTimeout> | undefined;

/** Type-check on each keystroke (debounced): compile only, never run. */
function liveCheck(): void {
  if (liveCheckTimer !== undefined) clearTimeout(liveCheckTimer);
  liveCheckTimer = setTimeout(() => {
    liveCheckTimer = undefined;
    const compiled = compileCurrent();
    renderDiagnostics(compiled.diagnostics);
    if (compiled.ok) {
      setStatus("idle", "compiled — ready to run");
      statusDetail.textContent =
        `type-checked in ${compiled.compileMs.toFixed(1)} ms · ${compiled.wasm?.length ?? 0} wasm bytes`;
    } else {
      const errors = compiled.diagnostics.filter((d) => d.severity === "error").length;
      setStatus("error", errors > 0 ? `${errors} error${errors === 1 ? "" : "s"}` : "did not compile");
      statusDetail.textContent = `type-checked in ${compiled.compileMs.toFixed(1)} ms`;
    }
  }, 250);
}

async function init(): Promise<void> {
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
  statusDetail.textContent = `rho compiler ${compiler.VERSION} · runs in a Worker with a ${LIMIT_MS / 1000} s stop limit`;
  await loadDemo(DEMOS[0]!.file);
}

// The smoke harness is registered as soon as the module evaluates (not after
// init's fetches): the main process may call it the moment the page reports
// it finished loading, and it awaits the same readiness everyone else gets.
const ready = init();
if (new URLSearchParams(location.search).get("smoke") === "1") {
  (window as unknown as { __rhoSmoke: () => Promise<{ lines: string[]; allOk: boolean }> }).__rhoSmoke =
    async () => {
      await ready;
      return runSmoke();
    };
}
