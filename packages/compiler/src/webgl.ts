/**
 * The host WebGL contexts: the built-in `rho_webgl` group web/webgl wraps,
 * backed by a deterministic replay engine over recorded transcripts — the
 * second host binding on the recorded-data pattern std/serial established
 * established. The serial precedent, one namespace over: the group is NOT
 * something the compiler builds into every module — only a source whose
 * reachable externs name `rho_webgl` carries the import, and a host binds
 * the group exactly when the module declares it (`rhoWebglGroupFor`), so a
 * program that never draws instantiates with no webgl group at all.
 *
 * THE TWO ENGINE KINDS. A context maker answers one context per accepted
 * `webglCreateHost` call; the group is maker-agnostic and speaks the replay
 * law through the `WebglContext` interface:
 *
 * - `WebglReplay` — the deterministic reference this file implements: a
 *   context over one RECORDED transcript (a name, its drawing-buffer size,
 *   and the command stream a real WebGL session carried, captured as JSON
 *   in the fixture format `parseWebglTranscript` parses). Every stream call
 *   must MATCH the recording's next unconsumed command — same command, same
 *   arguments, same bytes — and a matching call consumes it and answers the
 *   recorded result. No GPU, no rasterizer, no wall clock anywhere — the
 *   replays are exact and timing-independent by construction, which is what
 *   makes CI run them.
 * - A real-WebGL embedder passes a maker that answers contexts over the
 *   platform's `WebGLRenderingContext` (the browser). A real context's
 *   pixels are its own opinion; the recorded pins in the repository speak
 *   for the replay engine only, and its answers are the contract a real
 *   context must meet byte for byte.
 *
 * THE REPLAY LAW (the engine's whole semantics, timing-independent). A
 * transcript records one context's command stream: the draw-pipeline
 * commands (create/shader/program/buffer/texture/attrib/uniform/draw/reads)
 * in the order the session made them, each with its arguments and — for the
 * data-carrying calls — its bytes (buffer contents, texture pixels, the
 * pinned reads). A replayed context keeps a CURSOR into that stream. Each
 * dispatched call is matched against the recording's next unconsumed
 * command: the command name must be the one the stream carries next, the
 * arguments and any source string must equal the recorded ones (floats by
 * their f32 bit patterns — the values cross as f32s), and any data must be
 * byte-equal. A match consumes the command: the cursor and the CALL COUNTER
 * advance, the recorded result answers, and a create's recorded id joins the
 * live resource set. A non-match refuses EIO and moves NOTHING — the cursor,
 * the counter and every registry stay where the call found them, so the
 * recorded call made next matches. A command the recording never carries at
 * that position leaves the stream unmatchable from here; the reset is a
 * fresh create (the fresh context starts the recording from its top, the
 * re-armed law serial's ports keep).
 *
 * THE ERROR SURFACE — the serial binding's positioned-refusal law, GL
 * flavored. Every refused call answers a negative condition code the unit
 * maps onto its positioned `WebglErr`: `ENOENT` (no transcript carries the
 * name — "no such context"), `EBUSY` (the name is created already), `EBADF`
 * (every call on a closed context or a deleted resource — "handle not
 * live", the double delete included; a draw or an upload with nothing
 * current or bound is the same state error), `EINVAL` (an out-of-law
 * request — a size past the create law, a target or mode or type no GL ES
 * 2.0 call accepts, an upload whose byte count is not the stated
 * `w*h*4`, a read whose ask clips) and `EIO` (the call mismatches the
 * recorded stream). Each context also carries a CALL COUNTER — the stream
 * commands it has consumed — and the group answers it through
 * `webglErrPosHost`, so the unit positions every error at the replay point
 * the refused call sat at; a refused call consumes nothing and moves no
 * counter. Closing tombstones the counter, so a call after an explicit
 * close is still positioned.
 *
 * THE CHECK ORDER (what a refused call blames, in the order the replay
 * checks): the context's liveness (EBADF, the group's own law), the call's
 * own argument sanity (EINVAL — the shapes no GL call accepts), the named
 * resources' and bindings' liveness (EBADF), then the stream match (EIO).
 *
 * THE OWNERSHIP LAW (where this binding is FramePool-shaped, not
 * stream-shaped). Resource RELEASES are not stream commands: a
 * `deleteBuffer` (and every sibling, and the drop hooks' releases) is a
 * registry event — the id leaves the live set, the bindings naming it
 * clear, and the call answers 0 — never matched against the recording,
 * never advancing the cursor. The stream replays the draw-pipeline
 * commands; ownership lives in the registry. A context's close releases the
 * context and every resource it still holds (a dropped context releases
 * its whole pool), and a dropped resource releases only itself.
 *
 * THE RAW BOUNDARY. The group binds the raw import law, not the typed
 * convenience layer: a `Bytes` parameter arrives as the heap object's
 * pointer (length in the header at +12, payload behind the data pointer at
 * +20 — see wasm/abiwrappers.ts), a `string` parameter as the object's
 * pointer with the UTF-8 payload INLINE at +20, and the replay touches
 * that memory only during the call — an upload's source and a read's
 * destination are module-owned buffers the host reads or fills while the
 * call runs, no host-side allocation on either path, and the view dies
 * with the call. Every read and write is bounds-checked against the
 * memory's current size before any byte moves — a module that lies about a
 * length or a pointer gets the refused-call answer, never a host-side
 * RangeError escaping into the module call.
 *
 * THE TRANSCRIPT FORMAT (the JSON one fixture file carries; the CLI's
 * `--webgl-transcripts <dir>` loads every `.json` file in the directory
 * through `parseWebglTranscript`):
 *
 * ```json
 * {
 *   "name": "webgl.replay-tri",
 *   "width": 8, "height": 8,
 *   "calls": [
 *     { "call": "createShader", "args": [1], "ret": 1 },
 *     { "call": "shaderSource", "args": [1], "src": "attribute vec2 a;" },
 *     { "call": "compileShader", "args": [1] },
 *     { "call": "shaderStatus", "args": [1], "ret": 1 },
 *     { "call": "createBuffer", "ret": 2 },
 *     { "call": "bindBuffer", "args": [34962, 2] },
 *     { "call": "bufferData", "args": [34962], "data": "0000c03f" },
 *     { "call": "drawArrays", "args": [4, 0, 3] },
 *     { "call": "readPixels", "args": [0, 0, 8, 8], "data": "…w*h*4 bytes…" }
 *   ]
 * }
 * ```
 *
 * `name` is the exact string a program's create names (the recorded
 * session's fixture); `width`/`height` record the drawing buffer's size and
 * a create whose request differs is refused with EINVAL — the recorded
 * context answers only its own recorded size. The `calls` array is the
 * command stream, strictly ordered; the vocabulary is CLOSED (the exact
 * command names the group answers — deletes are absent by law: releases
 * are ownership, not the stream). `args` carries the call's numeric
 * arguments in schema order (floats and integers both — the parser
 * validates each slot's kind), `src` the shader source, `name` the
 * attribute/uniform name a location query asked, `data` hexadecimal bytes
 * (whitespace allowed between pairs) for the data-carrying calls, and
 * `ret` the recorded answer: a positive resource id for the creates, 0/1
 * for the status queries, a non-negative location for the queries. The
 * parser validates the stream's internal law too — an argument naming a
 * resource the recording has not issued is a parse error, so a fixture can
 * never reference a resource its own stream never created.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

/**
 * The wasm import namespace rho's host WebGL contexts ride: `rho_webgl`,
 * the (module, field) pairs the web/webgl unit's extern declarations
 * spell.
 */
export const RHO_WEBGL_NAMESPACE = "rho_webgl";

/**
 * The context-size law every host honors: a `webglCreateHost` request past
 * these bounds is refused with EINVAL before any lookup — deterministic on
 * every engine, comfortably inside every real engine's own caps, and the
 * area bound keeps one drawing buffer inside tens of megabytes. A request
 * inside the law but unequal to the transcript's recorded size is refused
 * with EINVAL too (the recorded context answers only its own recorded
 * size).
 */
export const WEBGL_MAX_SIDE = 16384;
export const WEBGL_MAX_AREA = 1 << 24;

/**
 * The condition codes a context's calls answer: negatives, so a count or a
 * recorded id and a refusal never collide. The web/webgl unit maps them
 * onto its `WebglErr` variants — the messages name the conditions ("no
 * such context", "context exists already", "handle not live", "invalid
 * argument", "replay mismatch"), never the numbers.
 */
export const WEBGL_ENOENT = -1;
export const WEBGL_EBUSY = -2;
export const WEBGL_EBADF = -3;
export const WEBGL_EINVAL = -4;
export const WEBGL_EIO = -5;

/** The GL ES 2.0 constants the replay's laws name (the values the GL spec spells). */
export const GL_VERTEX_SHADER = 35633;
export const GL_FRAGMENT_SHADER = 35632;
export const GL_ARRAY_BUFFER = 34962;
export const GL_ELEMENT_ARRAY_BUFFER = 34963;
export const GL_TEXTURE_2D = 3553;
export const GL_FLOAT = 5126;
export const GL_UNSIGNED_BYTE = 5121;
export const GL_UNSIGNED_SHORT = 5123;
export const GL_DEPTH_TEST = 2929;
export const GL_BLEND = 3042;
export const GL_CULL_FACE = 2884;
export const GL_SCISSOR_TEST = 3089;
export const GL_COLOR_BUFFER_BIT = 16384;
export const GL_DEPTH_BUFFER_BIT = 256;
export const GL_STENCIL_BUFFER_BIT = 1024;
/** The GL clear-color and viewport state names the pinned state reads ride. */
export const GL_COLOR_CLEAR_VALUE = 3106;
export const GL_VIEWPORT = 2978;

/** One recorded stream command: the name, the arguments, the payload, the answer. */
export interface RecordedCall {
  /** The stream command's name — one of the closed vocabulary the parser accepts. */
  readonly call: string;
  /** The call's numeric arguments, in schema order (integers and f32 values both). */
  readonly args: readonly number[];
  /** The shader source (shaderSource). */
  readonly src?: string;
  /** The attribute/uniform name a location query asked. */
  readonly name?: string;
  /** The call's data bytes: the upload's contents, or the pinned read's answer. */
  readonly data?: Uint8Array;
  /** The recorded answer: a resource id (creates), a flag, or a location. */
  readonly ret?: number;
}

/** One recorded session: the fixture name a program creates, the drawing-buffer size, and the command stream. */
export interface WebglTranscript {
  /** The exact name string a program's create names. */
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly calls: readonly RecordedCall[];
}

/**
 * One replayed WebGL context as the context maker answers it: the replay
 * law's calls. Every method may assume the group already checked the
 * context handle's liveness; the answers are recorded ids, counts, 0 for an
 * accepted command, or a negative condition code — never a throw. The
 * delete methods are the ownership law: registry events, never stream
 * commands.
 */
export interface WebglContext {
  /** The fixture name the context replays (the create request must name it). */
  readonly name: string;
  /** The drawing buffer's recorded width in pixels (the create request must equal it). */
  readonly width: number;
  /** The drawing buffer's recorded height in pixels (the create request must equal it). */
  readonly height: number;
  /** The call counter: the stream commands consumed so far (the position every error carries). */
  callCounter(): number;
  /** The live resources the context still holds (shaders, programs, buffers, textures together). */
  liveResources(): number;
  // -- shaders
  createShader(kind: number): number;
  deleteShader(id: number): number;
  shaderSource(id: number, src: string): number;
  compileShader(id: number): number;
  shaderStatus(id: number): number;
  // -- programs
  createProgram(): number;
  deleteProgram(id: number): number;
  attachShader(prog: number, shader: number): number;
  linkProgram(prog: number): number;
  programStatus(prog: number): number;
  useProgram(prog: number): number;
  attribLocation(prog: number, name: string): number;
  uniformLocation(prog: number, name: string): number;
  // -- buffers
  createBuffer(): number;
  deleteBuffer(id: number): number;
  bindBuffer(target: number, id: number): number;
  bufferData(target: number, data: Uint8Array): number;
  // -- the fixed-function state
  enable(cap: number): number;
  vertexAttribPointer(index: number, size: number, type: number, normalized: boolean, stride: number, offset: number): number;
  viewport(x: number, y: number, w: number, h: number): number;
  clearColor(r: number, g: number, b: number, a: number): number;
  clear(mask: number): number;
  // -- the draws
  drawArrays(mode: number, first: number, count: number): number;
  drawElements(mode: number, count: number, type: number, offset: number): number;
  // -- the uniforms
  uniform1f(loc: number, v: number): number;
  uniform2f(loc: number, x: number, y: number): number;
  uniform3f(loc: number, x: number, y: number, z: number): number;
  uniform4f(loc: number, x: number, y: number, z: number, w: number): number;
  // -- textures
  createTexture(): number;
  deleteTexture(id: number): number;
  bindTexture(target: number, id: number): number;
  texImage2D(target: number, w: number, h: number, data: Uint8Array): number;
  // -- the reads
  readPixels(x: number, y: number, w: number, h: number, dst: Uint8Array): number;
  getInts(pname: number, dst: Uint8Array, max: number): number;
  getFloats(pname: number, dst: Uint8Array, max: number): number;
  /**
   * Release the context's whole registry — every live resource with it;
   * the group calls it when the context's handle closes. Idempotent, and
   * the context is never driven again afterwards.
   */
  close(): void;
}

/** The bytes one `w` x `h` pixel region rides: four per pixel, RGBA8, row-major, top to bottom — the stated upload and read layout. */
export function webglRegionBytes(w: number, h: number): number {
  return w * h * 4;
}

/** True when a mode is one the GL ES 2.0 draw calls accept. */
function legalDrawMode(mode: number): boolean {
  return (
    mode === 0 || // POINTS
    mode === 1 || // LINES
    mode === 2 || // LINE_LOOP
    mode === 3 || // LINE_STRIP
    mode === 4 || // TRIANGLES
    mode === 5 || // TRIANGLE_STRIP
    mode === 6 // TRIANGLE_FAN
  );
}

/** True when a cap is one `enable` accepts. */
function legalEnableCap(cap: number): boolean {
  return cap === GL_CULL_FACE || cap === GL_DEPTH_TEST || cap === GL_BLEND || cap === GL_SCISSOR_TEST;
}

/** True when a mask carries no bit outside the three buffer bits. */
function legalClearMask(mask: number): boolean {
  return Number.isInteger(mask) && mask >= 0 && (mask & ~(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT | GL_STENCIL_BUFFER_BIT)) === 0;
}

/** The f32 bit pattern of `v` (NaNs canonicalize — the comparison stays deterministic). */
const f32Scratch = new Float32Array(1);
const u32Scratch = new Uint32Array(f32Scratch.buffer);
function f32Bits(v: number): number {
  f32Scratch[0] = v;
  return u32Scratch[0]!;
}

/** True when the two numbers carry the same f32 bits. */
function f32Eq(a: number, b: number): boolean {
  return f32Bits(a) === f32Bits(b);
}

/** True when `a` and `b` are byte-equal (an undefined side is the empty bytes). */
function bytesEqual(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  const xs = a ?? EMPTY;
  const ys = b ?? EMPTY;
  if (xs.length !== ys.length) return false;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] !== ys[i]) return false;
  }
  return true;
}
const EMPTY = new Uint8Array(0);

/**
 * The deterministic replay context over one transcript: the reference
 * implementation the recorded pins speak for. Built fresh per create, so a
 * recreated name re-arms the transcript's command stream from the top —
 * the same program shape replays identically every run.
 */
export class WebglReplay implements WebglContext {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  private readonly transcript: WebglTranscript;
  /** The cursor: the next unconsumed recorded command (the strict-order law). */
  private cursor = 0;
  /** The call counter: stream commands consumed so far (the error position). */
  private counter = 0;
  private readonly shaders = new Set<number>();
  private readonly programs = new Set<number>();
  private readonly buffers = new Set<number>();
  private readonly textures = new Set<number>();
  /** The current program (useProgram sets it; a delete of the current clears it). */
  private currentProgram: number | undefined;
  /** The target bindings: target -> the live buffer/texture id bound there. */
  private readonly boundBuffers = new Map<number, number>();
  private readonly boundTextures = new Map<number, number>();

  constructor(transcript: WebglTranscript) {
    this.transcript = transcript;
    this.name = transcript.name;
    this.width = transcript.width;
    this.height = transcript.height;
  }

  callCounter(): number {
    return this.counter;
  }

  liveResources(): number {
    return this.shaders.size + this.programs.size + this.buffers.size + this.textures.size;
  }

  /**
   * The strict-order stream PEEK: the recording's next unconsumed command
   * must carry `name`, the arguments the caller's equality checks, and
   * (for a data-carrying call) the byte-equal data — WITHOUT consuming it.
   * A caller whose only refusal sources are the peek itself commits right
   * after (`consume`); a caller with recording-shaped checks after the
   * peek (the reads' no-clip law) validates first and commits only once
   * everything passed — the move-nothing law: a refused call consumes
   * nothing, so the recorded command made next matches.
   */
  private peek(name: string, equal: (rec: RecordedCall) => boolean, data?: Uint8Array): RecordedCall | undefined {
    if (this.cursor >= this.transcript.calls.length) return undefined;
    const rec = this.transcript.calls[this.cursor]!;
    if (rec.call !== name) return undefined;
    if (!equal(rec)) return undefined;
    if (data !== undefined && !bytesEqual(rec.data, data)) return undefined;
    return rec;
  }

  /** Consume the peeked command: the cursor and the counter advance together. */
  private commit(): void {
    this.cursor += 1;
    this.counter += 1;
  }

  /** Peek, then consume in one step — the shape every command without recording-shaped post-checks rides. */
  private match(name: string, equal: (rec: RecordedCall) => boolean, data?: Uint8Array): RecordedCall | undefined {
    const rec = this.peek(name, equal, data);
    if (rec !== undefined) this.commit();
    return rec;
  }

  // -- shaders

  createShader(kind: number): number {
    if (kind !== GL_VERTEX_SHADER && kind !== GL_FRAGMENT_SHADER) return WEBGL_EINVAL;
    const rec = this.match("createShader", (r) => r.args.length === 1 && r.args[0] === kind);
    if (rec === undefined) return WEBGL_EIO;
    const id = rec.ret!;
    this.shaders.add(id);
    return id;
  }

  deleteShader(id: number): number {
    if (!this.shaders.delete(id)) return WEBGL_EBADF;
    return 0;
  }

  shaderSource(id: number, src: string): number {
    if (!this.shaders.has(id)) return WEBGL_EBADF;
    const rec = this.match("shaderSource", (r) => r.args.length === 1 && r.args[0] === id && r.src === src);
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  compileShader(id: number): number {
    if (!this.shaders.has(id)) return WEBGL_EBADF;
    const rec = this.match("compileShader", (r) => r.args.length === 1 && r.args[0] === id);
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  shaderStatus(id: number): number {
    if (!this.shaders.has(id)) return WEBGL_EBADF;
    const rec = this.match("shaderStatus", (r) => r.args.length === 1 && r.args[0] === id);
    if (rec === undefined) return WEBGL_EIO;
    return rec.ret!;
  }

  // -- programs

  createProgram(): number {
    const rec = this.match("createProgram", () => true);
    if (rec === undefined) return WEBGL_EIO;
    const id = rec.ret!;
    this.programs.add(id);
    return id;
  }

  deleteProgram(id: number): number {
    if (!this.programs.delete(id)) return WEBGL_EBADF;
    if (this.currentProgram === id) this.currentProgram = undefined;
    return 0;
  }

  attachShader(prog: number, shader: number): number {
    if (!this.programs.has(prog) || !this.shaders.has(shader)) return WEBGL_EBADF;
    const rec = this.match("attachShader", (r) => r.args.length === 2 && r.args[0] === prog && r.args[1] === shader);
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  linkProgram(prog: number): number {
    if (!this.programs.has(prog)) return WEBGL_EBADF;
    const rec = this.match("linkProgram", (r) => r.args.length === 1 && r.args[0] === prog);
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  programStatus(prog: number): number {
    if (!this.programs.has(prog)) return WEBGL_EBADF;
    const rec = this.match("programStatus", (r) => r.args.length === 1 && r.args[0] === prog);
    if (rec === undefined) return WEBGL_EIO;
    return rec.ret!;
  }

  useProgram(prog: number): number {
    if (!this.programs.has(prog)) return WEBGL_EBADF;
    const rec = this.match("useProgram", (r) => r.args.length === 1 && r.args[0] === prog);
    if (rec === undefined) return WEBGL_EIO;
    this.currentProgram = prog;
    return 0;
  }

  attribLocation(prog: number, name: string): number {
    if (!this.programs.has(prog)) return WEBGL_EBADF;
    const rec = this.match("attribLocation", (r) => r.args.length === 1 && r.args[0] === prog && r.name === name);
    if (rec === undefined) return WEBGL_EIO;
    return rec.ret!;
  }

  uniformLocation(prog: number, name: string): number {
    if (!this.programs.has(prog)) return WEBGL_EBADF;
    const rec = this.match("uniformLocation", (r) => r.args.length === 1 && r.args[0] === prog && r.name === name);
    if (rec === undefined) return WEBGL_EIO;
    return rec.ret!;
  }

  // -- buffers

  createBuffer(): number {
    const rec = this.match("createBuffer", () => true);
    if (rec === undefined) return WEBGL_EIO;
    const id = rec.ret!;
    this.buffers.add(id);
    return id;
  }

  deleteBuffer(id: number): number {
    if (!this.buffers.delete(id)) return WEBGL_EBADF;
    for (const [target, bound] of this.boundBuffers) {
      if (bound === id) this.boundBuffers.delete(target);
    }
    return 0;
  }

  bindBuffer(target: number, id: number): number {
    if (target !== GL_ARRAY_BUFFER && target !== GL_ELEMENT_ARRAY_BUFFER) return WEBGL_EINVAL;
    if (id !== 0 && !this.buffers.has(id)) return WEBGL_EBADF;
    const rec = this.match("bindBuffer", (r) => r.args.length === 2 && r.args[0] === target && r.args[1] === id);
    if (rec === undefined) return WEBGL_EIO;
    if (id === 0) this.boundBuffers.delete(target);
    else this.boundBuffers.set(target, id);
    return 0;
  }

  bufferData(target: number, data: Uint8Array): number {
    if (target !== GL_ARRAY_BUFFER && target !== GL_ELEMENT_ARRAY_BUFFER) return WEBGL_EINVAL;
    if (data.length === 0) return WEBGL_EINVAL;
    const bound = this.boundBuffers.get(target);
    if (bound === undefined || !this.buffers.has(bound)) return WEBGL_EBADF;
    const rec = this.match("bufferData", (r) => r.args.length === 1 && r.args[0] === target, data);
    if (rec === undefined) return WEBGL_EIO;
    return data.length;
  }

  // -- the fixed-function state

  enable(cap: number): number {
    if (!legalEnableCap(cap)) return WEBGL_EINVAL;
    const rec = this.match("enable", (r) => r.args.length === 1 && r.args[0] === cap);
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  vertexAttribPointer(index: number, size: number, type: number, normalized: boolean, stride: number, offset: number): number {
    if (!Number.isInteger(index) || index < 0) return WEBGL_EINVAL;
    if (!Number.isInteger(size) || size < 1 || size > 4) return WEBGL_EINVAL;
    if (type !== GL_FLOAT) return WEBGL_EINVAL;
    if (!Number.isInteger(stride) || stride < 0) return WEBGL_EINVAL;
    if (!Number.isInteger(offset) || offset < 0) return WEBGL_EINVAL;
    const bound = this.boundBuffers.get(GL_ARRAY_BUFFER);
    if (bound === undefined || !this.buffers.has(bound)) return WEBGL_EBADF;
    const rec = this.match(
      "vertexAttribPointer",
      (r) =>
        r.args.length === 6 &&
        r.args[0] === index &&
        r.args[1] === size &&
        r.args[2] === type &&
        r.args[3] === (normalized ? 1 : 0) &&
        r.args[4] === stride &&
        r.args[5] === offset,
    );
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  viewport(x: number, y: number, w: number, h: number): number {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(w) || !Number.isInteger(h)) return WEBGL_EINVAL;
    if (x < 0 || y < 0 || w < 0 || h < 0) return WEBGL_EINVAL;
    const rec = this.match(
      "viewport",
      (r) => r.args.length === 4 && r.args[0] === x && r.args[1] === y && r.args[2] === w && r.args[3] === h,
    );
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  clearColor(r: number, g: number, b: number, a: number): number {
    const rec = this.match(
      "clearColor",
      (r2) => r2.args.length === 4 && f32Eq(r2.args[0]!, r) && f32Eq(r2.args[1]!, g) && f32Eq(r2.args[2]!, b) && f32Eq(r2.args[3]!, a),
    );
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  clear(mask: number): number {
    if (!legalClearMask(mask)) return WEBGL_EINVAL;
    const rec = this.match("clear", (r) => r.args.length === 1 && r.args[0] === mask);
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  // -- the draws

  drawArrays(mode: number, first: number, count: number): number {
    if (!legalDrawMode(mode)) return WEBGL_EINVAL;
    if (!Number.isInteger(first) || first < 0) return WEBGL_EINVAL;
    if (!Number.isInteger(count) || count <= 0) return WEBGL_EINVAL;
    if (this.currentProgram === undefined || !this.programs.has(this.currentProgram)) return WEBGL_EBADF;
    const rec = this.match(
      "drawArrays",
      (r) => r.args.length === 3 && r.args[0] === mode && r.args[1] === first && r.args[2] === count,
    );
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  drawElements(mode: number, count: number, type: number, offset: number): number {
    if (!legalDrawMode(mode)) return WEBGL_EINVAL;
    if (!Number.isInteger(count) || count <= 0) return WEBGL_EINVAL;
    if (type !== GL_UNSIGNED_BYTE && type !== GL_UNSIGNED_SHORT) return WEBGL_EINVAL;
    if (!Number.isInteger(offset) || offset < 0) return WEBGL_EINVAL;
    if (this.currentProgram === undefined || !this.programs.has(this.currentProgram)) return WEBGL_EBADF;
    const rec = this.match(
      "drawElements",
      (r) => r.args.length === 4 && r.args[0] === mode && r.args[1] === count && r.args[2] === type && r.args[3] === offset,
    );
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  // -- the uniforms

  uniform1f(loc: number, v: number): number {
    if (this.currentProgram === undefined || !this.programs.has(this.currentProgram)) return WEBGL_EBADF;
    const rec = this.match("uniform1f", (r) => r.args.length === 2 && r.args[0] === loc && f32Eq(r.args[1]!, v));
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  uniform2f(loc: number, x: number, y: number): number {
    if (this.currentProgram === undefined || !this.programs.has(this.currentProgram)) return WEBGL_EBADF;
    const rec = this.match("uniform2f", (r) => r.args.length === 3 && r.args[0] === loc && f32Eq(r.args[1]!, x) && f32Eq(r.args[2]!, y));
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  uniform3f(loc: number, x: number, y: number, z: number): number {
    if (this.currentProgram === undefined || !this.programs.has(this.currentProgram)) return WEBGL_EBADF;
    const rec = this.match(
      "uniform3f",
      (r) => r.args.length === 4 && r.args[0] === loc && f32Eq(r.args[1]!, x) && f32Eq(r.args[2]!, y) && f32Eq(r.args[3]!, z),
    );
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  uniform4f(loc: number, x: number, y: number, z: number, w: number): number {
    if (this.currentProgram === undefined || !this.programs.has(this.currentProgram)) return WEBGL_EBADF;
    const rec = this.match(
      "uniform4f",
      (r) =>
        r.args.length === 5 &&
        r.args[0] === loc &&
        f32Eq(r.args[1]!, x) &&
        f32Eq(r.args[2]!, y) &&
        f32Eq(r.args[3]!, z) &&
        f32Eq(r.args[4]!, w),
    );
    if (rec === undefined) return WEBGL_EIO;
    return 0;
  }

  // -- textures

  createTexture(): number {
    const rec = this.match("createTexture", () => true);
    if (rec === undefined) return WEBGL_EIO;
    const id = rec.ret!;
    this.textures.add(id);
    return id;
  }

  deleteTexture(id: number): number {
    if (!this.textures.delete(id)) return WEBGL_EBADF;
    for (const [target, bound] of this.boundTextures) {
      if (bound === id) this.boundTextures.delete(target);
    }
    return 0;
  }

  bindTexture(target: number, id: number): number {
    if (target !== GL_TEXTURE_2D) return WEBGL_EINVAL;
    if (id !== 0 && !this.textures.has(id)) return WEBGL_EBADF;
    const rec = this.match("bindTexture", (r) => r.args.length === 2 && r.args[0] === target && r.args[1] === id);
    if (rec === undefined) return WEBGL_EIO;
    if (id === 0) this.boundTextures.delete(target);
    else this.boundTextures.set(target, id);
    return 0;
  }

  texImage2D(target: number, w: number, h: number, data: Uint8Array): number {
    if (target !== GL_TEXTURE_2D) return WEBGL_EINVAL;
    if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) return WEBGL_EINVAL;
    // The stated sizes/stride law: the upload carries exactly w*h*4 bytes —
    // RGBA8, row-major, top to bottom, the stride w*4 (level 0, the whole
    // image; no sub-rects in this subset).
    if (data.length !== w * h * 4) return WEBGL_EINVAL;
    const bound = this.boundTextures.get(target);
    if (bound === undefined || !this.textures.has(bound)) return WEBGL_EBADF;
    const rec = this.match(
      "texImage2D",
      (r) => r.args.length === 3 && r.args[0] === target && r.args[1] === w && r.args[2] === h,
      data,
    );
    if (rec === undefined) return WEBGL_EIO;
    return data.length;
  }

  // -- the reads

  readPixels(x: number, y: number, w: number, h: number, dst: Uint8Array): number {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(w) || !Number.isInteger(h)) return WEBGL_EINVAL;
    if (x < 0 || y < 0 || w <= 0 || h <= 0) return WEBGL_EINVAL;
    const need = w * h * 4;
    if (dst.length < need) return WEBGL_EINVAL;
    const rec = this.peek(
      "readPixels",
      (r) => r.args.length === 4 && r.args[0] === x && r.args[1] === y && r.args[2] === w && r.args[3] === h,
    );
    if (rec === undefined) return WEBGL_EIO;
    const answer = rec.data ?? EMPTY;
    if (answer.length !== need) return WEBGL_EINVAL; // the parser validated this; kept total
    this.commit();
    dst.set(answer.subarray(0, need));
    return need;
  }

  getInts(pname: number, dst: Uint8Array, max: number): number {
    if (!Number.isInteger(max) || max < 0) return WEBGL_EINVAL;
    if (dst.length < max * 4) return WEBGL_EINVAL;
    const rec = this.peek("getInts", (r) => r.args.length === 1 && r.args[0] === pname);
    if (rec === undefined) return WEBGL_EIO;
    const answer = rec.data ?? EMPTY;
    const count = answer.length / 4;
    // The no-clip law: the ask must hold the recorded state whole — a
    // refused read consumes nothing (the commit rides BELOW the check), so
    // the wider ask made next matches the same recorded command.
    if (max < count) return WEBGL_EINVAL;
    this.commit();
    dst.set(answer.subarray(0, answer.length));
    return count;
  }

  getFloats(pname: number, dst: Uint8Array, max: number): number {
    if (!Number.isInteger(max) || max < 0) return WEBGL_EINVAL;
    if (dst.length < max * 4) return WEBGL_EINVAL;
    const rec = this.peek("getFloats", (r) => r.args.length === 1 && r.args[0] === pname);
    if (rec === undefined) return WEBGL_EIO;
    const answer = rec.data ?? EMPTY;
    const count = answer.length / 4;
    if (max < count) return WEBGL_EINVAL;
    this.commit();
    dst.set(answer.subarray(0, answer.length));
    return count;
  }

  close(): void {
    this.shaders.clear();
    this.programs.clear();
    this.buffers.clear();
    this.textures.clear();
    this.boundBuffers.clear();
    this.boundTextures.clear();
    this.currentProgram = undefined;
  }
}

/**
 * The transcript parser: one fixture file's text into a `WebglTranscript`,
 * or the named refusal (the command, the slot, the reason). The stream
 * vocabulary is CLOSED — the exact command names the group answers, in the
 * order the methods spell — and the parser validates each command's
 * argument kinds, its resource references (an id must name a resource the
 * recording has already issued: a fixture can never reference a resource
 * its own stream never created), its data lengths (the pixel calls carry
 * exactly w*h*4 bytes) and its answers (a create's id positive and never a
 * re-issue of a live id, a status 0/1, a location non-negative).
 * `JSON.parse` and `TextDecoder` only — browser-safe.
 */
export function parseWebglTranscript(
  text: string,
): { ok: true; transcript: WebglTranscript } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `not JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "the transcript must be a JSON object" };
  }
  const obj = raw as Record<string, unknown>;
  const name = obj["name"];
  if (typeof name !== "string" || name.length === 0) {
    return { ok: false, error: "'name' must be a non-empty string" };
  }
  const side = (key: string): number | undefined => {
    const v = obj[key];
    if (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= WEBGL_MAX_SIDE) return v;
    return undefined;
  };
  const width = side("width");
  const height = side("height");
  if (width === undefined) return { ok: false, error: "'width' must be an integer in 1..16384" };
  if (height === undefined) return { ok: false, error: "'height' must be an integer in 1..16384" };
  if (width * height > WEBGL_MAX_AREA) {
    return { ok: false, error: "the recorded drawing buffer is past the area law (2^24 pixels)" };
  }
  const rawCalls = obj["calls"];
  if (!Array.isArray(rawCalls)) return { ok: false, error: "'calls' must be an array" };
  const calls: RecordedCall[] = [];
  const issued: Record<"shader" | "program" | "buffer" | "texture", Set<number>> = {
    shader: new Set<number>(),
    program: new Set<number>(),
    buffer: new Set<number>(),
    texture: new Set<number>(),
  };
  for (let i = 0; i < rawCalls.length; i++) {
    const item = rawCalls[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `call ${i} must be an object` };
    }
    const bad = (why: string): { ok: false; error: string } => ({ ok: false, error: `call ${i} ${why}` });
    const rec = item as Record<string, unknown>;
    const callName = rec["call"];
    if (typeof callName !== "string") return bad("'call' must be a string");
    const schema = STREAM_COMMANDS.get(callName);
    if (schema === undefined) {
      return bad(`'${callName}' must name a stream command the rho_webgl group answers (releases are ownership, not the stream)`);
    }
    const rawArgs = rec["args"] ?? [];
    if (!Array.isArray(rawArgs)) return bad("'args' must be an array");
    if (rawArgs.length !== schema.args) {
      return bad(`'args' must carry ${schema.args} number${schema.args === 1 ? "" : "s"} for '${callName}'`);
    }
    const args: number[] = [];
    for (let slot = 0; slot < rawArgs.length; slot++) {
      const v = rawArgs[slot];
      if (typeof v !== "number" || !Number.isFinite(v)) return bad(`args[${slot}] must be a finite number`);
      if (schema.floats?.includes(slot)) {
        args.push(v); // an f32 slot: compared through its bit pattern
        continue;
      }
      if (!Number.isInteger(v)) return bad(`args[${slot}] must be an integer`);
      args.push(v);
    }
    // The resource references: an id names a resource the recording has
    // already issued (or 0, the unbind, on the bind slots that allow it).
    if (schema.res !== undefined) {
      for (const [slot, kind] of schema.res) {
        const id = args[slot]!;
        if (!issued[kind].has(id)) return bad(`args[${slot}] names ${kind} ${id}, which the recording has not issued`);
      }
    }
    if (schema.resOrNone !== undefined) {
      for (const [slot, kind] of schema.resOrNone) {
        const id = args[slot]!;
        if (id !== 0 && !issued[kind].has(id)) return bad(`args[${slot}] names ${kind} ${id}, which the recording has not issued`);
      }
    }
    // The source string and the queried name.
    let src: string | undefined;
    if (schema.src) {
      const v = rec["src"];
      if (typeof v !== "string") return bad("'src' must be a string");
      src = v;
    }
    let queried: string | undefined;
    if (schema.queriedName) {
      const v = rec["name"];
      if (typeof v !== "string" || v.length === 0) return bad("'name' must be a non-empty string");
      queried = v;
    }
    // The data bytes.
    let data: Uint8Array | undefined;
    if (schema.data !== undefined) {
      const v = rec["data"];
      if (schema.data === "any") {
        if (v === undefined) return bad("'data' must be hexadecimal bytes");
        const bytes = hexBytes(v);
        if (bytes === undefined) return bad("'data' must be hexadecimal bytes");
        if (schema.words && bytes.length % 4 !== 0) return bad("'data' must carry a whole number of 4-byte words");
        if (bytes.length === 0) return bad("'data' must not be empty");
        data = bytes;
      } else {
        // "pixels": exactly w*h*4 bytes, the stated RGBA8 layout.
        if (v === undefined) return bad("'data' must be hexadecimal bytes");
        const bytes = hexBytes(v);
        if (bytes === undefined) return bad("'data' must be hexadecimal bytes");
        const w = schema.data === "pixelsW3" ? args[1]! : args[2]!;
        const h = schema.data === "pixelsW3" ? args[2]! : args[3]!;
        const need = w * h * 4;
        if (bytes.length !== need) {
          return bad(`'data' must carry ${need} bytes for the ${w}x${h} region (RGBA8, stride w*4)`);
        }
        data = bytes;
      }
    }
    // The recorded answer.
    let ret: number | undefined;
    if (schema.ret !== undefined) {
      const v = rec["ret"];
      if (schema.ret === "id") {
        if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) return bad("'ret' must be a positive resource id");
        const kind = callName === "createShader" ? "shader" : callName === "createProgram" ? "program" : callName === "createBuffer" ? "buffer" : "texture";
        if (issued[kind].has(v)) return bad(`'ret' answers ${kind} ${v}, which the recording has live already`);
        issued[kind].add(v);
        ret = v;
      } else if (schema.ret === "flag") {
        if (v !== 0 && v !== 1) return bad("'ret' must be 0 or 1");
        ret = v;
      } else {
        if (typeof v !== "number" || !Number.isInteger(v) || v < 0) return bad("'ret' must be a non-negative location");
        ret = v;
      }
    }
    calls.push({
      call: callName,
      args,
      ...(src !== undefined ? { src } : {}),
      ...(queried !== undefined ? { name: queried } : {}),
      ...(data !== undefined ? { data } : {}),
      ...(ret !== undefined ? { ret } : {}),
    });
  }
  return { ok: true, transcript: { name, width, height, calls } };
}

/** Decode a fixture's hex byte string (whitespace between pairs allowed), or undefined on any non-pair. An empty string is the empty array — the data laws refuse it where it must not be. */
function hexBytes(v: unknown): Uint8Array | undefined {
  if (typeof v !== "string") return undefined;
  const hex = v.replace(/\s+/g, "");
  if (hex.length % 2 !== 0) return undefined;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) return undefined;
    out[i] = byte;
  }
  return out;
}

/**
 * The stream-command vocabulary: the exact command names the replay
 * matches, each with its argument schema — the argument count, the f32
 * slots (compared by their bit patterns), the resource slots (and the kind
 * each names; `resOrNone` allows 0, the unbind), whether the call carries a
 * shader source or a queried name, what its `data` must spell (`any`: any
 * non-empty byte string, whole 4-byte words when `words`; `pixelsW3` /
 * `pixelsX4`: exactly the w*h*4 bytes the call's w/h slots state) and what
 * its `ret` must answer (`id`: a positive, not-live-yet resource id;
 * `flag`: 0 or 1; `loc`: a non-negative location). The deletes are absent
 * by law — releases are ownership, not the stream.
 */
interface CommandSchema {
  readonly args: number;
  readonly floats?: readonly number[];
  readonly res?: readonly (readonly [number, "shader" | "program" | "buffer" | "texture"])[];
  readonly resOrNone?: readonly (readonly [number, "shader" | "program" | "buffer" | "texture"])[];
  readonly src?: boolean;
  readonly queriedName?: boolean;
  readonly data?: "any" | "pixelsW3" | "pixelsX4";
  readonly words?: boolean;
  readonly ret?: "id" | "flag" | "loc";
}

const STREAM_COMMANDS = new Map<string, CommandSchema>([
  ["createShader", { args: 1, ret: "id" }],
  ["shaderSource", { args: 1, res: [[0, "shader"]], src: true }],
  ["compileShader", { args: 1, res: [[0, "shader"]] }],
  ["shaderStatus", { args: 1, res: [[0, "shader"]], ret: "flag" }],
  ["createProgram", { args: 0, ret: "id" }],
  ["attachShader", { args: 2, res: [[0, "program"], [1, "shader"]] }],
  ["linkProgram", { args: 1, res: [[0, "program"]] }],
  ["programStatus", { args: 1, res: [[0, "program"]], ret: "flag" }],
  ["useProgram", { args: 1, res: [[0, "program"]] }],
  ["attribLocation", { args: 1, res: [[0, "program"]], queriedName: true, ret: "loc" }],
  ["uniformLocation", { args: 1, res: [[0, "program"]], queriedName: true, ret: "loc" }],
  ["createBuffer", { args: 0, ret: "id" }],
  ["bindBuffer", { args: 2, resOrNone: [[1, "buffer"]] }],
  ["bufferData", { args: 1, data: "any" }],
  ["enable", { args: 1 }],
  ["vertexAttribPointer", { args: 6 }],
  ["viewport", { args: 4 }],
  ["clearColor", { args: 4, floats: [0, 1, 2, 3] }],
  ["clear", { args: 1 }],
  ["uniform1f", { args: 2, floats: [1] }],
  ["uniform2f", { args: 3, floats: [1, 2] }],
  ["uniform3f", { args: 4, floats: [1, 2, 3] }],
  ["uniform4f", { args: 5, floats: [1, 2, 3, 4] }],
  ["drawArrays", { args: 3 }],
  ["drawElements", { args: 4 }],
  ["createTexture", { args: 0, ret: "id" }],
  ["bindTexture", { args: 2, resOrNone: [[1, "texture"]] }],
  ["texImage2D", { args: 3, data: "pixelsW3" }],
  ["readPixels", { args: 4, data: "pixelsX4" }],
  ["getInts", { args: 1, data: "any", words: true }],
  ["getFloats", { args: 1, data: "any", words: true }],
]);

/**
 * A context maker answers one context per accepted create; the group
 * applies the create law's sanity and state checks first and calls the
 * maker only for a well-formed request over a not-yet-created name.
 * `undefined` is the no-such-context answer (ENOENT — the recorded farm
 * carries no such fixture).
 */
export type WebglContextMaker = (name: string) => WebglContext | undefined;

/** The maker over a transcript set: each create builds a fresh replay context. */
export function replayContextMaker(transcripts: readonly WebglTranscript[]): WebglContextMaker {
  const byName = new Map<string, WebglTranscript>();
  for (const t of transcripts) byName.set(t.name, t);
  return (name: string) => {
    const transcript = byName.get(name);
    return transcript === undefined ? undefined : new WebglReplay(transcript);
  };
}

/** The default maker: the empty recorded farm — every name answers no such context. */
export function emptyContextMaker(): WebglContext | undefined {
  return undefined;
}

/** True when a create request's size is inside the create law's own bounds. */
export function legalCreateRequest(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 1 &&
    height >= 1 &&
    width <= WEBGL_MAX_SIDE &&
    height <= WEBGL_MAX_SIDE &&
    width * height <= WEBGL_MAX_AREA
  );
}

/** True when a create request's size equals the context's recorded drawing buffer. */
function sizeMatches(request: { width: number; height: number }, recorded: { width: number; height: number }): boolean {
  return request.width === recorded.width && request.height === recorded.height;
}

/**
 * The built-in WebGL contexts as the exact import-object binding the wasm
 * bytes in `wasm` declare — the law `rho run`, `rho test` and the site's
 * run paths apply: every FUNCTION import in the `rho_webgl` namespace binds
 * the group's function under the field as the section spells it, falling
 * back to the plain name after the field's last `.` (an extern declared in
 * an imported file arrives qualified — `webgl.webglCreateHost` — and binds
 * the plain one). Undefined when the module declares no `rho_webgl`
 * function import at all, so a non-webgl module's host merges nothing and
 * keeps the empty-import default.
 *
 * `makeContext` answers one context per accepted create; the default is the
 * empty recorded farm (every create refuses with ENOENT — a host without
 * transcripts still instantiates a webgl module, and the refusal is the
 * documented no-such-context answer, not a missing import). A host with
 * recordings passes `replayContextMaker(loadWebglTranscripts(dir))`; a
 * real-WebGL embedder passes its own maker.
 *
 * The contexts are per-run state (handles, registries, cursors), so the
 * binding carries an `attach` hook beside its imports, exactly the protocol
 * `typedExternImports` runs: call it once the instance exists, before any
 * module code can run — `instantiateRho`'s `imports` option does NOT call
 * it for the caller, and neither does the CLI's raw merge; every host that
 * builds this group calls `attach` itself right after instantiate. A group
 * function that runs before its attach is the loud internal error, never a
 * silent wrong answer.
 */
export function rhoWebglGroupFor(
  wasm: Uint8Array<ArrayBufferLike>,
  makeContext: WebglContextMaker = emptyContextMaker,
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
    if (imp.kind === "function" && imp.module === RHO_WEBGL_NAMESPACE) {
      wanted = true;
      break;
    }
  }
  if (!wanted) return undefined;

  // The per-run registries: handles count up from 1 and are never reused
  // inside a run, so a stale copy of a closed Ctx value can never alias a
  // context a later create built. A close tombstones the call counter, so
  // an error on a closed handle is still positioned.
  const contexts = new Map<number, WebglContext>();
  const closedCounters = new Map<number, number>();
  /** Each open handle's fixture name, so its close frees exactly that name. */
  const handleNames = new Map<number, string>();
  let nextHandle = 1;
  let instance: WebAssembly.Instance | undefined;

  /** The module's memory views, fresh per call (a growth replaces the buffer). */
  const views = (): { view: DataView; bytes: Uint8Array } => {
    const memory = instance?.exports["memory"];
    if (!(memory instanceof WebAssembly.Memory)) {
      throw new Error("the module exports no memory — a webgl exchange cannot cross");
    }
    const buffer = memory.buffer;
    return { view: new DataView(buffer), bytes: new Uint8Array(buffer) };
  };

  /** The live context for a handle, or undefined when the handle is dead. */
  const live = (handle: number): WebglContext | undefined => {
    if (!Number.isInteger(handle) || handle <= 0) return undefined;
    return contexts.get(handle);
  };

  /** The decoder for a string parameter: length at +12, UTF-8 inline at +20. */
  const decoder = new TextDecoder("utf-8", { fatal: false });

  /** Read a string parameter under the raw boundary's header law, or undefined when out of law. */
  const readString = (p: unknown): string | undefined => {
    if (!Number.isInteger(p) || (p as number) < 0) return undefined;
    const { view, bytes: mem } = views();
    const ptr = p as number;
    const size = mem.byteLength;
    if (ptr + 24 > size) return undefined;
    const len = view.getUint32(ptr + 12, true);
    if (ptr + 24 + len > size) return undefined;
    return decoder.decode(mem.subarray(ptr + 24, ptr + 24 + len));
  };

  /** Read a Bytes parameter's payload under the raw boundary's header law, or undefined when out of law. */
  const readBytes = (p: unknown): Uint8Array | undefined => {
    if (!Number.isInteger(p) || (p as number) < 0) return undefined;
    const { view, bytes: mem } = views();
    const ptr = p as number;
    const size = mem.byteLength;
    if (ptr + 24 > size) return undefined;
    const len = view.getUint32(ptr + 12, true);
    const dataPtr = view.getUint32(ptr + 20, true);
    if (dataPtr + len > size) return undefined;
    return mem.subarray(dataPtr, dataPtr + len);
  };

  const group: Record<string, (...args: unknown[]) => unknown> = {
    webglCreateHost(namePtr: unknown, width: unknown, height: unknown): number {
      const request = { width: width as number, height: height as number };
      // The create law's order: the request's own sanity, then the name's
      // state, then the recorded farm's existence, then the recorded-size
      // equality — each refusal the condition the step names.
      if (!legalCreateRequest(request.width, request.height)) return WEBGL_EINVAL;
      const name = readString(namePtr);
      if (name === undefined) return WEBGL_EINVAL;
      const alreadyLive = [...handleNames.values()].some((open) => open === name);
      if (alreadyLive) return WEBGL_EBUSY;
      const context = makeContext(name);
      if (context === undefined) return WEBGL_ENOENT;
      if (!sizeMatches(request, context)) {
        // The recorded context answers only its own recorded size: the
        // refusal releases the context the same instant, so a refused
        // create leaves nothing behind (the serial binding's settings law).
        context.close();
        return WEBGL_EINVAL;
      }
      const handle = nextHandle;
      nextHandle += 1;
      contexts.set(handle, context);
      handleNames.set(handle, name);
      return handle;
    },
    webglCloseHost(handle: unknown): number {
      const h = handle as number;
      const context = live(h);
      if (context === undefined) return WEBGL_EBADF;
      closedCounters.set(h, context.callCounter());
      context.close();
      contexts.delete(h);
      handleNames.delete(h);
      return 0;
    },
    webglErrPosHost(handle: unknown): number {
      const h = handle as number;
      const context = live(h);
      if (context !== undefined) return context.callCounter();
      const tombstone = closedCounters.get(h);
      return tombstone === undefined ? 0 : tombstone;
    },
    webglIsLiveHost(handle: unknown): number {
      return live(handle as number) !== undefined ? 1 : 0;
    },
    webglCreateShaderHost(ctx: unknown, kind: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.createShader(kind as number);
    },
    webglDeleteShaderHost(ctx: unknown, id: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.deleteShader(id as number);
    },
    webglShaderSourceHost(ctx: unknown, id: unknown, srcPtr: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      const src = readString(srcPtr);
      if (src === undefined) return WEBGL_EINVAL;
      return context.shaderSource(id as number, src);
    },
    webglCompileShaderHost(ctx: unknown, id: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.compileShader(id as number);
    },
    webglShaderStatusHost(ctx: unknown, id: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.shaderStatus(id as number);
    },
    webglCreateProgramHost(ctx: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.createProgram();
    },
    webglDeleteProgramHost(ctx: unknown, id: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.deleteProgram(id as number);
    },
    webglAttachShaderHost(ctx: unknown, prog: unknown, shader: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.attachShader(prog as number, shader as number);
    },
    webglLinkProgramHost(ctx: unknown, prog: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.linkProgram(prog as number);
    },
    webglProgramStatusHost(ctx: unknown, prog: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.programStatus(prog as number);
    },
    webglUseProgramHost(ctx: unknown, prog: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.useProgram(prog as number);
    },
    webglAttribLocationHost(ctx: unknown, prog: unknown, namePtr: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      const name = readString(namePtr);
      if (name === undefined) return WEBGL_EINVAL;
      return context.attribLocation(prog as number, name);
    },
    webglUniformLocationHost(ctx: unknown, prog: unknown, namePtr: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      const name = readString(namePtr);
      if (name === undefined) return WEBGL_EINVAL;
      return context.uniformLocation(prog as number, name);
    },
    webglCreateBufferHost(ctx: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.createBuffer();
    },
    webglDeleteBufferHost(ctx: unknown, id: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.deleteBuffer(id as number);
    },
    webglBindBufferHost(ctx: unknown, target: unknown, id: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.bindBuffer(target as number, id as number);
    },
    webglBufferDataHost(ctx: unknown, target: unknown, dataPtr: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      const data = readBytes(dataPtr);
      if (data === undefined) return WEBGL_EINVAL;
      return context.bufferData(target as number, data);
    },
    webglEnableHost(ctx: unknown, cap: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.enable(cap as number);
    },
    webglVertexAttribPointerHost(
      ctx: unknown,
      index: unknown,
      size: unknown,
      type: unknown,
      normalized: unknown,
      stride: unknown,
      offset: unknown,
    ): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.vertexAttribPointer(
        index as number,
        size as number,
        type as number,
        (normalized as number) !== 0,
        stride as number,
        offset as number,
      );
    },
    webglViewportHost(ctx: unknown, x: unknown, y: unknown, w: unknown, h: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.viewport(x as number, y as number, w as number, h as number);
    },
    webglClearColorHost(ctx: unknown, r: unknown, g: unknown, b: unknown, a: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.clearColor(r as number, g as number, b as number, a as number);
    },
    webglClearHost(ctx: unknown, mask: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.clear(mask as number);
    },
    webglDrawArraysHost(ctx: unknown, mode: unknown, first: unknown, count: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.drawArrays(mode as number, first as number, count as number);
    },
    webglDrawElementsHost(ctx: unknown, mode: unknown, count: unknown, type: unknown, offset: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.drawElements(mode as number, count as number, type as number, offset as number);
    },
    webglUniform1fHost(ctx: unknown, loc: unknown, v: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.uniform1f(loc as number, v as number);
    },
    webglUniform2fHost(ctx: unknown, loc: unknown, x: unknown, y: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.uniform2f(loc as number, x as number, y as number);
    },
    webglUniform3fHost(ctx: unknown, loc: unknown, x: unknown, y: unknown, z: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.uniform3f(loc as number, x as number, y as number, z as number);
    },
    webglUniform4fHost(ctx: unknown, loc: unknown, x: unknown, y: unknown, z: unknown, w: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.uniform4f(loc as number, x as number, y as number, z as number, w as number);
    },
    webglCreateTextureHost(ctx: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.createTexture();
    },
    webglDeleteTextureHost(ctx: unknown, id: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.deleteTexture(id as number);
    },
    webglBindTextureHost(ctx: unknown, target: unknown, id: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      return context.bindTexture(target as number, id as number);
    },
    webglTexImage2DHost(ctx: unknown, target: unknown, w: unknown, h: unknown, dataPtr: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      const data = readBytes(dataPtr);
      if (data === undefined) return WEBGL_EINVAL;
      return context.texImage2D(target as number, w as number, h as number, data);
    },
    webglReadPixelsHost(ctx: unknown, x: unknown, y: unknown, w: unknown, h: unknown, dstPtr: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      const rw = w as number;
      const rh = h as number;
      if (!Number.isInteger(rw) || !Number.isInteger(rh) || rw <= 0 || rh <= 0) return WEBGL_EINVAL;
      // The no-silent-clip law: the destination must hold the whole region
      // before any byte moves — a module that sizes short gets the
      // refused-call answer, never a clip.
      const { view, bytes: mem } = views();
      const p = dstPtr as number;
      if (!Number.isInteger(p) || p < 0) return WEBGL_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return WEBGL_EINVAL;
      const len = view.getUint32(p + 12, true);
      const dataPtrAt = view.getUint32(p + 20, true);
      const need = rw * rh * 4;
      if (len < need) return WEBGL_EINVAL;
      if (dataPtrAt + need > size) return WEBGL_EINVAL;
      return context.readPixels(x as number, y as number, rw, rh, mem.subarray(dataPtrAt, dataPtrAt + len));
    },
    webglGetIntsHost(ctx: unknown, pname: unknown, dstPtr: unknown, max: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      const count = max as number;
      if (!Number.isInteger(count) || count < 0) return WEBGL_EINVAL;
      const { view, bytes: mem } = views();
      const p = dstPtr as number;
      if (!Number.isInteger(p) || p < 0) return WEBGL_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return WEBGL_EINVAL;
      const len = view.getUint32(p + 12, true);
      const dataPtrAt = view.getUint32(p + 20, true);
      if (len < count * 4) return WEBGL_EINVAL;
      if (dataPtrAt + count * 4 > size) return WEBGL_EINVAL;
      return context.getInts(pname as number, mem.subarray(dataPtrAt, dataPtrAt + count * 4), count);
    },
    webglGetFloatsHost(ctx: unknown, pname: unknown, dstPtr: unknown, max: unknown): number {
      const context = live(ctx as number);
      if (context === undefined) return WEBGL_EBADF;
      const count = max as number;
      if (!Number.isInteger(count) || count < 0) return WEBGL_EINVAL;
      const { view, bytes: mem } = views();
      const p = dstPtr as number;
      if (!Number.isInteger(p) || p < 0) return WEBGL_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return WEBGL_EINVAL;
      const len = view.getUint32(p + 12, true);
      const dataPtrAt = view.getUint32(p + 20, true);
      if (len < count * 4) return WEBGL_EINVAL;
      if (dataPtrAt + count * 4 > size) return WEBGL_EINVAL;
      return context.getFloats(pname as number, mem.subarray(dataPtrAt, dataPtrAt + count * 4), count);
    },
  };

  // Bind every declared import under the field spelling the section carries
  // (exact first, then the plain name after the last dot). A declared name
  // the table does not cover stays unbound — the engine's missing-import
  // error names it, the loud refusal every extern gives.
  const imports: WebAssembly.Imports = { [RHO_WEBGL_NAMESPACE]: {} };
  const ns = imports[RHO_WEBGL_NAMESPACE] as Record<string, ((...args: unknown[]) => unknown) | undefined>;
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== "function" || imp.module !== RHO_WEBGL_NAMESPACE) continue;
    const fn =
      Object.hasOwn(group, imp.name)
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
