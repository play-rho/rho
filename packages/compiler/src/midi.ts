/**
 * The host MIDI surfaces: the built-in `rho_midi` group web/midi wraps,
 * backed by a deterministic replay engine over recorded transcripts —
 * the recorded-data pattern the serial ports established (serial.ts),
 * one namespace over. The group is NOT something the compiler builds
 * into every module — only a source whose reachable externs name
 * `rho_midi` carries the import, and a host binds the group exactly when
 * the module declares it (`rhoMidiGroupFor`), so a program that never
 * opens a port instantiates with no MIDI group at all.
 *
 * THE DEVICE MODEL. A recorded transcript names one DEVICE — the thing a
 * real Web MIDI port set exposes as an input, an output, or both. The
 * group answers one shared device per name: `midiOpenInputHost` and
 * `midiOpenOutputHost` both build (or join) the device the transcript
 * records, and every open handle reads the same inbox and feeds the same
 * exchange matcher. The device releases at the LAST close (the handles
 * refcount it), so a fresh open re-arms the transcript's exchanges from
 * the start — the same program shape replays identically every run,
 * whether it talks to the device through one port or through the input
 * and the output pair a real synth carries.
 *
 * THE EXCHANGE LAW (the replay's whole semantics, timing-independent).
 * Each exchange is one `sent` message sequence (the bytes a program
 * writes to the device's output side) and one `reply` sequence (the
 * bytes the device answers with), plus the spontaneous deliveries: an
 * exchange with no `sent` queues its `reply` the moment the device is
 * built — a recorded device that speaks first. A send accumulates the
 * bytes written since the last completed exchange into its request
 * buffer and keeps, among the transcript's not-yet-consumed exchanges,
 * those whose `sent` sequence still carries that buffer as a prefix. A
 * write that keeps at least one candidate succeeds (the answer is the
 * byte count written); when a candidate's `sent` EQUALS the buffer the
 * exchange completes — the first such in transcript order — its reply
 * joins the inbox and the buffer empties. A write that leaves no
 * candidate is refused with EIO and moves nothing (the buffer keeps its
 * bytes; releasing the device — the last close — is the reset). A read
 * drains the inbox in arrival order, up to the ask; with nothing queued
 * it answers EWOULDBLOCK — a replayed device has no "wait", so a read
 * ahead of its delivery refuses rather than blocks.
 *
 * THE ERROR SURFACE — the serial group's law, one namespace over. Every
 * refused call answers a negative OS condition code the unit maps onto
 * its positioned `MidiErr`: `ENOENT` (no transcript carries the name —
 * "no such device"), `EBADF` (every call on a closed or never-opened
 * handle — "port not open", closing twice included), `EINVAL` (a
 * negative or oversized read — "invalid argument"), `EIO` (the bytes
 * sent match no recorded exchange — "input/output error") and
 * `EWOULDBLOCK` (a read with nothing queued — "would block"). Each
 * device also carries an EXCHANGE COUNTER — the bytes that have crossed
 * it, sends plus reads — and the group answers it through
 * `midiErrPosHost`, so the unit positions every error at the exchange
 * point the refused call sat at; a refused call consumes nothing and
 * moves no counter. The last close tombstones the counter, so an error
 * on a closed handle is still positioned.
 *
 * THE RAW BOUNDARY. The group binds the raw import law, not the typed
 * convenience layer: a `Bytes` parameter arrives as the heap object's
 * pointer (length in the header at +12, payload behind the data pointer
 * at +20 — see wasm/abiwrappers.ts), a `string` parameter as the
 * object's pointer with the UTF-8 payload INLINE at +20, and the device
 * touches that memory only during the call — a `send` source is read
 * during the call, a `read` destination is filled during the call, no
 * host-side allocation on either path, and the view dies with the call.
 * Every read and write is bounds-checked against the memory's current
 * size before any byte moves — a module that lies about a length or a
 * pointer gets the refused-call answer, never a host-side RangeError
 * escaping into the module call.
 *
 * THE TRANSCRIPT FORMAT (the JSON one fixture file carries; the CLI's
 * `--midi-transcripts <dir>` loads every `.json` file in the directory
 * through `parseMidiTranscript`):
 *
 * ```json
 * {
 *   "name": "replay-synth",
 *   "exchanges": [
 *     { "sent": "903c7f", "reply": "f0412d06" },
 *     { "reply": "fe" }
 *   ]
 * }
 * ```
 *
 * `name` is the exact string a program opens (the recorded device's
 * name, Web MIDI's own port id shape); the optional `manufacturer` and
 * `state` strings ride the transcript for the reader's benefit and the
 * group never reads them. Byte strings are hexadecimal, whitespace
 * allowed between pairs. An exchange's `sent` is optional — absent means
 * the reply delivers spontaneously, at the device's build, in transcript
 * order; present, it is matched by prefix as the exchange law spells.
 * An empty `reply` is a parse refusal (a delivery carries bytes).
 *
 * Zero Node-only dependencies for browser compatibility.
 */

/**
 * The wasm import namespace rho's host MIDI surfaces ride: `rho_midi`,
 * the (module, field) pairs the web/midi unit's extern declarations
 * spell.
 */
export const RHO_MIDI_NAMESPACE = "rho_midi";

/**
 * The OS condition codes a device's calls answer: negatives, so a count
 * (bytes sent, bytes read) and a refusal never collide. The web/midi
 * unit maps them onto its positioned `MidiErr` variants — the messages
 * name the conditions ("no such device", "port not open", "invalid
 * argument", "input/output error", "would block"), never the numbers.
 */
export const MIDI_ENOENT = -1;
export const MIDI_EBADF = -3;
export const MIDI_EINVAL = -4;
export const MIDI_EIO = -5;
export const MIDI_EWOULDBLOCK = -6;

/** One recorded exchange: the sent bytes a program writes (absent for a spontaneous delivery) and the reply bytes the device queues. */
export interface MidiExchange {
  /** The sent sequence's exact bytes; undefined = the delivery is spontaneous. */
  sent?: Uint8Array;
  /** The reply's exact bytes, queued on completion (or at the device's build for a spontaneous delivery). */
  reply: Uint8Array;
}

/** One recorded device: the name a program opens, and the exchanges the link carried. */
export interface MidiTranscript {
  /** The exact name string a program's open names. */
  readonly name: string;
  /** The recorded exchanges, in transcript order. */
  readonly exchanges: readonly MidiExchange[];
}

/**
 * One open MIDI device as the device maker answers it: the exchange
 * law's five calls. Every method may assume the group already checked
 * the handle's liveness; the answers are byte counts or a negative OS
 * condition code — never a throw.
 */
export interface MidiDevice {
  /** Send bytes per the exchange law: the count, or a negative OS code. */
  send(data: Uint8Array): number;
  /** Read up to `max` queued bytes into `dst` (which the caller sized): the count, or a negative OS code. */
  read(dst: Uint8Array, max: number): number;
  /** The exchange counter: bytes sent plus bytes read so far. */
  exchangeCounter(): number;
  /** Release the device's buffers; the group calls it when the last handle closes. */
  close(): void;
}

/**
 * The deterministic replay device over one transcript: the reference
 * implementation the recorded pins speak for. Built fresh when a name's
 * first open arrives (per the group's refcount below), so a released
 * device re-arms the transcript's exchanges from the start — the same
 * program shape replays identically every run.
 */
export class MidiReplay implements MidiDevice {
  private readonly transcript: MidiTranscript;
  /** Per-exchange consumed flags, transcript order. */
  private readonly consumed: boolean[];
  /** The sent bytes accumulated since the last completed exchange. */
  private pending: number[] = [];
  /** Reply bytes queued by completed exchanges and spontaneous deliveries, in arrival order. */
  private readonly inbox: number[] = [];
  private counter = 0;

  constructor(transcript: MidiTranscript) {
    this.transcript = transcript;
    this.consumed = transcript.exchanges.map(() => false);
    // The spontaneous deliveries: every exchange with no `sent` speaks
    // at the device's build, in transcript order.
    for (let i = 0; i < transcript.exchanges.length; i++) {
      const ex = transcript.exchanges[i]!;
      if (ex.sent === undefined) {
        this.consumed[i] = true;
        for (const b of ex.reply) this.inbox.push(b);
      }
    }
  }

  exchangeCounter(): number {
    return this.counter;
  }

  send(data: Uint8Array): number {
    if (data.length === 0) return 0;
    const next = [...this.pending, ...data];
    // The candidates: not yet consumed exchanges whose sent sequence
    // carries the accumulated buffer as a prefix.
    let complete = -1;
    let anyCandidate = false;
    for (let i = 0; i < this.transcript.exchanges.length; i++) {
      if (this.consumed[i]) continue;
      const ex = this.transcript.exchanges[i]!;
      if (ex.sent === undefined) continue;
      if (!startsWith(ex.sent, next)) continue;
      anyCandidate = true;
      if (ex.sent.length === next.length) {
        complete = i;
        break; // completion wins: the first exact match in transcript order
      }
    }
    if (complete >= 0) {
      const ex = this.transcript.exchanges[complete]!;
      this.consumed[complete] = true;
      for (const b of ex.reply) this.inbox.push(b);
      this.pending = [];
    } else {
      // Proper-prefix progress needs at least one live candidate; the
      // refusal moves nothing (the buffer keeps its bytes, the counter
      // stays), so the only recovery is releasing the device.
      if (!anyCandidate) return MIDI_EIO;
      this.pending = next;
    }
    this.counter += data.length;
    return data.length;
  }

  read(dst: Uint8Array, max: number): number {
    const n = Math.min(max, this.inbox.length);
    for (let i = 0; i < n; i++) dst[i] = this.inbox[i]!;
    if (n > 0) {
      this.inbox.splice(0, n);
      this.counter += n;
    }
    return n > 0 ? n : MIDI_EWOULDBLOCK;
  }

  close(): void {
    this.pending = [];
    this.inbox.length = 0;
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
 * `MidiTranscript`, or the named refusal (the file, the key, the
 * reason). Byte strings are hexadecimal with optional whitespace between
 * pairs — an odd digit count, a non-hex character, a missing or empty
 * name, or an empty reply is a parse error, never a half-parsed
 * transcript. `JSON.parse` only — browser-safe.
 */
export function parseMidiTranscript(
  text: string,
): { ok: true; transcript: MidiTranscript } | { ok: false; error: string } {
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
  for (const key of ["manufacturer", "state"] as const) {
    const v = obj[key];
    if (v !== undefined && typeof v !== "string") {
      return { ok: false, error: `'${key}' must be a string` };
    }
  }
  const rawExchanges = obj["exchanges"];
  if (!Array.isArray(rawExchanges)) return { ok: false, error: "'exchanges' must be an array" };
  const exchanges: MidiExchange[] = [];
  for (let i = 0; i < rawExchanges.length; i++) {
    const item = rawExchanges[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `exchange ${i} must be an object` };
    }
    const ex = item as Record<string, unknown>;
    const sent = ex["sent"] === undefined ? undefined : hexBytes(ex["sent"]);
    if (sent === undefined && ex["sent"] !== undefined) {
      return { ok: false, error: `exchange ${i} 'sent' must be hexadecimal bytes` };
    }
    const reply = hexBytes(ex["reply"]);
    if (reply === undefined) return { ok: false, error: `exchange ${i} 'reply' must be hexadecimal bytes` };
    if (reply.length === 0) return { ok: false, error: `exchange ${i} 'reply' must not be empty` };
    if (sent !== undefined && sent.length === 0) {
      return { ok: false, error: `exchange ${i} 'sent' must not be empty` };
    }
    exchanges.push(sent === undefined ? { reply } : { sent, reply });
  }
  return { ok: true, transcript: { name, exchanges } };
}

/** Decode a fixture's hex byte string (whitespace between pairs allowed), or undefined on any non-pair. An empty string is the empty array — the exchange's own non-empty law refuses it. */
function hexBytes(v: unknown): Uint8Array | undefined {
  if (typeof v !== "string") return undefined;
  const hex = v.replace(/\s+/g, "");
  if (hex.length % 2 !== 0) return undefined;
  if (!/^[0-9a-fA-F]*$/.test(hex)) return undefined;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) return undefined;
    out[i] = byte;
  }
  return out;
}

/**
 * A device maker answers one shared device per name; the group applies
 * the name checks first and calls the maker only for a well-formed open
 * over a name it has no live device for. `undefined` is the
 * no-such-device answer (ENOENT — the recorded farm carries no such
 * name).
 */
export type MidiDeviceMaker = (name: string) => MidiDevice | undefined;

/** The maker over a transcript set: each first open builds a fresh replay device, shared while any handle holds it. */
export function replayDeviceMakerForMidi(transcripts: readonly MidiTranscript[]): MidiDeviceMaker {
  const byName = new Map<string, MidiTranscript>();
  for (const t of transcripts) byName.set(t.name, t);
  return (name: string) => {
    const transcript = byName.get(name);
    return transcript === undefined ? undefined : new MidiReplay(transcript);
  };
}

/** The default maker: the empty recorded farm — every name answers no such device. */
export function emptyMidiDeviceMaker(): MidiDevice | undefined {
  return undefined;
}

/**
 * The built-in MIDI devices as the exact import-object binding the wasm
 * bytes in `wasm` declare — the law `rho run`, `rho test` and the site's
 * run paths apply: every FUNCTION import in the `rho_midi` namespace
 * binds the group's function under the field as the section spells it,
 * falling back to the plain name after the field's last `.` (an extern
 * declared in an imported file arrives qualified — `midi.midiOpenInputHost`
 * — and binds the plain one). Undefined when the module declares no
 * `rho_midi` function import at all, so a non-MIDI module's host merges
 * nothing and keeps the empty-import default.
 *
 * `makeDevice` answers one shared device per name; the default is the
 * empty recorded farm (every open refuses with ENOENT — a host without
 * transcripts still instantiates a MIDI module, and the refusal is the
 * documented no-such-device answer, not a missing import). A host with
 * recordings passes `replayDeviceMakerForMidi(loadMidiTranscripts(dir))`;
 * a real-WebMIDI embedder passes its own maker.
 *
 * The devices are per-run state (handles, buffers, exchange counters),
 * so the binding carries an `attach` hook beside its imports, exactly
 * the protocol `typedExternImports` runs: call it once the instance
 * exists, before any module code can run — `instantiateRho`'s `imports`
 * option does NOT call it for the caller, and neither does the CLI's raw
 * merge; every host that builds this group calls `attach` itself right
 * after instantiate. A group function that runs before its attach is the
 * loud internal error, never a silent wrong answer.
 */
export function rhoMidiGroupFor(
  wasm: Uint8Array<ArrayBufferLike>,
  makeDevice: MidiDeviceMaker = emptyMidiDeviceMaker,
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
    if (imp.kind === "function" && imp.module === RHO_MIDI_NAMESPACE) {
      wanted = true;
      break;
    }
  }
  if (!wanted) return undefined;

  // The per-run registries: handles count up from 1 and are never reused
  // inside a run, so a stale copy of a closed Input or Output value can
  // never alias a device a later open created. The devices are shared
  // per name and refcounted: the LAST close releases the device, and the
  // close tombstones the exchange counter so an error on a closed handle
  // is still positioned.
  const handles = new Map<number, { device: MidiDevice; name: string }>();
  const devices = new Map<string, { device: MidiDevice; refs: number }>();
  const closedCounters = new Map<number, number>();
  let nextHandle = 1;
  let instance: WebAssembly.Instance | undefined;

  /** The module's memory views, fresh per call (a growth replaces the buffer). */
  const views = (): { view: DataView; bytes: Uint8Array } => {
    const memory = instance?.exports["memory"];
    if (!(memory instanceof WebAssembly.Memory)) {
      throw new Error("the module exports no memory — a MIDI exchange cannot cross");
    }
    const buffer = memory.buffer;
    return { view: new DataView(buffer), bytes: new Uint8Array(buffer) };
  };

  /** The live device for a handle, or undefined when the handle is dead. */
  const live = (handle: number): { device: MidiDevice; name: string } | undefined => {
    if (!Number.isInteger(handle) || handle <= 0) return undefined;
    return handles.get(handle);
  };

  /** The decoder for a string parameter: length at +12, UTF-8 inline at +20. */
  const decoder = new TextDecoder("utf-8", { fatal: false });

  /** One accepted open: build or join the name's device, take a handle. */
  const open = (name: string): number => {
    const existing = devices.get(name);
    let device: MidiDevice;
    let entry: { device: MidiDevice; refs: number };
    if (existing === undefined) {
      const made = makeDevice(name);
      if (made === undefined) return MIDI_ENOENT;
      device = made;
      entry = { device, refs: 1 };
      devices.set(name, entry);
    } else {
      device = existing.device;
      entry = existing;
      entry.refs += 1;
    }
    const handle = nextHandle;
    nextHandle += 1;
    handles.set(handle, { device, name });
    return handle;
  };

  const group: Record<string, (...args: unknown[]) => unknown> = {
    midiOpenInputHost(namePtr: unknown): number {
      const { view, bytes: mem } = views();
      const p = namePtr as number;
      if (!Number.isInteger(p) || p < 0) return MIDI_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return MIDI_EINVAL;
      const len = view.getUint32(p + 12, true);
      if (p + 24 + len > size) return MIDI_EINVAL;
      const name = decoder.decode(mem.subarray(p + 24, p + 24 + len));
      return open(name);
    },
    midiOpenOutputHost(namePtr: unknown): number {
      const { view, bytes: mem } = views();
      const p = namePtr as number;
      if (!Number.isInteger(p) || p < 0) return MIDI_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return MIDI_EINVAL;
      const len = view.getUint32(p + 12, true);
      if (p + 24 + len > size) return MIDI_EINVAL;
      const name = decoder.decode(mem.subarray(p + 24, p + 24 + len));
      return open(name);
    },
    midiCloseHost(handle: unknown): number {
      const h = handle as number;
      const entry = live(h);
      if (entry === undefined) return MIDI_EBADF;
      handles.delete(h);
      // Every close tombstones the handle's counter, so an error on a
      // closed handle is still positioned even while the device lives on
      // under its other handles.
      closedCounters.set(h, entry.device.exchangeCounter());
      const shared = devices.get(entry.name)!;
      shared.refs -= 1;
      if (shared.refs <= 0) {
        // The last handle: the device's buffers release and the name
        // frees — a fresh open re-arms the transcript.
        entry.device.close();
        devices.delete(entry.name);
      }
      return 0;
    },
    midiSendHost(handle: unknown, dataPtr: unknown): number {
      const entry = live(handle as number);
      if (entry === undefined) return MIDI_EBADF;
      const { view, bytes: mem } = views();
      const p = dataPtr as number;
      if (!Number.isInteger(p) || p < 0) return MIDI_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return MIDI_EINVAL;
      const len = view.getUint32(p + 12, true);
      const dataPtrAt = view.getUint32(p + 20, true);
      if (dataPtrAt + len > size) return MIDI_EINVAL;
      return entry.device.send(mem.subarray(dataPtrAt, dataPtrAt + len));
    },
    midiReadHost(handle: unknown, dstPtr: unknown, max: unknown): number {
      const entry = live(handle as number);
      if (entry === undefined) return MIDI_EBADF;
      const count = max as number;
      const { view, bytes: mem } = views();
      const p = dstPtr as number;
      if (!Number.isInteger(p) || p < 0) return MIDI_EINVAL;
      const size = mem.byteLength;
      if (p + 24 > size) return MIDI_EINVAL;
      const len = view.getUint32(p + 12, true);
      const dataPtrAt = view.getUint32(p + 20, true);
      // The ask must sit inside the destination: no silent clip. A
      // negative or oversized max is the caller bug EINVAL names.
      if (!Number.isInteger(count) || count < 0 || count > len) return MIDI_EINVAL;
      if (dataPtrAt + len > size) return MIDI_EINVAL;
      return entry.device.read(mem.subarray(dataPtrAt, dataPtrAt + len), count);
    },
    midiErrPosHost(handle: unknown): number {
      const h = handle as number;
      const entry = live(h);
      if (entry !== undefined) return entry.device.exchangeCounter();
      const tombstone = closedCounters.get(h);
      return tombstone === undefined ? 0 : tombstone;
    },
    midiIsOpenHost(handle: unknown): number {
      return live(handle as number) !== undefined ? 1 : 0;
    },
  };

  // Bind every declared import under the field spelling the section carries
  // (exact first, then the plain name after the last dot). A declared name
  // the table does not cover stays unbound — the engine's missing-import
  // error names it, the loud refusal every extern gives.
  const imports: WebAssembly.Imports = { [RHO_MIDI_NAMESPACE]: {} };
  const ns = imports[RHO_MIDI_NAMESPACE] as Record<string, ((...args: unknown[]) => unknown) | undefined>;
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== "function" || imp.module !== RHO_MIDI_NAMESPACE) continue;
    const fn = Object.hasOwn(group, imp.name)
      ? group[imp.name]
      : imp.name.includes(".")
        ? Object.hasOwn(group, imp.name.slice(imp.name.lastIndexOf(".") + 1))
          ? group[imp.name.slice(imp.name.lastIndexOf(".") + 1)]
          : undefined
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
