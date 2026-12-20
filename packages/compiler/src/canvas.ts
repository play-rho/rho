/**
 * The host canvas: the built-in `rho_canvas` group std/canvas wraps, plus
 * the deterministic software surface that backs it where no real canvas
 * exists. The clock's precedent, one namespace over: the group is NOT
 * something the compiler builds into every module — only a source whose
 * reachable externs name `rho_canvas` carries the import, and a host binds
 * the group exactly when the module declares it (`rhoCanvasGroupFor`), so a
 * program that never draws instantiates with no canvas group at all.
 *
 * THE TWO SURFACES. A surface maker answers one surface per
 * `canvasCreateHost` call; the group is surface-agnostic and speaks the
 * pixel law through the `CanvasSurface` interface:
 *
 * - `SoftwareCanvas` — the deterministic reference this file implements:
 *   an RGBA byte buffer, integer-cover fills, crisp-ring strokes and the
 *   exact source-over blend stated below. This is the surface `rho run`
 *   and `rho test` bind on Node, the site's fallback where no DOM canvas
 *   exists, and the surface every recorded pin in the repository speaks
 *   for.
 * - A browser embedder (the site's playground core) passes a maker that
 *   answers OffscreenCanvas-backed surfaces in a worker (a worker has no
 *   `document`; OffscreenCanvas is the canvas a worker draws to) and
 *   HTMLCanvasElement-backed ones on a page. A real surface follows the
 *   browser's own laws — `putImageData`/`getImageData` are the spec's
 *   pixel-exact pair, strokes antialias and low-alpha storage may drift a
 *   step through premultiplication — so the two surfaces agree exactly on
 *   the round trip and on opaque paints, and the docs say which pins
 *   speak for which surface.
 *
 * THE RAW BOUNDARY. The group binds the raw import law, not the typed
 * convenience layer: a `Bytes` parameter arrives as the heap object's
 * pointer (length in the header at +12, payload behind the data pointer at
 * +20 — see wasm/abiwrappers.ts), and the surface reads or writes THAT
 * memory in place during the call. That is the zero-copy window the unit's
 * header states: a `putPixels` source and a `getPixels` destination are
 * module-owned buffers the host touches only while the call runs — no
 * host-side pixel allocation on either path, and the surface's view of the
 * memory dies with the call (a later memory growth detaches it, and the
 * surface never looks again). Every read and write is bounds-checked
 * against the memory's current size before any byte moves — a module that
 * lies about a length or a pointer gets the refused-call answer, never a
 * host-side RangeError escaping into the module call.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

/**
 * The wasm import namespace rho's host canvas rides: `rho_canvas`, the
 * (module, field) pairs the std/canvas unit's extern declarations spell.
 */
export const RHO_CANVAS_NAMESPACE = "rho_canvas";

/**
 * The surface-size law every host honors: a `canvasCreateHost` request past
 * these bounds is refused (the dead-canvas answer, handle 0) — deterministic
 * on every surface, comfortably inside every real engine's own caps, and
 * the area bound keeps one RGBA surface inside tens of megabytes.
 */
export const CANVAS_MAX_SIDE = 16384;
export const CANVAS_MAX_AREA = 1 << 24;

/**
 * The bytes one w*h pixel region rides: four per pixel, straight
 * (unpremultiplied) RGBA, row-major, top to bottom.
 */
export function canvasRegionBytes(w: number, h: number): number {
  return w * h * 4;
}

/**
 * One drawing surface: the pixel law the group speaks, one instance per
 * `canvasCreateHost` the host accepted. Coordinates are surface pixels;
 * every method may assume the group already checked the handle's liveness
 * and the size bounds it states.
 */
export interface CanvasSurface {
  /** The surface width in pixels (the `canvasWidth` answer). */
  width(): number;
  /** The surface height in pixels (the `canvasHeight` answer). */
  height(): number;
  /** The fill color's straight RGBA components, each 0..255. */
  setFill(r: number, g: number, b: number, a: number): void;
  /** The stroke color's straight RGBA components, each 0..255. */
  setStroke(r: number, g: number, b: number, a: number): void;
  /** The stroke width in pixels (non-negative; the caller clamps). */
  setStrokeWidth(px: number): void;
  /** Fill the rect with the current fill color, source-over. */
  fillRect(x: number, y: number, w: number, h: number): void;
  /** Stroke the rect's border with the current stroke color and width. */
  strokeRect(x: number, y: number, w: number, h: number): void;
  /**
   * Replace the rect's pixels with the first `w*h*4` bytes of `data` (the
   * ImageData law: no composite, alpha copied verbatim). False when the
   * rect leaves the surface or `data` is shorter than the region.
   */
  putPixels(data: Uint8Array, x: number, y: number, w: number, h: number): boolean;
  /**
   * Write the rect's pixels into the first `w*h*4` bytes of `dst`. False
   * when the rect leaves the surface or `dst` is shorter than the region.
   */
  getPixels(dst: Uint8Array, x: number, y: number, w: number, h: number): boolean;
  /** Release the surface; every later call is the dead-surface law. Idempotent. */
  close(): void;
}

/** The clamp every color component rides: anything outside 0..255 clamps in. */
function clamp8(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/**
 * The deterministic software surface: the reference implementation the
 * recorded pins speak for. One RGBA byte buffer, four bytes per pixel,
 * cleared to transparent black (0,0,0,0 — the canvas a fresh 2D context
 * answers). The laws, stated exactly:
 *
 * - FILL — integer cover: the rect covers pixel columns
 *   `[max(0, x), min(width, x + w))` and rows likewise; a non-positive
 *   width or height covers nothing. Each covered pixel composites the fill
 *   color OVER the stored pixel.
 * - STROKE — the crisp ring: with `out = ceil(lineWidth / 2)` and
 *   `inn = floor(lineWidth / 2)`, the stroke covers every pixel of the
 *   outer box `[x-out, y-out, w+2*out, h+2*out)` that the inner box
 *   `[x+inn, y+inn, w-2*inn, h-2*inn)` does not; an empty rect or a
 *   non-positive width draws nothing. No antialiasing — a browser's own
 *   stroke antialiases its edges, so edge pixels may differ there (the
 *   unit header says which pins speak for which surface).
 * - BLEND — source-over on straight 8-bit values, computed in f64 and
 *   rounded once per channel with Math.round (ties toward +infinity; every
 *   quantity here is non-negative): `outA = sa + da*(1-sa)` is the 0..1
 *   coverage (scaled back by 255 for the stored alpha), and
 *   `outC = (c*sa + dstC*da*(1-sa)) / outA` is already the 0..255 channel
 *   answer — the terms carry the components' own units, so no rescale.
 *   An opaque source (a = 255) replaces exactly, a fully transparent
 *   source (a = 0) is a no-op — the two cases every host agrees on
 *   bit-for-bit.
 * - PUT/GET — putPixels copies bytes, it never composites (the ImageData
 *   law); getPixels writes the same layout back. The rect must sit fully
 *   inside the surface — the binding refuses (answers false) where a
 *   browser clips silently, because a filter never wants a silent clip.
 */
export class SoftwareCanvas implements CanvasSurface {
  private buf: Uint8Array | undefined;
  private readonly w: number;
  private readonly h: number;
  private fillR = 0;
  private fillG = 0;
  private fillB = 0;
  private fillA = 255;
  private strokeR = 0;
  private strokeG = 0;
  private strokeB = 0;
  private strokeA = 255;
  private strokeW = 1;

  constructor(width: number, height: number) {
    this.w = width;
    this.h = height;
    this.buf = new Uint8Array(width * height * 4);
  }

  width(): number {
    return this.w;
  }

  height(): number {
    return this.h;
  }

  setFill(r: number, g: number, b: number, a: number): void {
    this.fillR = clamp8(r);
    this.fillG = clamp8(g);
    this.fillB = clamp8(b);
    this.fillA = clamp8(a);
  }

  setStroke(r: number, g: number, b: number, a: number): void {
    this.strokeR = clamp8(r);
    this.strokeG = clamp8(g);
    this.strokeB = clamp8(b);
    this.strokeA = clamp8(a);
  }

  setStrokeWidth(px: number): void {
    // A negative width draws nothing, and so does a non-finite one: both
    // clamp to the no-op zero here, so the ring loop below never sees a
    // NaN bound.
    this.strokeW = Number.isFinite(px) && px > 0 ? px : 0;
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    const buf = this.buf;
    if (buf === undefined || w <= 0 || h <= 0) return;
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(this.w, x + w);
    const y1 = Math.min(this.h, y + h);
    if (x0 >= x1 || y0 >= y1) return;
    const { fillR, fillG, fillB, fillA } = this;
    for (let row = y0; row < y1; row++) {
      let at = (row * this.w + x0) * 4;
      for (let col = x0; col < x1; col++) {
        this.composite(buf, at, fillR, fillG, fillB, fillA);
        at += 4;
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number): void {
    const buf = this.buf;
    if (buf === undefined || w <= 0 || h <= 0 || this.strokeW <= 0) return;
    // setStrokeWidth clamped the width, so `half` is finite and positive.
    const half = this.strokeW / 2;
    const out = Math.ceil(half);
    const inn = Math.floor(half);
    const ox0 = Math.max(0, x - out);
    const oy0 = Math.max(0, y - out);
    const ox1 = Math.min(this.w, x + w + out);
    const oy1 = Math.min(this.h, y + h + out);
    if (ox0 >= ox1 || oy0 >= oy1) return;
    const ix0 = x + inn;
    const iy0 = y + inn;
    const ix1 = x + w - inn;
    const iy1 = y + h - inn;
    const { strokeR, strokeG, strokeB, strokeA } = this;
    for (let row = oy0; row < oy1; row++) {
      const insideRow = row >= iy0 && row < iy1;
      let at = (row * this.w + ox0) * 4;
      for (let col = ox0; col < ox1; col++) {
        const inside = insideRow && col >= ix0 && col < ix1;
        if (!inside) {
          this.composite(buf, at, strokeR, strokeG, strokeB, strokeA);
        }
        at += 4;
      }
    }
  }

  putPixels(data: Uint8Array, x: number, y: number, w: number, h: number): boolean {
    const buf = this.buf;
    if (buf === undefined || w <= 0 || h <= 0) return false;
    if (x < 0 || y < 0 || x + w > this.w || y + h > this.h) return false;
    const need = w * h * 4;
    if (data.length < need) return false;
    const rowBytes = w * 4;
    let src = 0;
    let dst = (y * this.w + x) * 4;
    for (let row = 0; row < h; row++) {
      buf.set(data.subarray(src, src + rowBytes), dst);
      src += rowBytes;
      dst += this.w * 4;
    }
    return true;
  }

  getPixels(dst: Uint8Array, x: number, y: number, w: number, h: number): boolean {
    const buf = this.buf;
    if (buf === undefined || w <= 0 || h <= 0) return false;
    if (x < 0 || y < 0 || x + w > this.w || y + h > this.h) return false;
    const need = w * h * 4;
    if (dst.length < need) return false;
    const rowBytes = w * 4;
    let src = (y * this.w + x) * 4;
    let dstAt = 0;
    for (let row = 0; row < h; row++) {
      dst.set(buf.subarray(src, src + rowBytes), dstAt);
      src += this.w * 4;
      dstAt += rowBytes;
    }
    return true;
  }

  close(): void {
    this.buf = undefined;
  }

  /**
   * Composite `r,g,b,a` over the pixel at `at`: opaque replaces exactly,
   * transparent is a no-op, anything else rides the blend law above.
   */
  private composite(buf: Uint8Array, at: number, r: number, g: number, b: number, a: number): void {
    if (a >= 255) {
      buf[at] = r;
      buf[at + 1] = g;
      buf[at + 2] = b;
      buf[at + 3] = 255;
      return;
    }
    if (a <= 0) return;
    const sa = a / 255;
    const da = buf[at + 3]! / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) {
      buf[at] = 0;
      buf[at + 1] = 0;
      buf[at + 2] = 0;
      buf[at + 3] = 0;
      return;
    }
    const keep = da * (1 - sa);
    // The channel terms are 0..255 units already (`c*sa + dstC*keep`),
    // so dividing by outA answers the 0..255 result — one round, no
    // rescale. outA is the 0..1 coverage, so it alone scales by 255.
    buf[at] = clamp8(Math.round((r * sa + buf[at]! * keep) / outA));
    buf[at + 1] = clamp8(Math.round((g * sa + buf[at + 1]! * keep) / outA));
    buf[at + 2] = clamp8(Math.round((b * sa + buf[at + 2]! * keep) / outA));
    buf[at + 3] = clamp8(Math.round(outA * 255));
  }
}

/**
 * One surface per accepted create, at the requested size: the maker a host
 * passes to `rhoCanvasGroupFor`. The group applies the size law first and
 * calls the maker only for a request inside it; `undefined` is the
 * create-refused answer (the dead-canvas handle 0 the unit's docs state).
 */
export type CanvasSurfaceMaker = (width: number, height: number) => CanvasSurface | undefined;

/**
 * The default surface maker: the software canvas, the surface every host
 * without a real one draws to and every recorded pin speaks for.
 */
export function softwareCanvasMaker(w: number, h: number): CanvasSurface {
  return new SoftwareCanvas(w, h);
}

/**
 * The built-in canvas as the exact import-object binding the wasm bytes in
 * `wasm` declare — the law `rho run`, `rho test` and the site's run paths
 * apply: every FUNCTION import in the `rho_canvas` namespace binds the
 * group's function under the field as the section spells it, falling back
 * to the plain name after the field's last `.` (an extern declared in an
 * imported file arrives qualified — `canvas.canvasCreateHost` — and binds
 * the plain one). Undefined when the module declares no `rho_canvas`
 * function import at all, so a non-canvas module's host merges nothing and
 * keeps the empty-import default.
 *
 * `makeSurface` answers one surface per accepted `canvasCreateHost`; the
 * default is the software canvas. A browser embedder passes a maker that
 * answers OffscreenCanvas surfaces in a worker and page-canvas surfaces on
 * the main thread (see the site's playground core).
 *
 * The surfaces are per-run state (handles, pixel buffers), so the binding
 * carries an `attach` hook beside its imports, exactly the protocol
 * `typedExternImports` runs: call it once the instance exists, before any
 * module code can run — `instantiateRho`'s `imports` option does NOT call
 * it for the caller, and neither does the CLI's raw merge; every host that
 * builds this group calls `attach` itself right after instantiate. A group
 * function that runs before its attach is the loud internal error, never a
 * silent wrong answer.
 */
export function rhoCanvasGroupFor(
  wasm: Uint8Array<ArrayBufferLike>,
  makeSurface: CanvasSurfaceMaker = softwareCanvasMaker,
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
    if (imp.kind === "function" && imp.module === RHO_CANVAS_NAMESPACE) {
      wanted = true;
      break;
    }
  }
  if (!wanted) return undefined;

  // The per-run surface registry: handles count up from 1 and are never
  // reused inside a run, so a stale copy of a closed Canvas value can never
  // alias a surface a later open created.
  const surfaces = new Map<number, CanvasSurface>();
  let nextHandle = 1;
  let instance: WebAssembly.Instance | undefined;

  /** The module's memory views, fresh per call (a growth replaces the buffer). */
  const views = (): { view: DataView; bytes: Uint8Array } => {
    const memory = instance?.exports["memory"];
    if (!(memory instanceof WebAssembly.Memory)) {
      throw new Error("the module exports no memory — a canvas pixel region cannot cross");
    }
    const buffer = memory.buffer;
    return { view: new DataView(buffer), bytes: new Uint8Array(buffer) };
  };

  /** The live surface for a handle, or undefined when the handle is dead. */
  const live = (handle: number): CanvasSurface | undefined => {
    if (!Number.isInteger(handle) || handle <= 0) return undefined;
    return surfaces.get(handle);
  };

  /** True when a w*h pixel region is a legal rect on some surface edge. */
  const legalRect = (w: number, h: number): boolean => w > 0 && h > 0;

  const group: Record<string, (...args: unknown[]) => unknown> = {
    canvasCreateHost(width: unknown, height: unknown): number {
      const w = width as number;
      const h = height as number;
      if (!Number.isInteger(w) || !Number.isInteger(h)) return 0;
      if (w < 1 || h < 1 || w > CANVAS_MAX_SIDE || h > CANVAS_MAX_SIDE) return 0;
      if (w * h > CANVAS_MAX_AREA) return 0;
      const surface = makeSurface(w, h);
      if (surface === undefined) return 0;
      const handle = nextHandle;
      nextHandle += 1;
      surfaces.set(handle, surface);
      return handle;
    },
    canvasCloseHost(handle: unknown): number {
      const h = handle as number;
      const surface = live(h);
      if (surface === undefined) return 0;
      surfaces.delete(h);
      surface.close();
      return 1;
    },
    canvasWidthHost(handle: unknown): number {
      return live(handle as number)?.width() ?? 0;
    },
    canvasHeightHost(handle: unknown): number {
      return live(handle as number)?.height() ?? 0;
    },
    canvasFillStyleHost(handle: unknown, r: unknown, g: unknown, b: unknown, a: unknown): void {
      live(handle as number)?.setFill(r as number, g as number, b as number, a as number);
    },
    canvasStrokeStyleHost(handle: unknown, r: unknown, g: unknown, b: unknown, a: unknown): void {
      live(handle as number)?.setStroke(r as number, g as number, b as number, a as number);
    },
    canvasStrokeWidthHost(handle: unknown, px: unknown): void {
      live(handle as number)?.setStrokeWidth(px as number);
    },
    canvasFillRectHost(handle: unknown, x: unknown, y: unknown, w: unknown, h: unknown): void {
      live(handle as number)?.fillRect(x as number, y as number, w as number, h as number);
    },
    canvasStrokeRectHost(handle: unknown, x: unknown, y: unknown, w: unknown, h: unknown): void {
      live(handle as number)?.strokeRect(x as number, y as number, w as number, h as number);
    },
    canvasPutPixelsHost(
      handle: unknown,
      ptr: unknown,
      x: unknown,
      y: unknown,
      w: unknown,
      h: unknown,
    ): number {
      const surface = live(handle as number);
      const rw = w as number;
      const rh = h as number;
      if (surface === undefined || !legalRect(rw, rh)) return 0;
      const { view, bytes: mem } = views();
      const p = ptr as number;
      if (!Number.isInteger(p) || p < 0) return 0;
      // The header law: length at +12, the payload behind the data pointer
      // at +20. Both the object header and the claimed region must sit
      // inside linear memory before any byte moves.
      const size = mem.byteLength;
      if (p + 24 > size) return 0;
      const len = view.getUint32(p + 12, true);
      const dataPtr = view.getUint32(p + 20, true);
      const need = rw * rh * 4;
      if (len < need) return 0;
      if (dataPtr + need > size) return 0;
      return surface.putPixels(mem.subarray(dataPtr, dataPtr + need), x as number, y as number, rw, rh)
        ? 1
        : 0;
    },
    canvasGetPixelsHost(
      handle: unknown,
      ptr: unknown,
      x: unknown,
      y: unknown,
      w: unknown,
      h: unknown,
    ): number {
      const surface = live(handle as number);
      const rw = w as number;
      const rh = h as number;
      if (surface === undefined || !legalRect(rw, rh)) return 0;
      const { view, bytes: mem } = views();
      const p = ptr as number;
      if (!Number.isInteger(p) || p < 0) return 0;
      const size = mem.byteLength;
      if (p + 24 > size) return 0;
      const len = view.getUint32(p + 12, true);
      const dataPtr = view.getUint32(p + 20, true);
      const need = rw * rh * 4;
      if (len < need) return 0;
      if (dataPtr + need > size) return 0;
      return surface.getPixels(mem.subarray(dataPtr, dataPtr + need), x as number, y as number, rw, rh)
        ? 1
        : 0;
    },
  };

  // Bind every declared import under the field spelling the section carries
  // (exact first, then the plain name after the last dot). A declared name
  // the table does not cover stays unbound — the engine's missing-import
  // error names it, the loud refusal every extern gives.
  const imports: WebAssembly.Imports = { [RHO_CANVAS_NAMESPACE]: {} };
  const ns = imports[RHO_CANVAS_NAMESPACE] as Record<string, ((...args: unknown[]) => unknown) | undefined>;
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== "function" || imp.module !== RHO_CANVAS_NAMESPACE) continue;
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
