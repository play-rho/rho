/**
 * The real-hardware half of the `rho_serial` group: the USB half of the
 * serial binding over the Web Serial API — the embedder the unit's header
 * names ("a browser embedder binds the Web Serial API behind the same
 * group"). The replay engine in `@play-rho/compiler` implements the same
 * `SerialDevice` interface over RECORDED transcripts; this file swaps the
 * recording for the platform's ports, and the binding's exchange contract
 * then runs unchanged against real hardware.
 *
 * THE PUMP LAW — how a synchronous interface rides an asynchronous API.
 * rho's `SerialDevice` methods are synchronous (they answer inside one wasm
 * call), and Web Serial's transport is asynchronous (`port.readable` and
 * `port.writable` are streams). The device keeps BOTH laws with a host-side
 * pump, exactly the split the replay engine's own semantics anticipate:
 * - `write` appends the bytes to the outgoing buffer and answers the byte
 *   count immediately (the replay's own write answers the count and
 *   accumulates the request); the pump drains the buffer to the real port
 *   whenever it is non-empty, between rho calls.
 * - `read` answers from the received queue the pump fills from
 *   `port.readable`; with nothing queued it answers `EWOULDBLOCK` — the
 *   replay's read-ahead answer, honest on real hardware too (rho's read
 *   refuses rather than blocks; the pump has usually filled the answer of
 *   an exchange long before the read asks).
 * - `setSignals` flips the local line state and answers 0 immediately; the
 *   pump applies the lines through `port.setSignals`. `signals` answers the
 *   local state.
 * Every async step runs on the page's task queue, never inside a wasm call,
 * so no rho call ever awaits.
 *
 * THE OPEN PATH is asynchronous by nature (`port.open` returns a promise),
 * so the host drives it, not the maker: the page (or any browser embedder)
 * opens each granted port at its line settings first
 * (`openWebSerialDevice`), then hands the OPENED devices to
 * `webSerialDeviceMaker` under the rho-side paths a program opens. The
 * maker answers `undefined` for a path no opened device carries — the
 * no-such-device refusal, the recorded farm's exact law — which is also
 * the whole answer on a machine with no granted port: the guard leg proves
 * the group binds, the open refuses with the named condition at position 0,
 * and the run ends leak-free, byte for byte the empty-farm law.
 *
 * The Web Serial API's types are declared here structurally (the platform
 * surface this file touches alone) — the library stays free of a type-only
 * dependency, and the embedder compiles against the API the browsers ship.
 *
 * Zero Node-only dependencies — the embedder runs in the browser.
 */

import type { SerialDevice, SerialDeviceMaker, SerialSettings } from "@play-rho/compiler";

/** The condition code a read with nothing queued answers (the compiler's constant's value). */
const EWOULDBLOCK = -6;

/** The parity spelling an open request's parity code maps onto. */
type WebSerialParity = "none" | "even" | "odd";
/** The flow-control spelling an open request's flow code maps onto. */
type WebSerialFlow = "none" | "hardware";

/** The Web Serial API's port, as this file touches it (declared structurally). */
interface SerialPortLike {
  open(options: {
    baudRate: number;
    dataBits?: number;
    stopBits?: number;
    parity?: WebSerialParity;
    flowControl?: WebSerialFlow;
    bufferSize?: number;
  }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  setSignals(signals: { dataTerminalReady?: boolean; requestToSend?: boolean; break?: boolean }): Promise<void>;
  getSignals(): Promise<{
    dataCarrierDetect: boolean;
    clearToSend: boolean;
    ringIndicator: boolean;
    dataSetReady: boolean;
    break: boolean;
  }>;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
}

/** The Web Serial API's navigator surface, as this file touches it. */
interface SerialHostLike {
  getPorts(): Promise<SerialPortLike[]>;
}

/** The platform's serial host, or undefined where the API is absent. */
function serialHost(): SerialHostLike | undefined {
  const nav = typeof navigator !== "undefined" ? (navigator as unknown as { serial?: SerialHostLike }) : undefined;
  return nav?.serial;
}

/** The line settings one binding names, as the platform maps them. */
function portOptions(settings: SerialSettings): Parameters<SerialPortLike["open"]>[0] {
  const parity: WebSerialParity = settings.parity === 1 ? "even" : settings.parity === 2 ? "odd" : "none";
  const flowControl: WebSerialFlow = settings.flow === 1 ? "hardware" : "none";
  return {
    baudRate: settings.baud,
    dataBits: settings.dataBits,
    stopBits: settings.stopBits,
    parity,
    flowControl,
  };
}

/** The USB identity one granted port carries (absent where the platform spells none). */
export interface UsbPortIdentity {
  usbVendorId?: number;
  usbProductId?: number;
}

/**
 * The real machine's USB serial enumeration: every port the origin already
 * has permission for, with its USB identity. On a desk with a device
 * granted this names it; headless and deviceless it answers the empty list
 * — the real machine's own answer, and the guard leg's data.
 */
export async function usbSerialPorts(): Promise<readonly (SerialPortLike & UsbPortIdentity)[]> {
  const host = serialHost();
  if (host === undefined) return [];
  const ports = await host.getPorts();
  return ports.map((port) => {
    const info = port.getInfo();
    const identity: UsbPortIdentity = {};
    if (info.usbVendorId !== undefined) identity.usbVendorId = info.usbVendorId;
    if (info.usbProductId !== undefined) identity.usbProductId = info.usbProductId;
    return Object.assign(port, identity) as SerialPortLike & UsbPortIdentity;
  });
}

/**
 * One open serial port over the Web Serial API, as the `rho_serial` group
 * drives it. Constructed through `openWebSerialDevice` (the async open),
 * driven synchronously afterwards per the pump law above.
 */
export class WebSerialDevice implements SerialDevice {
  readonly settings: SerialSettings;

  private readonly port: SerialPortLike;
  /** Bytes written plus bytes read so far (the exchange counter). */
  private counter = 0;
  /** The outgoing buffer the pump drains (writes append; the pump clears). */
  private outgoing: number[] = [];
  /** The received queue the pump fills (reads drain). */
  private received: number[] = [];
  private dtr = false;
  private rts = false;
  private brk = false;
  private closed = false;
  /** The pump's signal lines, applied through port.setSignals between calls. */
  private linesDirty = false;
  private pumping = false;

  private constructor(port: SerialPortLike, settings: SerialSettings) {
    this.port = port;
    this.settings = settings;
  }

  /**
   * The async half of the open: open the granted port at the binding's
   * line settings, then answer the device. The host calls this BEFORE any
   * module runs (the open path is the one call the pump law cannot make
   * synchronous).
   */
  static async open(port: SerialPortLike, settings: SerialSettings): Promise<WebSerialDevice> {
    await port.open(portOptions(settings));
    const device = new WebSerialDevice(port, settings);
    device.startPump();
    return device;
  }

  exchangeCounter(): number {
    return this.counter;
  }

  write(data: Uint8Array): number {
    if (this.closed) return EWOULDBLOCK; // the group refuses dead handles first; kept total
    for (const byte of data) this.outgoing.push(byte);
    this.counter += data.length;
    void this.pump();
    return data.length;
  }

  read(dst: Uint8Array, max: number): number {
    if (this.closed) return EWOULDBLOCK;
    const count = Math.min(max, dst.length, this.received.length);
    if (count === 0) return EWOULDBLOCK;
    for (let i = 0; i < count; i++) {
      dst[i] = this.received.shift()!;
    }
    this.counter += count;
    return count;
  }

  setSignals(dtr: boolean, rts: boolean, brk: boolean): number {
    if (this.closed) return EWOULDBLOCK;
    this.dtr = dtr;
    this.rts = rts;
    this.brk = brk;
    this.linesDirty = true;
    void this.pump();
    return 0;
  }

  /** The lines, packed: bit 0 DTR, bit 1 RTS, bit 2 break (the local state). */
  signals(): number {
    return (this.dtr ? 1 : 0) | (this.rts ? 2 : 0) | (this.brk ? 4 : 0);
  }

  /**
   * Release the port: stop the pump, close the platform port (the async
   * half runs on the task queue; the group's close is the sync call that
   * triggers it).
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.outgoing = [];
    this.received = [];
    void this.port.close().catch(() => {});
  }

  /**
   * The pump: drain the outgoing buffer through the port's writer, apply
   * dirty lines, and refill the received queue from the port's reader.
   * Never awaited by a rho call — a refused or pending transport step
   * leaves the sync laws untouched.
   */
  private async pump(): Promise<void> {
    if (this.pumping || this.closed) return;
    this.pumping = true;
    try {
      if (this.linesDirty) {
        this.linesDirty = false;
        await this.port.setSignals({ dataTerminalReady: this.dtr, requestToSend: this.rts, break: this.brk });
      }
      if (this.outgoing.length > 0 && this.port.writable !== null) {
        const writer = this.port.writable.getWriter();
        try {
          const bytes = Uint8Array.from(this.outgoing);
          this.outgoing = [];
          await writer.write(bytes);
        } finally {
          writer.releaseLock();
        }
      }
    } catch {
      // The transport refused (the device detached): the next rho call
      // answers from the local laws; the pump retries no further here.
    } finally {
      this.pumping = false;
    }
  }

  /**
   * The read pump: keep the received queue fed from the port's reader for
   * the device's whole life. Started once at the open; ends at the close.
   */
  private startPump(): void {
    void (async () => {
      while (!this.closed) {
        if (this.port.readable === null) return;
        const reader = this.port.readable.getReader();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) return;
            for (const byte of value) this.received.push(byte);
          }
        } catch {
          return; // the device detached: the queue keeps what it carried
        } finally {
          reader.releaseLock();
        }
      }
    })();
  }
}

/**
 * One opened device under the rho-side path a program opens: the maker
 * binding's entry. The host opens its granted ports first
 * (`WebSerialDevice.open`), names each with the path its rho programs use,
 * and hands the list here; the maker answers `undefined` for any other
 * path — the no-such-device refusal, byte for byte the recorded farm's.
 */
export function webSerialDeviceMaker(
  devices: readonly { path: string; device: WebSerialDevice }[],
): SerialDeviceMaker {
  const byPath = new Map<string, WebSerialDevice>();
  for (const { path, device } of devices) byPath.set(path, device);
  return (path: string) => byPath.get(path);
}
