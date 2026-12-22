/**
 * The host serial ports: the built-in `rho_serial` group std/serial wraps,
 * backed by a deterministic replay engine over recorded transcripts — the
 * smallest host binding, chosen to establish the recorded-data pattern the
 * remaining host bindings follow. The canvas' precedent, one namespace
 * over: the group is NOT something the compiler builds into every module —
 * only a source whose reachable externs name `rho_serial` carries the
 * import, and a host binds the group exactly when the module declares it
 * (`rhoSerialGroupFor`), so a program that never opens a port instantiates
 * with no serial group at all.
 *
 * THE TWO ENGINE KINDS. A device maker answers one device per accepted
 * `serialOpenHost` call; the group is device-agnostic and speaks the
 * exchange law through the `SerialDevice` interface:
 *
 * - `SerialReplay` — the deterministic reference this file implements: a
 *   port over one RECORDED transcript (a path, its line settings and the
 *   request/response exchanges a real link carried, captured as hex in the
 *   JSON fixture format `parseSerialTranscript` parses). Writes advance
 *   through the recorded requests by prefix matching; a completed request
 *   queues its recorded response for reading. No hardware, no wall clock,
 *   no OS anywhere — the replays are exact and timing-independent by
 *   construction, which is what makes CI run them.
 * - A real-serial embedder passes a maker that answers devices over the
 *   platform's ports (the Web Serial API in a browser, `node-serialport`
 *   on a desk). A real port's timing is its own opinion; the recorded pins
 *   in the repository speak for the replay engine only, and its answers
 *   are the contract a real device must meet byte for byte.
 *
 * THE EXCHANGE LAW (the replay's whole semantics, timing-independent).
 * Each exchange is one request frame and one response frame, plus the
 * signal lines the exchange was captured under. A port accumulates the
 * bytes written since the last completed exchange into its request buffer
 * and keeps, among the transcript's not-yet-consumed exchanges, those
 * whose request still carries that buffer as a prefix AND whose recorded
 * line requirements all equal the port's current lines (a recorded line
 * the exchange does not name is not checked). A write that keeps at least
 * one candidate succeeds (the answer is the byte count written); when a
 * candidate's request EQUALS the buffer the exchange completes — the first
 * such in transcript order — its response joins the read queue and the
 * buffer empties. A write that leaves no candidate is refused with EIO and
 * moves nothing (the buffer keeps its bytes; reopening the port is the
 * reset). A read drains the queued responses in order, up to the ask;
 * with nothing queued it answers EWOULDBLOCK — a replayed device has no
 * "wait", so a read ahead of its exchange refuses rather than blocks.
 *
 * THE ERROR SURFACE — where this binding differs from the canvas and
 * audio groups' silent-refusal law. Every refused call answers a negative
 * OS condition code the unit maps onto its positioned `SerialErr`:
 * `ENOENT` (no transcript carries the path — "no such device"), `EBUSY`
 * (the path is already open), `EBADF` (every call on a closed or
 * never-opened handle — "port not open", closing twice included),
 * `EINVAL` (an out-of-law open request, a settings mismatch with the
 * recorded link, a negative or oversized read), `EIO` (the bytes written
 * match no recorded exchange) and `EWOULDBLOCK` (a read with nothing
 * queued). Each port also carries an EXCHANGE COUNTER — the bytes that
 * have crossed it, writes plus reads — and the group answers it through
 * `serialErrPosHost`, so the unit positions every error at the exchange
 * point the refused call sat at; a refused call consumes nothing and moves
 * no counter. Closing tombstones the counter, so a read after an explicit
 * close is still positioned.
 *
 * THE RAW BOUNDARY. The group binds the raw import law, not the typed
 * convenience layer: a `Bytes` parameter arrives as the heap object's
 * pointer (length in the header at +12, payload behind the data pointer at
 * +20 — see wasm/abiwrappers.ts), a `string` parameter as the object's
 * pointer with the UTF-8 payload INLINE at +20, and the device touches
 * that memory only during the call — a `write` source is read during the
 * call, a `read` destination is filled during the call, no host-side
 * allocation on either path, and the view dies with the call. Every read
 * and write is bounds-checked against the memory's current size before any
 * byte moves — a module that lies about a length or a pointer gets the
 * refused-call answer, never a host-side RangeError escaping into the
 * module call.
 *
 * THE TRANSCRIPT FORMAT (the JSON one fixture file carries; the CLI's
 * `--serial-transcripts <dir>` loads every `.json` file in the directory
 * through `parseSerialTranscript`):
 *
 * ```json
 * {
 *   "path": "/dev/tty.replay-sensor",
 *   "baud": 9600, "dataBits": 8, "stopBits": 1,
 *   "parity": "none", "flowControl": "none",
 *   "exchanges": [
 *     { "request": "0a0410", "response": "0a00" },
 *     { "request": "0a07", "response": "0a00", "dtr": true }
 *   ]
 * }
 * ```
 *
 * `path` is the exact string a program opens (the recorded device node);
 * the line settings record what the link ran at, and an open request whose
 * settings differ is refused with EINVAL — the recorded device answers
 * only its recorded line. Byte strings are hexadecimal, whitespace
 * allowed between pairs; `parity` spells none/even/odd and `flowControl`
 * none/hardware. An exchange's `dtr`/`rts`/`break` (spelled `brk` in the
 * rho surface) record the lines asserted (`true`) or de-asserted
 * (`false`) at capture; an absent line is not checked.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

/**
 * The wasm import namespace rho's host serial ports ride: `rho_serial`,
 * the (module, field) pairs the std/serial unit's extern declarations
 * spell.
 */
export const RHO_SERIAL_NAMESPACE = "rho_serial";

/**
 * The open-request law every host honors, as the group checks it: a baud
 * at or below zero, a data-bits value outside 7..8, a stop-bits value
 * outside 1..2, a parity outside 0..2 or a flow-control outside 0..1 is
 * refused with EINVAL before any lookup — the request shapes no real
 * UART accepts.
 */
export const SERIAL_MIN_BAUD = 1;

/** The line-settings codes the std/serial `Parity` enum's order spells. */
export const PARITY_NONE = 0;
export const PARITY_EVEN = 1;
export const PARITY_ODD = 2;

/** The flow-control codes the std/serial `Flow` enum's order spells. */
export const FLOW_NONE = 0;
export const FLOW_HARDWARE = 1;

/**
 * The OS condition codes a device's calls answer: negatives, so a count
 * (bytes written, bytes read, the packed line bits) and a refusal never
 * collide. The std/serial unit maps them onto its `SerialErr` variants —
 * the messages name the conditions ("no such device", "device or resource
 * busy", "port not open", "invalid argument", "input/output error",
 * "would block"), never the numbers.
 */
export const SERIAL_ENOENT = -1;
export const SERIAL_EBUSY = -2;
export const SERIAL_EBADF = -3;
export const SERIAL_EINVAL = -4;
export const SERIAL_EIO = -5;
export const SERIAL_EWOULDBLOCK = -6;

/** One recorded exchange: the request and response frames as they crossed the wire, plus the lines at capture. */
export interface SerialExchange {
  /** The request frame's exact bytes (framing included). */
  request: Uint8Array;
  /** The response frame's exact bytes (framing included), queued on completion. */
  response: Uint8Array;
  /** The DTR line at capture; absent = not checked. */
  dtr?: boolean;
  /** The RTS line at capture; absent = not checked. */
  rts?: boolean;
  /** The break condition at capture; absent = not checked. */
  brk?: boolean;
}

/** One recorded device: the path a program opens, its line settings, and the exchanges the link carried. */
export interface SerialTranscript {
  /** The exact path string a program's open names. */
  readonly path: string;
  readonly baud: number;
  readonly dataBits: number;
  readonly stopBits: number;
  /** A parity code: 0 none, 1 even, 2 odd. */
  readonly parity: number;
  /** A flow-control code: 0 none, 1 hardware. */
  readonly flow: number;
  readonly exchanges: readonly SerialExchange[];
}

/** The line settings one open request names, as the group checks and the device reports them. */
export interface SerialSettings {
  readonly baud: number;
  readonly dataBits: number;
  readonly stopBits: number;
  readonly parity: number;
  readonly flow: number;
}

/**
 * One open serial port as the device maker answers it: the exchange law's
 * eight calls. Every method may assume the group already checked the
 * handle's liveness; the answers are byte counts, packed bits, 0 for an
 * accepted state change, or a negative OS condition code — never a throw.
 */
export interface SerialDevice {
  /** The line settings the device was recorded at (the open request must match). */
  readonly settings: SerialSettings;
  /** The exchange counter: bytes written plus bytes read so far. */
  exchangeCounter(): number;
  /** Write bytes per the exchange law: the count, or a negative OS code. */
  write(data: Uint8Array): number;
  /** Read up to `max` queued bytes into `dst` (which the caller sized): the count, or a negative OS code. */
  read(dst: Uint8Array, max: number): number;
  /** Assert or de-assert the three lines; 0 on success (always). */
  setSignals(dtr: boolean, rts: boolean, brk: boolean): number;
  /** The lines, packed: bit 0 DTR, bit 1 RTS, bit 2 break. */
  signals(): number;
  /** Release the port's buffers; the group calls it when the handle closes. */
  close(): void;
}

/**
 * The deterministic replay device over one transcript: the reference
 * implementation the recorded pins speak for. Built fresh per open, so a
 * reopened path re-arms the transcript's exchanges from the start — the
 * same program shape replays identically every run.
 */
export class SerialReplay implements SerialDevice {
  readonly settings: SerialSettings;
  private readonly transcript: SerialTranscript;
  /** Per-exchange consumed flags, transcript order. */
  private readonly consumed: boolean[];
  /** The request bytes accumulated since the last completed exchange. */
  private pending: number[] = [];
  /** Response bytes queued by completed exchanges, in completion order. */
  private queued: number[] = [];
  private dtr = false;
  private rts = false;
  private brk = false;
  private counter = 0;

  constructor(transcript: SerialTranscript) {
    this.transcript = transcript;
    this.settings = {
      baud: transcript.baud,
      dataBits: transcript.dataBits,
      stopBits: transcript.stopBits,
      parity: transcript.parity,
      flow: transcript.flow,
    };
    this.consumed = transcript.exchanges.map(() => false);
  }

  exchangeCounter(): number {
    return this.counter;
  }

  write(data: Uint8Array): number {
    if (data.length === 0) return 0;
    const next = [...this.pending, ...data];
    // The candidates: not yet consumed, lines matching, request carrying
    // the accumulated buffer as a prefix.
    let complete = -1;
    for (let i = 0; i < this.transcript.exchanges.length; i++) {
      if (this.consumed[i]) continue;
      const ex = this.transcript.exchanges[i]!;
      if (!this.linesMatch(ex)) continue;
      if (!startsWith(ex.request, next)) continue;
      if (ex.request.length === next.length) {
        complete = i;
        break; // completion wins: the first exact match in transcript order
      }
    }
    if (complete >= 0) {
      const ex = this.transcript.exchanges[complete]!;
      this.consumed[complete] = true;
      for (const b of ex.response) this.queued.push(b);
      this.pending = [];
    } else {
      // Proper-prefix progress needs at least one live candidate; the
      // refusal moves nothing (the buffer keeps its bytes, the counter
      // stays), so the only recovery is reopening the port.
      let anyCandidate = false;
      for (let i = 0; i < this.transcript.exchanges.length; i++) {
        if (this.consumed[i]) continue;
        const ex = this.transcript.exchanges[i]!;
        if (this.linesMatch(ex) && startsWith(ex.request, next)) {
          anyCandidate = true;
          break;
        }
      }
      if (!anyCandidate) return SERIAL_EIO;
      this.pending = next;
    }
    this.counter += data.length;
    return data.length;
  }

  read(dst: Uint8Array, max: number): number {
    const n = Math.min(max, this.queued.length);
    for (let i = 0; i < n; i++) dst[i] = this.queued[i]!;
    if (n > 0) {
      this.queued.splice(0, n);
      this.counter += n;
    }
    return n > 0 ? n : SERIAL_EWOULDBLOCK;
  }

  setSignals(dtr: boolean, rts: boolean, brk: boolean): number {
    this.dtr = dtr;
    this.rts = rts;
    this.brk = brk;
    return 0;
  }

  signals(): number {
    return (this.dtr ? 1 : 0) | (this.rts ? 2 : 0) | (this.brk ? 4 : 0);
  }

  close(): void {
    this.pending = [];
    this.queued = [];
  }

  /** True when the exchange's recorded lines all equal the port's current lines. */
  private linesMatch(ex: SerialExchange): boolean {
    if (ex.dtr !== undefined && ex.dtr !== this.dtr) return false;
    if (ex.rts !== undefined && ex.rts !== this.rts) return false;
    if (ex.brk !== undefined && ex.brk !== this.brk) return false;
    return true;
  }
}

/** True when `xs` carries `head` as a prefix (an empty head always). */
function startsWith(xs: Uint8Array, head: number[]): boolean {
  if (head.length > xs.length) return false;
  for (let i = 0; i < head.length; i++) {
    if (xs[i] !== head[i]) return false;
  }
  return true;
}

/**
 * The transcript parser: one fixture file's text into a
 * `SerialTranscript`, or the named refusal (the file, the key, the
 * reason). Byte strings are hexadecimal with optional whitespace between
 * pairs — an odd digit count, a non-hex character, a missing path or a
 * negative setting is a parse error, never a half-parsed transcript.
 * `JSON.parse` and `TextDecoder` only — browser-safe.
 */
export function parseSerialTranscript(
  text: string,
): { ok: true; transcript: SerialTranscript } | { ok: false; error: string } {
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
  const path = obj["path"];
  if (typeof path !== "string" || path.length === 0) {
    return { ok: false, error: "'path' must be a non-empty string" };
  }
  const numberKey = (key: string): number | undefined => {
    const v = obj[key];
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) return v;
    return undefined;
  };
  const parityName = (v: unknown): number | undefined => {
    if (v === "none") return PARITY_NONE;
    if (v === "even") return PARITY_EVEN;
    if (v === "odd") return PARITY_ODD;
    return undefined;
  };
  const flowName = (v: unknown): number | undefined => {
    if (v === "none") return FLOW_NONE;
    if (v === "hardware") return FLOW_HARDWARE;
    return undefined;
  };
  const parity = obj["parity"] === undefined ? PARITY_NONE : parityName(obj["parity"]);
  const flow = obj["flowControl"] === undefined ? FLOW_NONE : flowName(obj["flowControl"]);
  const baud = numberKey("baud");
  const dataBits = obj["dataBits"] === undefined ? 8 : numberKey("dataBits");
  const stopBits = obj["stopBits"] === undefined ? 1 : numberKey("stopBits");
  if (baud === undefined || baud <= 0) return { ok: false, error: "'baud' must be a positive integer" };
  if (dataBits === undefined || (dataBits !== 7 && dataBits !== 8)) {
    return { ok: false, error: "'dataBits' must be 7 or 8" };
  }
  if (stopBits === undefined || (stopBits !== 1 && stopBits !== 2)) {
    return { ok: false, error: "'stopBits' must be 1 or 2" };
  }
  if (parity === undefined) return { ok: false, error: "'parity' must be none, even or odd" };
  if (flow === undefined) return { ok: false, error: "'flowControl' must be none or hardware" };
  const rawExchanges = obj["exchanges"];
  if (!Array.isArray(rawExchanges)) return { ok: false, error: "'exchanges' must be an array" };
  const exchanges: SerialExchange[] = [];
  for (let i = 0; i < rawExchanges.length; i++) {
    const item = rawExchanges[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `exchange ${i} must be an object` };
    }
    const ex = item as Record<string, unknown>;
    const request = hexBytes(ex["request"]);
    const response = hexBytes(ex["response"]);
    if (request === undefined) return { ok: false, error: `exchange ${i} 'request' must be hexadecimal bytes` };
    if (response === undefined) return { ok: false, error: `exchange ${i} 'response' must be hexadecimal bytes` };
    if (request.length === 0) return { ok: false, error: `exchange ${i} 'request' must not be empty` };
    if (response.length === 0) return { ok: false, error: `exchange ${i} 'response' must not be empty` };
    for (const key of ["dtr", "rts", "brk"] as const) {
      const v = ex[key];
      if (v !== undefined && typeof v !== "boolean") {
        return { ok: false, error: `exchange ${i} '${key}' must be a boolean` };
      }
    }
    exchanges.push({
      request,
      response,
      ...(ex["dtr"] !== undefined ? { dtr: ex["dtr"] as boolean } : {}),
      ...(ex["rts"] !== undefined ? { rts: ex["rts"] as boolean } : {}),
      ...(ex["brk"] !== undefined ? { brk: ex["brk"] as boolean } : {}),
    });
  }
  return {
    ok: true,
    transcript: { path, baud, dataBits, stopBits, parity, flow, exchanges },
  };
}

/** Decode a fixture's hex byte string (whitespace between pairs allowed), or undefined on any non-pair. An empty string is the empty array — the exchange's own non-empty law refuses it. */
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
 * A device maker answers one device per accepted open; the group applies
 * the open law's sanity and state checks first and calls the maker only
 * for a well-formed request over a not-yet-open path. `undefined` is the
 * no-such-device answer (ENOENT — the recorded farm carries no such path).
 */
export type SerialDeviceMaker = (path: string) => SerialDevice | undefined;

/** The maker over a transcript set: each open builds a fresh replay device. */
export function replayDeviceMaker(transcripts: readonly SerialTranscript[]): SerialDeviceMaker {
  const byPath = new Map<string, SerialTranscript>();
  for (const t of transcripts) byPath.set(t.path, t);
  return (path: string) => {
    const transcript = byPath.get(path);
    return transcript === undefined ? undefined : new SerialReplay(transcript);
  };
}

/** The default maker: the empty recorded farm — every path answers no such device. */
export function emptyDeviceMaker(): SerialDevice | undefined {
  return undefined;
}

/**
 * True when an open request's line settings are inside the request law:
 * the bounds SERIAL_MIN_BAUD and the parity/flow code ranges spell.
 */
export function legalOpenRequest(settings: SerialSettings): boolean {
  return (
    Number.isInteger(settings.baud) &&
    settings.baud >= SERIAL_MIN_BAUD &&
    (settings.dataBits === 7 || settings.dataBits === 8) &&
    (settings.stopBits === 1 || settings.stopBits === 2) &&
    Number.isInteger(settings.parity) &&
    settings.parity >= PARITY_NONE &&
    settings.parity <= PARITY_ODD &&
    Number.isInteger(settings.flow) &&
    settings.flow >= FLOW_NONE &&
    settings.flow <= FLOW_HARDWARE
  );
}

/** True when a request's settings equal the device's recorded line settings. */
function settingsMatch(request: SerialSettings, device: SerialSettings): boolean {
  return (
    request.baud === device.baud &&
    request.dataBits === device.dataBits &&
    request.stopBits === device.stopBits &&
    request.parity === device.parity &&
    request.flow === device.flow
  );
}

/**
 * The built-in serial ports as the exact import-object binding the wasm
 * bytes in `wasm` declare — the law `rho run`, `rho test` and the site's
 * run paths apply: every FUNCTION import in the `rho_serial` namespace
 * binds the group's function under the field as the section spells it,
 * falling back to the plain name after the field's last `.` (an extern
 * declared in an imported file arrives qualified — `serial.serialOpenHost`
 * — and binds the plain one). Undefined when the module declares no
 * `rho_serial` function import at all, so a non-serial module's host
 * merges nothing and keeps the empty-import default.
 *
 * `makeDevice` answers one device per accepted open; the default is the
 * empty recorded farm (every open refuses with ENOENT — a host without
 * transcripts still instantiates a serial module, and the refusal is the
 * documented no-such-device answer, not a missing import). A host with
 * recordings passes `replayDeviceMaker(loadSerialTranscripts(dir))`; a
 * real-serial embedder passes its own maker.
 *
 * The ports are per-run state (handles, buffers, exchange counters), so
 * the binding carries an `attach` hook beside its imports, exactly the
 * protocol `typedExternImports` runs: call it once the instance exists,
 * before any module code can run — `instantiateRho`'s `imports` option
 * does NOT call it for the caller, and neither does the CLI's raw merge;
 * every host that builds this group calls `attach` itself right after
 * instantiate. A group function that runs before its attach is the loud
 * internal error, never a silent wrong answer.
 */
export function rhoSerialGroupFor(
  wasm: Uint8Array<ArrayBufferLike>,
  makeDevice: SerialDeviceMaker = emptyDeviceMaker,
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
    if (imp.kind === "function" && imp.module === RHO_SERIAL_NAMESPACE) {
      wanted = true;
      break;
    }
  }
  if (!wanted) return undefined;

  // The per-run registries: handles count up from 1 and are never reused
  // inside a run, so a stale copy of a closed Port value can never alias a
  // port a later open created. A close tombstones the exchange counter, so
  // an error on a closed handle is still positioned.
  const ports = new Map<number, SerialDevice>();
  const closedCounters = new Map<number, number>();
  /** Each open handle's path, so its close frees exactly that path. */
  const handlePaths = new Map<number, string>();
  let nextHandle = 1;
  let instance: WebAssembly.Instance | undefined;

  /** The module's memory views, fresh per call (a growth replaces the buffer). */
  const views = (): { view: DataView; bytes: Uint8Array } => {
    const memory = instance?.exports["memory"];
    if (!(memory instanceof WebAssembly.Memory)) {
      throw new Error("the module exports no memory — a serial exchange cannot cross");
    }
    const buffer = memory.buffer;
    return { view: new DataView(buffer), bytes: new Uint8Array(buffer) };
  };

  /** The live device for a handle, or undefined when the handle is dead. */
  const live = (handle: number): SerialDevice | undefined => {
    if (!Number.isInteger(handle) || handle <= 0) return undefined;
    return ports.get(handle);
  };

  /** The decoder for a string parameter: length at +12, UTF-8 inline at +20. */
  const decoder = new TextDecoder("utf-8", { fatal: false });

  const group: Record<string, (...args: unknown[]) => unknown> = {
    serialOpenHost(pathPtr: unknown, baud: unknown, dataBits: unknown, stopBits: unknown, parity: unknown, flow: unknown): number {
      const request: SerialSettings = {
        baud: baud as number,
        dataBits: dataBits as number,
        stopBits: stopBits as number,
        parity: parity as number,
        flow: flow as number,
      };
      // The open law's order: the request's own sanity, then the path's
      // state, then the recorded farm's existence, then the settings
      // equality — each refusal the OS condition the step names.
      if (!legalOpenRequest(request)) return SERIAL_EINVAL;
      const { view, bytes: mem } = views();
      const p = pathPtr as number;
      if (!Number.isInteger(p) || p < 0) return SERIAL_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return SERIAL_EINVAL;
      const len = view.getUint32(p + 12, true);
      if (p + 24 + len > size) return SERIAL_EINVAL;
      const path = decoder.decode(mem.subarray(p + 24, p + 24 + len));
      const alreadyOpen = [...handlePaths.values()].some((open) => open === path);
      if (alreadyOpen) return SERIAL_EBUSY;
      const device = makeDevice(path);
      if (device === undefined) return SERIAL_ENOENT;
      if (!settingsMatch(request, device.settings)) {
        // The recorded link answers only its own line: the refusal
        // releases the device the same instant, so a refused open leaves
        // nothing behind (the canvas law, one namespace over).
        device.close();
        return SERIAL_EINVAL;
      }
      const handle = nextHandle;
      nextHandle += 1;
      ports.set(handle, device);
      handlePaths.set(handle, path);
      return handle;
    },
    serialCloseHost(handle: unknown): number {
      const h = handle as number;
      const device = live(h);
      if (device === undefined) return SERIAL_EBADF;
      closedCounters.set(h, device.exchangeCounter());
      device.close();
      ports.delete(h);
      handlePaths.delete(h);
      return 0;
    },
    serialWriteHost(handle: unknown, dataPtr: unknown): number {
      const device = live(handle as number);
      if (device === undefined) return SERIAL_EBADF;
      const { view, bytes: mem } = views();
      const p = dataPtr as number;
      if (!Number.isInteger(p) || p < 0) return SERIAL_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return SERIAL_EINVAL;
      const len = view.getUint32(p + 12, true);
      const dataPtrAt = view.getUint32(p + 20, true);
      if (dataPtrAt + len > size) return SERIAL_EINVAL;
      return device.write(mem.subarray(dataPtrAt, dataPtrAt + len));
    },
    serialReadHost(handle: unknown, dstPtr: unknown, max: unknown): number {
      const device = live(handle as number);
      if (device === undefined) return SERIAL_EBADF;
      const count = max as number;
      const { view, bytes: mem } = views();
      const p = dstPtr as number;
      if (!Number.isInteger(p) || p < 0) return SERIAL_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return SERIAL_EINVAL;
      const len = view.getUint32(p + 12, true);
      const dataPtrAt = view.getUint32(p + 20, true);
      // The ask must sit inside the destination: no silent clip. A
      // negative or oversized max is the caller bug EINVAL names.
      if (!Number.isInteger(count) || count < 0 || count > len) return SERIAL_EINVAL;
      if (dataPtrAt + len > size) return SERIAL_EINVAL;
      return device.read(mem.subarray(dataPtrAt, dataPtrAt + len), count);
    },
    serialSetSignalsHost(handle: unknown, dtr: unknown, rts: unknown, brk: unknown): number {
      const device = live(handle as number);
      if (device === undefined) return SERIAL_EBADF;
      return device.setSignals((dtr as number) !== 0, (rts as number) !== 0, (brk as number) !== 0);
    },
    serialSignalsHost(handle: unknown): number {
      const device = live(handle as number);
      if (device === undefined) return SERIAL_EBADF;
      return device.signals();
    },
    serialErrPosHost(handle: unknown): number {
      const h = handle as number;
      const device = live(h);
      if (device !== undefined) return device.exchangeCounter();
      const tombstone = closedCounters.get(h);
      return tombstone === undefined ? 0 : tombstone;
    },
    serialIsOpenHost(handle: unknown): number {
      return live(handle as number) !== undefined ? 1 : 0;
    },
  };

  // Bind every declared import under the field spelling the section carries
  // (exact first, then the plain name after the last dot). A declared name
  // the table does not cover stays unbound — the engine's missing-import
  // error names it, the loud refusal every extern gives.
  const imports: WebAssembly.Imports = { [RHO_SERIAL_NAMESPACE]: {} };
  const ns = imports[RHO_SERIAL_NAMESPACE] as Record<string, ((...args: unknown[]) => unknown) | undefined>;
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== "function" || imp.module !== RHO_SERIAL_NAMESPACE) continue;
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
