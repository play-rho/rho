/**
 * The host audio graph: the built-in `rho_webaudio` group std/webaudio
 * wraps, plus the deterministic offline engine that backs it where no
 * real audio device exists. The canvas' precedent, one namespace over:
 * the group is NOT something the compiler builds into every module — only
 * a source whose reachable externs name `rho_webaudio` carries the import,
 * and a host binds the group exactly when the module declares it
 * (`rhoWebAudioGroupFor`), so a program that never renders instantiates
 * with no audio group at all.
 *
 * THE TWO SURFACES. An engine maker answers one engine per
 * `audioContextCreateHost` call; the group is engine-agnostic and speaks
 * the render law through the `AudioEngine` interface:
 *
 * - `OfflineAudio` — the deterministic reference this file implements:
 *   an f64-internal node graph (oscillators, noise, gains) rendered
 *   per-sample into f32 captures. This is the engine `rho run` and
 *   `rho test` bind on Node, the site's fallback everywhere, and the
 *   engine every recorded pin in the repository speaks for.
 * - A browser embedder binds a real audio device through an
 *   AudioWorklet: `webaudioWorkletProcessorSource()` is the same
 *   per-sample math packaged as an AudioWorkletProcessor module — the
 *   seam's other half, self-contained (a worklet module cannot import),
 *   loadable via `audioWorklet.addModule(URL.createObjectURL(new
 *   Blob([source], { type: "text/javascript" })))` and driven by the
 *   same graph messages the offline engine answers. The offline engine's
 *   values are the contract; a real device's clock is its own opinion,
 *   so the recorded pins speak for the offline engine only.
 *
 * THE RENDER LAWS. A context is an OFFLINE render: `audioRenderBlockHost`
 * renders the next frames of the destination mix into the module's own
 * buffer and advances the context's frame clock — no device, no callback,
 * no wall clock anywhere. Internals are f64; the destination narrows once
 * per sample to f32 (little-endian, mono) — Web Audio's own storage
 * format. The per-sample math is a pure function of the graph and the
 * frame index, INDEPENDENT of the block sizes a caller renders in: the
 * same graph rendered in one call and in 128-frame quanta (the Web Audio
 * render quantum, the engine's internal step) lands on bit-identical
 * samples — the property the tests pin and the law that makes a real
 * quantum-processed implementation agree with this file.
 *
 * - OSCILLATOR — shape sine (sin(2*pi*phase)), square (phase < 0.5 ?
 *   +1 : -1), saw (2*phase - 1) or triangle (the piecewise Web Audio
 *   shape: 4*p rising, 2-4*p falling, 4*p-4 rising back), phase carried
 *   in cycles [0, 1) and advanced one `frequency / sampleRate` step per
 *   SOUNDING sample only. Frequency is clamped into [0, Nyquist] (each
 *   sample's, so a ramp cannot overshoot the band). A source renders
 *   silence before its `start` frame and from its `stop` frame on (both
 *   default to "always sounding": start 0, stop never).
 * - NOISE — a linear-congruential generator (u = u*1664525 + 1013904223
 *   mod 2^32, the Numerical Recipes constants) seeded at create;
 *   `u / 2^31 - 1` per sounding sample, in [-1, 1).
 * - GAIN — the mixed input times the gain value; the value itself is
 *   unclamped (Web Audio allows overdrive) and the CLAMP lives at the
 *   destination.
 * - MIX — each node sums the nodes connected INTO it, the destination
 *   sums the nodes connected into it, each sum clamped once into
 *   [-1, 1] at the destination only. Cycles refuse at connect (the
 *   connect answers 0), so the render order is a plain topological walk.
 * - PARAMETERS — one primary parameter per node: an oscillator's
 *   frequency, a gain's value. A set is a step at the call's frame
 *   clock; a ramp is linear from the value the parameter holds at that
 *   clock to the target, landing at the target frame; a ramp whose end
 *   is at or before the clock is that jump. Each call REPLACES the
 *   node's schedule from the call's clock on — the stated law, not the
 *   browser's event list.
 *
 * THE RAW BOUNDARY. The group binds the raw import law, not the typed
 * convenience layer: the capture `Bytes` parameter arrives as the heap
 * object's pointer (length in the header at +12, payload behind the data
 * pointer at +20 — see wasm/abiwrappers.ts), and the engine writes THAT
 * memory in place during the call. That is the zero-copy window the
 * unit's header states: a capture buffer is module-owned memory the host
 * writes only while the call runs — no host-side allocation on the
 * render path, and the write's view dies with the call. The bounds are
 * checked against the memory's current size before any byte moves, and a
 * refused call (dead handle, non-positive or oversized frame count, a
 * buffer shorter than the region, an exhausted context) leaves the
 * context's clock and graph untouched — a refusal changes nothing.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

/**
 * The wasm import namespace rho's host audio rides: `rho_webaudio`, the
 * (module, field) pairs the std/webaudio unit's extern declarations spell.
 */
export const RHO_WEBAUDIO_NAMESPACE = "rho_webaudio";

/**
 * The context-size law every host honors: a sample rate outside
 * 8000..96000 or a capacity outside 1..2^24 frames is refused (the
 * dead-context answer, handle 0) — deterministic on every engine,
 * the rate range Web Audio's OfflineAudioContext itself accepts, and the
 * frame bound keeps one capture inside tens of megabytes.
 */
export const AUDIO_MIN_RATE = 8000;
export const AUDIO_MAX_RATE = 96000;
export const AUDIO_MAX_FRAMES = 1 << 24;

/**
 * The Web Audio render quantum: the frame count one `process()` call of
 * an AudioWorkletProcessor answers, and the internal step the offline
 * engine renders in. It shapes nothing observable — the per-sample math
 * is block-size independent by law — but it is the granularity a real
 * implementation works in, so the engine steps in it too.
 */
export const RENDER_QUANTUM = 128;

/** The bytes one capture of `frames` mono samples rides: four per f32. */
export function audioRegionBytes(frames: number): number {
  return frames * 4;
}

/** The oscillator shapes, the values `Shape` spells in rho. */
export const OSC_SINE = 0;
export const OSC_SQUARE = 1;
export const OSC_SAW = 2;
export const OSC_TRIANGLE = 3;

/**
 * One offline audio engine: the render law the group speaks, one instance
 * per `audioContextCreateHost` the host accepted. The group drives nodes
 * by the numeric refs the create calls answer; every method may assume
 * the group already checked the handle's liveness and the bounds it
 * states.
 */
export interface AudioEngine {
  /** The context's sample rate in Hz (the create argument). */
  readonly sampleRate: number;
  /** The context's capacity in frames (the create argument). */
  readonly frames: number;
  /** The frame clock: frames rendered so far. */
  clock(): number;
  /**
   * Create an oscillator of `shape` (0..3) at `freq` Hz, or undefined
   * when the shape or frequency is out of law. The ref is engine-local.
   */
  oscillator(shape: number, freq: number): number | undefined;
  /** Create a seeded noise source, or undefined when the seed is out of law. */
  noise(seed: number): number | undefined;
  /** Create a gain node of `value`, or undefined when the value is out of law. */
  gain(value: number): number | undefined;
  /**
   * Connect `from`'s output into `to`'s input (`to` 0 = the destination).
   * False on a cycle, a connect into a source, or a dead ref.
   */
  connect(from: number, to: number): boolean;
  /** Detach a node: its consumers lose it, the destination loses it. */
  closeNode(ref: number): void;
  /** The node's primary parameter: a step at the current clock. */
  setParam(ref: number, value: number): void;
  /** The node's primary parameter: a linear ramp landing at `endFrame`. */
  rampParam(ref: number, target: number, endFrame: number): void;
  /** Schedule a source to sound from frame `when` (negative: now). */
  startSource(ref: number, when: number): void;
  /** Schedule a source to fall silent from frame `when` on. */
  stopSource(ref: number, when: number): void;
  /**
   * Render up to `count` frames of the destination mix, advancing the
   * clock; the answer holds at most `count` and at most the capacity
   * remaining. All-zero output before any source sounds.
   */
  renderBlock(count: number): Float32Array;
  /**
   * Release the engine's graph state; the group calls it when the
   * context's handle closes. Idempotent, and the engine is never driven
   * again afterwards.
   */
  close(): void;
}

/** The oscillator shapes' per-sample wave functions, phase in [0, 1). */
function oscSample(shape: number, phase: number): number {
  switch (shape) {
    case OSC_SINE:
      return Math.sin(2 * Math.PI * phase);
    case OSC_SQUARE:
      return phase < 0.5 ? 1 : -1;
    case OSC_SAW:
      return 2 * phase - 1;
    default: // OSC_TRIANGLE, the Web Audio piecewise shape
      if (phase < 0.25) return 4 * phase;
      if (phase < 0.75) return 2 - 4 * phase;
      return 4 * phase - 4;
  }
}

/** The noise generator's step: the next u32 state of the LCG. */
function noiseNext(u: number): number {
  return (Math.imul(u, 1664525) + 1013904223) >>> 0;
}

/** One parameter schedule: a value now, optionally ramping to a target. */
interface ParamSchedule {
  /** The value at `startFrame` (the ramp's from; a step's value). */
  from: number;
  /** The ramp's target (a step: from, so the value never moves). */
  to: number;
  /** The frame the schedule takes effect (the call's clock). */
  startFrame: number;
  /** The frame the ramp lands (a step: startFrame). */
  endFrame: number;
}

function paramAt(s: ParamSchedule, frame: number): number {
  if (frame >= s.endFrame) return s.to;
  if (frame <= s.startFrame) return s.from;
  const t = (frame - s.startFrame) / (s.endFrame - s.startFrame);
  return s.from + (s.to - s.from) * t;
}

/** The node kinds the engine carries. */
const KIND_OSC = 0;
const KIND_NOISE = 1;
const KIND_GAIN = 2;

interface EngineNode {
  kind: number;
  /** The nodes whose output feeds this node's input, in connect order. */
  inputs: number[];
  /** The parameter schedule (oscillator: frequency; gain: value). */
  param: ParamSchedule;
  /** Oscillator state: phase in cycles [0, 1). */
  phase: number;
  /** Oscillator state: the shape (0..3). */
  shape: number;
  /** Noise state: the LCG's current u32. */
  seed: number;
  /** Source window: sound from startFrame (inclusive), to stopFrame (exclusive). */
  startFrame: number;
  stopFrame: number;
}

/**
 * The deterministic offline engine: the reference implementation the
 * recorded pins speak for. One mono output timeline, f64 internals, the
 * f32 destination law stated in the file header. Rendering walks the
 * graph per sample in connect order (cycles refused at connect), so a
 * node's inputs are always the same frame's values.
 */
export class OfflineAudio implements AudioEngine {
  readonly sampleRate: number;
  readonly frames: number;
  private pos = 0;
  private readonly nodes = new Map<number, EngineNode>();
  private readonly order: number[] = []; // creation order = render order
  private nextRef = 1;

  constructor(sampleRate: number, frames: number) {
    this.sampleRate = sampleRate;
    this.frames = frames;
  }

  clock(): number {
    return this.pos;
  }

  private newRef(node: EngineNode): number {
    const ref = this.nextRef;
    this.nextRef += 1;
    this.nodes.set(ref, node);
    this.order.push(ref);
    return ref;
  }

  oscillator(shape: number, freq: number): number | undefined {
    if (!Number.isInteger(shape) || shape < OSC_SINE || shape > OSC_TRIANGLE) return undefined;
    if (!Number.isFinite(freq) || freq < 0) return undefined;
    return this.newRef({
      kind: KIND_OSC,
      inputs: [],
      param: { from: freq, to: freq, startFrame: this.pos, endFrame: this.pos },
      phase: 0,
      shape,
      seed: 0,
      startFrame: 0,
      stopFrame: Number.POSITIVE_INFINITY,
    });
  }

  noise(seed: number): number | undefined {
    if (!Number.isInteger(seed)) return undefined;
    return this.newRef({
      kind: KIND_NOISE,
      inputs: [],
      param: { from: 0, to: 0, startFrame: this.pos, endFrame: this.pos },
      phase: 0,
      shape: 0,
      seed: seed >>> 0,
      startFrame: 0,
      stopFrame: Number.POSITIVE_INFINITY,
    });
  }

  gain(value: number): number | undefined {
    if (!Number.isFinite(value)) return undefined;
    return this.newRef({
      kind: KIND_GAIN,
      inputs: [],
      param: { from: value, to: value, startFrame: this.pos, endFrame: this.pos },
      phase: 0,
      shape: 0,
      seed: 0,
      startFrame: 0,
      stopFrame: Number.POSITIVE_INFINITY,
    });
  }

  private live(ref: number): EngineNode | undefined {
    return this.nodes.get(ref);
  }

  connect(from: number, to: number): boolean {
    const src = this.live(from);
    if (src === undefined) return false;
    if (to === 0) {
      // The destination is an implicit node; record it as an input of the
      // synthetic ref 0 below (never stored in the map).
      destInputsOf(this).push(from);
      return true;
    }
    const dst = this.live(to);
    if (dst === undefined) return false;
    // Sources take no inputs; a self-loop is a cycle of one.
    if (dst.kind !== KIND_GAIN) return false;
    if (to === from) return false;
    // A cycle iff `to` already feeds `from`: walk from's input closure.
    const stack = [...src.inputs];
    while (stack.length > 0) {
      const at = stack.pop()!;
      if (at === to) return false;
      const node = this.live(at);
      if (node !== undefined) stack.push(...node.inputs);
    }
    dst.inputs.push(from);
    return true;
  }

  closeNode(ref: number): void {
    const node = this.nodes.get(ref);
    if (node === undefined) return;
    this.nodes.delete(ref);
    // Detach: every consumer's input list and the destination lose the node.
    for (const other of this.nodes.values()) {
      const at = other.inputs.indexOf(ref);
      if (at >= 0) other.inputs.splice(at, 1);
    }
    const dest = destInputsOf(this);
    const at = dest.indexOf(ref);
    if (at >= 0) dest.splice(at, 1);
  }

  setParam(ref: number, value: number): void {
    const node = this.live(ref);
    if (node === undefined || !Number.isFinite(value)) return;
    node.param = { from: value, to: value, startFrame: this.pos, endFrame: this.pos };
  }

  rampParam(ref: number, target: number, endFrame: number): void {
    const node = this.live(ref);
    if (node === undefined || !Number.isFinite(target) || !Number.isFinite(endFrame)) return;
    const from = paramAt(node.param, this.pos);
    const end = endFrame <= this.pos ? this.pos : endFrame;
    node.param = { from, to: target, startFrame: this.pos, endFrame: end };
  }

  startSource(ref: number, when: number): void {
    const node = this.live(ref);
    if (node === undefined) return;
    node.startFrame = Number.isFinite(when) && when > 0 ? when : 0;
  }

  stopSource(ref: number, when: number): void {
    const node = this.live(ref);
    if (node === undefined) return;
    node.stopFrame = Number.isFinite(when) && when > this.pos ? when : this.pos;
  }

  renderBlock(count: number): Float32Array {
    const n = Math.max(0, Math.min(Math.floor(count), this.frames - this.pos));
    const out = new Float32Array(n);
    const nyquist = this.sampleRate / 2;
    // The destination's input list (the synthetic ref 0's).
    const dest = destInputsOf(this);
    for (let i = 0; i < n; i++) {
      const frame = this.pos + i;
      // Per sample: every node in creation order computes its output at
      // `frame`; creation order is a topological order because cycles
      // refuse at connect.
      const values = new Map<number, number>();
      for (const ref of this.order) {
        const node = this.nodes.get(ref);
        if (node === undefined) continue;
        let outSample: number;
        if (node.kind === KIND_OSC) {
          if (frame >= node.startFrame && frame < node.stopFrame) {
            const freq = clampFreq(paramAt(node.param, frame), nyquist);
            const value = oscSample(node.shape, node.phase);
            // The phase advances one step per sounding sample.
            node.phase = (node.phase + freq / this.sampleRate) % 1;
            outSample = value;
          } else {
            outSample = 0;
          }
        } else if (node.kind === KIND_NOISE) {
          if (frame >= node.startFrame && frame < node.stopFrame) {
            node.seed = noiseNext(node.seed);
            outSample = node.seed / 2147483648 - 1;
          } else {
            outSample = 0;
          }
        } else {
          let mixed = 0;
          for (const input of node.inputs) {
            const v = values.get(input);
            if (v !== undefined) mixed += v;
          }
          outSample = mixed * paramAt(node.param, frame);
        }
        values.set(ref, outSample);
      }
      // The destination: sum, clamp once into [-1, 1].
      let mixed = 0;
      for (const input of dest) {
        const v = values.get(input);
        if (v !== undefined) mixed += v;
      }
      out[i] = mixed < -1 ? -1 : mixed > 1 ? 1 : mixed;
    }
    this.pos += n;
    return out;
  }

  close(): void {
    this.nodes.clear();
    this.order.length = 0;
    destInputsOf(this).length = 0;
  }
}

/**
 * The destination's input list, parked on the engine under a symbol the
 * node registry never collides with (the destination is ref 0, a ref no
 * create answers).
 */
const DEST = Symbol("rho-audio-destination");

function destInputsOf(engine: OfflineAudio): number[] {
  let list = (engine as unknown as Record<symbol, number[] | undefined>)[DEST];
  if (list === undefined) {
    list = [];
    (engine as unknown as Record<symbol, number[]>)[DEST] = list;
  }
  return list;
}

/** The frequency clamp every host honors: into [0, Nyquist]. */
function clampFreq(freq: number, nyquist: number): number {
  return freq < 0 ? 0 : freq > nyquist ? nyquist : freq;
}

/**
 * An engine maker answers one engine per accepted `audioContextCreateHost`;
 * the group applies the size law first and calls the maker only for a
 * request inside it. `undefined` is the create-refused answer (the
 * dead-context handle 0 the unit's docs state).
 */
export type AudioEngineMaker = (sampleRate: number, frames: number) => AudioEngine | undefined;

/**
 * The default engine maker: the offline engine, the engine every host
 * without a real audio device renders through and every recorded pin
 * speaks for.
 */
export function offlineAudioMaker(sampleRate: number, frames: number): AudioEngine {
  return new OfflineAudio(sampleRate, frames);
}

/**
 * The built-in audio graph as the exact import-object binding the wasm
 * bytes in `wasm` declare — the law `rho run`, `rho test` and the site's
 * run paths apply: every FUNCTION import in the `rho_webaudio` namespace
 * binds the group's function under the field as the section spells it,
 * falling back to the plain name after the field's last `.` (an extern
 * declared in an imported file arrives qualified —
 * `webaudio.audioContextCreateHost` — and binds the plain one). Undefined
 * when the module declares no `rho_webaudio` function import at all, so a
 * non-audio module's host merges nothing and keeps the empty-import
 * default.
 *
 * `makeEngine` answers one engine per accepted `audioContextCreateHost`;
 * the default is the offline engine. A browser embedder could pass a
 * maker that renders through an AudioWorklet-backed engine — the same
 * per-sample math `webaudioWorkletProcessorSource()` packages — while the
 * deterministic offline engine stays the recorded pins' engine.
 *
 * The engines and nodes are per-run state (handles, phase, seeds), so the
 * binding carries an `attach` hook beside its imports, exactly the
 * protocol `typedExternImports` runs: call it once the instance exists,
 * before any module code can run. A group function that runs before its
 * attach is the loud internal error, never a silent wrong answer.
 */
export function rhoWebAudioGroupFor(
  wasm: Uint8Array<ArrayBufferLike>,
  makeEngine: AudioEngineMaker = offlineAudioMaker,
): { imports: WebAssembly.Imports; attach: (instance: WebAssembly.Instance) => void } | undefined {
  const bytes: Uint8Array<ArrayBuffer> = ArrayBuffer.isView(wasm)
    ? new Uint8Array(wasm.buffer as ArrayBuffer, wasm.byteOffset, wasm.byteLength)
    : new Uint8Array(wasm);
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(bytes);
  } catch {
    return undefined; // let instantiate report an unreadable module
  }
  let wanted = false;
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind === "function" && imp.module === RHO_WEBAUDIO_NAMESPACE) {
      wanted = true;
      break;
    }
  }
  if (!wanted) return undefined;

  // The per-run registries: handles count up from 1 and are never reused
  // inside a run, so a stale copy of a closed value can never alias a
  // context or node a later open created. A node handle maps to its
  // owning context handle AND its engine-local ref — the two number
  // spaces are independent (engine refs start at 1 per engine, handles
  // across the whole run).
  const contexts = new Map<number, AudioEngine>();
  const nodeContext = new Map<number, { ctx: number; ref: number }>();
  let nextHandle = 1;
  let instance: WebAssembly.Instance | undefined;

  /** The module's memory views, fresh per call (a growth replaces the buffer). */
  const views = (): { view: DataView; bytes: Uint8Array } => {
    const memory = instance?.exports["memory"];
    if (!(memory instanceof WebAssembly.Memory)) {
      throw new Error("the module exports no memory — an audio capture cannot cross");
    }
    const buffer = memory.buffer;
    return { view: new DataView(buffer), bytes: new Uint8Array(buffer) };
  };

  /** The live engine for a context handle, or undefined when dead. */
  const liveContext = (handle: number): AudioEngine | undefined => {
    if (!Number.isInteger(handle) || handle <= 0) return undefined;
    return contexts.get(handle);
  };

  /** The owning context + engine ref of a live node handle, or undefined. */
  const liveNode = (handle: number): { ctx: number; ref: number } | undefined => {
    if (!Number.isInteger(handle) || handle <= 0) return undefined;
    return nodeContext.get(handle);
  };

  const group: Record<string, (...args: unknown[]) => unknown> = {
    audioContextCreateHost(sampleRate: unknown, frames: unknown): number {
      const rate = sampleRate as number;
      const cap = frames as number;
      if (!Number.isFinite(rate) || !Number.isInteger(cap)) return 0;
      if (rate < AUDIO_MIN_RATE || rate > AUDIO_MAX_RATE) return 0;
      if (cap < 1 || cap > AUDIO_MAX_FRAMES) return 0;
      const engine = makeEngine(rate, cap);
      if (engine === undefined) return 0;
      const handle = nextHandle;
      nextHandle += 1;
      contexts.set(handle, engine);
      return handle;
    },
    audioContextCloseHost(handle: unknown): number {
      const h = handle as number;
      const engine = liveContext(h);
      if (engine === undefined) return 0;
      // The context's nodes die with it: every node handle it issued is
      // removed, so a later call on any of them is the dead-node law.
      for (const [node, owner] of nodeContext) {
        if (owner.ctx === h) nodeContext.delete(node);
      }
      contexts.delete(h);
      engine.close();
      return 1;
    },
    audioContextClockHost(handle: unknown): number {
      const engine = liveContext(handle as number);
      return engine === undefined ? 0 : engine.clock();
    },
    audioOscillatorCreateHost(context: unknown, shape: unknown, freq: unknown): number {
      const engine = liveContext(context as number);
      if (engine === undefined) return 0;
      const ref = engine.oscillator(shape as number, freq as number);
      if (ref === undefined) return 0;
      const handle = nextHandle;
      nextHandle += 1;
      nodeContext.set(handle, { ctx: context as number, ref });
      return handle;
    },
    audioNoiseCreateHost(context: unknown, seed: unknown): number {
      const engine = liveContext(context as number);
      if (engine === undefined) return 0;
      const ref = engine.noise(seed as number);
      if (ref === undefined) return 0;
      const handle = nextHandle;
      nextHandle += 1;
      nodeContext.set(handle, { ctx: context as number, ref });
      return handle;
    },
    audioGainCreateHost(context: unknown, value: unknown): number {
      const engine = liveContext(context as number);
      if (engine === undefined) return 0;
      const ref = engine.gain(value as number);
      if (ref === undefined) return 0;
      const handle = nextHandle;
      nextHandle += 1;
      nodeContext.set(handle, { ctx: context as number, ref });
      return handle;
    },
    audioNodeCloseHost(handle: unknown): number {
      const h = handle as number;
      const owner = liveNode(h);
      if (owner === undefined) return 0;
      const engine = contexts.get(owner.ctx);
      if (engine !== undefined) engine.closeNode(owner.ref);
      nodeContext.delete(h);
      return 1;
    },
    audioConnectHost(from: unknown, to: unknown): number {
      const fromNode = liveNode(from as number);
      if (fromNode === undefined) return 0;
      const engine = contexts.get(fromNode.ctx);
      if (engine === undefined) return 0;
      const toHandle = to as number;
      if (toHandle === 0) return engine.connect(fromNode.ref, 0) ? 1 : 0;
      const toNode = liveNode(toHandle);
      if (toNode === undefined || toNode.ctx !== fromNode.ctx) return 0; // dead here, or another context's node
      return engine.connect(fromNode.ref, toNode.ref) ? 1 : 0;
    },
    audioParamSetHost(handle: unknown, value: unknown): number {
      const node = liveNode(handle as number);
      if (node === undefined) return 0;
      const engine = contexts.get(node.ctx);
      if (engine === undefined) return 0;
      engine.setParam(node.ref, value as number);
      return 1;
    },
    audioParamRampHost(handle: unknown, target: unknown, endFrame: unknown): number {
      const node = liveNode(handle as number);
      if (node === undefined) return 0;
      const engine = contexts.get(node.ctx);
      if (engine === undefined) return 0;
      engine.rampParam(node.ref, target as number, endFrame as number);
      return 1;
    },
    audioSourceStartHost(handle: unknown, when: unknown): number {
      const node = liveNode(handle as number);
      if (node === undefined) return 0;
      const engine = contexts.get(node.ctx);
      if (engine === undefined) return 0;
      engine.startSource(node.ref, when as number);
      return 1;
    },
    audioSourceStopHost(handle: unknown, when: unknown): number {
      const node = liveNode(handle as number);
      if (node === undefined) return 0;
      const engine = contexts.get(node.ctx);
      if (engine === undefined) return 0;
      engine.stopSource(node.ref, when as number);
      return 1;
    },
    audioRenderBlockHost(handle: unknown, dst: unknown, frames: unknown): number {
      const engine = liveContext(handle as number);
      const count = frames as number;
      if (engine === undefined) return 0;
      if (!Number.isInteger(count) || count <= 0) return 0;
      const p = dst as number;
      if (!Number.isInteger(p) || p < 0) return 0;
      const { view, bytes: mem } = views();
      // The header law: length at +12, the payload behind the data pointer
      // at +20. Both the object header and the claimed region must sit
      // inside linear memory before any byte moves — and a refused call
      // must not have advanced the clock, so every check precedes the
      // render.
      const size = mem.byteLength;
      if (p + 24 > size) return 0;
      const len = view.getUint32(p + 12, true);
      const dataPtr = view.getUint32(p + 20, true);
      const want = Math.min(count, engine.frames - engine.clock());
      if (want <= 0) return 0;
      const need = want * 4;
      if (len < need) return 0;
      if (dataPtr + need > size) return 0;
      const out = engine.renderBlock(want);
      for (let i = 0; i < want; i++) {
        view.setFloat32(dataPtr + i * 4, out[i]!, true);
      }
      return want;
    },
  };

  // Bind every declared import under the field spelling the section carries
  // (exact first, then the plain name after the last dot). A declared name
  // the table does not cover stays unbound — the engine's missing-import
  // error names it, the loud refusal every extern gives.
  const imports: WebAssembly.Imports = { [RHO_WEBAUDIO_NAMESPACE]: {} };
  const ns = imports[RHO_WEBAUDIO_NAMESPACE] as Record<string, ((...args: unknown[]) => unknown) | undefined>;
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== "function" || imp.module !== RHO_WEBAUDIO_NAMESPACE) continue;
    const fn = Object.hasOwn(group, imp.name)
      ? group[imp.name]
      : imp.name.includes(".")
        ? (Object.hasOwn(group, imp.name.slice(imp.name.lastIndexOf(".") + 1))
            ? group[imp.name.slice(imp.name.lastIndexOf(".") + 1)]
            : undefined)
        : undefined;
    if (fn === undefined) continue;
    ns[imp.name] = fn;
  }

  return {
    imports,
    attach(next: WebAssembly.Instance): void {
      instance = next;
    },
  };
}

/**
 * The AudioWorklet processor the seam's browser half loads: the SAME
 * per-sample math as `OfflineAudio`, packaged as a self-contained
 * AudioWorkletProcessor module (a worklet module cannot import, so the
 * source is one string a host loads with
 * `audioWorklet.addModule(URL.createObjectURL(new Blob([source],
 * { type: "text/javascript" })))`). The processor owns one offline graph:
 * the main thread describes it with `port.postMessage` messages —
 * `{ type: "create", sampleRate, frames }`, `{ type: "oscillator", shape,
 * freq }` (the answer ref rides the next `render` result), `{ type:
 * "noise", seed }`, `{ type: "gain", value }`, `{ type: "connect", from,
 * to }` (to 0 = the processor's output), `{ type: "set" | "ramp", node,
 * value [, endFrame] }`, `{ type: "start" | "stop", node, when }` — and
 * each `process()` call renders the next RENDER_QUANTUM frames into the
 * output, posting `{ type: "rendered", ref, samples }` back so a host can
 * pin the math against the offline engine's.
 *
 * The math constants are duplicated here BY THE SEAM'S OWN LAW (a worklet
 * module cannot import), and the test suite pins the processor's captures
 * against `OfflineAudio`'s — the drift a copy could hide is the drift the
 * pin exists to catch.
 */
export function webaudioWorkletProcessorSource(): string {
  return `// rho's audio worklet processor: the std/webaudio offline render law
// (oscillator shapes, LCG noise, gain, linear ramps, mix-and-clamp) as a
// self-contained AudioWorkletProcessor. Generated by
// @play-rho/compiler's webaudioWorkletProcessorSource — the math must
// match the OfflineAudio engine; the suite pins them against each other.
const OSC_SINE = 0, OSC_SQUARE = 1, OSC_SAW = 2, OSC_TRIANGLE = 3;
const RENDER_QUANTUM = ${RENDER_QUANTUM};
function oscSample(shape, phase) {
  switch (shape) {
    case OSC_SINE: return Math.sin(2 * Math.PI * phase);
    case OSC_SQUARE: return phase < 0.5 ? 1 : -1;
    case OSC_SAW: return 2 * phase - 1;
    default:
      if (phase < 0.25) return 4 * phase;
      if (phase < 0.75) return 2 - 4 * phase;
      return 4 * phase - 4;
  }
}
function paramAt(s, frame) {
  if (frame >= s.endFrame) return s.to;
  if (frame <= s.startFrame) return s.from;
  return s.from + (s.to - s.from) * ((frame - s.startFrame) / (s.endFrame - s.startFrame));
}
class RhoAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.nodes = new Map();
    this.order = [];
    this.dest = [];
    this.pos = 0;
    this.nextRef = 1;
    this.sampleRate = sampleRate;
    this.port.onmessage = (event) => {
      const msg = event.data;
      const kind = msg.type;
      if (kind === "oscillator" || kind === "noise" || kind === "gain") {
        const ref = this.nextRef++;
        this.nodes.set(ref, kind === "oscillator"
          ? { kind: 0, shape: msg.shape, freq: msg.freq, phase: 0, param: { from: msg.freq, to: msg.freq, startFrame: this.pos, endFrame: this.pos }, startFrame: 0, stopFrame: Infinity }
          : kind === "noise"
            ? { kind: 1, seed: msg.seed >>> 0, startFrame: 0, stopFrame: Infinity }
            : { kind: 2, value: msg.value, inputs: [], param: { from: msg.value, to: msg.value, startFrame: this.pos, endFrame: this.pos } });
        this.order.push(ref);
        this.port.postMessage({ type: "created", ref });
      } else if (kind === "connect") {
        if (msg.to === 0) { this.dest.push(msg.from); }
        else { const n = this.nodes.get(msg.to); if (n && n.inputs) n.inputs.push(msg.from); }
      } else if (kind === "set") {
        const n = this.nodes.get(msg.node);
        if (n) n.param = { from: msg.value, to: msg.value, startFrame: this.pos, endFrame: this.pos };
      } else if (kind === "ramp") {
        const n = this.nodes.get(msg.node);
        if (n) {
          const from = paramAt(n.param, this.pos);
          const end = msg.endFrame <= this.pos ? this.pos : msg.endFrame;
          n.param = { from, to: msg.value, startFrame: this.pos, endFrame: end };
        }
      } else if (kind === "start") {
        const n = this.nodes.get(msg.node);
        if (n) n.startFrame = msg.when > 0 ? msg.when : 0;
      } else if (kind === "stop") {
        const n = this.nodes.get(msg.node);
        if (n) n.stopFrame = msg.when > this.pos ? msg.when : this.pos;
      }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0][0];
    const nyquist = this.sampleRate / 2;
    for (let i = 0; i < out.length && i < RENDER_QUANTUM; i++) {
      const frame = this.pos + i;
      const values = new Map();
      for (const ref of this.order) {
        const node = this.nodes.get(ref);
        let v = 0;
        if (node.kind === 0) {
          if (frame >= node.startFrame && frame < node.stopFrame) {
            const freq = Math.max(0, Math.min(nyquist, paramAt(node.param, frame)));
            v = oscSample(node.shape, node.phase);
            node.phase = (node.phase + freq / this.sampleRate) % 1;
          }
        } else if (node.kind === 1) {
          if (frame >= node.startFrame && frame < node.stopFrame) {
            node.seed = (Math.imul(node.seed, 1664525) + 1013904223) >>> 0;
            v = node.seed / 2147483648 - 1;
          }
        } else {
          let mixed = 0;
          for (const input of node.inputs) mixed += values.get(input) ?? 0;
          v = mixed * paramAt(node.param, frame);
        }
        values.set(ref, v);
      }
      let mixed = 0;
      for (const input of this.dest) mixed += values.get(input) ?? 0;
      out[i] = mixed < -1 ? -1 : mixed > 1 ? 1 : mixed;
    }
    this.pos += Math.min(out.length, RENDER_QUANTUM);
    this.port.postMessage({ type: "rendered", from: this.pos - out.length, samples: out.slice(0, Math.min(out.length, RENDER_QUANTUM)) });
    return true;
  }
}
registerProcessor("rho-audio", RhoAudioProcessor);
`;
}
