/**
 * Engine of the /bench page's live section — "rho vs JavaScript, in your
 * browser". The page's static tables carry the performance lab's committed
 * measurement (the lab machine); this section measures THE VISITOR'S
 * machine: the lab's own rho kernels compiled right here by the site's
 * compiler.js bundle, run in a worker against the hand-written JavaScript
 * twins, gated by the lab's recorded checksums before any timing shows.
 *
 * The methodology lives on the page (the method disclosure and the prose
 * section carry it bilingually); the engine's job is to run it exactly as
 * written:
 *
 * - The rho sources compile on the page thread (the playground's own
 *   pipeline — compile is bounded, it is running that never touches this
 *   thread), and the whole timed protocol runs in a worker
 *   (live-worker.ts), fresh per run, terminated by Cancel or the run's hard
 *   deadline.
 * - The capability line reports the browser, the CPU thread count and the
 *   detected wasm feature set. The SIMD toggle is honest: the probe is the
 *   compiler's own v128 validation (simdSupported), and an engine without
 *   it gets a disabled toggle with a plain "not supported in this browser"
   * note and the scalar run only. Bulk memory is part of rho's required
 *   output surface, so it is reported as detected but has no toggle.
 * - Nothing here blends with the lab numbers: the live table's only
 *   reference to them is the lab's rho ÷ JS ratio in its own column, and
 *   the absolute times are labelled as this machine's.
 *
 * `?selftest=1` runs the whole protocol at the lab's SMALL sizes with small
 * knobs and leaves the report on `<html data-selftest>` — the site tests
 * read it in a real browser; visitors never see it.
 */

import { compileProgram, compilerUrl, loadCompiler, type CompilerApi } from "@play-rho/playground/core";
import { BENCH_COPY } from "./bench-copy.js";
import { attachCardTools } from "./card-tools.js";
import { onLangChange, registerCopy, registerPageTitle, t, tf } from "./i18n.js";
import type {
  LiveKernelRequest,
  LiveKernelResult,
  LiveRequest,
  LiveVariant,
  LiveWorkerMessage,
} from "./live-worker.js";

/** The shape prepare.mjs generates into bench.json's `live` block. */
export interface BenchLiveKernelData {
  name: string;
  params: string;
  default: Record<string, number>;
  small: Record<string, number>;
  sizeKeys: string[];
  checksumDefault: string;
  checksumSmall: string;
  ratioJsLab: number;
  simd: boolean;
  sources: { default: string; small: string };
  simdSources?: { default: string; small: string };
}

export interface BenchLiveData {
  kernels: BenchLiveKernelData[];
}

/** The timed protocol the Run button sends (live-worker.ts documents it). */
const RUN_PROTOCOL = { warmups: 1, timedRuns: 9, minRuns: 3, budgetMs: 2000 };
/** The `?selftest` protocol: small sizes, small knobs — a seconds-long run. */
const SELFTEST_PROTOCOL = { warmups: 0, timedRuns: 3, minRuns: 3, budgetMs: 1500 };

/** The whole run's hard deadline: the page terminates the worker past it. */
const RUN_DEADLINE_MS = 120000;
const SELFTEST_DEADLINE_MS = 60000;

/** How the run selects variants: scalar only, SIMD only, or both side by side. */
type VariantMode = "scalar" | "simd" | "both";

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`this page has no #${id}`);
  return node as T;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const problem = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Show dynamic content in a container that carries a `data-i18n` idle text. */
function setDynamic(container: HTMLElement, text: string): void {
  container.removeAttribute("data-i18n");
  container.removeAttribute("data-i18n-html");
  container.textContent = text;
}

/** A short honest browser name from the user agent, or its head. */
function browserName(ua: string): string {
  const patterns: Array<[RegExp, string]> = [
    [/Edg\/([\d.]+)/, "Edge"],
    [/OPR\/([\d.]+)/, "Opera"],
    [/Chrome\/([\d.]+)/, "Chrome"],
    [/Firefox\/([\d.]+)/, "Firefox"],
    [/Version\/([\d.]+)[\s\S]*Safari/, "Safari"],
  ];
  for (const [pattern, name] of patterns) {
    const match = pattern.exec(ua);
    if (match !== null) return `${name} ${match[1]!.split(".").slice(0, 2).join(".")}`;
  }
  return ua.length > 40 ? `${ua.slice(0, 40)}…` : ua;
}

/**
 * Bulk-memory support, probed the same way the compiler's simdSupported
 * probes v128: WebAssembly.validate over a fixed tiny module whose body is
 * one `memory.copy`. rho's output REQUIRES bulk memory (memory.copy /
 * memory.fill carry the RC runtime's regions), so this is a reported fact
 * about the visitor's engine, never a toggle.
 */
function bulkMemorySupported(): boolean {
  const probe = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic + version
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00, // type: () -> ()
    0x03, 0x02, 0x01, 0x00, // func section: one function, type 0
    0x05, 0x03, 0x01, 0x00, 0x01, // memory section: one memory, min 1 page
    0x07, 0x05, 0x01, 0x01, 0x66, 0x00, 0x00, // export "f" -> func 0
    0x0a, 0x0e, 0x01, 0x0c, 0x00, // code section: body size 12, 0 locals
    0x41, 0x00, 0x41, 0x00, 0x41, 0x00, // i32.const 0; i32.const 0; i32.const 0
    0xfc, 0x0a, 0x00, 0x00, // memory.copy (flags 0x00, memory 0, memory 0)
    0x0b, // end
  ]);
  return WebAssembly.validate(probe);
}

/** One wall time, honest to its magnitude: µs below a millisecond, then ms. */
function fmtMs(ms: number): string {
  if (ms >= 1) return `${ms >= 100 ? ms.toFixed(1) : ms.toFixed(2)} ms`;
  return `${(ms * 1000).toFixed(0)} µs`;
}

/** One wall time, honest to its magnitude: µs below a millisecond, then ms. */
function fmtRange(lo: number, hi: number): string {
  return `${fmtMs(lo)}–${fmtMs(hi)}`;
}

/** The state one table row carries, for rendering and language re-renders. */
interface RowState {
  name: string;
  variant: LiveVariant;
  element: HTMLTableRowElement;
  result?: LiveKernelResult;
  phase?: "gate" | "timed-rho" | "timed-js" | undefined;
}

function rowKey(name: string, variant: LiveVariant): string {
  return `${name}/${variant}`;
}

export function mountBenchLive(live: BenchLiveData): void {
  const runButton = byId<HTMLButtonElement>("bench-live-run");
  const cancelButton = byId<HTMLButtonElement>("bench-live-cancel");
  const statusLine = byId("bench-live-status");
  const capsLine = byId("bench-live-caps");
  const simdRadios = [...document.querySelectorAll<HTMLInputElement>('input[name="bench-live-variant"]')];
  const simdNote = byId("bench-live-simd-note");

  // ---- Capability state -------------------------------------------------
  // Browser and thread count are navigator facts, available at once; the
  // wasm feature set needs the compiler bundle (the probes ride it), so the
  // SIMD radios start enabled and are corrected the moment detection lands.
  // The compiler is prefetched at idle (the landing's and interop's own
  // pattern), so in practice the correction lands within a second.
  const caps = {
    browser: browserName(navigator.userAgent),
    cores: navigator.hardwareConcurrency,
    simd: undefined as boolean | undefined,
    bulk: bulkMemorySupported(),
  };

  let compiler: Promise<CompilerApi> | undefined;
  let api: CompilerApi | undefined;
  const compilerOnce = (): Promise<CompilerApi> => {
    if (compiler === undefined) {
      compiler = loadCompiler(compilerUrl()).then((loaded) => {
        api = loaded;
        // The feature probes ride the compiler bundle: detect once, here,
        // the same v128 validation the host shim gates modules with.
        caps.simd = loaded.simdSupported();
        renderCaps();
        return loaded;
      }).catch((error: unknown) => {
        compiler = undefined;
        throw error;
      });
    }
    return compiler;
  };

  function variantMode(): VariantMode {
    const checked = simdRadios.find((radio) => radio.checked);
    return checked === undefined ? "both" : (checked.value as VariantMode);
  }

  /** Re-render the capability line and the SIMD radios' honest states. */
  function renderCaps(): void {
    const simdWord =
      caps.simd === undefined ? t("live.caps.checking") : caps.simd ? t("live.caps.yes") : t("live.caps.no");
    setDynamic(
      capsLine,
      tf("live.caps.line", {
        browser: caps.browser,
        cores: caps.cores === undefined ? "?" : String(caps.cores),
        simd: simdWord,
        bulk: caps.bulk ? t("live.caps.yes") : t("live.caps.no"),
      }),
    );
    const simdUsable = caps.simd === true;
    for (const radio of simdRadios) {
      radio.disabled = !simdUsable;
    }
    if (caps.simd === false) {
      // Not supported: force the scalar run and say so, bilingually.
      const scalar = simdRadios.find((radio) => radio.value === "scalar");
      if (scalar !== undefined) scalar.checked = true;
      setDynamic(simdNote, t("live.simd.unsupported"));
      simdNote.hidden = false;
    } else if (caps.simd === true) {
      simdNote.hidden = true;
    }
    applyRowVisibility();
  }

  /** The SIMD row only shows when the mode includes it and SIMD can run. */
  function applyRowVisibility(): void {
    const mode = variantMode();
    const simdUsable = caps.simd !== false;
    for (const row of Object.values(rows)) {
      const isSimdRow = row.variant === "simd";
      row.element.classList.toggle(
        "is-hidden",
        isSimdRow ? !(simdUsable && mode !== "scalar") : mode === "simd",
      );
    }
  }

  // ---- Table rows --------------------------------------------------------
  const rows: Record<string, RowState> = {};
  for (const element of [...document.querySelectorAll<HTMLTableRowElement>("tr[data-live-kernel]")]) {
    const name = element.dataset["liveKernel"] ?? "";
    const variant = (element.dataset["liveVariant"] ?? "scalar") as LiveVariant;
    rows[rowKey(name, variant)] = { name, variant, element };
  }

  const rowOf = (name: string, variant: LiveVariant): RowState | undefined => rows[rowKey(name, variant)];

  function cells(row: RowState): Record<string, HTMLElement> {
    const map: Record<string, HTMLElement> = {};
    for (const cell of [...row.element.querySelectorAll<HTMLElement>("td[data-field]")]) {
      map[cell.dataset["field"] ?? ""] = cell;
    }
    return map;
  }

  /** The status cell's text for the row's current state. */
  function statusText(row: RowState): string {
    const result = row.result;
    if (result === undefined) {
      return row.phase === undefined ? t("live.status.idle") : t(`live.status.${row.phase}`);
    }
    const failed = !result.rho.ok ? result.rho : !result.js.ok ? result.js : undefined;
    if (failed === undefined) return t("live.status.done");
    return failed.stage === "unsupported" ? t("live.status.unsupported") : t("live.status.gate-failed");
  }

  /** Fill one row from its state (numbers have no language; statuses do). */
  function renderRow(row: RowState): void {
    const cell = cells(row);
    const result = row.result;
    const status = cell["status"]!;
    status.className = "live-status";
    if (result === undefined) {
      for (const field of ["rho", "js", "ratio"]) {
        cell[field]!.textContent = "—";
      }
      setDynamic(status, statusText(row));
      return;
    }
    status.classList.toggle("is-ok", result.rho.ok && result.js.ok);
    status.classList.toggle("is-error", !(result.rho.ok && result.js.ok));
    const side = (which: "rho" | "js"): string => {
      const value = result[which];
      if (!value.ok) {
        return value.stage === "unsupported" ? t("live.status.unsupported") : t("live.status.gate-failed");
      }
      return fmtRange(value.timing.p25Ms, value.timing.p75Ms);
    };
    const median = (which: "rho" | "js"): string => {
      const value = result[which];
      return value.ok ? fmtMs(value.timing.medianMs) : "—";
    };
    setDynamic(cell["rho"]!, median("rho"));
    setDynamic(cell["js"]!, median("js"));
    cell["rho"]!.title = `${t("live.legend.spread")}: ${side("rho")}`;
    cell["js"]!.title = `${t("live.legend.spread")}: ${side("js")}`;
    if (result.rho.ok && result.js.ok) {
      cell["rho"]!.append(el("span", "live-spread", side("rho")));
      cell["js"]!.append(el("span", "live-spread", side("js")));
    }
    const ratio = cell["ratio"]!;
    if (result.ratio !== undefined) {
      ratio.textContent = `${result.ratio.toFixed(2)}×`;
      ratio.classList.toggle("is-slower", result.ratio > 1);
    } else {
      ratio.textContent = "—";
    }
    setDynamic(status, statusText(row));
  }

  /** The lab's rho ÷ JS reference column is prerendered from bench.json —
   *  build-time data, never touched by the engine; the tests pin it. */

  function renderAll(): void {
    for (const row of Object.values(rows)) renderRow(row);
  }

  // ---- The run -----------------------------------------------------------
  let worker: Worker | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  function stopRun(): void {
    if (deadline !== undefined) clearTimeout(deadline);
    deadline = undefined;
    worker?.terminate();
    worker = undefined;
    running = false;
    runButton.disabled = false;
    cancelButton.hidden = true;
  }

  /**
   * Compile the rho sources for a run: the timed-size module (the lab's
   * default source in the real mode; the small source in `?selftest`, whose
   * timed sizes ARE the small ones) and the small-size gate module, per
   * kernel and variant. Compile is bounded work and stays on the page
   * thread, the playground's own split; the bytes run in the worker.
   */
  async function compileKernels(selftest: boolean): Promise<LiveKernelRequest[]> {
    const loaded = await compilerOnce();
    const requests: LiveKernelRequest[] = [];
    for (const kernel of live.kernels) {
      const timedSource = selftest ? kernel.sources.small : kernel.sources.default;
      const timedSizes = selftest ? kernel.small : kernel.default;
      const checksumTimed = selftest ? kernel.checksumSmall : kernel.checksumDefault;
      const wasm = compileProgram(loaded, timedSource);
      const wasmSmall = compileProgram(loaded, kernel.sources.small);
      if (!wasm.ok || !wasm.wasm) {
        throw new Error(`${kernel.name}: the scalar source does not compile in this browser`);
      }
      if (!wasmSmall.ok || !wasmSmall.wasm) {
        throw new Error(`${kernel.name}: the small source does not compile in this browser`);
      }
      const request: LiveKernelRequest = {
        name: kernel.name,
        sizeKeys: kernel.sizeKeys,
        small: kernel.small,
        timed: timedSizes,
        checksumSmall: kernel.checksumSmall,
        checksumTimed,
        wasm: wasm.wasm,
        wasmSmall: wasmSmall.wasm,
      };
      if (kernel.simd && kernel.simdSources !== undefined) {
        const simdWasm = compileProgram(loaded, selftest ? kernel.simdSources.small : kernel.simdSources.default);
        const simdSmall = compileProgram(loaded, kernel.simdSources.small);
        if (!simdWasm.ok || !simdWasm.wasm || !simdSmall.ok || !simdSmall.wasm) {
          throw new Error(`${kernel.name}: the SIMD source does not compile in this browser`);
        }
        request.simd = { wasm: simdWasm.wasm, wasmSmall: simdSmall.wasm };
      }
      requests.push(request);
    }
    return requests;
  }

  function handleResult(result: LiveKernelResult): void {
    const row = rowOf(result.name, result.variant);
    if (row === undefined) return;
    row.result = result;
    row.phase = undefined;
    renderRow(row);
  }

  function handleProgress(message: Extract<LiveWorkerMessage, { type: "progress" }>): void {
    const row = rowOf(message.name, message.variant);
    if (row === undefined) return;
    row.phase = message.phase;
    renderRow(row);
  }

  // The status line's live state, so a language switch re-translates it:
  // `statusKey` is the copy key of what the line currently shows (undefined
  // for a raw error message, which has nothing to re-translate).
  let statusKey: string | undefined = "live.status.idle";
  let statusArgs: Record<string, string> = {};

  function setStatus(key: string, args?: Record<string, string>): void {
    statusKey = key;
    statusArgs = args ?? {};
    setDynamic(statusLine, tf(key, statusArgs));
  }

  function setStatusRaw(text: string): void {
    statusKey = undefined;
    setDynamic(statusLine, text);
  }

  async function runLive(selftest: boolean): Promise<void> {
    if (running) return;
    running = true;
    runButton.disabled = true;
    cancelButton.hidden = false;
    setStatus(selftest ? "live.status.selftest" : "live.status.compiling");
    try {
      // Detection rides the compiler bundle: a click before the idle
      // prefetch lands awaits it here, so the mode is always known before
      // anything runs.
      await compilerOnce();
      renderCaps();
      const mode = variantMode();
      const simdWanted = caps.simd === true && mode !== "scalar";
      const requests = await compileKernels(selftest);
      if (!simdWanted) {
        for (const request of requests) delete request.simd;
      }

      await new Promise<void>((resolve) => {
        let spawn: Worker;
        try {
          spawn = new Worker(new URL("./live-worker.ts", import.meta.url), { type: "module" });
        } catch (error) {
          setStatusRaw(tf("live.status.worker-error", { error: problem(error) }));
          resolve();
          return;
        }
        worker = spawn;
        const request: LiveRequest = {
          id: 0,
          kernels: requests,
          variants: mode === "scalar" || !simdWanted ? "scalar" : mode,
          ...(selftest ? SELFTEST_PROTOCOL : RUN_PROTOCOL),
        };
        const started = performance.now();
        deadline = setTimeout(() => {
          stopRun();
          setStatus("live.status.stopped");
          if (selftest) publishSelftest("stopped");
          resolve();
        }, selftest ? SELFTEST_DEADLINE_MS : RUN_DEADLINE_MS);
        spawn.onmessage = (event: MessageEvent<LiveWorkerMessage & { id: number }>) => {
          const message = event.data;
          if (message.type === "progress") handleProgress(message);
          else if (message.type === "result") handleResult(message.result);
          else {
            stopRun();
            const seconds = ((performance.now() - started) / 1000).toFixed(1);
            setStatus("live.status.measured", { seconds });
            if (selftest) publishSelftest("done");
            resolve();
          }
        };
        spawn.onerror = (event) => {
          event.preventDefault();
          stopRun();
          setStatusRaw(tf("live.status.worker-error", { error: "the benchmark worker failed to load" }));
          if (selftest) publishSelftest("worker-error");
          resolve();
        };
        spawn.postMessage(request);
      });
    } catch (error) {
      stopRun();
      setStatusRaw(tf("live.status.compile-error", { error: problem(error) }));
      if (selftest) publishSelftest("compile-error");
    }
  }

  runButton.addEventListener("click", () => void runLive(false));
  cancelButton.addEventListener("click", () => {
    stopRun();
    setStatus("live.status.canceled");
  });
  for (const radio of simdRadios) {
    radio.addEventListener("change", applyRowVisibility);
  }

  registerCopy(BENCH_COPY);
  registerPageTitle("lab.title");

  // The kernel-source cards (#kernel-sources) get the cards' shared copy
  // button; their playground anchors are build-time links that need no
  // engine. Idempotent, like every wiring.
  for (const card of document.querySelectorAll<HTMLElement>("#kernel-sources figure.code-card")) {
    attachCardTools(card);
  }

  onLangChange(() => {
    renderCaps();
    renderAll();
    // The status line re-translates its current state (an idle line before
    // the first run, the measured/canceled note after one); a raw error has
    // nothing to re-translate and stays.
    if (!running && statusKey !== undefined) {
      setDynamic(statusLine, tf(statusKey, statusArgs));
    }
  });

  renderCaps();
  renderAll();
  setStatus("live.status.idle");

  // Prefetch the compiler at idle so the capability line resolves and the
  // first click compiles instantly (the landing's and interop's pattern).
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData !== true && "requestIdleCallback" in window) {
    requestIdleCallback(() => {
      compilerOnce().catch(() => undefined);
    });
  }

  /**
   * The `?selftest` report: the whole protocol at the SMALL sizes, published
   * on the <html> element for the site tests to read.
   */
  function publishSelftest(outcome: string): void {
    const report = {
      outcome,
      caps: {
        browser: caps.browser,
        cores: caps.cores ?? null,
        simd: caps.simd ?? null,
        bulk: caps.bulk,
      },
      rows: Object.values(rows).map((row) => {
        const result = row.result;
        const failed =
          result === undefined ? undefined : !result.rho.ok ? result.rho : !result.js.ok ? result.js : undefined;
        return {
          name: row.name,
          variant: row.variant,
          ok: result !== undefined && result.rho.ok && result.js.ok,
          rhoMedianMs: result?.rho.ok === true ? result.rho.timing.medianMs : null,
          jsMedianMs: result?.js.ok === true ? result.js.timing.medianMs : null,
          ratio: result?.ratio ?? null,
          runs: result?.rho.ok === true ? result.rho.timing.runs : null,
          stage: failed?.stage ?? null,
          error: failed?.error ?? null,
        };
      }),
    };
    document.documentElement.dataset["selftest"] = JSON.stringify(report);
  }

  if (new URLSearchParams(window.location.search).has("selftest")) {
    // The selftest awaits the compiler (the caps resolve inside
    // compilerOnce) and runs at the SMALL sizes with small knobs, so a
    // headless browser finishes in seconds; the variant radios' default
    // "both" gives the SIMD pair its run wherever the engine supports it.
    void compilerOnce()
      .then(() => void runLive(true))
      .catch(() => void runLive(true));
  }
}
