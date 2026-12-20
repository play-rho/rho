// @ts-check
/**
 * The TypeScript host of the canvas-host demo: a plain Node program that
 * loads the compiled module through the generated glue, provides the
 * `rho_canvas` host functions in the natural-JS shape the glue hands
 * (scalars as numbers, a `Bytes` parameter as a live Uint8Array view over
 * module memory borrowed for the call only), and pins the recorded laws:
 *
 * 1. THE RENDER — the scene the module drew through the binding answers
 *    the recorded bytes exactly (opaque fills and puts: the two cases
 *    every canvas host answers bit-for-bit), read as a ZERO-COPY VIEW
 *    over module memory per the manifest's `[web.views]`, then released.
 * 2. THE VIEW LIFETIME — the release law from both sides: a view freed
 *    with `release` leaves the leak counter at 0; the same render kept
 *    unreleased shows as exactly one live object until it too is
 *    released.
 * 3. THE ROUND TRIP — `roundTrip(source)` answers the source bytes
 *    exactly: ImageData in through `putPixels`, out through `getPixels`,
 *    the identity every host keeps.
 * 4. THE FILTER — the pure-rho box blur over the recorded scene answers
 *    the recorded expected output byte for byte (the pixels ride the
 *    result out as a view — the boundary's parameters are inputs), and a
 *    refused shape answers the empty Bytes.
 *
 * The host runs against the recorded data alone — no browser, no GPU, no
 * live canvas anywhere. `node host.ts` (Node runs the TypeScript
 * directly; `tsc -p .` is the type check against build/app.d.ts).
 */

import { readFileSync } from "node:fs";
import { loadApp } from "./build/app.js";

/** The recorded scene: sizes, the rendered pixels, the expected blur. */
const recorded = JSON.parse(
  readFileSync(new URL("./recorded/scene.json", import.meta.url), "utf8"),
) as {
  width: number;
  height: number;
  rendered: number[];
  filtered: number[];
};

const W = recorded.width;
const H = recorded.height;

/**
 * The host's own software surface: the RGBA byte-buffer canvas law the
 * recorded data speaks for — an opaque fill replaces the covered pixels
 * exactly, `put` replaces its rectangle, `get` copies out. (The blend
 * law for non-opaque paint lives in @play-rho/compiler's SoftwareCanvas;
 * this demo draws opaquely only, the case every host agrees on.)
 */
class Surface {
  readonly width: number;
  readonly height: number;
  readonly buf: Uint8Array;
  private fill = [0, 0, 0, 255];

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.buf = new Uint8Array(width * height * 4);
  }

  setFill(r: number, g: number, b: number, a: number): void {
    this.fill = [r, g, b, a];
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    if (w <= 0 || h <= 0 || this.fill[3] !== 255) return;
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(this.width, x + w);
    const y1 = Math.min(this.height, y + h);
    for (let row = y0; row < y1; row++) {
      for (let col = x0; col < x1; col++) {
        const at = (row * this.width + col) * 4;
        this.buf[at] = this.fill[0]!;
        this.buf[at + 1] = this.fill[1]!;
        this.buf[at + 2] = this.fill[2]!;
        this.buf[at + 3] = 255;
      }
    }
  }

  /** Replace the rect with the first w*h*4 bytes of `data`. False when refused. */
  putPixels(data: Uint8Array, x: number, y: number, w: number, h: number): boolean {
    if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > this.width || y + h > this.height) {
      return false;
    }
    const need = w * h * 4;
    if (data.length < need) return false;
    for (let row = 0; row < h; row++) {
      this.buf.set(data.subarray(row * w * 4, (row + 1) * w * 4), (y + row) * this.width * 4 + x * 4);
    }
    return true;
  }

  /** Write the rect's pixels into the first w*h*4 bytes of `dst`. */
  getPixels(dst: Uint8Array, x: number, y: number, w: number, h: number): boolean {
    if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > this.width || y + h > this.height) {
      return false;
    }
    const need = w * h * 4;
    if (dst.length < need) return false;
    for (let row = 0; row < h; row++) {
      dst.set(
        this.buf.subarray(
          (y + row) * this.width * 4 + x * 4,
          (y + row) * this.width * 4 + (x + w) * 4,
        ),
        row * w * 4,
      );
    }
    return true;
  }
}

// The canvas host functions, keyed the way the module's import section
// spells them (a std unit's externs arrive `canvas.`-qualified). The
// Uint8Array parameters are the glue's borrowed views over module memory:
// read or written during the call, never retained — the lifetime rule
// std/canvas states, met here by touching the view inside the call only.
const surfaces = new Map<number, Surface>();
let nextHandle = 1;

const canvasImports = {
  rho_canvas: {
    "canvas.canvasCreateHost"(width: number, height: number): number {
      if (width < 1 || height < 1) return 0;
      const handle = nextHandle;
      nextHandle += 1;
      surfaces.set(handle, new Surface(width, height));
      return handle;
    },
    "canvas.canvasCloseHost"(h: number): number {
      return surfaces.delete(h) ? 1 : 0;
    },
    "canvas.canvasFillStyleHost"(h: number, r: number, g: number, b: number, a: number): void {
      surfaces.get(h)?.setFill(r, g, b, a);
    },
    "canvas.canvasFillRectHost"(h: number, x: number, y: number, w: number, ht: number): void {
      surfaces.get(h)?.fillRect(x, y, w, ht);
    },
    "canvas.canvasPutPixelsHost"(
      h: number,
      pixels: Uint8Array,
      x: number,
      y: number,
      w: number,
      ht: number,
    ): number {
      return surfaces.get(h)?.putPixels(pixels, x, y, w, ht) ? 1 : 0;
    },
    "canvas.canvasGetPixelsHost"(
      h: number,
      dst: Uint8Array,
      x: number,
      y: number,
      w: number,
      ht: number,
    ): number {
      return surfaces.get(h)?.getPixels(dst, x, y, w, ht) ? 1 : 0;
    },
  },
};

/** Pin one law: print its verdict line and fail the run when it lies. */
function pin(label: string, ok: boolean, detail = ""): void {
  console.log(`${label}: ${ok ? "exact" : `MISMATCH ${detail}`}`);
  if (!ok) process.exit(1);
}

function bytesEqual(a: Uint8Array, expected: readonly number[]): boolean {
  if (a.length !== expected.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== expected[i]) return false;
  }
  return true;
}

const app = await loadApp({ imports: canvasImports });

// 1. The render: the scene through the binding, as a zero-copy view.
const view = app.render(W, H);
pin("render", bytesEqual(view, recorded.rendered), `${view.length} bytes`);
pin("render is a live view", view.byteLength > 0);

// 2. The view lifetime: release clears the counter; skipping it leaks.
app.release(view);
pin("after release, live objects", app.liveObjects() === 0, `${app.liveObjects()}`);
const kept = app.render(W, H);
pin("the unreleased view leaks", app.liveObjects() === 1, `${app.liveObjects()}`);
app.release(kept);
pin("released late, live objects", app.liveObjects() === 0, `${app.liveObjects()}`);

// 3. The round trip: put then get answers the exact bytes.
const rt = app.roundTrip(new Uint8Array(recorded.rendered), W, H);
pin("roundtrip", bytesEqual(rt, recorded.rendered));
app.release(rt);

// 4. The filter: the recorded expected output, byte for byte, riding the
// result out as a view (the boundary's parameters are inputs).
const blurred = app.filter(new Uint8Array(recorded.rendered), W, H);
pin("filter output", bytesEqual(blurred, recorded.filtered));
app.release(blurred);
// The refusal law: a shape outside the size law or a short source
// answers the empty Bytes.
const refused = app.filter(new Uint8Array(4), W, H);
pin("filter refuses the short source", refused.byteLength === 0);
app.release(refused);

// The scenario's budget, stated and pinned: one 16x12 scene through the
// render, one round trip, one filter pass — and zero leaks at exit.
console.log(`live objects at exit: ${app.liveObjects()}`);
pin("exit leak-free", app.liveObjects() === 0);
