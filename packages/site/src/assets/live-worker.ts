/**
 * `assets/live-worker.js`: the /bench page's live benchmark, off the page's
 * thread — the repo law for visitor programs, applied to a visitor's Run
 * click. One worker per run; the page may terminate it at any moment (the
 * Cancel button, or the run's hard deadline), which is how a wedged kernel
 * is stopped without freezing the page.
 *
 * The protocol, per kernel and variant (scalar; SIMD where the kernel
 * carries one and the visitor selected it):
 *
 * 1. The correctness gate, before any timing: the rho module compiled at
 *    the lab's SMALL sizes and the JavaScript twin run at the same sizes
 *    must both reproduce the lab's recorded small checksum EXACTLY (the
 *    checksums are integers or bit-exact sums, so a divergence is a real
 *    semantic difference). A kernel that fails the gate reports the failure
 *    and never shows a time.
 * 2. The timed runs at the timed sizes (normally the lab's DEFAULT set) —
 *    the lab's own timed unit: one untimed warm-up call (JIT settle; the
 *    first rho call also absorbs the linear-memory growth a reuse-per-run
 *    protocol would otherwise smear into run one), then up to `timedRuns`
 *    timed calls, at least `minRuns`, stopping early once the
 *    implementation's `budgetMs` is spent — a slow phone gets a bounded
 *    run, not a wedged tab. Every run regenerates its own inputs and
 *    re-derives the checksum, which the worker verifies against the
 *    recorded checksum after EVERY run: the result is consumed, so a JIT
 *    cannot dead-code-eliminate the work, and nothing carries across runs.
 * 3. The report: median and quartiles (p25/p75) of the sorted run times —
 *    never the mean, because a GC pause is a real event, not an outlier to
 *    average away — plus the ratio rho ÷ JS against the 1.0x = parity
 *    framing.
 *
 * One rho instance is reused across its warm-up and timed calls (the lab's
 * own protocol); the JS twin is a plain function. The page compiles the
 * wasm (the shared compiler.js bundle) and posts the bytes in; the worker
 * only instantiates and calls.
 *
 * The exported `runLiveBench` is the whole protocol as a function of a
 * request and a post callback, so the tests drive the exact code path the
 * browser runs without spawning a worker.
 */

import { instantiateRho } from "@play-rho/compiler";
// The one .ts-suffixed local import in src/: the twins must reach a worker
// bundle (vite) AND the Node test suite, which imports this file with
// Node's own type stripping — that loader resolves a relative specifier
// only with the extension spelled (the other src files' .js spellings are
// erased type imports or vite-only paths).
import { checksumString, TWINS, type Checksum } from "./bench-kernels.ts";

/** One kernel's run request: the compiled modules plus the protocol's pins. */
export interface LiveKernelRequest {
  name: string;
  /** The size objects' key order, the lab registry's argument order. */
  sizeKeys: string[];
  /** The SMALL size set: the correctness gate runs here, both implementations. */
  small: Record<string, number>;
  /**
   * The TIMED size set: normally the lab's DEFAULT sizes (the numbers the
   * lab table records); the page's `?selftest` mode sends the small set so
   * a headless run finishes in seconds. The checksum verifies accordingly.
   */
  timed: Record<string, number>;
  /** The lab's recorded checksums (signed-i64 decimal strings), both sizes. */
  checksumSmall: string;
  checksumTimed: string;
  /** The scalar rho module, compiled at the timed and the small sizes. */
  wasm: Uint8Array;
  wasmSmall: Uint8Array;
  /** The SIMD rho module (fir only), compiled at both sizes. */
  simd?: { wasm: Uint8Array; wasmSmall: Uint8Array };
}

export type LiveVariant = "scalar" | "simd";

/** What the page asks the worker to run. */
export interface LiveRequest {
  id: number;
  kernels: LiveKernelRequest[];
  /** Which variant pairs to run: scalar only, SIMD only (where carried), or both. */
  variants: "scalar" | "simd" | "both";
  /** Protocol knobs: the page's Run sends the full protocol; `?selftest` sends smaller. */
  warmups: number;
  timedRuns: number;
  minRuns: number;
  budgetMs: number;
}

/** The median-and-quartiles summary of one implementation's timed runs. */
export interface LiveTiming {
  medianMs: number;
  p25Ms: number;
  p75Ms: number;
  runs: number;
}

export type LiveSideResult =
  | { ok: true; timing: LiveTiming }
  | { ok: false; stage: "gate" | "run" | "unsupported"; error: string };

/** One rho-vs-JS row's result. */
export interface LiveKernelResult {
  name: string;
  variant: LiveVariant;
  rho: LiveSideResult;
  js: LiveSideResult;
  /** rho ÷ JS by median, only when both sides finished. */
  ratio?: number;
}

export type LiveWorkerMessage =
  | { type: "progress"; name: string; variant: LiveVariant; phase: "gate" | "timed-rho" | "timed-js" }
  | { type: "result"; result: LiveKernelResult }
  | { type: "done" };

/** `performance.now()` in the worker; injected so tests can drive the clock. */
type Now = () => number;

/** The one line a rho kernel prints: `checksum <integer>`. */
function parseChecksum(printed: string): string | undefined {
  const match = /^checksum (-?\d+)\n?$/.exec(printed);
  return match === null ? undefined : match[1]!;
}

/** Median and quartiles by linear interpolation (quantile type 7) over sorted times. */
export function summarize(times: number[]): LiveTiming {
  const sorted = [...times].sort((a, b) => a - b);
  const quantile = (q: number): number => {
    const pos = (sorted.length - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    const next = sorted[base + 1];
    return next !== undefined ? sorted[base]! + rest * (next - sorted[base]!) : sorted[base]!;
  };
  return {
    medianMs: quantile(0.5),
    p25Ms: quantile(0.25),
    p75Ms: quantile(0.75),
    runs: sorted.length,
  };
}

/**
 * Instantiate a rho module and call its `main` once, returning the checksum
 * line it printed (or the failure). A module whose SIMD code meets a
 * v128-less engine reports `unsupported` — the honest red behind the
 * capability toggle's promise.
 */
async function rhoChecksum(
  wasm: Uint8Array,
): Promise<{ ok: true; checksum: string } | { ok: false; stage: "gate" | "run" | "unsupported"; error: string }> {
  let printed = "";
  try {
    const instance = await instantiateRho(new Uint8Array(wasm), (text) => {
      printed += text;
    });
    const main = instance.exports["main"];
    if (typeof main !== "function") {
      return { ok: false, stage: "run", error: "the module exports no main" };
    }
    main();
    const checksum = parseChecksum(printed);
    if (checksum === undefined) {
      return { ok: false, stage: "run", error: `the module printed no checksum line: ${printed.slice(0, 80)}` };
    }
    return { ok: true, checksum };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const unsupported = error instanceof Error && error.name === "RhoSimdUnsupported";
    return unsupported
      ? { ok: false, stage: "unsupported", error: message }
      : { ok: false, stage: "run", error: message };
  }
}

/** One timed rho call on a live instance: main(), checksum verified. */
function timedRhoRun(
  instance: WebAssembly.Instance,
  expected: string,
  now: Now,
): { ms: number } | { error: string } {
  // This run's stdout only: reset the capture, then time the call itself.
  captured = "";
  const t0 = now();
  (instance.exports["main"] as () => number)();
  const ms = now() - t0;
  const checksum = parseChecksum(captured);
  if (checksum !== expected) {
    return { error: `run ${captured === "" ? "printed no checksum" : `printed ${checksum}, expected ${expected}`}` };
  }
  return { ms };
}

// A module-level capture buffer keeps the hot path allocation-free. One
// worker run at a time, so one buffer; each timed call resets it before the
// call it times.
let captured = "";

function instantiateForTiming(wasm: Uint8Array): Promise<WebAssembly.Instance> {
  return instantiateRho(new Uint8Array(wasm), (text) => {
    captured += text;
  });
}

/** One timed JS-twin call: run, checksum verified. */
function timedJsRun(
  twin: (sizes: number[]) => Checksum,
  sizes: number[],
  expected: string,
  now: Now,
): { ms: number } | { error: string } {
  const t0 = now();
  let value: Checksum;
  try {
    value = twin(sizes);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  const ms = now() - t0;
  const checksum = checksumString(value);
  if (checksum !== expected) {
    return { error: `run computed ${checksum}, expected ${expected}` };
  }
  return { ms };
}

/** The timed phase: warm-up, then the budgeted run loop, then the summary. */
function timedPhase(
  warmups: number,
  timedRuns: number,
  minRuns: number,
  budgetMs: number,
  expected: string,
  now: Now,
  run: () => { ms: number } | { error: string },
): { ok: true; timing: LiveTiming } | { ok: false; stage: "run"; error: string } {
  for (let w = 0; w < warmups; w++) {
    const warm = run();
    if ("error" in warm) return { ok: false, stage: "run", error: warm.error };
  }
  const times: number[] = [];
  const budgetStart = now();
  for (let i = 0; i < timedRuns; i++) {
    const timed = run();
    if ("error" in timed) return { ok: false, stage: "run", error: timed.error };
    times.push(timed.ms);
    // The budget bounds a slow machine: stop once the minimum is met and the
    // timed budget is spent. The count and the spread ship with the result,
    // so a short run is visible, never silent.
    if (times.length >= minRuns && now() - budgetStart >= budgetMs) break;
  }
  return { ok: true, timing: summarize(times) };
}

/**
 * The whole protocol, as a function: run every kernel/variant pair in the
 * request, posting progress, per-row results and `done` through `post`.
 * Exported so the tests drive the exact path the worker runs.
 */
export async function runLiveBench(request: LiveRequest, post: (message: LiveWorkerMessage) => void, now: Now = () => performance.now()): Promise<void> {
  for (const kernel of request.kernels) {
    const sizesOf = (set: Record<string, number>): number[] => kernel.sizeKeys.map((key) => set[key]!);
    const twins = TWINS[kernel.name];
    if (twins === undefined) {
      post({
        type: "result",
        result: {
          name: kernel.name,
          variant: "scalar",
          rho: { ok: false, stage: "gate", error: `no JavaScript twin for '${kernel.name}'` },
          js: { ok: false, stage: "gate", error: `no JavaScript twin for '${kernel.name}'` },
        },
      });
      continue;
    }

    const pairs: Array<{ variant: LiveVariant; wasm: Uint8Array; wasmSmall: Uint8Array; twin: (sizes: number[]) => Checksum }> = [];
    if (request.variants !== "simd") {
      pairs.push({ variant: "scalar", wasm: kernel.wasm, wasmSmall: kernel.wasmSmall, twin: twins.scalar });
    }
    if (request.variants !== "scalar" && kernel.simd !== undefined && twins.simd !== undefined) {
      pairs.push({ variant: "simd", wasm: kernel.simd.wasm, wasmSmall: kernel.simd.wasmSmall, twin: twins.simd });
    }

    for (const pair of pairs) {
      post({ type: "progress", name: kernel.name, variant: pair.variant, phase: "gate" });

      // The gate: small-size rho and small-size JS twin must both reproduce
      // the lab's recorded small checksum, exactly. Either failing fails the
      // row — the passing side reports that it passed and was skipped.
      const gateRho = await rhoChecksum(pair.wasmSmall);
      const rhoGateError = !gateRho.ok
        ? gateRho.error
        : gateRho.checksum !== kernel.checksumSmall
          ? `rho printed ${gateRho.checksum}, the lab recorded ${kernel.checksumSmall}`
          : undefined;
      const jsGate = timedJsRun(pair.twin, sizesOf(kernel.small), kernel.checksumSmall, now);
      const jsGateError = "error" in jsGate ? jsGate.error : undefined;
      if (rhoGateError !== undefined || jsGateError !== undefined) {
        post({
          type: "result",
          result: {
            name: kernel.name,
            variant: pair.variant,
            rho: {
              ok: false,
              stage: "gate",
              error: rhoGateError ?? "passed the correctness gate — run skipped",
            },
            js: {
              ok: false,
              stage: "gate",
              error: jsGateError ?? "passed the correctness gate — run skipped",
            },
          },
        });
        continue;
      }

      // Timed rho: one fresh instance, warm-up, budgeted runs.
      post({ type: "progress", name: kernel.name, variant: pair.variant, phase: "timed-rho" });
      const instance = await instantiateForTiming(pair.wasm);
      const rhoTiming = timedPhase(
        request.warmups,
        request.timedRuns,
        request.minRuns,
        request.budgetMs,
        kernel.checksumTimed,
        now,
        () => timedRhoRun(instance, kernel.checksumTimed, now),
      );

      // Timed JS: the same protocol on the twin.
      post({ type: "progress", name: kernel.name, variant: pair.variant, phase: "timed-js" });
      const jsTiming = timedPhase(
        request.warmups,
        request.timedRuns,
        request.minRuns,
        request.budgetMs,
        kernel.checksumTimed,
        now,
        () => timedJsRun(pair.twin, sizesOf(kernel.timed), kernel.checksumTimed, now),
      );

      const rho: LiveSideResult = rhoTiming.ok
        ? { ok: true, timing: rhoTiming.timing }
        : { ok: false, stage: rhoTiming.stage, error: rhoTiming.error };
      const js: LiveSideResult = jsTiming.ok
        ? { ok: true, timing: jsTiming.timing }
        : { ok: false, stage: jsTiming.stage, error: jsTiming.error };
      const ratio =
        rho.ok && js.ok && js.timing.medianMs > 0 ? rho.timing.medianMs / js.timing.medianMs : undefined;

      post({ type: "result", result: { name: kernel.name, variant: pair.variant, rho, js, ...(ratio !== undefined ? { ratio } : {}) } });
    }
  }
  post({ type: "done" });
}

// Typed by hand: this file is bundled for a worker, while the project's
// library set describes a window.
interface LiveScope {
  onmessage: ((event: MessageEvent<LiveRequest>) => void) | null;
  postMessage(message: LiveWorkerMessage & { id: number }): void;
}

// The worker shell wires only where a worker global exists: Node's test
// suite imports this module for runLiveBench itself and has no `self`.
if (typeof self !== "undefined") {
  const scope = self as unknown as LiveScope;

  // One run per worker lifetime: the page spawns a fresh worker for the
  // next run (the chunk is cached), and terminating this one — Cancel or
  // the hard deadline — stops a wedged kernel dead.
  scope.onmessage = (event) => {
    const request = event.data;
    void runLiveBench(request, (message) => scope.postMessage({ id: request.id, ...message }));
  };
}
