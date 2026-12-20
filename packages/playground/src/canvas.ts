/**
 * The playground's canvas surface maker: the real-browser path of the
 * `rho_canvas` binding. `rhoCanvasGroupFor`'s default maker answers the
 * deterministic software canvas; a page (or a worker, where a real canvas
 * exists) passes this maker instead so a drawing program renders through
 * the browser's own 2D engine:
 *
 * - In a worker there is no `document`; OffscreenCanvas is the canvas a
 *   worker draws to, and it carries the same 2D context. That is the
 *   binding's offscreen-canvas-in-workers path — the site's run worker
 *   executes every program here, so a std/canvas program renders on an
 *   OffscreenCanvas without ever touching the page.
 * - On the main thread, `document.createElement("canvas")` answers the
 *   same pixel laws when OffscreenCanvas is unavailable.
 * - With neither (a non-browser embedder), the maker answers undefined
 *   and the host falls back to the software canvas — the caller composes
 *   the two (`browserCanvasSurfaceMaker ?? softwareCanvasMaker`), so the
 *   group never loses its deterministic floor.
 *
 * The pixel laws are the surface contract's: `putPixels` rides the spec's
 * `putImageData` (replace, no composite — and the bytes are copied into
 * the ImageData the spec requires, since an ImageData owns its
 * Uint8ClampedArray), `getPixels` rides `getImageData` (straight RGBA out,
 * as the spec reads back), fills and strokes ride the context's own
 * compositing and antialiasing. The round trip and opaque paints stay
 * host-exact; a browser's stroke antialiases its edges and its low-alpha
 * storage may drift a step through premultiplication — the places the
 * unit header says a real surface keeps its own opinion.
 */

import type { CanvasSurface } from "@play-rho/compiler";

/** The 2D context a browser surface draws through (OffscreenCanvas or not). */
type Ctx2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/**
 * Build one browser-backed surface, or undefined when this environment
 * has no canvas at all. `willReadFrequently` keeps the context on the
 * CPU-backed storage — a pixel filter reads every frame, and the GPU
 * readback path is pure overhead for it.
 */
export function browserCanvasSurface(w: number, h: number): CanvasSurface | undefined {
  let canvas: OffscreenCanvas | HTMLCanvasElement;
  let ctx: Ctx2D | null;
  if (typeof OffscreenCanvas === "function") {
    canvas = new OffscreenCanvas(w, h);
    ctx = canvas.getContext("2d", { willReadFrequently: true });
  } else if (typeof document !== "undefined") {
    const el = document.createElement("canvas");
    el.width = w;
    el.height = h;
    canvas = el;
    ctx = el.getContext("2d", { willReadFrequently: true });
  } else {
    return undefined;
  }
  if (ctx === null) return undefined;

  let fill = "rgba(0, 0, 0, 1)";
  let stroke = "rgba(0, 0, 0, 1)";
  let lineWidth = 1;

  const css = (r: number, g: number, b: number, a: number): string =>
    `rgba(${r}, ${g}, ${b}, ${a / 255})`;

  return {
    width: () => w,
    height: () => h,
    setFill(r, g, b, a) {
      fill = css(r, g, b, a);
    },
    setStroke(r, g, b, a) {
      stroke = css(r, g, b, a);
    },
    setStrokeWidth(px) {
      lineWidth = px;
    },
    fillRect(x, y, rw, rh) {
      if (rw <= 0 || rh <= 0) return;
      ctx!.fillStyle = fill;
      ctx!.fillRect(x, y, rw, rh);
    },
    strokeRect(x, y, rw, rh) {
      if (rw <= 0 || rh <= 0 || lineWidth <= 0) return;
      ctx!.strokeStyle = stroke;
      ctx!.lineWidth = lineWidth;
      ctx!.strokeRect(x, y, rw, rh);
    },
    putPixels(data, x, y, rw, rh) {
      if (rw <= 0 || rh <= 0) return false;
      if (x < 0 || y < 0 || x + rw > w || y + rh > h) return false;
      const need = rw * rh * 4;
      if (data.length < need) return false;
      // An ImageData owns its clamped array, so the region is copied once
      // here — the borrowed window is the call, and the surface never
      // looks at the module's memory again.
      const image = new ImageData(new Uint8ClampedArray(data.subarray(0, need)), rw, rh);
      ctx!.putImageData(image, x, y);
      return true;
    },
    getPixels(dst, x, y, rw, rh) {
      if (rw <= 0 || rh <= 0) return false;
      if (x < 0 || y < 0 || x + rw > w || y + rh > h) return false;
      const need = rw * rh * 4;
      if (dst.length < need) return false;
      const region = ctx!.getImageData(x, y, rw, rh);
      dst.set(region.data);
      return true;
    },
    close() {
      // A canvas element has no host-side disposal; shrinking both
      // dimensions releases the backing store where the engine offers it,
      // and every later call is the dead-surface law (the group removed
      // the handle already).
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

/**
 * The maker `rhoCanvasGroupFor` takes: the browser surface where one
 * exists, undefined where none does (the caller falls back to the software
 * canvas — the composition keeps the group total on every host).
 */
export function browserCanvasSurfaceMaker(w: number, h: number): CanvasSurface | undefined {
  return browserCanvasSurface(w, h);
}
