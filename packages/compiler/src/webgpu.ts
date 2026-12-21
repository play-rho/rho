/**
 * The host WebGPU devices: the built-in `rho_webgpu` group web/webgpu
 * wraps, backed by a deterministic replay engine over recorded transcripts
 * — the fourth host binding on the recorded-data pattern std/serial
 * established (todo 35), the command-buffer shape over the same
 * recorded-replay discipline webgl's lane landed. One namespace over: the
 * group is NOT something the compiler builds into every module — only a
 * source whose reachable externs name `rho_webgpu` carries the import, and
 * a host binds the group exactly when the module declares it
 * (`rhoWebgpuGroupFor`), so a program that never opens a device
 * instantiates with no webgpu group at all.
 *
 * THE SUBSET. WebGPU's own shape runs against real adapters and queues;
 * this binding carries the deterministic half the command-buffer form
 * allows without a GPU: the recorded adapter's facts (its identity,
 * limits and features — enumeration as RECORDED facts), buffer/texture
 * creation with stated sizes and usages, queue writes and the copy pair
 * under the stated layout law (bytes-per-row, rows-per-image), compute
 * passes over a recorded WGSL pipeline's outputs (the replay engine
 * answers a dispatch from the fixture's recorded storage-buffer bytes),
 * and the mapped-range reads back. A real-WebGPU embedder answers devices
 * over the platform's `GPUAdapter` behind the same group — the recorded
 * session's answers are the contract its outputs must meet; the real half
 * is the serial binding's real-USB clause, out of this lane's scope.
 *
 * THE TWO ENGINE KINDS. A device maker answers one device per accepted
 * `webgpuCreateHost` call; the group is maker-agnostic and speaks the
 * replay law through the `WebgpuDevice` interface:
 *
 * - `WebgpuReplay` — the deterministic reference this file implements: a
 *   device over one RECORDED transcript (the adapter's facts plus the
 *   command stream a real WebGPU session carried, captured as JSON in the
 *   fixture format `parseWebgpuTranscript` parses). Every stream call must
 *   MATCH the recording's next unconsumed command — same command, same
 *   arguments, same bytes — and a matching call consumes it, answers the
 *   recorded result and applies the state the command carries (a write's
 *   bytes, a dispatch's recorded storage buffers). No GPU, no queue, no
 *   wall clock anywhere — the replays are exact and timing-independent by
 *   construction, which is what makes CI run them.
 *
 * THE REPLAY LAW (the engine's whole semantics, timing-independent). A
 * transcript records one device's session: the adapter's facts as the
 * header, and the command stream — the creates, the queue write, the
 * encoder's copy and compute-pass commands, the finish, the submit — in
 * the order the session made them, each with its arguments and, for the
 * data-carrying calls, its bytes (the write's data, a dispatch's recorded
 * storage-buffer outputs). A replayed device keeps a CURSOR into that
 * stream. Each dispatched call is matched against the recording's next
 * unconsumed command: the command name must be the one the stream carries
 * next, the arguments must equal the recorded ones, and any data must be
 * byte-equal. A match consumes the command: the cursor and the CALL
 * COUNTER advance, the recorded result answers, and the state applies (a
 * create's id joins the live set, a write's bytes land, a dispatch's
 * recorded outputs overwrite the named storage buffers' leading bytes —
 * the fixture's recorded answers, never a computed kernel). A non-match
 * refuses EIO and moves NOTHING — the cursor, the counter and every
 * registry stay where the call found them, so the recorded call made next
 * matches. A command the recording never carries at that position leaves
 * the stream unmatchable from here; the reset is a fresh create, which
 * re-arms the recording from its top.
 *
 * THE ERROR SURFACE — the webgl binding's positioned-refusal law, WebGPU
 * flavored. Every refused call answers a negative condition code the unit
 * maps onto its positioned `WgpuErr`: `ENOENT` (no transcript carries the
 * name — "no such adapter"), `EBUSY` (the name is created already —
 * "device exists already"), `EBADF` (every call on a closed device, a
 * destroyed buffer/texture, a retired command buffer or a finished
 * encoder — "handle not live", the double destroy included), `ESTATE`
 * (the call sits outside the state the call needs — "invalid state": the
 * pass not open, no pipeline current, the buffer not mapped or mapped
 * already, the encoder finished), `EINVAL` (an out-of-law request — a
 * size past the recorded adapter's limit, a usage no WebGPU call accepts,
 * a write or copy whose block leaves its buffer, a layout law breach —
 * bytes-per-row under the row, the 256-alignment, rows-per-image under
 * the extent — a mapped range that leaves its buffer) and `EIO` (the call
 * mismatches the recorded stream). Each device also carries a CALL
 * COUNTER — the stream commands it has consumed — and the group answers
 * it through `webgpuErrPosHost`, so the unit positions every error at the
 * replay point the refused call sat at; a refused call consumes nothing
 * and moves no counter. Closing tombstones the counter, so a call after
 * an explicit close is still positioned.
 *
 * THE CHECK ORDER (what a refused call blames, in the order the replay
 * checks): the device's liveness (EBADF, the group's own law), the named
 * resources' liveness (EBADF), the call's own argument and state sanity
 * (EINVAL/ESTATE — the shapes and states no WebGPU call accepts), then
 * the stream match (EIO, followed by any recording-shaped validation
 * before the commit — a dispatch whose recorded outputs name a buffer the
 * program has destroyed refuses EBADF and consumes nothing: the
 * peek/commit split webgl's lane pinned).
 *
 * THE OWNERSHIP LAW — FramePool-shaped, exactly the webgl binding's
 * split. Resource DESTROYS are not stream commands: a `destroyBuffer` /
 * `destroyTexture` (and the drop hooks' releases) is a registry event —
 * the id leaves the live set and the call answers 0 — never matched
 * against the recording, never advancing the cursor. The stream replays
 * the session's commands; ownership lives in the registry. A device's
 * close releases the device and every resource it still holds (a dropped
 * device releases its whole pool — buffers, textures, modules,
 * pipelines, encoders, command buffers); a destroyed buffer/texture
 * releases only itself. The shader modules, pipelines, encoders and
 * command buffers carry no destroy — WebGPU's own shape gives them none —
 * and release with the device's pool; a finished encoder's id moves to
 * the command-buffer set (same id, its encoded-command count carried), a
 * submit retires the id, and every later call naming it refuses EBADF.
 *
 * THE STATE BESIDE THE STREAM. Buffers and textures hold their bytes
 * host-side from the create on (fresh buffers zero — the real WebGPU
 * guarantee). The matched commands apply the state: a write lands its
 * bytes at the offset, the copy pair moves rows under the stated layout
 * (the texture-side store packs tightly, `w*4` to the row; the
 * texture-to-buffer direction zeroes the padding the stated stride
 * leaves — deterministic where the real spec leaves it unspecified), and
 * a dispatch overwrites each named storage buffer's leading bytes with
 * the recorded ones. The mapped-range reads are state reads, not stream
 * commands — a map/unmap/getMappedRange sequence never touches the
 * recording — because the bytes they read are already the recording's
 * own: every byte's provenance is a matched write, a recorded dispatch
 * output, or a copy of such bytes, so the state cannot drift from the
 * recorded session.
 *
 * THE RAW BOUNDARY. The group binds the raw import law, not the typed
 * convenience layer: a `Bytes` parameter arrives as the heap object's
 * pointer (length in the header at +12, payload behind the data pointer at
 * +20 — see wasm/abiwrappers.ts), a `string` parameter as the object's
 * pointer with the UTF-8 payload INLINE at +20, and the replay touches
 * that memory only during the call — a write's source and a mapped read's
 * destination are module-owned buffers the host reads or fills while the
 * call runs, no host-side allocation on either path, and the view dies
 * with the call. Every read and write is bounds-checked against the
 * memory's current size before any byte moves — a module that lies about
 * a length or a pointer gets the refused-call answer, never a host-side
 * RangeError escaping into the module call. The i64 parameters arrive as
 * BigInt (the wasm ABI's own width) and convert under the safe-integer
 * law — a magnitude past 2^53-1 is the EINVAL answer, never a silent
 * rounding.
 *
 * THE TRANSCRIPT FORMAT (the JSON one fixture file carries; the CLI's
 * `--webgpu-transcripts <dir>` loads every `.json` file in the directory
 * through `parseWebgpuTranscript`):
 *
 * ```json
 * {
 *   "name": "webgpu.replay-gauss",
 *   "adapter": {
 *     "vendor": "rho-replay",
 *     "architecture": "recorded",
 *     "device": "rho-replay-gpu-1",
 *     "description": "the recorded adapter — no GPU behind it",
 *     "limits": {
 *       "maxBufferSize": 268435456,
 *       "maxStorageBufferBindingSize": 134217728,
 *       "maxComputeWorkgroupsPerDimension": 65535
 *     },
 *     "features": ["shader-f16", "timestamp-query"]
 *   },
 *   "commands": [
 *     { "command": "createBuffer", "args": [32, 136], "ret": 1 },
 *     { "command": "queueWriteBuffer", "args": [1, 0], "data": "01000000…" },
 *     { "command": "createShaderModule", "src": "@group(0) …", "ret": 2 },
 *     { "command": "createComputePipeline", "args": [2], "ret": 3 },
 *     { "command": "createEncoder", "ret": 6 },
 *     { "command": "beginComputePass" },
 *     { "command": "setPipeline", "args": [3] },
 *     { "command": "dispatchWorkgroups", "args": [1, 1, 1], "outputs": { "4": "01000000…" } },
 *     { "command": "endComputePass" },
 *     { "command": "copyBufferToBuffer", "args": [4, 0, 5, 0, 32] },
 *     { "command": "finish" },
 *     { "command": "submit", "args": [5] }
 *   ]
 * }
 * ```
 *
 * `name` is the exact string a program's create names (the recorded
 * session's fixture); the `adapter` block is the recorded adapter's
 * identity, limits and features — the facts the unit reads back, and the
 * law the create and dispatch checks run against. The `commands` array is
 * the command stream, strictly ordered; the vocabulary is CLOSED (the
 * exact command names the group answers — destroys are absent by law:
 * releases are ownership, not the stream; the mapped-range reads are
 * absent by law: they are state reads). `args` carries the call's numeric
 * arguments in schema order, `src` the WGSL source, `data` hexadecimal
 * bytes (whitespace allowed between pairs) for the write, `outputs` the
 * dispatch's recorded storage-buffer contents keyed by buffer id (hex,
 * whole 4-byte words, never past the buffer's recorded size, each naming
 * a buffer the recording has issued) and `ret` the recorded answer: a
 * positive resource id for the creates, the encoded-command count for
 * nothing (finish answers the engine's own count). The parser validates
 * the stream's internal law too — an argument naming a resource the
 * recording has not issued is a parse error, so a fixture can never
 * reference a resource its own stream never created.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

/**
 * The wasm import namespace rho's host WebGPU devices ride: `rho_webgpu`,
 * the (module, field) pairs the web/webgpu unit's extern declarations
 * spell.
 */
export const RHO_WEBGPU_NAMESPACE = "rho_webgpu";

/**
 * The condition codes a device's calls answer: negatives, so a count or a
 * recorded id and a refusal never collide. The web/webgpu unit maps them
 * onto its `WgpuErr` variants — the messages name the conditions ("no
 * such adapter", "device exists already", "handle not live", "invalid
 * state", "invalid argument", "replay mismatch"), never the numbers.
 */
export const WEBGPU_ENOENT = -1;
export const WEBGPU_EBUSY = -2;
export const WEBGPU_EBADF = -3;
export const WEBGPU_ESTATE = -4;
export const WEBGPU_EINVAL = -5;
export const WEBGPU_EIO = -6;

/**
 * The adapter-field codes `webgpuAdapterFieldHost` reads, in the order
 * the recorded adapter block's strings spell (the real GPUAdapterInfo's
 * own fields).
 */
export const WEBGPU_ADAPTER_VENDOR = 0;
export const WEBGPU_ADAPTER_ARCHITECTURE = 1;
export const WEBGPU_ADAPTER_DEVICE = 2;
export const WEBGPU_ADAPTER_DESCRIPTION = 3;

/**
 * The limit codes `webgpuAdapterLimitHost` reads, in the order the
 * recorded adapter block's limits spell.
 */
export const WEBGPU_LIMIT_MAX_BUFFER_SIZE = 1;
export const WEBGPU_LIMIT_MAX_STORAGE_BINDING = 2;
export const WEBGPU_LIMIT_MAX_WORKGROUPS = 3;

/**
 * The feature codes the recorded feature set carries: the WebGPU feature
 * names the transcripts record, in the order the web/webgpu `Feature`
 * enum's constructors number them.
 */
export const WEBGPU_FEATURE_SHADER_F16 = 1;
export const WEBGPU_FEATURE_TIMESTAMP_QUERY = 2;
export const WEBGPU_FEATURE_NAMES: readonly string[] = ["shader-f16", "timestamp-query"];

/**
 * The usage bits the create calls state, at the WebGPU spec's own values.
 * The buffer and texture sets share the copy bits (the spec's own
 * overlap); a create carrying any bit outside its kind's set is the
 * EINVAL refusal.
 */
export const WEBGPU_USAGE_MAP_READ = 0x0001;
export const WEBGPU_USAGE_MAP_WRITE = 0x0002;
export const WEBGPU_USAGE_COPY_SRC = 0x0004;
export const WEBGPU_USAGE_COPY_DST = 0x0008;
export const WEBGPU_USAGE_INDEX = 0x0010;
export const WEBGPU_USAGE_VERTEX = 0x0020;
export const WEBGPU_USAGE_UNIFORM = 0x0040;
export const WEBGPU_USAGE_STORAGE = 0x0080;
export const WEBGPU_USAGE_INDIRECT = 0x0100;
export const WEBGPU_USAGE_QUERY_RESOLVE = 0x0200;
export const WEBGPU_USAGE_TEXTURE_BINDING = 0x0010;
export const WEBGPU_USAGE_STORAGE_BINDING = 0x0020;
export const WEBGPU_USAGE_RENDER_ATTACHMENT = 0x0040;

export const WEBGPU_BUFFER_USAGES =
  WEBGPU_USAGE_MAP_READ | WEBGPU_USAGE_MAP_WRITE | WEBGPU_USAGE_COPY_SRC | WEBGPU_USAGE_COPY_DST |
  WEBGPU_USAGE_INDEX | WEBGPU_USAGE_VERTEX | WEBGPU_USAGE_UNIFORM | WEBGPU_USAGE_STORAGE |
  WEBGPU_USAGE_INDIRECT | WEBGPU_USAGE_QUERY_RESOLVE;
export const WEBGPU_TEXTURE_USAGES =
  WEBGPU_USAGE_COPY_SRC | WEBGPU_USAGE_COPY_DST | WEBGPU_USAGE_TEXTURE_BINDING |
  WEBGPU_USAGE_STORAGE_BINDING | WEBGPU_USAGE_RENDER_ATTACHMENT;

/**
 * The map-mode codes `webgpuMapBufferHost` states (the WebGPU spec's own
 * values). The subset's mappings read: a write-mode map is the EINVAL
 * refusal (the mapped-range reads are this subset's only mapped traffic;
 * a real embedder answers the write half behind the same group).
 */
export const WEBGPU_MAP_READ = 1;
export const WEBGPU_MAP_WRITE = 2;

/**
 * The texture-side law this subset states: one format (rgba8unorm, four
 * bytes per texel), the real spec's default dimension cap, and an area
 * bound that keeps one texture's host-side store inside tens of
 * megabytes — a create past either is the EINVAL refusal before any
 * lookup.
 */
export const WEBGPU_TEXEL_BYTES = 4;
export const WEBGPU_MAX_TEXTURE_SIDE = 8192;
export const WEBGPU_MAX_TEXTURE_AREA = 1 << 24;

/**
 * The copy layout's alignment law (the real spec's own): a multi-row copy
 * rides a bytes-per-row that is a multiple of 256; a single row needs no
 * alignment past the row itself.
 */
export const WEBGPU_BYTES_PER_ROW_ALIGN = 256;

/** The safe-integer law the i64 boundary converts under. */
const MAX_SAFE_I64 = BigInt(Number.MAX_SAFE_INTEGER);

/** True when a usage carries no bit outside its kind's set. */
function legalUsage(usage: number, kind: number): boolean {
  return Number.isInteger(usage) && usage >= 0 && (usage & ~kind) === 0;
}

/** True when a usage carries the bit a call's law names. */
function carriesUsage(usage: number, bit: number): boolean {
  return Number.isInteger(usage) && (usage & bit) !== 0;
}

/** True when `n` is a whole number in the range the recorded law carries. */
function legalCount(n: unknown, min: number, max: number): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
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
 * One recorded stream command: the name, the arguments, the payload, the
 * answer.
 */
export interface RecordedWebgpuCommand {
  /** The stream command's name — one of the closed vocabulary the parser accepts. */
  readonly call: string;
  /** The call's numeric arguments, in schema order. */
  readonly args: readonly number[];
  /** The WGSL source (createShaderModule). */
  readonly src?: string;
  /** The call's data bytes: the write's contents. */
  readonly data?: Uint8Array;
  /** The dispatch's recorded storage-buffer contents, keyed by buffer id. */
  readonly outputs?: ReadonlyMap<number, Uint8Array>;
  /** The recorded answer: a positive resource id for the creates. */
  readonly ret?: number;
}

/** One recorded session: the fixture name, the adapter's facts, and the command stream. */
export interface WebgpuTranscript {
  /** The exact name string a program's create names. */
  readonly name: string;
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
  readonly maxBufferSize: number;
  readonly maxStorageBufferBindingSize: number;
  readonly maxComputeWorkgroupsPerDimension: number;
  readonly features: readonly string[];
  readonly commands: readonly RecordedWebgpuCommand[];
}

/** A buffer's host-side state: the stated size and usage, the bytes, the map flag. */
interface BufferState {
  readonly size: number;
  readonly usage: number;
  readonly bytes: Uint8Array;
  mapped: boolean;
}

/** A texture's host-side state: the stated canvas and usage, the packed rgba8unorm bytes. */
interface TextureState {
  readonly w: number;
  readonly h: number;
  readonly usage: number;
  readonly bytes: Uint8Array;
}

/** An encoder's host-side state: its encoded-command count and the open pass. */
interface EncoderState {
  count: number;
  passOpen: boolean;
  pipeline: number | undefined;
}

/**
 * One replayed WebGPU device as the device maker answers it: the replay
 * law's calls. Every method may assume the group already checked the
 * device handle's liveness; the answers are recorded ids, counts, 0 for an
 * accepted command, or a negative condition code — never a throw. The
 * destroy methods are the ownership law: registry events, never stream
 * commands; the map methods are state reads beside the stream.
 */
export interface WebgpuDevice {
  /** The fixture name the device replays (the create request must name it). */
  readonly name: string;
  /** The recorded adapter's identity (the facts the unit reads back). */
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
  /** The recorded limits (the law the create and dispatch checks run against). */
  readonly maxBufferSize: number;
  readonly maxStorageBufferBindingSize: number;
  readonly maxComputeWorkgroupsPerDimension: number;
  /** The recorded feature names. */
  readonly features: readonly string[];
  /** The call counter: the stream commands consumed so far (the position every error carries). */
  callCounter(): number;
  /** The live resources the device still holds (buffers, textures, modules, pipelines, encoders, command buffers together). */
  liveResources(): number;
  // -- resources (creates are stream commands; destroys are ownership)
  createBuffer(size: number, usage: number): number;
  destroyBuffer(id: number): number;
  createTexture(w: number, h: number, usage: number): number;
  destroyTexture(id: number): number;
  createShaderModule(src: string): number;
  createComputePipeline(module: number): number;
  // -- the stream
  writeBuffer(buffer: number, offset: number, data: Uint8Array): number;
  createEncoder(): number;
  copyBufferToBuffer(enc: number, src: number, srcOffset: number, dst: number, dstOffset: number, size: number): number;
  copyBufferToTexture(enc: number, src: number, srcOffset: number, bytesPerRow: number, rowsPerImage: number, dst: number, w: number, h: number): number;
  copyTextureToBuffer(enc: number, src: number, dst: number, dstOffset: number, bytesPerRow: number, rowsPerImage: number, w: number, h: number): number;
  beginComputePass(enc: number): number;
  setPipeline(enc: number, pipeline: number): number;
  dispatchWorkgroups(enc: number, x: number, y: number, z: number): number;
  endComputePass(enc: number): number;
  /** Finish the encoder: the answer is its encoded-command count; the id moves to the command-buffer set. */
  finishEncoder(enc: number): number;
  /** Submit one encoded stream: the count the finish answered must match the recording's submit marker. */
  queueSubmit(cb: number): number;
  // -- the mapping (state beside the stream)
  mapBuffer(buffer: number, mode: number): number;
  getMappedRange(buffer: number, offset: number, dst: Uint8Array): number;
  unmap(buffer: number): number;
  /**
   * Release the device's whole registry — every live resource with it;
   * the group calls it when the device's handle closes. Idempotent, and
   * the device is never driven again afterwards.
   */
  close(): void;
}

/**
 * The deterministic replay device over one transcript: the reference
 * implementation the recorded pins speak for. Built fresh per create, so
 * a recreated name re-arms the transcript's command stream from the top —
 * the same program shape replays identically every run.
 */
export class WebgpuReplay implements WebgpuDevice {
  readonly name: string;
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
  readonly maxBufferSize: number;
  readonly maxStorageBufferBindingSize: number;
  readonly maxComputeWorkgroupsPerDimension: number;
  readonly features: readonly string[];
  private readonly transcript: WebgpuTranscript;
  /** The cursor: the next unconsumed recorded command (the strict-order law). */
  private cursor = 0;
  /** The call counter: stream commands consumed so far (the error position). */
  private counter = 0;
  private readonly buffers = new Map<number, BufferState>();
  private readonly textures = new Map<number, TextureState>();
  private readonly modules = new Set<number>();
  private readonly pipelines = new Set<number>();
  private readonly encoders = new Map<number, EncoderState>();
  /** The finished streams: encoder id -> its encoded-command count. */
  private readonly commandBuffers = new Map<number, number>();

  constructor(transcript: WebgpuTranscript) {
    this.transcript = transcript;
    this.name = transcript.name;
    this.vendor = transcript.vendor;
    this.architecture = transcript.architecture;
    this.device = transcript.device;
    this.description = transcript.description;
    this.maxBufferSize = transcript.maxBufferSize;
    this.maxStorageBufferBindingSize = transcript.maxStorageBufferBindingSize;
    this.maxComputeWorkgroupsPerDimension = transcript.maxComputeWorkgroupsPerDimension;
    this.features = transcript.features;
  }

  callCounter(): number {
    return this.counter;
  }

  liveResources(): number {
    return (
      this.buffers.size + this.textures.size + this.modules.size + this.pipelines.size +
      this.encoders.size + this.commandBuffers.size
    );
  }

  /**
   * The strict-order stream PEEK: the recording's next unconsumed command
   * must carry `name`, the arguments the caller's equality checks, and
   * (for a data-carrying call) the byte-equal data — WITHOUT consuming it.
   * A caller whose only refusal sources are the peek itself commits right
   * after (`commit`); a caller with recording-shaped checks after the
   * peek (a dispatch whose recorded outputs name a destroyed buffer)
   * validates first and commits only once everything passed — the
   * move-nothing law: a refused call consumes nothing, so the recorded
   * command made next matches.
   */
  private peek(name: string, equal: (rec: RecordedWebgpuCommand) => boolean, data?: Uint8Array): RecordedWebgpuCommand | undefined {
    if (this.cursor >= this.transcript.commands.length) return undefined;
    const rec = this.transcript.commands[this.cursor]!;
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
  private match(name: string, equal: (rec: RecordedWebgpuCommand) => boolean, data?: Uint8Array): RecordedWebgpuCommand | undefined {
    const rec = this.peek(name, equal, data);
    if (rec !== undefined) this.commit();
    return rec;
  }

  // -- resources

  createBuffer(size: number, usage: number): number {
    if (!Number.isSafeInteger(size) || size < 1 || size > this.maxBufferSize) return WEBGPU_EINVAL;
    if (!legalUsage(usage, WEBGPU_BUFFER_USAGES)) return WEBGPU_EINVAL;
    const rec = this.match("createBuffer", (r) => r.args.length === 2 && r.args[0] === size && r.args[1] === usage);
    if (rec === undefined) return WEBGPU_EIO;
    const id = rec.ret!;
    this.buffers.set(id, { size, usage, bytes: new Uint8Array(size), mapped: false });
    return id;
  }

  destroyBuffer(id: number): number {
    return this.buffers.delete(id) ? 0 : WEBGPU_EBADF;
  }

  createTexture(w: number, h: number, usage: number): number {
    if (!legalCount(w, 1, WEBGPU_MAX_TEXTURE_SIDE) || !legalCount(h, 1, WEBGPU_MAX_TEXTURE_SIDE)) return WEBGPU_EINVAL;
    if (w * h > WEBGPU_MAX_TEXTURE_AREA) return WEBGPU_EINVAL;
    if (!legalUsage(usage, WEBGPU_TEXTURE_USAGES)) return WEBGPU_EINVAL;
    const rec = this.match("createTexture", (r) => r.args.length === 3 && r.args[0] === w && r.args[1] === h && r.args[2] === usage);
    if (rec === undefined) return WEBGPU_EIO;
    const id = rec.ret!;
    this.textures.set(id, { w, h, usage, bytes: new Uint8Array(w * h * WEBGPU_TEXEL_BYTES) });
    return id;
  }

  destroyTexture(id: number): number {
    return this.textures.delete(id) ? 0 : WEBGPU_EBADF;
  }

  createShaderModule(src: string): number {
    const rec = this.match("createShaderModule", (r) => r.src === src);
    if (rec === undefined) return WEBGPU_EIO;
    const id = rec.ret!;
    this.modules.add(id);
    return id;
  }

  createComputePipeline(module: number): number {
    if (!this.modules.has(module)) return WEBGPU_EBADF;
    const rec = this.match("createComputePipeline", (r) => r.args.length === 1 && r.args[0] === module);
    if (rec === undefined) return WEBGPU_EIO;
    const id = rec.ret!;
    this.pipelines.add(id);
    return id;
  }

  // -- the stream

  writeBuffer(buffer: number, offset: number, data: Uint8Array): number {
    const b = this.buffers.get(buffer);
    if (b === undefined) return WEBGPU_EBADF;
    if (!carriesUsage(b.usage, WEBGPU_USAGE_COPY_DST)) return WEBGPU_EINVAL;
    if (!Number.isSafeInteger(offset) || offset < 0) return WEBGPU_EINVAL;
    if (data.length === 0) return WEBGPU_EINVAL;
    if (offset + data.length > b.size) return WEBGPU_EINVAL;
    const rec = this.match("queueWriteBuffer", (r) => r.args.length === 2 && r.args[0] === buffer && r.args[1] === offset, data);
    if (rec === undefined) return WEBGPU_EIO;
    b.bytes.set(data, offset);
    return 0;
  }

  createEncoder(): number {
    const rec = this.match("createEncoder", () => true);
    if (rec === undefined) return WEBGPU_EIO;
    const id = rec.ret!;
    this.encoders.set(id, { count: 0, passOpen: false, pipeline: undefined });
    return id;
  }

  copyBufferToBuffer(enc: number, src: number, srcOffset: number, dst: number, dstOffset: number, size: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return WEBGPU_EBADF;
    const s = this.buffers.get(src);
    const d = this.buffers.get(dst);
    if (s === undefined || d === undefined) return WEBGPU_EBADF;
    if (!carriesUsage(s.usage, WEBGPU_USAGE_COPY_SRC) || !carriesUsage(d.usage, WEBGPU_USAGE_COPY_DST)) return WEBGPU_EINVAL;
    if (!Number.isSafeInteger(srcOffset) || !Number.isSafeInteger(dstOffset) || !Number.isSafeInteger(size)) return WEBGPU_EINVAL;
    // The copy rides 4-byte words (the storage types' own width); a
    // copy whose block leaves its buffer, or overlaps itself, is the
    // invalid-request refusal.
    if (size < 4 || srcOffset % 4 !== 0 || dstOffset % 4 !== 0 || size % 4 !== 0) return WEBGPU_EINVAL;
    if (srcOffset + size > s.size || dstOffset + size > d.size) return WEBGPU_EINVAL;
    if (src === dst && srcOffset < dstOffset + size && dstOffset < srcOffset + size) return WEBGPU_EINVAL;
    const rec = this.match(
      "copyBufferToBuffer",
      (r) => r.args.length === 5 && r.args[0] === src && r.args[1] === srcOffset && r.args[2] === dst && r.args[3] === dstOffset && r.args[4] === size,
    );
    if (rec === undefined) return WEBGPU_EIO;
    encoder.count += 1;
    d.bytes.set(s.bytes.subarray(srcOffset, srcOffset + size), dstOffset);
    return 0;
  }

  copyBufferToTexture(enc: number, src: number, srcOffset: number, bytesPerRow: number, rowsPerImage: number, dst: number, w: number, h: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return WEBGPU_EBADF;
    const s = this.buffers.get(src);
    const d = this.textures.get(dst);
    if (s === undefined || d === undefined) return WEBGPU_EBADF;
    if (!carriesUsage(s.usage, WEBGPU_USAGE_COPY_SRC) || !carriesUsage(d.usage, WEBGPU_USAGE_COPY_DST)) return WEBGPU_EINVAL;
    const layout = this.checkLayout(s.size, srcOffset, bytesPerRow, rowsPerImage, w, h);
    if (layout !== 0) return layout;
    if (w > d.w || h > d.h) return WEBGPU_EINVAL;
    const rec = this.match(
      "copyBufferToTexture",
      (r) =>
        r.args.length === 7 && r.args[0] === src && r.args[1] === srcOffset && r.args[2] === bytesPerRow &&
        r.args[3] === rowsPerImage && r.args[4] === dst && r.args[5] === w && r.args[6] === h,
    );
    if (rec === undefined) return WEBGPU_EIO;
    encoder.count += 1;
    for (let row = 0; row < h; row++) {
      const at = srcOffset + row * bytesPerRow;
      d.bytes.set(s.bytes.subarray(at, at + w * WEBGPU_TEXEL_BYTES), row * w * WEBGPU_TEXEL_BYTES);
    }
    return 0;
  }

  copyTextureToBuffer(enc: number, src: number, dst: number, dstOffset: number, bytesPerRow: number, rowsPerImage: number, w: number, h: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return WEBGPU_EBADF;
    const s = this.textures.get(src);
    const d = this.buffers.get(dst);
    if (s === undefined || d === undefined) return WEBGPU_EBADF;
    if (!carriesUsage(s.usage, WEBGPU_USAGE_COPY_SRC) || !carriesUsage(d.usage, WEBGPU_USAGE_COPY_DST)) return WEBGPU_EINVAL;
    const layout = this.checkLayout(d.size, dstOffset, bytesPerRow, rowsPerImage, w, h);
    if (layout !== 0) return layout;
    if (w > s.w || h > s.h) return WEBGPU_EINVAL;
    const rec = this.match(
      "copyTextureToBuffer",
      (r) =>
        r.args.length === 7 && r.args[0] === src && r.args[1] === dst && r.args[2] === dstOffset &&
        r.args[3] === bytesPerRow && r.args[4] === rowsPerImage && r.args[5] === w && r.args[6] === h,
    );
    if (rec === undefined) return WEBGPU_EIO;
    encoder.count += 1;
    const need = layoutBytes(w, h, bytesPerRow);
    // The stated stride's padding reads as zeros — deterministic where
    // the real spec leaves it unspecified.
    d.bytes.fill(0, dstOffset, dstOffset + need);
    for (let row = 0; row < h; row++) {
      const from = row * w * WEBGPU_TEXEL_BYTES;
      d.bytes.set(s.bytes.subarray(from, from + w * WEBGPU_TEXEL_BYTES), dstOffset + row * bytesPerRow);
    }
    return 0;
  }

  /**
   * The stated layout law both copy directions run, checked against the
   * block's own buffer: the extent inside the law, the bytes-per-row
   * carrying the row (256-aligned when the copy carries more than one
   * row — the real spec's alignment law), the rows-per-image carrying
   * the extent, and the block fitting the buffer from its offset.
   */
  private checkLayout(bufferSize: number, offset: number, bytesPerRow: number, rowsPerImage: number, w: number, h: number): number {
    if (!legalCount(w, 1, WEBGPU_MAX_TEXTURE_SIDE) || !legalCount(h, 1, WEBGPU_MAX_TEXTURE_SIDE)) return WEBGPU_EINVAL;
    if (!Number.isSafeInteger(offset) || offset < 0) return WEBGPU_EINVAL;
    if (!Number.isSafeInteger(bytesPerRow) || bytesPerRow < w * WEBGPU_TEXEL_BYTES) return WEBGPU_EINVAL;
    if (h > 1 && bytesPerRow % WEBGPU_BYTES_PER_ROW_ALIGN !== 0) return WEBGPU_EINVAL;
    if (!Number.isSafeInteger(rowsPerImage) || rowsPerImage < h) return WEBGPU_EINVAL;
    if (offset + layoutBytes(w, h, bytesPerRow) > bufferSize) return WEBGPU_EINVAL;
    return 0;
  }

  beginComputePass(enc: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return WEBGPU_EBADF;
    if (encoder.passOpen) return WEBGPU_ESTATE;
    const rec = this.match("beginComputePass", () => true);
    if (rec === undefined) return WEBGPU_EIO;
    encoder.count += 1;
    encoder.passOpen = true;
    return 0;
  }

  setPipeline(enc: number, pipeline: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return WEBGPU_EBADF;
    if (!this.pipelines.has(pipeline)) return WEBGPU_EBADF;
    if (!encoder.passOpen) return WEBGPU_ESTATE;
    const rec = this.match("setPipeline", (r) => r.args.length === 1 && r.args[0] === pipeline);
    if (rec === undefined) return WEBGPU_EIO;
    encoder.count += 1;
    encoder.pipeline = pipeline;
    return 0;
  }

  dispatchWorkgroups(enc: number, x: number, y: number, z: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return WEBGPU_EBADF;
    if (!encoder.passOpen) return WEBGPU_ESTATE;
    if (encoder.pipeline === undefined || !this.pipelines.has(encoder.pipeline)) return WEBGPU_ESTATE;
    if (
      !legalCount(x, 1, this.maxComputeWorkgroupsPerDimension) ||
      !legalCount(y, 1, this.maxComputeWorkgroupsPerDimension) ||
      !legalCount(z, 1, this.maxComputeWorkgroupsPerDimension)
    ) {
      return WEBGPU_EINVAL;
    }
    const rec = this.peek(
      "dispatchWorkgroups",
      (r) => r.args.length === 3 && r.args[0] === x && r.args[1] === y && r.args[2] === z,
    );
    if (rec === undefined) return WEBGPU_EIO;
    // The recorded answers apply only to buffers the session still
    // holds, each carrying the storage usage — checked BEFORE the commit
    // (the peek/commit split): a refused dispatch consumes nothing, so
    // the recorded call made next matches.
    if (rec.outputs !== undefined) {
      for (const [id] of rec.outputs) {
        const b = this.buffers.get(id);
        if (b === undefined) return WEBGPU_EBADF;
        if (!carriesUsage(b.usage, WEBGPU_USAGE_STORAGE)) return WEBGPU_EINVAL;
      }
    }
    this.commit();
    encoder.count += 1;
    if (rec.outputs !== undefined) {
      for (const [id, bytes] of rec.outputs) {
        this.buffers.get(id)!.bytes.set(bytes, 0);
      }
    }
    return 0;
  }

  endComputePass(enc: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return WEBGPU_EBADF;
    if (!encoder.passOpen) return WEBGPU_ESTATE;
    const rec = this.match("endComputePass", () => true);
    if (rec === undefined) return WEBGPU_EIO;
    encoder.count += 1;
    encoder.passOpen = false;
    encoder.pipeline = undefined;
    return 0;
  }

  finishEncoder(enc: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return WEBGPU_EBADF;
    if (encoder.passOpen) return WEBGPU_ESTATE;
    const rec = this.match("finish", () => true);
    if (rec === undefined) return WEBGPU_EIO;
    this.encoders.delete(enc);
    this.commandBuffers.set(enc, encoder.count);
    return encoder.count;
  }

  queueSubmit(cb: number): number {
    const count = this.commandBuffers.get(cb);
    if (count === undefined) return WEBGPU_EBADF;
    const rec = this.match("submit", (r) => r.args.length === 1 && r.args[0] === count);
    if (rec === undefined) return WEBGPU_EIO;
    this.commandBuffers.delete(cb);
    return 0;
  }

  // -- the mapping (state beside the stream: no cursor, no counter)

  mapBuffer(buffer: number, mode: number): number {
    const b = this.buffers.get(buffer);
    if (b === undefined) return WEBGPU_EBADF;
    if (mode !== WEBGPU_MAP_READ && mode !== WEBGPU_MAP_WRITE) return WEBGPU_EINVAL;
    if (mode === WEBGPU_MAP_WRITE) return WEBGPU_EINVAL; // the subset's mappings read
    if (!carriesUsage(b.usage, WEBGPU_USAGE_MAP_READ)) return WEBGPU_EINVAL;
    if (b.mapped) return WEBGPU_ESTATE;
    b.mapped = true;
    return 0;
  }

  getMappedRange(buffer: number, offset: number, dst: Uint8Array): number {
    const b = this.buffers.get(buffer);
    if (b === undefined) return WEBGPU_EBADF;
    if (!b.mapped) return WEBGPU_ESTATE;
    if (!Number.isSafeInteger(offset) || offset < 0) return WEBGPU_EINVAL;
    if (dst.length === 0) return WEBGPU_EINVAL;
    if (offset + dst.length > b.size) return WEBGPU_EINVAL;
    dst.set(b.bytes.subarray(offset, offset + dst.length));
    return dst.length;
  }

  unmap(buffer: number): number {
    const b = this.buffers.get(buffer);
    if (b === undefined) return WEBGPU_EBADF;
    if (!b.mapped) return WEBGPU_ESTATE;
    b.mapped = false;
    return 0;
  }

  close(): void {
    this.buffers.clear();
    this.textures.clear();
    this.modules.clear();
    this.pipelines.clear();
    this.encoders.clear();
    this.commandBuffers.clear();
  }
}

/** The bytes one `w` x `h` extent rides under `bytesPerRow` to the row: the last row unpadded — the stated layout law's own arithmetic. */
export function layoutBytes(w: number, h: number, bytesPerRow: number): number {
  return (h - 1) * bytesPerRow + w * WEBGPU_TEXEL_BYTES;
}

/**
 * The transcript parser: one fixture file's text into a `WebgpuTranscript`,
 * or the named refusal (the command, the slot, the reason). The stream
 * vocabulary is CLOSED — the exact command names the group answers, in the
 * order the methods spell — and the parser validates each command's
 * argument kinds, its resource references (an id must name a resource the
 * recording has already issued: a fixture can never reference a resource
 * its own stream never created), its data laws (the write's bytes non-empty
 * and never past the named buffer's recorded size; a dispatch's outputs
 * whole 4-byte words, never past the named buffer's recorded size) and its
 * answers (a create's id positive and never a re-issue of a live id, the
 * submit's count a non-negative integer).
 * `JSON.parse` and `TextDecoder` only — browser-safe.
 */
export function parseWebgpuTranscript(
  text: string,
): { ok: true; transcript: WebgpuTranscript } | { ok: false; error: string } {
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
  const rawAdapter = obj["adapter"];
  if (rawAdapter === null || typeof rawAdapter !== "object" || Array.isArray(rawAdapter)) {
    return { ok: false, error: "'adapter' must be an object" };
  }
  const adapter = rawAdapter as Record<string, unknown>;
  const adapterString = (key: string): string | undefined => {
    const v = adapter[key];
    return typeof v === "string" && v.length > 0 ? v : undefined;
  };
  const vendor = adapterString("vendor");
  const architecture = adapterString("architecture");
  const device = adapterString("device");
  const description = adapterString("description");
  if (vendor === undefined) return { ok: false, error: "'adapter.vendor' must be a non-empty string" };
  if (architecture === undefined) return { ok: false, error: "'adapter.architecture' must be a non-empty string" };
  if (device === undefined) return { ok: false, error: "'adapter.device' must be a non-empty string" };
  if (description === undefined) return { ok: false, error: "'adapter.description' must be a non-empty string" };
  const rawLimits = adapter["limits"];
  if (rawLimits === null || typeof rawLimits !== "object" || Array.isArray(rawLimits)) {
    return { ok: false, error: "'adapter.limits' must be an object" };
  }
  const limits = rawLimits as Record<string, unknown>;
  const limit = (key: string): number | undefined => {
    const v = limits[key];
    return typeof v === "number" && Number.isSafeInteger(v) && v >= 1 ? v : undefined;
  };
  const maxBufferSize = limit("maxBufferSize");
  const maxStorageBufferBindingSize = limit("maxStorageBufferBindingSize");
  const maxComputeWorkgroupsPerDimension = limit("maxComputeWorkgroupsPerDimension");
  if (maxBufferSize === undefined) return { ok: false, error: "'adapter.limits.maxBufferSize' must be a positive integer" };
  if (maxStorageBufferBindingSize === undefined) return { ok: false, error: "'adapter.limits.maxStorageBufferBindingSize' must be a positive integer" };
  if (maxComputeWorkgroupsPerDimension === undefined) return { ok: false, error: "'adapter.limits.maxComputeWorkgroupsPerDimension' must be a positive integer" };
  const rawFeatures = adapter["features"];
  if (!Array.isArray(rawFeatures)) return { ok: false, error: "'adapter.features' must be an array" };
  const features: string[] = [];
  for (let i = 0; i < rawFeatures.length; i++) {
    const v = rawFeatures[i];
    if (typeof v !== "string" || v.length === 0) return { ok: false, error: `adapter.features[${i}] must be a non-empty string` };
    if (!WEBGPU_FEATURE_NAMES.includes(v)) {
      return { ok: false, error: `adapter.features[${i}] must name a feature the group answers (${WEBGPU_FEATURE_NAMES.join(", ")})` };
    }
    features.push(v);
  }
  const rawCommands = obj["commands"];
  if (!Array.isArray(rawCommands)) return { ok: false, error: "'commands' must be an array" };
  const commands: RecordedWebgpuCommand[] = [];
  /** The ids each create kind has issued, per kind (an id may repeat across kinds, never within one). */
  const issued: Record<"buffer" | "texture" | "module" | "pipeline" | "encoder", Set<number>> = {
    buffer: new Set<number>(),
    texture: new Set<number>(),
    module: new Set<number>(),
    pipeline: new Set<number>(),
    encoder: new Set<number>(),
  };
  /** The recorded size and usage of each issued buffer — the data laws run against them. */
  const bufferShapes = new Map<number, { size: number; usage: number }>();
  for (let i = 0; i < rawCommands.length; i++) {
    const item = rawCommands[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `command ${i} must be an object` };
    }
    const bad = (why: string): { ok: false; error: string } => ({ ok: false, error: `command ${i} ${why}` });
    const rec = item as Record<string, unknown>;
    const callName = rec["command"];
    if (typeof callName !== "string") return bad("'command' must be a string");
    const schema = STREAM_COMMANDS.get(callName);
    if (schema === undefined) {
      return bad(`'${callName}' must name a stream command the rho_webgpu group answers (destroys and mapped reads are ownership and state, not the stream)`);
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
      if (!Number.isInteger(v)) return bad(`args[${slot}] must be an integer`);
      args.push(v);
    }
    // The resource references: an id names a resource the recording has
    // already issued.
    if (schema.res !== undefined) {
      for (const [slot, kind] of schema.res) {
        if (!issued[kind].has(args[slot]!)) {
          return bad(`args[${slot}] names ${kind} ${args[slot]}, which the recording has not issued`);
        }
      }
    }
    // The WGSL source.
    let src: string | undefined;
    if (schema.src) {
      const v = rec["src"];
      if (typeof v !== "string") return bad("'src' must be a string");
      src = v;
    }
    // The write's bytes.
    let data: Uint8Array | undefined;
    if (schema.data) {
      const v = rec["data"];
      const bytes = hexBytes(v);
      if (bytes === undefined) return bad("'data' must be hexadecimal bytes");
      if (bytes.length === 0) return bad("'data' must not be empty");
      const shape = bufferShapes.get(args[0]!);
      if (shape !== undefined && args[1]! + bytes.length > shape.size) {
        return bad(`'data' carries ${bytes.length} bytes at offset ${args[1]}, past buffer ${args[0]}'s recorded size ${shape.size}`);
      }
      data = bytes;
    }
    // The dispatch's recorded storage answers.
    let outputs: ReadonlyMap<number, Uint8Array> | undefined;
    if (schema.outputs) {
      const v = rec["outputs"];
      if (v === null || typeof v !== "object" || Array.isArray(v)) return bad("'outputs' must be an object keyed by buffer id");
      const map = new Map<number, Uint8Array>();
      for (const [key, hex] of Object.entries(v as Record<string, unknown>)) {
        const id = Number(key);
        if (!Number.isInteger(id) || id <= 0) return bad(`'outputs' key '${key}' must be a buffer id`);
        if (!issued.buffer.has(id)) {
          return bad(`'outputs' names buffer ${id}, which the recording has not issued`);
        }
        const shape = bufferShapes.get(id);
        if (shape !== undefined && (shape.usage & WEBGPU_USAGE_STORAGE) === 0) {
          return bad(`'outputs' names buffer ${id}, whose recorded usage carries no storage bit`);
        }
        const bytes = hexBytes(hex);
        if (bytes === undefined) return bad(`'outputs[${id}]' must be hexadecimal bytes`);
        if (bytes.length === 0) return bad(`'outputs[${id}]' must not be empty`);
        if (bytes.length % 4 !== 0) return bad(`'outputs[${id}]' must carry a whole number of 4-byte words`);
        if (shape !== undefined && bytes.length > shape.size) {
          return bad(`'outputs[${id}]' carries ${bytes.length} bytes, past the buffer's recorded size ${shape.size}`);
        }
        map.set(id, bytes);
      }
      if (map.size === 0) return bad("'outputs' must name at least one buffer");
      outputs = map;
    }
    // The creates' own stated laws, before the answer: the buffer's size
    // inside the recorded adapter's own limit and its usage inside the
    // buffer set, the texture's extent inside the texture law and its
    // usage inside the texture set.
    if (callName === "createBuffer") {
      if (!legalCount(args[0], 1, maxBufferSize)) {
        return bad(`args[0] must be an integer in 1..${maxBufferSize} (the recorded adapter's own limit)`);
      }
      if (!legalUsage(args[1]!, WEBGPU_BUFFER_USAGES)) return bad("args[1] must carry no bit outside the buffer usage set");
    }
    if (callName === "createTexture") {
      if (!legalCount(args[0], 1, WEBGPU_MAX_TEXTURE_SIDE) || !legalCount(args[1], 1, WEBGPU_MAX_TEXTURE_SIDE) || args[0]! * args[1]! > WEBGPU_MAX_TEXTURE_AREA) {
        return bad(`args must carry an extent inside the texture law (1..${WEBGPU_MAX_TEXTURE_SIDE} a side, 2^24 texels)`);
      }
      if (!legalUsage(args[2]!, WEBGPU_TEXTURE_USAGES)) return bad("args[2] must carry no bit outside the texture usage set");
    }
    if (callName === "submit") {
      if (!legalCount(args[0], 0, Number.MAX_SAFE_INTEGER)) return bad("args[0] must be a non-negative integer (the encoded-command count)");
    }
    // The recorded answer.
    let ret: number | undefined;
    if (schema.ret) {
      const v = rec["ret"];
      if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) return bad("'ret' must be a positive resource id");
      const kind =
        callName === "createBuffer" ? "buffer" :
        callName === "createTexture" ? "texture" :
        callName === "createShaderModule" ? "module" :
        callName === "createEncoder" ? "encoder" : "pipeline";
      if (issued[kind].has(v)) return bad(`'ret' answers ${kind} ${v}, which the recording has live already`);
      issued[kind].add(v);
      ret = v;
      if (callName === "createBuffer") {
        bufferShapes.set(v, { size: args[0]!, usage: args[1]! });
      }
    }
    commands.push({
      call: callName,
      args,
      ...(src !== undefined ? { src } : {}),
      ...(data !== undefined ? { data } : {}),
      ...(outputs !== undefined ? { outputs } : {}),
      ...(ret !== undefined ? { ret } : {}),
    });
  }
  return {
    ok: true,
    transcript: {
      name,
      vendor,
      architecture,
      device,
      description,
      maxBufferSize,
      maxStorageBufferBindingSize,
      maxComputeWorkgroupsPerDimension,
      features,
      commands,
    },
  };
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
 * matches, each with its argument schema — the argument count, the
 * resource slots (and the kind each names), whether the call carries the
 * WGSL source, the write's bytes, the dispatch's recorded outputs, and
 * what its `ret` must answer (a positive, not-live-yet resource id). The
 * destroys are absent by law — releases are ownership, not the stream;
 * the mapped reads are absent by law — state beside the stream.
 */
interface WebgpuCommandSchema {
  readonly args: number;
  readonly res?: readonly (readonly [number, "buffer" | "texture" | "module" | "pipeline" | "encoder"])[];
  readonly src?: boolean;
  readonly data?: boolean;
  readonly outputs?: boolean;
  readonly ret?: boolean;
}

const STREAM_COMMANDS = new Map<string, WebgpuCommandSchema>([
  ["createBuffer", { args: 2, ret: true }],
  ["createTexture", { args: 3, ret: true }],
  ["createShaderModule", { args: 0, src: true, ret: true }],
  ["createComputePipeline", { args: 1, res: [[0, "module"]], ret: true }],
  ["queueWriteBuffer", { args: 2, res: [[0, "buffer"]], data: true }],
  ["createEncoder", { args: 0, ret: true }],
  ["copyBufferToBuffer", { args: 5, res: [[0, "buffer"], [2, "buffer"]] }],
  ["copyBufferToTexture", { args: 7, res: [[0, "buffer"], [4, "texture"]] }],
  ["copyTextureToBuffer", { args: 7, res: [[0, "texture"], [1, "buffer"]] }],
  ["beginComputePass", { args: 0 }],
  ["setPipeline", { args: 1, res: [[0, "pipeline"]] }],
  ["dispatchWorkgroups", { args: 3, outputs: true }],
  ["endComputePass", { args: 0 }],
  ["finish", { args: 0 }],
  ["submit", { args: 1 }],
]);

/**
 * A device maker answers one device per accepted create; the group
 * applies the create law's sanity and state checks first and calls the
 * maker only for a well-formed request over a not-yet-created name.
 * `undefined` is the no-such-adapter answer (ENOENT — the recorded farm
 * carries no such fixture).
 */
export type WebgpuDeviceMaker = (name: string) => WebgpuDevice | undefined;

/** The maker over a transcript set: each create builds a fresh replay device. */
export function replayDeviceMakerForWebgpu(transcripts: readonly WebgpuTranscript[]): WebgpuDeviceMaker {
  const byName = new Map<string, WebgpuTranscript>();
  for (const t of transcripts) byName.set(t.name, t);
  return (name: string) => {
    const transcript = byName.get(name);
    return transcript === undefined ? undefined : new WebgpuReplay(transcript);
  };
}

/** The default maker: the empty recorded farm — every name answers no such adapter. */
export function emptyWebgpuDeviceMaker(): WebgpuDevice | undefined {
  return undefined;
}

/** The i64 boundary's conversion: a BigInt inside the safe-integer law as a number, undefined past it. */
function i64Number(v: unknown): number | undefined {
  if (typeof v === "bigint") {
    if (v > MAX_SAFE_I64 || v < -MAX_SAFE_I64) return undefined;
    return Number(v);
  }
  if (typeof v === "number" && Number.isSafeInteger(v)) return v;
  return undefined;
}

/**
 * The built-in WebGPU devices as the exact import-object binding the wasm
 * bytes in `wasm` declare — the law `rho run`, `rho test` and the site's
 * run paths apply: every FUNCTION import in the `rho_webgpu` namespace
 * binds the group's function under the field as the section spells it,
 * falling back to the plain name after the field's last `.` (an extern
 * declared in an imported file arrives qualified —
 * `webgpu.webgpuCreateHost` — and binds the plain one). Undefined when
 * the module declares no `rho_webgpu` function import at all, so a
 * non-webgpu module's host merges nothing and keeps the empty-import
 * default.
 *
 * `makeDevice` answers one device per accepted create; the default is the
 * empty recorded farm (every create refuses with ENOENT — a host without
 * transcripts still instantiates a webgpu module, and the refusal is the
 * documented no-such-adapter answer, not a missing import). A host with
 * recordings passes `replayDeviceMakerForWebgpu(loadWebgpuTranscripts(dir))`;
 * a real-WebGPU embedder passes its own maker.
 *
 * The devices are per-run state (handles, registries, cursors), so the
 * binding carries an `attach` hook beside its imports, exactly the
 * protocol `typedExternImports` runs: call it once the instance exists,
 * before any module code can run — `instantiateRho`'s `imports` option
 * does NOT call it for the caller, and neither does the CLI's raw merge;
 * every host that builds this group calls `attach` itself right after
 * instantiate. A group function that runs before its attach is the loud
 * internal error, never a silent wrong answer.
 */
export function rhoWebgpuGroupFor(
  wasm: Uint8Array<ArrayBufferLike>,
  makeDevice: WebgpuDeviceMaker = emptyWebgpuDeviceMaker,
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
    if (imp.kind === "function" && imp.module === RHO_WEBGPU_NAMESPACE) {
      wanted = true;
      break;
    }
  }
  if (!wanted) return undefined;

  // The per-run registries: handles count up from 1 and are never reused
  // inside a run, so a stale copy of a closed Dev value can never alias a
  // device a later create built. A close tombstones the call counter, so
  // an error on a closed handle is still positioned.
  const devices = new Map<number, WebgpuDevice>();
  const closedCounters = new Map<number, number>();
  /** Each open handle's fixture name, so its close frees exactly that name. */
  const handleNames = new Map<number, string>();
  let nextHandle = 1;
  let instance: WebAssembly.Instance | undefined;

  /** The module's memory views, fresh per call (a growth replaces the buffer). */
  const views = (): { view: DataView; bytes: Uint8Array } => {
    const memory = instance?.exports["memory"];
    if (!(memory instanceof WebAssembly.Memory)) {
      throw new Error("the module exports no memory — a webgpu exchange cannot cross");
    }
    const buffer = memory.buffer;
    return { view: new DataView(buffer), bytes: new Uint8Array(buffer) };
  };

  /** The live device for a handle, or undefined when the handle is dead. */
  const live = (handle: unknown): WebgpuDevice | undefined => {
    if (typeof handle !== "number" || !Number.isInteger(handle) || handle <= 0) return undefined;
    return devices.get(handle);
  };

  /** The decoder for a string parameter: length at +12, UTF-8 inline at +20. */
  const decoder = new TextDecoder("utf-8", { fatal: false });

  /** Read a string parameter under the raw boundary's header law, or undefined when out of law. */
  const readString = (p: unknown): string | undefined => {
    if (typeof p !== "number" || !Number.isInteger(p) || p < 0) return undefined;
    const { view, bytes: mem } = views();
    const ptr = p;
    const size = mem.byteLength;
    if (ptr + 24 > size) return undefined;
    const len = view.getUint32(ptr + 12, true);
    if (ptr + 20 + len > size) return undefined;
    return decoder.decode(mem.subarray(ptr + 20, ptr + 20 + len));
  };

  /** Read a Bytes parameter's payload under the raw boundary's header law, or undefined when out of law. */
  const readBytes = (p: unknown): Uint8Array | undefined => {
    if (typeof p !== "number" || !Number.isInteger(p) || p < 0) return undefined;
    const { view, bytes: mem } = views();
    const ptr = p;
    const size = mem.byteLength;
    if (ptr + 24 > size) return undefined;
    const len = view.getUint32(ptr + 12, true);
    const dataPtr = view.getUint32(ptr + 20, true);
    if (dataPtr + len > size) return undefined;
    return mem.subarray(dataPtr, dataPtr + len);
  };

  const group: Record<string, (...args: unknown[]) => unknown> = {
    webgpuCreateHost(namePtr: unknown): number {
      const name = readString(namePtr);
      if (name === undefined) return WEBGPU_EINVAL;
      const alreadyLive = [...handleNames.values()].some((open) => open === name);
      if (alreadyLive) return WEBGPU_EBUSY;
      const device = makeDevice(name);
      if (device === undefined) return WEBGPU_ENOENT;
      const handle = nextHandle;
      nextHandle += 1;
      devices.set(handle, device);
      handleNames.set(handle, name);
      return handle;
    },
    webgpuCloseHost(handle: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      closedCounters.set(handle as number, device.callCounter());
      device.close();
      devices.delete(handle as number);
      handleNames.delete(handle as number);
      return 0;
    },
    webgpuErrPosHost(handle: unknown): number {
      const device = live(handle);
      if (device !== undefined) return device.callCounter();
      const tombstone = closedCounters.get(handle as number);
      return tombstone === undefined ? 0 : tombstone;
    },
    webgpuIsLiveHost(handle: unknown): number {
      return live(handle) !== undefined ? 1 : 0;
    },
    webgpuAdapterFieldHost(handle: unknown, field: unknown, dstPtr: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      const value =
        field === WEBGPU_ADAPTER_VENDOR ? device.vendor :
        field === WEBGPU_ADAPTER_ARCHITECTURE ? device.architecture :
        field === WEBGPU_ADAPTER_DEVICE ? device.device :
        field === WEBGPU_ADAPTER_DESCRIPTION ? device.description :
        undefined;
      if (value === undefined) return WEBGPU_EINVAL;
      // The identity read fills the FRONT of the caller's `Bytes` and
      // answers the byte count — the dst law the mapped range keeps too:
      // the destination must hold the whole recorded string, never a clip.
      const encoded = ENCODER.encode(value);
      const { view, bytes: mem } = views();
      const p = dstPtr as number;
      if (typeof p !== "number" || !Number.isInteger(p) || p < 0) return WEBGPU_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return WEBGPU_EINVAL;
      const len = view.getUint32(p + 12, true);
      const dataPtrAt = view.getUint32(p + 20, true);
      if (len < encoded.length) return WEBGPU_EINVAL;
      if (dataPtrAt + encoded.length > size) return WEBGPU_EINVAL;
      mem.set(encoded, dataPtrAt);
      return encoded.length;
    },
    webgpuAdapterLimitHost(handle: unknown, which: unknown): unknown {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      const value =
        which === WEBGPU_LIMIT_MAX_BUFFER_SIZE ? device.maxBufferSize :
        which === WEBGPU_LIMIT_MAX_STORAGE_BINDING ? device.maxStorageBufferBindingSize :
        which === WEBGPU_LIMIT_MAX_WORKGROUPS ? device.maxComputeWorkgroupsPerDimension :
        undefined;
      if (value === undefined) return WEBGPU_EINVAL;
      return BigInt(value);
    },
    webgpuAdapterHasFeatureHost(handle: unknown, code: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      const feature = typeof code === "number" && Number.isInteger(code) && code >= 1 && code <= WEBGPU_FEATURE_NAMES.length
        ? WEBGPU_FEATURE_NAMES[code - 1]!
        : undefined;
      if (feature === undefined) return WEBGPU_EINVAL;
      return device.features.includes(feature) ? 1 : 0;
    },
    webgpuCreateBufferHost(handle: unknown, size: unknown, usage: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      const n = i64Number(size);
      if (n === undefined) return WEBGPU_EINVAL;
      return device.createBuffer(n, usage as number);
    },
    webgpuDestroyBufferHost(handle: unknown, id: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.destroyBuffer(id as number);
    },
    webgpuCreateTextureHost(handle: unknown, w: unknown, h: unknown, usage: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.createTexture(w as number, h as number, usage as number);
    },
    webgpuDestroyTextureHost(handle: unknown, id: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.destroyTexture(id as number);
    },
    webgpuCreateShaderModuleHost(handle: unknown, srcPtr: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      const src = readString(srcPtr);
      if (src === undefined) return WEBGPU_EINVAL;
      return device.createShaderModule(src);
    },
    webgpuCreateComputePipelineHost(handle: unknown, modId: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.createComputePipeline(modId as number);
    },
    webgpuQueueWriteBufferHost(handle: unknown, buffer: unknown, offset: unknown, dataPtr: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      const data = readBytes(dataPtr);
      if (data === undefined) return WEBGPU_EINVAL;
      const at = i64Number(offset);
      if (at === undefined) return WEBGPU_EINVAL;
      return device.writeBuffer(buffer as number, at, data);
    },
    webgpuCreateEncoderHost(handle: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.createEncoder();
    },
    webgpuCopyBufferToBufferHost(handle: unknown, enc: unknown, src: unknown, srcOff: unknown, dst: unknown, dstOff: unknown, size: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      const from = i64Number(srcOff);
      const to = i64Number(dstOff);
      const n = i64Number(size);
      if (from === undefined || to === undefined || n === undefined) return WEBGPU_EINVAL;
      return device.copyBufferToBuffer(enc as number, src as number, from, dst as number, to, n);
    },
    webgpuCopyBufferToTextureHost(handle: unknown, enc: unknown, src: unknown, srcOff: unknown, bytesPerRow: unknown, rowsPerImage: unknown, dst: unknown, w: unknown, h: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      const at = i64Number(srcOff);
      if (at === undefined) return WEBGPU_EINVAL;
      return device.copyBufferToTexture(
        enc as number, src as number, at, bytesPerRow as number, rowsPerImage as number, dst as number, w as number, h as number,
      );
    },
    webgpuCopyTextureToBufferHost(handle: unknown, enc: unknown, src: unknown, dst: unknown, dstOff: unknown, bytesPerRow: unknown, rowsPerImage: unknown, w: unknown, h: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      const at = i64Number(dstOff);
      if (at === undefined) return WEBGPU_EINVAL;
      return device.copyTextureToBuffer(
        enc as number, src as number, dst as number, at, bytesPerRow as number, rowsPerImage as number, w as number, h as number,
      );
    },
    webgpuBeginComputePassHost(handle: unknown, enc: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.beginComputePass(enc as number);
    },
    webgpuSetPipelineHost(handle: unknown, enc: unknown, pipeline: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.setPipeline(enc as number, pipeline as number);
    },
    webgpuDispatchWorkgroupsHost(handle: unknown, enc: unknown, x: unknown, y: unknown, z: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.dispatchWorkgroups(enc as number, x as number, y as number, z as number);
    },
    webgpuEndComputePassHost(handle: unknown, enc: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.endComputePass(enc as number);
    },
    webgpuFinishEncoderHost(handle: unknown, enc: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.finishEncoder(enc as number);
    },
    webgpuQueueSubmitHost(handle: unknown, cb: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.queueSubmit(cb as number);
    },
    webgpuMapBufferHost(handle: unknown, buffer: unknown, mode: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.mapBuffer(buffer as number, mode as number);
    },
    webgpuGetMappedRangeHost(handle: unknown, buffer: unknown, offset: unknown, dstPtr: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      const at = i64Number(offset);
      if (at === undefined) return WEBGPU_EINVAL;
      // The no-silent-clip law: the destination must hold the whole ask
      // before any byte moves — a module that sizes short gets the
      // refused-call answer, never a clip.
      const { view, bytes: mem } = views();
      const p = dstPtr as number;
      if (typeof p !== "number" || !Number.isInteger(p) || p < 0) return WEBGPU_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return WEBGPU_EINVAL;
      const len = view.getUint32(p + 12, true);
      const dataPtrAt = view.getUint32(p + 20, true);
      if (len <= 0) return WEBGPU_EINVAL;
      if (dataPtrAt + len > size) return WEBGPU_EINVAL;
      return device.getMappedRange(buffer as number, at, mem.subarray(dataPtrAt, dataPtrAt + len));
    },
    webgpuUnmapHost(handle: unknown, buffer: unknown): number {
      const device = live(handle);
      if (device === undefined) return WEBGPU_EBADF;
      return device.unmap(buffer as number);
    },
  };

  // Bind every declared import under the field spelling the section carries
  // (exact first, then the plain name after the last dot). A declared name
  // the table does not cover stays unbound — the engine's missing-import
  // error names it, the loud refusal every extern gives.
  const imports: WebAssembly.Imports = { [RHO_WEBGPU_NAMESPACE]: {} };
  const ns = imports[RHO_WEBGPU_NAMESPACE] as Record<string, ((...args: unknown[]) => unknown) | undefined>;
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== "function" || imp.module !== RHO_WEBGPU_NAMESPACE) continue;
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

/** The encoder for the recorded adapter's identity strings crossing into module memory. */
const ENCODER = new TextEncoder();
