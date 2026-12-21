/**
 * The real-hardware half of the `rho_webgl` group: a `WebglContext`
 * implementation over the platform's `WebGLRenderingContext` — the embedder
 * the compiler's host binding anticipates. The replay engine in
 * `@play-rho/compiler` implements the same interface over RECORDED
 * transcripts; this file swaps the recording for the platform's GL, and a
 * binding's replay contract then runs unchanged against real hardware: the
 * same rho programs drive both engines, and the engine's structural answers
 * — every byte count, status flag, state read, refusal condition and error
 * position — must agree byte for byte. The one deliberate divergence is the
 * frame's own pixels: a real context's pixels are its opinion, held to the
 * GL raster law (a fragment's exact RGBA, the clear color's exact RGBA, and
 * the pixel set the center-sample fill of the drawn geometry carries), never
 * to the recorded fixture's authored frame.
 *
 * THE CONTRACT THIS FILE KEEPS (the replay engine's law, GL flavored):
 * - Refusals are negative condition codes, never throws: `EINVAL` for an
 *   out-of-law request (a kind, target, mode, cap, mask, type or size no
 *   GL ES 2.0 call accepts; an upload whose byte count is not the stated
 *   `w*h*4`; a state read whose ask clips; an empty upload), `EBADF` for
 *   every dead handle — a deleted resource, a location the context never
 *   issued, a draw or an upload with nothing current or bound. `ENOENT`
 *   never answers here: the no-such-context condition is the MAKER's
 *   (a name outside the host's shape table), exactly the recorded farm's.
 * - The error position is the CALL COUNTER — the stream commands consumed
 *   so far. The same calls in the same order consume the same count on both
 *   engines, so the replay's positioned refusals replay identically here.
 *   Releases are ownership, not the stream: a delete never moves the
 *   counter, on either engine.
 * - `EIO` (the replay-mismatch condition) never answers here. A call the
 *   recording would refuse as a mismatch is, against real hardware, a
 *   valid GL call the hardware answers. That asymmetry is the recorded
 *   pins' boundary, not a divergence in the contract: everything the
 *   recorded pins state ABOUT THE HARDWARE'S ANSWERS (counts, statuses,
 *   state values, positions) this file must reproduce.
 * - `close()` releases every live resource and is idempotent; the group
 *   tombstones the call counter before calling it, so a refusal on a
 *   closed handle is still positioned.
 *
 * Two GL details the closed command vocabulary hides, kept as documented
 * implementation behavior: `vertexAttribPointer` also ENABLES the attribute
 * array (the vocabulary has no `enableVertexAttribArray` command, and a
 * draw reads no attribute without one); and a location query the program
 * carries no location for answers `EINVAL` (GL's own "-1 = none" cannot
 * cross the binding's condition-code wire law).
 *
 * Zero Node-only dependencies — the embedder runs in the browser, where the
 * context maker answers over an `OffscreenCanvas` (a detached canvas element
 * where the platform lacks the constructor).
 */

import type { WebglContext, WebglContextMaker } from "@play-rho/compiler";

/** The GL ES 2.0 constants the embedder's laws name (the values the GL spec spells). */
const GL_VERTEX_SHADER = 35633;
const GL_FRAGMENT_SHADER = 35632;
const GL_ARRAY_BUFFER = 34962;
const GL_ELEMENT_ARRAY_BUFFER = 34963;
const GL_TEXTURE_2D = 3553;
const GL_FLOAT = 5126;
const GL_UNSIGNED_BYTE = 5121;
const GL_UNSIGNED_SHORT = 5123;
const GL_DEPTH_TEST = 2929;
const GL_BLEND = 3042;
const GL_CULL_FACE = 2884;
const GL_SCISSOR_TEST = 3089;
const GL_COLOR_BUFFER_BIT = 16384;
const GL_DEPTH_BUFFER_BIT = 256;
const GL_STENCIL_BUFFER_BIT = 1024;
const GL_COLOR_CLEAR_VALUE = 3106;
const GL_VIEWPORT = 2978;

/** The condition codes a context's calls answer (the compiler's own constants' values). */
const EINVAL = -4;
const EBADF = -3;

/** One shape the embedder host serves: the name a program creates and the drawing buffer's size. */
export interface WebglShape {
  readonly name: string;
  readonly width: number;
  readonly height: number;
}

/** True when a mode is one the GL ES 2.0 draw calls accept. */
function legalDrawMode(mode: number): boolean {
  return mode >= 0 && mode <= 6 && Number.isInteger(mode);
}

/** True when a cap is one `enable` accepts — the closed four the binding's law carries. */
function legalEnableCap(cap: number): boolean {
  return cap === GL_CULL_FACE || cap === GL_DEPTH_TEST || cap === GL_BLEND || cap === GL_SCISSOR_TEST;
}

/** True when a mask carries no bit outside the three buffer bits. */
function legalClearMask(mask: number): boolean {
  return (
    Number.isInteger(mask) && mask >= 0 && (mask & ~(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT | GL_STENCIL_BUFFER_BIT)) === 0
  );
}

/** One live WebGL context as the `rho_webgl` group drives it, over the platform's GL. */
export class RealWebglContext implements WebglContext {
  readonly name: string;
  readonly width: number;
  readonly height: number;

  private readonly gl: WebGLRenderingContext;
  private readonly canvas: OffscreenCanvas | HTMLCanvasElement;
  private readonly shaders = new Map<number, WebGLShader>();
  private readonly programs = new Map<number, WebGLProgram>();
  private readonly buffers = new Map<number, WebGLBuffer>();
  private readonly textures = new Map<number, WebGLTexture>();
  /** The uniform locations the context issued: the embedder's numeric id -> the GL location object. */
  private readonly uniformLocations = new Map<number, WebGLUniformLocation>();
  /** The attribute locations the context issued: the embedder's numeric id -> the GL attribute index. */
  private readonly attribLocations = new Map<number, number>();
  private nextId = 1;
  /** The stream commands consumed so far (the position every error carries). */
  private counter = 0;
  /** The current program (useProgram sets it; a delete of the current clears it). */
  private currentProgram: number | undefined;
  /** The buffer bindings: target -> the live buffer id bound there (0 = none). */
  private readonly boundBuffers = new Map<number, number>();
  /** The texture bindings: target -> the live texture id bound there (0 = none). */
  private readonly boundTextures = new Map<number, number>();

  constructor(name: string, width: number, height: number) {
    this.name = name;
    this.width = width;
    this.height = height;
    // The drawing buffer carries the shape's exact size; the drawing buffer
    // survives a read after a draw without a compositing frame, and the
    // raster stays single-sampled so the pixel law is the plain fill law.
    if (typeof OffscreenCanvas === "function") {
      this.canvas = new OffscreenCanvas(width, height);
    } else {
      const element = document.createElement("canvas");
      element.width = width;
      element.height = height;
      this.canvas = element;
    }
    const gl = this.canvas.getContext("webgl", {
      preserveDrawingBuffer: true,
      antialias: false,
      depth: true,
      stencil: false,
      // The drawing buffer carries no alpha channel: every read answers
      // opaque frames (alpha 255), the recorded pins' own convention — and
      // the one channel whose readback some ANGLE backends leave at zero.
      alpha: false,
      powerPreference: "low-power",
    }) as WebGLRenderingContext | null;
    if (gl === null) {
      throw new Error("this platform answers no WebGLRenderingContext (the maker refuses the create instead)");
    }
    this.gl = gl;
  }

  callCounter(): number {
    return this.counter;
  }

  liveResources(): number {
    return this.shaders.size + this.programs.size + this.buffers.size + this.textures.size;
  }

  /** A fresh resource id: count up from 1, never reused inside a context. */
  private issue(): number {
    const id = this.nextId;
    this.nextId += 1;
    return id;
  }

  // -- shaders

  createShader(kind: number): number {
    if (kind !== GL_VERTEX_SHADER && kind !== GL_FRAGMENT_SHADER) return EINVAL;
    const shader = this.gl.createShader(kind === GL_VERTEX_SHADER ? this.gl.VERTEX_SHADER : this.gl.FRAGMENT_SHADER);
    if (shader === null) return EBADF;
    const id = this.issue();
    this.shaders.set(id, shader);
    this.counter += 1;
    return id;
  }

  deleteShader(id: number): number {
    const shader = this.shaders.get(id);
    if (shader === undefined) return EBADF;
    this.gl.deleteShader(shader);
    this.shaders.delete(id);
    return 0;
  }

  shaderSource(id: number, src: string): number {
    const shader = this.shaders.get(id);
    if (shader === undefined) return EBADF;
    this.gl.shaderSource(shader, src);
    this.counter += 1;
    return 0;
  }

  compileShader(id: number): number {
    const shader = this.shaders.get(id);
    if (shader === undefined) return EBADF;
    this.gl.compileShader(shader);
    this.counter += 1;
    return 0;
  }

  shaderStatus(id: number): number {
    const shader = this.shaders.get(id);
    if (shader === undefined) return EBADF;
    this.counter += 1;
    return this.gl.getShaderParameter(shader, this.gl.COMPILE_STATUS) ? 1 : 0;
  }

  // -- programs

  createProgram(): number {
    const program = this.gl.createProgram();
    if (program === null) return EBADF;
    const id = this.issue();
    this.programs.set(id, program);
    this.counter += 1;
    return id;
  }

  deleteProgram(id: number): number {
    const program = this.programs.get(id);
    if (program === undefined) return EBADF;
    this.gl.deleteProgram(program);
    this.programs.delete(id);
    if (this.currentProgram === id) this.currentProgram = undefined;
    return 0;
  }

  attachShader(prog: number, shader: number): number {
    const program = this.programs.get(prog);
    const shaderObj = this.shaders.get(shader);
    if (program === undefined || shaderObj === undefined) return EBADF;
    this.gl.attachShader(program, shaderObj);
    this.counter += 1;
    return 0;
  }

  linkProgram(prog: number): number {
    const program = this.programs.get(prog);
    if (program === undefined) return EBADF;
    this.gl.linkProgram(program);
    this.counter += 1;
    return 0;
  }

  programStatus(prog: number): number {
    const program = this.programs.get(prog);
    if (program === undefined) return EBADF;
    this.counter += 1;
    return this.gl.getProgramParameter(program, this.gl.LINK_STATUS) ? 1 : 0;
  }

  useProgram(prog: number): number {
    const program = this.programs.get(prog);
    if (program === undefined) return EBADF;
    this.gl.useProgram(program);
    this.currentProgram = prog;
    this.counter += 1;
    return 0;
  }

  attribLocation(prog: number, name: string): number {
    const program = this.programs.get(prog);
    if (program === undefined) return EBADF;
    const index = this.gl.getAttribLocation(program, name);
    // GL answers -1 for a name the program carries no location for; the
    // binding's wire law cannot carry it (a negative is a condition code),
    // so the query refuses with the invalid-argument condition instead —
    // and moves nothing, a refused call's law.
    if (index < 0) return EINVAL;
    const id = this.issue();
    this.attribLocations.set(id, index);
    this.counter += 1;
    return id;
  }

  uniformLocation(prog: number, name: string): number {
    const program = this.programs.get(prog);
    if (program === undefined) return EBADF;
    const location = this.gl.getUniformLocation(program, name);
    if (location === null) return EINVAL;
    const id = this.issue();
    this.uniformLocations.set(id, location);
    this.counter += 1;
    return id;
  }

  // -- buffers

  createBuffer(): number {
    const buffer = this.gl.createBuffer();
    if (buffer === null) return EBADF;
    const id = this.issue();
    this.buffers.set(id, buffer);
    this.counter += 1;
    return id;
  }

  deleteBuffer(id: number): number {
    const buffer = this.buffers.get(id);
    if (buffer === undefined) return EBADF;
    this.gl.deleteBuffer(buffer);
    this.buffers.delete(id);
    for (const [target, bound] of this.boundBuffers) {
      if (bound === id) this.boundBuffers.delete(target);
    }
    return 0;
  }

  bindBuffer(target: number, id: number): number {
    if (target !== GL_ARRAY_BUFFER && target !== GL_ELEMENT_ARRAY_BUFFER) return EINVAL;
    const buffer = id === 0 ? undefined : this.buffers.get(id);
    if (id !== 0 && buffer === undefined) return EBADF;
    this.gl.bindBuffer(
      target === GL_ARRAY_BUFFER ? this.gl.ARRAY_BUFFER : this.gl.ELEMENT_ARRAY_BUFFER,
      buffer ?? null,
    );
    if (id === 0) this.boundBuffers.delete(target);
    else this.boundBuffers.set(target, id);
    this.counter += 1;
    return 0;
  }

  bufferData(target: number, data: Uint8Array): number {
    if (target !== GL_ARRAY_BUFFER && target !== GL_ELEMENT_ARRAY_BUFFER) return EINVAL;
    if (data.length === 0) return EINVAL;
    const bound = this.boundBuffers.get(target);
    const buffer = bound === undefined ? undefined : this.buffers.get(bound);
    if (buffer === undefined) return EBADF;
    // gl.bufferData copies synchronously, so a view over the module's
    // memory is safe to hand across: the call's own raw-boundary law.
    this.gl.bufferData(
      target === GL_ARRAY_BUFFER ? this.gl.ARRAY_BUFFER : this.gl.ELEMENT_ARRAY_BUFFER,
      data,
      this.gl.STATIC_DRAW,
    );
    this.counter += 1;
    return data.length;
  }

  // -- the fixed-function state

  enable(cap: number): number {
    if (!legalEnableCap(cap)) return EINVAL;
    this.gl.enable(cap);
    this.counter += 1;
    return 0;
  }

  vertexAttribPointer(index: number, size: number, type: number, normalized: boolean, stride: number, offset: number): number {
    if (!Number.isInteger(index) || index < 0) return EINVAL;
    if (!Number.isInteger(size) || size < 1 || size > 4) return EINVAL;
    if (type !== GL_FLOAT) return EINVAL;
    if (!Number.isInteger(stride) || stride < 0) return EINVAL;
    if (!Number.isInteger(offset) || offset < 0) return EINVAL;
    const bound = this.boundBuffers.get(GL_ARRAY_BUFFER);
    const buffer = bound === undefined ? undefined : this.buffers.get(bound);
    if (buffer === undefined) return EBADF;
    const real = this.attribLocations.get(index);
    // The named attribute must be one a location query issued (the
    // handle-not-live law over the location registry); the GL index it
    // resolves to rides the registry.
    if (real === undefined) return EBADF;
    // The closed command vocabulary has no enableVertexAttribArray, and a
    // draw reads no attribute array without one — the embedder enables the
    // array it is about to point, the one hidden GL detail the replay's
    // recording never had to spell.
    this.gl.enableVertexAttribArray(real);
    this.gl.vertexAttribPointer(real, size, this.gl.FLOAT, normalized, stride, offset);
    this.counter += 1;
    return 0;
  }

  viewport(x: number, y: number, w: number, h: number): number {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(w) || !Number.isInteger(h)) return EINVAL;
    if (x < 0 || y < 0 || w < 0 || h < 0) return EINVAL;
    this.gl.viewport(x, y, w, h);
    this.counter += 1;
    return 0;
  }

  clearColor(r: number, g: number, b: number, a: number): number {
    this.gl.clearColor(r, g, b, a);
    this.counter += 1;
    return 0;
  }

  clear(mask: number): number {
    if (!legalClearMask(mask)) return EINVAL;
    this.gl.clear(mask);
    this.counter += 1;
    return 0;
  }

  // -- the draws

  drawArrays(mode: number, first: number, count: number): number {
    if (!legalDrawMode(mode)) return EINVAL;
    if (!Number.isInteger(first) || first < 0) return EINVAL;
    if (!Number.isInteger(count) || count <= 0) return EINVAL;
    const program = this.currentProgram === undefined ? undefined : this.programs.get(this.currentProgram);
    if (this.currentProgram === undefined || program === undefined) return EBADF;
    this.gl.drawArrays(mode, first, count);
    this.counter += 1;
    return 0;
  }

  drawElements(mode: number, count: number, type: number, offset: number): number {
    if (!legalDrawMode(mode)) return EINVAL;
    if (!Number.isInteger(count) || count <= 0) return EINVAL;
    if (type !== GL_UNSIGNED_BYTE && type !== GL_UNSIGNED_SHORT) return EINVAL;
    if (!Number.isInteger(offset) || offset < 0) return EINVAL;
    const program = this.currentProgram === undefined ? undefined : this.programs.get(this.currentProgram);
    if (this.currentProgram === undefined || program === undefined) return EBADF;
    const bound = this.boundBuffers.get(GL_ELEMENT_ARRAY_BUFFER);
    const elements = bound === undefined ? undefined : this.buffers.get(bound);
    // An indexed draw with no element array bound is the state error, the
    // binding's own law ("a draw with nothing bound is EBADF").
    if (elements === undefined) return EBADF;
    this.gl.drawElements(mode, count, type, offset);
    this.counter += 1;
    return 0;
  }

  // -- the uniforms

  uniform1f(loc: number, v: number): number {
    const location = this.uniformLocations.get(loc);
    if (location === undefined) return EBADF;
    const program = this.currentProgram === undefined ? undefined : this.programs.get(this.currentProgram);
    if (this.currentProgram === undefined || program === undefined) return EBADF;
    this.gl.uniform1f(location, v);
    this.counter += 1;
    return 0;
  }

  uniform2f(loc: number, x: number, y: number): number {
    const location = this.uniformLocations.get(loc);
    if (location === undefined) return EBADF;
    const program = this.currentProgram === undefined ? undefined : this.programs.get(this.currentProgram);
    if (this.currentProgram === undefined || program === undefined) return EBADF;
    this.gl.uniform2f(location, x, y);
    this.counter += 1;
    return 0;
  }

  uniform3f(loc: number, x: number, y: number, z: number): number {
    const location = this.uniformLocations.get(loc);
    if (location === undefined) return EBADF;
    const program = this.currentProgram === undefined ? undefined : this.programs.get(this.currentProgram);
    if (this.currentProgram === undefined || program === undefined) return EBADF;
    this.gl.uniform3f(location, x, y, z);
    this.counter += 1;
    return 0;
  }

  uniform4f(loc: number, x: number, y: number, z: number, w: number): number {
    const location = this.uniformLocations.get(loc);
    if (location === undefined) return EBADF;
    const program = this.currentProgram === undefined ? undefined : this.programs.get(this.currentProgram);
    if (this.currentProgram === undefined || program === undefined) return EBADF;
    this.gl.uniform4f(location, x, y, z, w);
    this.counter += 1;
    return 0;
  }

  // -- textures

  createTexture(): number {
    const texture = this.gl.createTexture();
    if (texture === null) return EBADF;
    const id = this.issue();
    this.textures.set(id, texture);
    this.counter += 1;
    return id;
  }

  deleteTexture(id: number): number {
    const texture = this.textures.get(id);
    if (texture === undefined) return EBADF;
    this.gl.deleteTexture(texture);
    this.textures.delete(id);
    for (const [target, bound] of this.boundTextures) {
      if (bound === id) this.boundTextures.delete(target);
    }
    return 0;
  }

  bindTexture(target: number, id: number): number {
    if (target !== GL_TEXTURE_2D) return EINVAL;
    const texture = id === 0 ? undefined : this.textures.get(id);
    if (id !== 0 && texture === undefined) return EBADF;
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture ?? null);
    if (id === 0) this.boundTextures.delete(target);
    else this.boundTextures.set(target, id);
    this.counter += 1;
    return 0;
  }

  texImage2D(target: number, w: number, h: number, data: Uint8Array): number {
    if (target !== GL_TEXTURE_2D) return EINVAL;
    if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) return EINVAL;
    // The stated sizes/stride law: the upload carries exactly w*h*4 bytes —
    // RGBA8, row-major, top to bottom, the stride w*4 (level 0, the whole
    // image; no sub-rects in this subset).
    if (data.length !== w * h * 4) return EINVAL;
    const bound = this.boundTextures.get(target);
    const texture = bound === undefined ? undefined : this.textures.get(bound);
    if (texture === undefined) return EBADF;
    // gl.texImage2D copies synchronously — the module-owned view is safe.
    this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, w, h, 0, this.gl.RGBA, this.gl.UNSIGNED_BYTE, data);
    this.counter += 1;
    return data.length;
  }

  // -- the reads

  readPixels(x: number, y: number, w: number, h: number, dst: Uint8Array): number {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(w) || !Number.isInteger(h)) return EINVAL;
    if (x < 0 || y < 0 || w <= 0 || h <= 0) return EINVAL;
    const need = w * h * 4;
    // The no-silent-clip law: the destination must hold the whole region
    // before any byte moves.
    if (dst.length < need) return EINVAL;
    this.gl.readPixels(x, y, w, h, this.gl.RGBA, this.gl.UNSIGNED_BYTE, dst);
    this.counter += 1;
    return need;
  }

  getInts(pname: number, dst: Uint8Array, max: number): number {
    if (!Number.isInteger(max) || max < 0) return EINVAL;
    if (dst.length < max * 4) return EINVAL;
    // The closed state law: the embedder serves the two state names the
    // binding pins — a state name it does not serve refuses invalid
    // argument — and the ask must hold the state whole (the no-clip law: a
    // refused read moves nothing, so the wider ask made next answers).
    if (pname !== GL_VIEWPORT) return EINVAL;
    const value = this.gl.getParameter(this.gl.VIEWPORT) as Float32Array | number[];
    if (max < value.length) return EINVAL;
    const view = new DataView(dst.buffer, dst.byteOffset, dst.byteLength);
    for (let i = 0; i < value.length; i++) {
      view.setInt32(i * 4, Math.trunc(value[i]!), true);
    }
    this.counter += 1;
    return value.length;
  }

  getFloats(pname: number, dst: Uint8Array, max: number): number {
    if (!Number.isInteger(max) || max < 0) return EINVAL;
    if (dst.length < max * 4) return EINVAL;
    if (pname !== GL_COLOR_CLEAR_VALUE) return EINVAL;
    const value = this.gl.getParameter(this.gl.COLOR_CLEAR_VALUE) as Float32Array | number[];
    if (max < value.length) return EINVAL;
    const view = new DataView(dst.buffer, dst.byteOffset, dst.byteLength);
    for (let i = 0; i < value.length; i++) {
      view.setFloat32(i * 4, value[i]!, true);
    }
    this.counter += 1;
    return value.length;
  }

  /**
   * Release the context's whole registry — every live resource with it,
   * GL deletes included; idempotent, and the context is never driven again
   * afterwards (the group stops at the tombstoned counter).
   */
  close(): void {
    for (const shader of this.shaders.values()) this.gl.deleteShader(shader);
    for (const program of this.programs.values()) this.gl.deleteProgram(program);
    for (const buffer of this.buffers.values()) this.gl.deleteBuffer(buffer);
    for (const texture of this.textures.values()) this.gl.deleteTexture(texture);
    this.shaders.clear();
    this.programs.clear();
    this.buffers.clear();
    this.textures.clear();
    this.uniformLocations.clear();
    this.attribLocations.clear();
    this.boundBuffers.clear();
    this.boundTextures.clear();
    this.currentProgram = undefined;
    // Drop the canvas so the drawing buffer's memory dies with the context.
    if (!(this.canvas instanceof OffscreenCanvas)) {
      this.canvas.width = 0;
      this.canvas.height = 0;
    }
  }
}

/**
 * The real-hardware context maker: one fresh `RealWebglContext` per name in
 * the host's shape table, `undefined` (the no-such-context refusal) for a
 * name it does not serve — the recorded farm's exact law, with the
 * platform's GL behind it. The group applies the create request's sanity
 * and the recorded-size equality before and after the maker, so the
 * create-law order holds unchanged over real hardware.
 */
export function realWebglContextMaker(shapes: readonly WebglShape[]): WebglContextMaker {
  const byName = new Map<string, WebglShape>();
  for (const shape of shapes) byName.set(shape.name, shape);
  return (name: string) => {
    const shape = byName.get(name);
    if (shape === undefined) return undefined;
    try {
      return new RealWebglContext(shape.name, shape.width, shape.height);
    } catch {
      // The platform answers no GL context: the maker's no-such-context
      // refusal — never a throw escaping into the module call.
      return undefined;
    }
  };
}
