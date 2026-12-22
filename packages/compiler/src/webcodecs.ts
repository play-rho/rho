/**
 * The host video frames and encoders: the built-in `rho_webcodecs` group
 * web/webcodecs wraps, backed by the recorded-transcript replay engine —
 * the second host binding on the pattern std/serial's landing established
 * (commit 214834fa): one namespace, bound only when the module declares it,
 * deterministic replay over JSON fixtures, no clock anywhere. Where serial
 * recorded request/response wire exchanges, webcodecs records ENCODER
 * OUTPUT: a transcript is one recorded encoder (its name, codec string,
 * canvas and the chunk list a real encode session produced, hex) and the
 * group's encode calls replay its chunks in transcript order. Frames and
 * pools are NOT recorded — they are pure host state (a frame's bytes are
 * copied out of module memory at construction and answered back by
 * `copyTo`; a pool recycles cleared frames), so their laws are pinned by
 * the tests, not by fixtures.
 *
 * THE THREE SUB-SURFACES and their laws:
 *
 * - FRAMES IN. `webcodecsFrameCreateHost` constructs a frame from a rho
 *   `Bytes` with the layout STATED at construction — width, height, pixel
 *   format (0 rgba, 1 bgra, 2 i420), the strides (rgba/bgra: the one
 *   row stride, u/v strides must be 0; i420: three plane strides, each at
 *   least its plane's row bytes) and the 64-bit microsecond timestamp the
 *   frame carries (the WebCodecs metadata; the unit states the wrap law
   over the same i64 the wasm boundary carries). The stated law is
 *   checked twice: the
 *   unit pre-checks rho-side (so the positioned error carries the needed
 *   vs given numbers) and the group re-checks host-side (the backstop a
 *   raw extern caller meets). The frame OWNS a host-side copy of the
 *   bytes from the moment construction answers — the one call that
 *   copies out; every other call touches module memory only during the
 *   call, the raw-boundary law the canvas/audio/serial groups keep.
 * - FRAMES OUT, POOLED. `webcodecsPoolCreateHost` names a pool's one
 *   stated shape (width, height, format — pool frames pack: stride = row
 *   bytes, no padding); `acquire` answers a cleared frame of that shape,
 *   `release` takes it back, and the ownership law is strict: a frame
 *   released twice refuses, a frame released to a pool that did not issue
 *   it refuses, a frame used after its pool closed refuses, a pool with
 *   outstanding frames refuses close (the count rides
 *   `webcodecsPoolCountHost`, so the unit's error names it) — while the
 *   drop hook closes the pool wholesale, releasing every frame it held.
 * - FRAMES OUT, ENCODED. `webcodecsEncoderCreateHost` binds a RECORDED
 *   encoder by name (the transcript farm `--webcodecs-transcripts <dir>`
 *   names; the recorded canvas answers only its own — a create whose
 *   canvas differs refuses, serial's settings-mismatch law one namespace
 *   over). `encode` consumes the NEXT recorded chunk in transcript order:
 *   the call's key-frame flag must equal the chunk's recorded flag or the
 *   encode refuses and moves nothing (the cursor stays — a matching encode
 *   after it succeeds); past the transcript's end the encode refuses
 *   likewise. `flush` freezes the encoded-since-last-flush run
 *   into the readable chunk list (the count answers; the chunks' bytes
 *   read back through the chunk-len/copy pair), and the chunk bytes are
 *   the recording's own — the fixtures were generated through the real
 *   codec, never reimplemented by hand in JS, so the pins decode them
 *   through std/codec and hold the fields to the recorded values.
 *
 * THE ERROR SURFACE — the serial discipline. Every refused call answers
 * a negative condition code the unit maps onto its positioned `CodecErr`:
 * `EBADF` (every call on a closed or never-issued handle — frames, pools
 * and encoders alike, closing twice included, a frame released twice, a
 * frame released to the wrong pool), `ENOENT` (no transcript carries the
 * encoder name), `EINVAL` (an out-of-law request: non-positive
 * dimensions, a plane index the format does not carry, a chunk index past
 * the last flush), `E2BIG` (a destination smaller than the law needs —
 * the numbers live rho-side, which computed them first), `ECANVAS` (the
 * frame's stated canvas mismatches the encoder's configured canvas),
 * `EKEY` (the encode's key-frame flag mismatches the recorded chunk's) and
 * `EEOF` (the transcript has no chunk left for the encode). An encoder
 * carries a CHUNK CURSOR — the encodes that succeeded, tombstoned at
 * close — and the unit positions its `KeyMismatch`/`TranscriptEnd` errors
 * at it; a refused encode consumes nothing and moves no cursor. A refused
 * pool close names the outstanding count through
 * `webcodecsPoolCountHost`.
 *
 * THE RAW BOUNDARY. The group binds the raw import law, not the typed
 * convenience layer: a `Bytes` parameter arrives as the heap object's
 * pointer (length in the header at +12, payload behind the data pointer at
 * +20 — see wasm/abiwrappers.ts), a `string` parameter as the object's
 * pointer with the UTF-8 payload INLINE at +20. Construction reads the
 * source bytes during the call and copies them into the group's own
 * buffer (the frame owns them after); `copyTo` and the chunk copy write
 * module memory during the call, no host-side allocation on either path,
 * and the view dies with the call. Every read and write is bounds-checked
 * against the memory's current size before any byte moves — a module that
 * lies about a length or a pointer gets the refused-call answer, never a
 * host-side RangeError escaping into the module call.
 *
 * THE TRANSCRIPT FORMAT (the JSON one fixture file carries; the CLI's
 * `--webcodecs-transcripts <dir>` loads every `.json` file in the
 * directory through `parseWebcodecsTranscript`):
 *
 * ```json
 * {
 *   "name": "/replay/avc-baseline",
 *   "codec": "avc1.42001e",
 *   "width": 64, "height": 48,
 *   "chunks": [
 *     { "hex": "000000016742", "key": true, "timestampUs": 0 },
 *     { "hex": "00000001419a", "key": false, "timestampUs": 33333 }
 *   ]
 * }
 * ```
 *
 * `name` is the exact string a program's encoder create names; the canvas
 * records what the recorded session encoded (a create whose canvas
 * differs refuses, and so does an encode of a frame with another shape);
 * `codec` is the recorded codec string, carried as the recording's own
 * metadata. Chunk byte strings are hexadecimal, whitespace allowed
 * between pairs, and a chunk's `key` flag is what the replay checks the
 * encode call's key-frame request against. A chunk's `timestampUs` is
 * the recorded metadata the flush reads back (`webcodecsEncoderChunkTimeHost`,
 * the whole i64, BigInt across the boundary); a chunk that recorded none
 * answers 0 — the absent-metadata answer, not a refusal.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

/**
 * The wasm import namespace rho's host video frames and encoders ride:
 * `rho_webcodecs`, the (module, field) pairs the web/webcodecs unit's
 * extern declarations spell.
 */
export const RHO_WEBCODECS_NAMESPACE = "rho_webcodecs";

/**
 * The pixel-format codes the web/webcodecs `PixelFormat` enum's order
 * spells: 0 rgba, 1 bgra, 2 i420.
 */
export const PIXELFORMAT_RGBA = 0;
export const PIXELFORMAT_BGRA = 1;
export const PIXELFORMAT_I420 = 2;

/**
 * The OS condition codes a group call answers: negatives, so a count
 * (bytes copied, frames outstanding, the chunk cursor) and a refusal never
 * collide. The web/webcodecs unit maps them onto its `CodecErr` variants —
 * the messages name the conditions, never the numbers.
 */
export const WC_EBADF = -1;
export const WC_ENOENT = -2;
export const WC_EINVAL = -3;
export const WC_E2BIG = -4;
export const WC_ECANVAS = -5;
export const WC_EKEY = -6;
export const WC_EEOF = -7;
export const WC_EBUSY = -8;
/** The BigInt-returning readbacks' dead-handle and index refusals: the
 * same conditions the i32 answers spell, in the return type that cannot
 * be confused with a count. */
export const WC_EBADF_BIG = -(1n);
export const WC_EINVAL_BIG = -(3n);

/** One recorded chunk: the encoder output's exact bytes and its key flag. */
export interface RecordedChunk {
  /** The chunk's recorded timestamp in microseconds, as recorded. */
  readonly timestampUs: bigint;
  readonly bytes: Uint8Array;
  readonly key: boolean;
}

/** One recorded encoder: the name a program creates, its canvas, and the chunks the session produced. */
export interface EncoderTranscript {
  /** The exact name string a program's encoder create names. */
  readonly name: string;
  /** The recorded codec string, carried as the recording's metadata. */
  readonly codec: string;
  /** The canvas the recorded session encoded; a create whose canvas differs refuses. */
  readonly width: number;
  readonly height: number;
  readonly chunks: readonly RecordedChunk[];
}

/**
 * The layout one frame states: the canvas, the pixel format code, and the
 * strides — rgba/bgra carry the one row stride (u/v zero), i420 the three
 * plane strides. The shape every creation and copy checks.
 */
export interface FrameLayout {
  readonly width: number;
  readonly height: number;
  readonly format: number;
  readonly strideY: number;
  readonly strideU: number;
  readonly strideV: number;
}

/** The chroma plane's dimensions for an i420 layout: half the canvas, rounded up. */
export function chromaSize(width: number, height: number): { w: number; h: number } {
  return { w: Math.ceil(width / 2), h: Math.ceil(height / 2) };
}

/**
 * The bytes the law needs of a creation buffer for `layout`: every row but
 * the last is stride apart (the last row may pack), each plane's rows
 * accounted. The number the unit's `ShortBytes(needed, given)` refusal
 * names when a buffer carries less.
 */
export function frameLayoutBytes(layout: FrameLayout): number {
  if (layout.format === PIXELFORMAT_I420) {
    const c = chromaSize(layout.width, layout.height);
    const y = (layout.height - 1) * layout.strideY + layout.width;
    const u = (c.h - 1) * layout.strideU + c.w;
    const v = (c.h - 1) * layout.strideV + c.w;
    return y + u + v;
  }
  return (layout.height - 1) * layout.strideY + layout.width * 4;
}

/**
 * The logical bytes of one plane — what `copyTo` answers and what a view
 * must carry to take the copy: packed rows of the VISIBLE width, the
 * strides read applied per source row. rgba/bgra carry plane 0 alone;
 * i420 carries plane 0 (luma) and planes 1/2 (the two chroma planes).
 */
export function framePlaneBytes(layout: FrameLayout, plane: number): number {
  if (layout.format === PIXELFORMAT_I420) {
    const c = chromaSize(layout.width, layout.height);
    if (plane === 0) return layout.width * layout.height;
    if (plane === 1 || plane === 2) return c.w * c.h;
    return -1;
  }
  return plane === 0 ? layout.width * layout.height * 4 : -1;
}

/**
 * The creation-request law every host honors, as the group checks it: a
 * positive canvas, a known format, the strides inside their plane laws —
 * rgba/bgra one row stride of at least width*4 and the u/v strides zero,
 * i420 each stride at least its plane's row bytes.
 */
export function legalFrameLayout(layout: FrameLayout): boolean {
  if (!Number.isInteger(layout.width) || layout.width <= 0) return false;
  if (!Number.isInteger(layout.height) || layout.height <= 0) return false;
  if (layout.format === PIXELFORMAT_RGBA || layout.format === PIXELFORMAT_BGRA) {
    return (
      Number.isInteger(layout.strideY) &&
      layout.strideY >= layout.width * 4 &&
      layout.strideU === 0 &&
      layout.strideV === 0
    );
  }
  if (layout.format === PIXELFORMAT_I420) {
    const c = chromaSize(layout.width, layout.height);
    return (
      Number.isInteger(layout.strideY) &&
      layout.strideY >= layout.width &&
      Number.isInteger(layout.strideU) &&
      layout.strideU >= c.w &&
      Number.isInteger(layout.strideV) &&
      layout.strideV >= c.w
    );
  }
  return false;
}

/** The canonical packed layout a pool's frames carry: stride = row bytes, no padding. */
export function packedLayout(width: number, height: number, format: number): FrameLayout {
  if (format === PIXELFORMAT_I420) {
    const c = chromaSize(width, height);
    return { width, height, format, strideY: width, strideU: c.w, strideV: c.w };
  }
  return { width, height, format, strideY: width * 4, strideU: 0, strideV: 0 };
}

/**
 * One open frame as the group holds it: the stated layout and the bytes
 * the frame owns (the construction copy, or the cleared allocation a pool
 * acquire answered). `pool` names the pool that issued the frame, 0 for a
 * standalone frame — the ownership law's record: a pool frame closes only
 * through its pool's release or the pool's own death.
 */
interface FrameRecord {
  layout: FrameLayout;
  data: Uint8Array;
  pool: number;
  /** The 64-bit microsecond timestamp the construction stated. */
  timestampUs: bigint;
}

/** One open pool as the group holds it: the stated shape and the frames it issued, still outstanding. */
interface PoolRecord {
  width: number;
  height: number;
  format: number;
  outstanding: Set<number>;
}

/**
 * One open encoder as the group holds it: the recorded transcript, the
 * chunk cursor (the encodes that succeeded — tombstoned at close), and
 * the flushed run's chunks, readable through the chunk-len/copy pair
 * until the next flush re-arms the list.
 */
interface EncoderRecord {
  transcript: EncoderTranscript;
  consumed: number;
  flushed: RecordedChunk[];
  flushedFrom: number;
}

/**
 * The transcript parser: one fixture file's text into an
 * `EncoderTranscript`, or the named refusal (the file, the key, the
 * reason). Chunk byte strings are hexadecimal with optional whitespace
 * between pairs — an odd digit count, a non-hex character, a missing or
 * empty name, a non-positive canvas or an empty codec string is a parse
 * error, never a half-parsed transcript. `JSON.parse` and `TextDecoder`
 * only — browser-safe.
 */
export function parseWebcodecsTranscript(
  text: string,
): { ok: true; transcript: EncoderTranscript } | { ok: false; error: string } {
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
  const codec = obj["codec"];
  if (typeof codec !== "string" || codec.length === 0) {
    return { ok: false, error: "'codec' must be a non-empty string" };
  }
  const intKey = (key: string): number | undefined => {
    const v = obj[key];
    if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
    return undefined;
  };
  const width = intKey("width");
  const height = intKey("height");
  if (width === undefined) return { ok: false, error: "'width' must be a positive integer" };
  if (height === undefined) return { ok: false, error: "'height' must be a positive integer" };
  const rawChunks = obj["chunks"];
  if (!Array.isArray(rawChunks)) return { ok: false, error: "'chunks' must be an array" };
  const chunks: RecordedChunk[] = [];
  for (let i = 0; i < rawChunks.length; i++) {
    const item = rawChunks[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `chunk ${i} must be an object` };
    }
    const ch = item as Record<string, unknown>;
    const bytes = hexBytes(ch["hex"]);
    if (bytes === undefined) return { ok: false, error: `chunk ${i} 'hex' must be hexadecimal bytes` };
    if (bytes.length === 0) return { ok: false, error: `chunk ${i} 'hex' must not be empty` };
    const key = ch["key"];
    if (key !== undefined && typeof key !== "boolean") {
      return { ok: false, error: `chunk ${i} 'key' must be a boolean` };
    }
    const tsRaw = ch["timestampUs"];
    let timestampUs = 0n;
    if (tsRaw !== undefined) {
      if (typeof tsRaw === "number" && Number.isInteger(tsRaw) && tsRaw >= 0) {
        timestampUs = BigInt(tsRaw);
      } else if (typeof tsRaw === "string" && /^-?[0-9]+$/.test(tsRaw)) {
        timestampUs = BigInt(tsRaw);
      } else {
        return { ok: false, error: `chunk ${i} 'timestampUs' must be an integer (number or decimal string)` };
      }
    }
    chunks.push({ bytes, key: key === true, timestampUs });
  }
  return {
    ok: true,
    transcript: { name, codec, width, height, chunks },
  };
}

/** Decode a fixture's hex byte string (whitespace between pairs allowed), or undefined on any non-pair. An empty string is the empty array — the chunk's own non-empty law refuses it. */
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
 * An encoder maker answers one transcript per accepted create; the group
 * applies the request law's sanity and canvas checks first and calls the
 * maker only for a well-formed request. `undefined` is the no-such-encoder
 * answer (ENOENT — the recorded farm carries no such name).
 */
export type EncoderTranscriptMaker = (name: string) => EncoderTranscript | undefined;

/**
 * The maker over a transcript set: each create binds the named
 * transcript, and the group's per-create record starts it fresh — a
 * re-created name re-arms the transcript's chunks from the start, the
 * same program shape replaying identically every run.
 */
export function replayEncoderMaker(
  transcripts: readonly EncoderTranscript[],
): EncoderTranscriptMaker {
  const byName = new Map<string, EncoderTranscript>();
  for (const t of transcripts) byName.set(t.name, t);
  return (name: string) => byName.get(name);
}

/** The default maker: the empty recorded farm — every name answers no such encoder. */
export function emptyEncoderMaker(): EncoderTranscript | undefined {
  return undefined;
}

/**
 * The built-in video frames and encoders as the exact import-object
 * binding the wasm bytes in `wasm` declare — the law `rho run`, `rho test`
 * and the site's run paths apply: every FUNCTION import in the
 * `rho_webcodecs` namespace binds the group's function under the field as
 * the section spells it, falling back to the plain name after the field's
 * last `.` (an extern declared in an imported file arrives qualified —
 * `webcodecs.webcodecsFrameCreateHost` — and binds the plain one).
 * Undefined when the module declares no `rho_webcodecs` function import at
 * all, so a non-webcodecs module's host merges nothing and keeps the
 * empty-import default.
 *
 * `makeEncoder` answers one transcript per accepted create; the default is
 * the empty recorded farm (every create refuses with ENOENT — a host
 * without transcripts still instantiates a webcodecs module, and the
 * refusal is the documented no-such-encoder answer, not a missing import).
 * A host with recordings passes `replayEncoderMaker(loadWebcodecsTranscripts(dir))`.
 *
 * The frames, pools and encoders are per-run state (handles, buffers,
 * cursors), so the binding carries an `attach` hook beside its imports,
 * exactly the protocol `typedExternImports` runs: call it once the
 * instance exists, before any module code can run — `instantiateRho`'s
 * `imports` option does NOT call it for the caller, and neither does the
 * CLI's raw merge; every host that builds this group calls `attach` itself
 * right after instantiate. A group function that runs before its attach is
 * the loud internal error, never a silent wrong answer.
 */
export function rhoWebcodecsGroupFor(
  wasm: Uint8Array<ArrayBufferLike>,
  makeEncoder: EncoderTranscriptMaker = emptyEncoderMaker,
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
    if (imp.kind === "function" && imp.module === RHO_WEBCODECS_NAMESPACE) {
      wanted = true;
      break;
    }
  }
  if (!wanted) return undefined;

  // The per-run registries: handles count up from 1 and are never reused
  // inside a run, so a stale copy of a closed value can never alias an
  // object a later create issued.
  const frames = new Map<number, FrameRecord>();
  const pools = new Map<number, PoolRecord>();
  const encoders = new Map<number, EncoderRecord>();
  let nextHandle = 1;
  let instance: WebAssembly.Instance | undefined;

  /** The module's memory views, fresh per call (a growth replaces the buffer). */
  const views = (): { view: DataView; bytes: Uint8Array } => {
    const memory = instance?.exports["memory"];
    if (!(memory instanceof WebAssembly.Memory)) {
      throw new Error("the module exports no memory — a webcodecs call cannot cross");
    }
    const buffer = memory.buffer;
    return { view: new DataView(buffer), bytes: new Uint8Array(buffer) };
  };

  /** The live frame for a handle, or undefined when the handle is dead. */
  const liveFrame = (handle: number): FrameRecord | undefined => {
    if (!Number.isInteger(handle) || handle <= 0) return undefined;
    return frames.get(handle);
  };

  /** The live pool for a handle, or undefined when the handle is dead. */
  const livePool = (handle: number): PoolRecord | undefined => {
    if (!Number.isInteger(handle) || handle <= 0) return undefined;
    return pools.get(handle);
  };

  /** The live encoder for a handle, or undefined when the handle is dead. */
  const liveEncoder = (handle: number): EncoderRecord | undefined => {
    if (!Number.isInteger(handle) || handle <= 0) return undefined;
    return encoders.get(handle);
  };

  /** The decoder for a string parameter: length at +12, UTF-8 inline at +20. */
  const decoder = new TextDecoder("utf-8", { fatal: false });

  /** Read a `Bytes` parameter's (ptr, len, dataPtr) with the header law bounds-checked. */
  const readBytesRef = (
    p: number,
  ): { ok: true; len: number; dataAt: number } | { ok: false; code: number } => {
    if (!Number.isInteger(p) || p < 0) return { ok: false, code: WC_EINVAL };
    const { view, bytes: mem } = views();
    const size = mem.byteLength;
    if (p + 24 > size) return { ok: false, code: WC_EINVAL };
    const len = view.getUint32(p + 12, true);
    const dataAt = view.getUint32(p + 20, true);
    if (dataAt + len > size) return { ok: false, code: WC_EINVAL };
    return { ok: true, len, dataAt };
  };

  /** Copy a plane's packed rows out of a frame's strided buffer into `dst` (which the caller sized). */
  const copyPlaneInto = (frame: FrameRecord, plane: number, dst: Uint8Array): number => {
    const layout = frame.layout;
    if (layout.format === PIXELFORMAT_I420) {
      const c = chromaSize(layout.width, layout.height);
      const stride = plane === 0 ? layout.strideY : plane === 1 ? layout.strideU : layout.strideV;
      const rowBytes = plane === 0 ? layout.width : c.w;
      const rows = plane === 0 ? layout.height : c.h;
      const offset = plane === 0 ? 0 : plane === 1 ? layout.strideY * layout.height : layout.strideY * layout.height + layout.strideU * c.h;
      let written = 0;
      for (let row = 0; row < rows; row++) {
        for (let i = 0; i < rowBytes; i++) {
          dst[written] = frame.data[offset + row * stride + i]!;
          written += 1;
        }
      }
      return written;
    }
    let written = 0;
    for (let row = 0; row < layout.height; row++) {
      for (let i = 0; i < layout.width * 4; i++) {
        dst[written] = frame.data[row * layout.strideY + i]!;
        written += 1;
      }
    }
    return written;
  };

  const group: Record<string, (...args: unknown[]) => unknown> = {
    webcodecsFrameCreateHost(
      dataPtr: unknown,
      width: unknown,
      height: unknown,
      format: unknown,
      strideY: unknown,
      strideU: unknown,
      strideV: unknown,
      timestampUs: unknown,
    ): number {
      // The timestamp arrives as the wasm i64 it crossed as (BigInt);
      // anything else is the invalid-request answer before any byte
      // moves.
      if (typeof timestampUs !== "bigint") return WC_EINVAL;
      const layout: FrameLayout = {
        width: width as number,
        height: height as number,
        format: format as number,
        strideY: strideY as number,
        strideU: strideU as number,
        strideV: strideV as number,
      };
      // The creation law's order: the request's own sanity, then the
      // buffer's size — each refusal the condition the step names.
      if (!legalFrameLayout(layout)) return WC_EINVAL;
      const ref = readBytesRef(dataPtr as number);
      if (!ref.ok) return ref.code;
      const { bytes: mem } = views();
      const needed = frameLayoutBytes(layout);
      if (ref.len < needed) return WC_E2BIG;
      const handle = nextHandle;
      nextHandle += 1;
      frames.set(handle, {
        layout,
        data: mem.slice(ref.dataAt, ref.dataAt + ref.len),
        pool: 0,
        timestampUs,
      });
      return handle;
    },
    webcodecsFrameCloseHost(handle: unknown): number {
      const h = handle as number;
      const frame = liveFrame(h);
      if (frame === undefined) return WC_EBADF;
      // A pool frame's lifetime belongs to its pool: close refuses and
      // moves nothing — the release path (or the pool's own death) is the
      // only way a pool frame ends.
      if (frame.pool !== 0) return WC_EBADF;
      frames.delete(h);
      return 0;
    },
    webcodecsFrameCopyHost(handle: unknown, dstPtr: unknown, max: unknown, plane: unknown): number {
      const frame = liveFrame(handle as number);
      if (frame === undefined) return WC_EBADF;
      const planeNo = plane as number;
      if (!Number.isInteger(planeNo) || framePlaneBytes(frame.layout, planeNo) < 0) return WC_EINVAL;
      const ref = readBytesRef(dstPtr as number);
      if (!ref.ok) return ref.code;
      const count = max as number;
      const needed = framePlaneBytes(frame.layout, planeNo);
      if (!Number.isInteger(count) || count < 0 || count > ref.len) return WC_EINVAL;
      if (ref.len < needed) return WC_E2BIG;
      const { bytes: mem } = views();
      const view = mem.subarray(ref.dataAt, ref.dataAt + count);
      return copyPlaneInto(frame, planeNo, view);
    },
    webcodecsPoolCreateHost(width: unknown, height: unknown, format: unknown): number {
      const w = width as number;
      const h = height as number;
      const f = format as number;
      const packed = packedLayout(w, h, f);
      if (!legalFrameLayout(packed)) return WC_EINVAL;
      const handle = nextHandle;
      nextHandle += 1;
      pools.set(handle, { width: w, height: h, format: f, outstanding: new Set() });
      return handle;
    },
    webcodecsPoolAcquireHost(pool: unknown): number {
      const p = livePool(pool as number);
      if (p === undefined) return WC_EBADF;
      const layout = packedLayout(p.width, p.height, p.format);
      const handle = nextHandle;
      nextHandle += 1;
      frames.set(handle, {
        layout,
        data: new Uint8Array(frameLayoutBytes(layout)),
        pool: pool as number,
        timestampUs: 0n,
      });
      p.outstanding.add(handle);
      return handle;
    },
    webcodecsPoolReleaseHost(pool: unknown, frame: unknown): number {
      const p = livePool(pool as number);
      if (p === undefined) return WC_EBADF;
      const h = frame as number;
      // The strict ownership law: the frame must be one THIS pool issued
      // and still hold — released twice, released standalone, released to
      // the wrong pool: all the dead-handle answer.
      if (!Number.isInteger(h) || !p.outstanding.has(h)) return WC_EBADF;
      p.outstanding.delete(h);
      frames.delete(h);
      return 0;
    },
    webcodecsPoolCountHost(pool: unknown): number {
      const p = livePool(pool as number);
      if (p === undefined) return WC_EBADF;
      return p.outstanding.size;
    },
    webcodecsPoolCloseHost(pool: unknown): number {
      const h = pool as number;
      const p = livePool(h);
      if (p === undefined) return WC_EBADF;
      // The strict close: frames still outstanding refuse it — the count
      // answers through webcodecsPoolCountHost so the unit's error names it.
      if (p.outstanding.size > 0) return WC_EBUSY;
      pools.delete(h);
      return 0;
    },
    webcodecsPoolDropHost(pool: unknown): number {
      const h = pool as number;
      const p = livePool(h);
      if (p === undefined) return WC_EBADF;
      // The drop hook's wholesale close: every outstanding frame releases
      // with the pool — the pool's death takes its frames.
      for (const frameHandle of p.outstanding) frames.delete(frameHandle);
      p.outstanding.clear();
      pools.delete(h);
      return 0;
    },
    webcodecsEncoderCreateHost(namePtr: unknown, width: unknown, height: unknown): number {
      const w = width as number;
      const h = height as number;
      if (!Number.isInteger(w) || w <= 0 || !Number.isInteger(h) || h <= 0) return WC_EINVAL;
      const { view, bytes: mem } = views();
      const p = namePtr as number;
      if (!Number.isInteger(p) || p < 0) return WC_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return WC_EINVAL;
      const len = view.getUint32(p + 12, true);
      if (p + 24 + len > size) return WC_EINVAL;
      const name = decoder.decode(mem.subarray(p + 24, p + 24 + len));
      const transcript = makeEncoder(name);
      if (transcript === undefined) return WC_ENOENT;
      if (w !== transcript.width || h !== transcript.height) return WC_ECANVAS;
      const handle = nextHandle;
      nextHandle += 1;
      encoders.set(handle, {
        transcript,
        consumed: 0,
        flushed: [],
        flushedFrom: 0,
      });
      return handle;
    },
    webcodecsEncoderEncodeHost(encoder: unknown, frame: unknown, keyFrame: unknown): number {
      const enc = liveEncoder(encoder as number);
      if (enc === undefined) return WC_EBADF;
      const f = liveFrame(frame as number);
      if (f === undefined) return WC_EBADF;
      // The recorded canvas answers only its own shape — the same law the
      // create applied, now at the frame.
      if (f.layout.width !== enc.transcript.width || f.layout.height !== enc.transcript.height) {
        return WC_ECANVAS;
      }
      // The replay law: the next recorded chunk in transcript order, its
      // recorded flag checked against the call's key-frame request. Either
      // refusal consumes nothing — the cursor stays where the call found it.
      if (enc.consumed >= enc.transcript.chunks.length) return WC_EEOF;
      const chunk = enc.transcript.chunks[enc.consumed]!;
      if (chunk.key !== ((keyFrame as number) !== 0)) return WC_EKEY;
      const index = enc.consumed;
      enc.consumed += 1;
      return index;
    },
    webcodecsEncoderFlushHost(encoder: unknown): number {
      const enc = liveEncoder(encoder as number);
      if (enc === undefined) return WC_EBADF;
      // The flush freezes the encoded-since-last-flush run into the
      // readable list; the count answers, the next flush re-arms.
      const run: RecordedChunk[] = [];
      for (let i = enc.flushedFrom; i < enc.consumed; i++) {
        run.push(enc.transcript.chunks[i]!);
      }
      enc.flushed = run;
      enc.flushedFrom = enc.consumed;
      return run.length;
    },
    webcodecsEncoderChunkTimeHost(encoder: unknown, index: unknown): bigint {
      const enc = liveEncoder(encoder as number);
      if (enc === undefined) return WC_EBADF_BIG;
      const i = index as number;
      if (!Number.isInteger(i) || i < 0 || i >= enc.flushed.length) return WC_EINVAL_BIG;
      return enc.flushed[i]!.timestampUs;
    },
    webcodecsEncoderChunkLenHost(encoder: unknown, index: unknown): number {
      const enc = liveEncoder(encoder as number);
      if (enc === undefined) return WC_EBADF;
      const i = index as number;
      if (!Number.isInteger(i) || i < 0 || i >= enc.flushed.length) return WC_EINVAL;
      return enc.flushed[i]!.bytes.length;
    },
    webcodecsEncoderChunkCopyHost(encoder: unknown, index: unknown, dstPtr: unknown, max: unknown): number {
      const enc = liveEncoder(encoder as number);
      if (enc === undefined) return WC_EBADF;
      const i = index as number;
      if (!Number.isInteger(i) || i < 0 || i >= enc.flushed.length) return WC_EINVAL;
      const chunk = enc.flushed[i]!;
      const ref = readBytesRef(dstPtr as number);
      if (!ref.ok) return ref.code;
      const count = max as number;
      if (!Number.isInteger(count) || count < 0 || count > ref.len) return WC_EINVAL;
      if (ref.len < chunk.bytes.length) return WC_E2BIG;
      const { bytes: mem } = views();
      const view = mem.subarray(ref.dataAt, ref.dataAt + Math.min(count, chunk.bytes.length));
      view.set(chunk.bytes);
      return chunk.bytes.length;
    },
    webcodecsEncoderCloseHost(handle: unknown): number {
      const h = handle as number;
      const enc = liveEncoder(h);
      if (enc === undefined) return WC_EBADF;
      // The unit tracks its own cursor, so a closed encoder's positioned
      // errors read the counter it carried at the close — nothing to
      // tombstone here beyond the record's release.
      enc.flushed = [];
      encoders.delete(h);
      return 0;
    },
  };

  // Bind every declared import under the field spelling the section carries
  // (exact first, then the plain name after the last dot). A declared name
  // the table does not cover stays unbound — the engine's missing-import
  // error names it, the loud refusal every extern gives.
  const imports: WebAssembly.Imports = { [RHO_WEBCODECS_NAMESPACE]: {} };
  const ns = imports[RHO_WEBCODECS_NAMESPACE] as Record<string, ((...args: unknown[]) => unknown) | undefined>;
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== "function" || imp.module !== RHO_WEBCODECS_NAMESPACE) continue;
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
