/**
 * The real-hardware half of the `rho_webgpu` group: a `WebgpuDevice`
 * implementation over the platform's `GPUAdapter`/`GPUDevice` — the
 * embedder the binding's own header anticipates ("the real half is the
 * serial binding's real-USB clause" — this file is that clause). The
 * replay engine in `@play-rho/compiler` implements the same interface over
 * RECORDED transcripts; this file swaps the recording for the platform's
 * adapter, and a binding's replay contract then runs against real
 * hardware: the same rho drivers drive both engines, and every structural
 * answer — byte counts, state-law refusals with their positions, the
 * compute dispatch's storage bytes — must agree byte for byte. The
 * dispatch's outputs are REAL KERNEL RESULTS: the fixtures' recorded
 * answers were captured from a real session, and an integer WGSL kernel is
 * exactly reproducible, so the recorded squares are the contract the real
 * adapter's compute must meet byte for byte.
 *
 * THE TWO LAWS THIS FILE ADDS BESIDE THE REPLAY'S:
 * - THE SETTLE LAW. Real WebGPU executes at the submit, asynchronously;
 *   the replay applies a dispatch's recorded outputs at the dispatch. The
 *   device keeps a host-side shadow of each buffer's bytes — fresh buffers
 *   zero (the real WebGPU guarantee) — and `settle()` fills the shadows
 *   from the REAL execution: it awaits the queue's submitted-work-done and
 *   then maps every map-read buffer, copies its bytes out, and unmaps. The
 *   interface's mapped reads answer the shadow — never a simulated byte:
 *   every byte the shadow carries was written by a real queue write, a
 *   real copy, or a real dispatch, read back through a real `mapAsync`.
 *   A page drives the split the rho surface cannot spell: the rho call
 *   that submits returns, the page awaits `settle()`, and only then does
 *   the rho call that maps run. Every byte's provenance is real.
 * - THE WRITE-MAPPED HALF. The unit states it outright: "the write-mapped
 *   half is the real embedder's". `mapWriteCommit` carries it: it creates
 *   the buffer with the real spec's write-mapped usage set
 *   (`MAP_WRITE | COPY_SRC` — a buffer whose usage carries MAP_READ can
 *   carry nothing else but COPY_DST, the real spec's own law, which
 *   `createBuffer` pre-checks by name), runs the real `mapAsync(WRITE)`,
 *   writes the caller's bytes through the real mapped range, and commits
 *   them at the real `unmap`. A rho program then reads the committed bytes
 *   back through the binding's own copy-and-map law.
 *
 * THE REMAINING LAWS ARE THE REPLAY'S, PERFORMED. Creates pre-check the
 * size/extent/usage laws before the platform call (a usage no WebGPU call
 * accepts — the map-combination law included — is the invalid-argument
 * answer, never a poisoned device); the queue write, the copy pair under
 * the stated layout law, the compute pass's state law, the finish count
 * (the encoded-command count the replay answers too), the submit's
 * retirement, and the destroy/close ownership run exactly the binding's
 * check order. `dispatchWorkgroups` binds the pipeline's group 0 with the
 * stream's own frame — the session's storage buffers created since the
 * last submit, in their creation order (the recorded sessions' binding
 * convention, and the one that stays right when a session continues past
 * a close) — through the pipeline's auto layout.
 * The texture usage bits translate (the binding's texture constants are
 * its own order); the buffer usage constants are the spec's own values and
 * ride as spelled. `close()` ends the binding's claim — the rho-side ids
 * die — while the session's platform objects live until the host drops
 * them: a re-opened name continues the session, whose settled bytes a
 * later phase still reads. Adapter facts (identity, limits, features) read
 * the platform's own answers: the identity strings are the adapter's
 * opinion (the recorded fixtures' are the replay engine's), while the
 * limits answer the spec's defaults on every conformant adapter — the
 * recorded values — byte for byte.
 *
 * Zero Node-only dependencies — the embedder runs in the browser.
 */

import type { WebgpuDevice, WebgpuDeviceMaker } from "@play-rho/compiler";

// --- The WebGPU API's surface, declared structurally (the platform types
// this file touches alone) — the library stays free of a type-only
// dependency, and the embedder compiles against the API the browsers ship.

/** The GPU buffer usage bits — the spec's own values, the binding's buffer set's values too. */
const GPU_BUFFER_USAGE = {
  MAP_READ: 0x0001,
  MAP_WRITE: 0x0002,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
  QUERY_RESOLVE: 0x0200,
} as const;
const GPU_TEXTURE_USAGE = {
  COPY_SRC: 0x01,
  COPY_DST: 0x02,
  TEXTURE_BINDING: 0x04,
  STORAGE_BINDING: 0x08,
  RENDER_ATTACHMENT: 0x10,
} as const;
const GPU_MAP_MODE = { READ: 1, WRITE: 2 } as const;

interface GPUAdapterInfo {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
}

interface FeatureSetLike {
  has(feature: string): boolean;
}

interface GPUBuffer {
  mapAsync(mode: number): Promise<void>;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

interface GPUTexture {
  destroy(): void;
}

interface GPUShaderModule {
  destroy(): void;
}

interface GPUComputePipeline {
  getBindGroupLayout(index: number): unknown;
  destroy(): void;
}

interface GPUBindGroup {
  // opaque
}

interface GPUCommandBuffer {
  // opaque
}

interface GPUComputePassEncoder {
  setPipeline(pipeline: GPUComputePipeline): void;
  setBindGroup(index: number, bindGroup: GPUBindGroup): void;
  dispatchWorkgroups(x: number, y: number, z: number): void;
  end(): void;
}

interface GPUCommandEncoder {
  beginComputePass(): GPUComputePassEncoder;
  copyBufferToBuffer(
    source: GPUBuffer,
    sourceOffset: number,
    destination: GPUBuffer,
    destinationOffset: number,
    size: number,
  ): void;
  copyBufferToTexture(
    source: { buffer: GPUBuffer; offset: number; bytesPerRow: number; rowsPerImage: number },
    destination: { texture: GPUTexture },
    copySize: number[],
  ): void;
  copyTextureToBuffer(
    source: { texture: GPUTexture },
    destination: { buffer: GPUBuffer; offset: number; bytesPerRow: number; rowsPerImage: number },
    copySize: number[],
  ): void;
  finish(): GPUCommandBuffer;
}

interface GPUQueue {
  submit(commandBuffers: GPUCommandBuffer[]): void;
  writeBuffer(buffer: GPUBuffer, bufferOffset: number, data: Uint8Array): void;
  onSubmittedWorkDone(): Promise<void>;
}

interface GPUDevice {
  readonly limits: {
    maxBufferSize: number;
    maxStorageBufferBindingSize: number;
    maxComputeWorkgroupsPerDimension: number;
  };
  readonly features: FeatureSetLike;
  readonly queue: GPUQueue;
  createBuffer(descriptor: { size: number; usage: number }): GPUBuffer;
  createTexture(descriptor: { size: number[]; format: string; usage: number }): GPUTexture;
  createShaderModule(descriptor: { code: string }): GPUShaderModule;
  createComputePipeline(descriptor: {
    layout: string;
    compute: { module: GPUShaderModule; entryPoint: string };
  }): GPUComputePipeline;
  createCommandEncoder(): GPUCommandEncoder;
  createBindGroup(descriptor: {
    layout: unknown;
    entries: { binding: number; resource: { buffer: GPUBuffer } }[];
  }): GPUBindGroup;
}

interface GPUAdapter {
  readonly features: FeatureSetLike;
  readonly info?: GPUAdapterInfo;
  requestDevice(): Promise<GPUDevice>;
}

/** The condition codes a device's calls answer (the compiler's constants' values). */
const EBADF = -3;
const ESTATE = -4;
const EINVAL = -5;

/** The binding's buffer usage bits — the WebGPU spec's own values. */
const USAGE_MAP_READ = 0x0001;
const USAGE_MAP_WRITE = 0x0002;
const USAGE_COPY_SRC = 0x0004;
const USAGE_COPY_DST = 0x0008;
const USAGE_INDEX = 0x0010;
const USAGE_VERTEX = 0x0020;
const USAGE_UNIFORM = 0x0040;
const USAGE_STORAGE = 0x0080;
const USAGE_INDIRECT = 0x0100;
const USAGE_QUERY_RESOLVE = 0x0200;
const BUFFER_USAGES =
  USAGE_MAP_READ | USAGE_MAP_WRITE | USAGE_COPY_SRC | USAGE_COPY_DST |
  USAGE_INDEX | USAGE_VERTEX | USAGE_UNIFORM | USAGE_STORAGE |
  USAGE_INDIRECT | USAGE_QUERY_RESOLVE;

/** The binding's texture usage bits — the binding's own order (translated at the platform call). */
const TEX_COPY_SRC = 0x0004;
const TEX_COPY_DST = 0x0008;
const TEX_TEXTURE_BINDING = 0x0010;
const TEX_STORAGE_BINDING = 0x0020;
const TEX_RENDER_ATTACHMENT = 0x0040;
const TEXTURE_USAGES = TEX_COPY_SRC | TEX_COPY_DST | TEX_TEXTURE_BINDING | TEX_STORAGE_BINDING | TEX_RENDER_ATTACHMENT;

/** The texel width of the binding's one texture format (rgba8unorm). */
const TEXEL_BYTES = 4;
/** The texture extent law and the copy layout's alignment law — the real spec's own. */
const MAX_TEXTURE_SIDE = 8192;
const MAX_TEXTURE_AREA = 1 << 24;
const BYTES_PER_ROW_ALIGN = 256;

/** The feature names the binding's vocabulary carries, in its enum's order. */
const FEATURE_NAMES = ["shader-f16", "timestamp-query"] as const;

/** True when `n` is a whole number in `min..max`. */
function legalCount(n: unknown, min: number, max: number): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
}

/** True when a usage carries no bit outside its kind's set. */
function legalUsage(usage: number, kind: number): boolean {
  return Number.isInteger(usage) && usage >= 0 && (usage & ~kind) === 0;
}

/** True when a usage carries the bit a call's law names. */
function carriesUsage(usage: number, bit: number): boolean {
  return Number.isInteger(usage) && (usage & bit) !== 0;
}

/**
 * The real spec's own map-combination law, by name: a buffer whose usage
 * carries MAP_READ can carry nothing else but COPY_DST; MAP_WRITE never
 * rides with MAP_READ. A usage inside the binding's set but outside this
 * law is one no WebGPU call accepts — the invalid-argument answer.
 */
function legalBufferCombination(usage: number): boolean {
  if (carriesUsage(usage, USAGE_MAP_READ)) {
    return (usage & ~(USAGE_MAP_READ | USAGE_COPY_DST)) === 0;
  }
  return true;
}

/** One buffer the session holds: the platform object, its stated shape, and the settled shadow. */
interface BufferRecord {
  readonly real: GPUBuffer;
  readonly size: number;
  readonly usage: number;
  /** The bytes as of the last settled execution (zeros until then — fresh buffers are zero). */
  readonly shadow: Uint8Array;
  /** The view's map flag (the state beside the stream). */
  mapped: boolean;
}

/** One texture the session holds: the platform object and its stated shape. */
interface TextureRecord {
  readonly real: GPUTexture;
  readonly w: number;
  readonly h: number;
  readonly usage: number;
}

/** One encoder the session holds: the platform encoder, its count, and the pass state. */
interface EncoderRecord {
  readonly real: GPUCommandEncoder;
  count: number;
  passOpen: boolean;
  pass: GPUComputePassEncoder | null;
  pipeline: GPUComputePipeline | null;
}

/** One finished encoding: the platform command buffer and its count, until the submit retires it. */
interface CommandBufferRecord {
  readonly real: GPUCommandBuffer;
  readonly count: number;
}

/**
 * One real WebGPU session, keyed by the name a program creates: the
 * platform device, every resource the session issued, and the settle pump.
 * The session persists across the binding's open/close cycles (a
 * re-opened name continues it — the platform objects are the host's), so
 * a multi-phase page reads one session's settled bytes in a later phase.
 */
export class RealGpuSession {
  readonly name: string;
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
  readonly maxBufferSize: number;
  readonly maxStorageBufferBindingSize: number;
  readonly maxComputeWorkgroupsPerDimension: number;
  readonly features: readonly string[];

  /** The platform device (null until the async open answered). */
  readonly gpu: GPUDevice;
  private readonly buffers = new Map<number, BufferRecord>();
  private readonly textures = new Map<number, TextureRecord>();
  private readonly modules = new Map<number, GPUShaderModule>();
  private readonly pipelines = new Map<number, GPUComputePipeline>();
  private readonly encoders = new Map<number, EncoderRecord>();
  private readonly commandBuffers = new Map<number, CommandBufferRecord>();
  private counter = 0;
  private nextId = 1;
  /** The session's storage buffers in their creation order (the frame rule's slice indexes into it). */
  private readonly storageIds: number[] = [];
  /** The storage count at the last successful submit — the stream's current frame starts here. */
  private frameStart = 0;

  constructor(name: string, gpu: GPUDevice, adapter: GPUAdapter) {
    this.name = name;
    // The platform's identity — the adapter's opinion, spelled or empty.
    const info: GPUAdapterInfo | undefined = adapter.info;
    this.vendor = info?.vendor ?? "";
    this.architecture = info?.architecture ?? "";
    this.device = info?.device ?? "";
    this.description = info?.description ?? "";
    // The spec's default limits — the recorded fixtures' own values.
    this.maxBufferSize = gpu.limits.maxBufferSize;
    this.maxStorageBufferBindingSize = gpu.limits.maxStorageBufferBindingSize;
    this.maxComputeWorkgroupsPerDimension = gpu.limits.maxComputeWorkgroupsPerDimension;
    // The binding's feature vocabulary, as far as the adapter carries it.
    const requested = FEATURE_NAMES.filter((f) => adapter.features.has(f));
    this.features = requested;
    this.gpu = gpu;
  }

  /** The view over this session for one open: the interface the group drives. */
  view(): WebgpuDevice {
    const session = this;
    return {
      name: session.name,
      vendor: session.vendor,
      architecture: session.architecture,
      device: session.device,
      description: session.description,
      maxBufferSize: session.maxBufferSize,
      maxStorageBufferBindingSize: session.maxStorageBufferBindingSize,
      maxComputeWorkgroupsPerDimension: session.maxComputeWorkgroupsPerDimension,
      features: session.features,
      callCounter: () => session.counter,
      liveResources: () =>
        session.buffers.size + session.textures.size + session.modules.size +
        session.pipelines.size + session.encoders.size + session.commandBuffers.size,
      createBuffer: (size, usage) => session.createBuffer(size, usage),
      destroyBuffer: (id) => session.destroyBuffer(id),
      createTexture: (w, h, usage) => session.createTexture(w, h, usage),
      destroyTexture: (id) => session.destroyTexture(id),
      createShaderModule: (src) => session.createShaderModule(src),
      createComputePipeline: (module) => session.createComputePipeline(module),
      writeBuffer: (buffer, offset, data) => session.writeBuffer(buffer, offset, data),
      createEncoder: () => session.createEncoder(),
      copyBufferToBuffer: (enc, src, srcOffset, dst, dstOffset, size) =>
        session.copyBufferToBuffer(enc, src, srcOffset, dst, dstOffset, size),
      copyBufferToTexture: (enc, src, srcOffset, bytesPerRow, rowsPerImage, dst, w, h) =>
        session.copyBufferToTexture(enc, src, srcOffset, bytesPerRow, rowsPerImage, dst, w, h),
      copyTextureToBuffer: (enc, src, dst, dstOffset, bytesPerRow, rowsPerImage, w, h) =>
        session.copyTextureToBuffer(enc, src, dst, dstOffset, bytesPerRow, rowsPerImage, w, h),
      beginComputePass: (enc) => session.beginComputePass(enc),
      setPipeline: (enc, pipeline) => session.setPipeline(enc, pipeline),
      dispatchWorkgroups: (enc, x, y, z) => session.dispatchWorkgroups(enc, x, y, z),
      endComputePass: (enc) => session.endComputePass(enc),
      finishEncoder: (enc) => session.finishEncoder(enc),
      queueSubmit: (cb) => session.queueSubmit(cb),
      mapBuffer: (buffer, mode) => session.mapBuffer(buffer, mode),
      getMappedRange: (buffer, offset, dst) => session.getMappedRange(buffer, offset, dst),
      unmap: (buffer) => session.unmap(buffer),
      // The view's close ends the binding's claim; the session's platform
      // objects live until the host drops them (a later phase's settled
      // reads still answer).
      close: () => {},
    };
  }

  /** The live resources, as the ownership law's census reads them. */
  liveResources(): number {
    return (
      this.buffers.size + this.textures.size + this.modules.size +
      this.pipelines.size + this.encoders.size + this.commandBuffers.size
    );
  }

  /** The call counter: the stream commands consumed so far (the error position). */
  callCounter(): number {
    return this.counter;
  }

  // -- resources

  createBuffer(size: number, usage: number): number {
    if (!Number.isSafeInteger(size) || size < 1 || size > this.maxBufferSize) return EINVAL;
    if (!legalUsage(usage, BUFFER_USAGES)) return EINVAL;
    // The real spec's map-combination law, by name — a usage no WebGPU
    // call accepts refuses here, never a poisoned platform device.
    if (!legalBufferCombination(usage)) return EINVAL;
    const real = this.gpu.createBuffer({ size, usage });
    const id = this.nextId;
    this.nextId += 1;
    this.buffers.set(id, { real, size, usage, shadow: new Uint8Array(size), mapped: false });
    if (carriesUsage(usage, USAGE_STORAGE)) this.storageIds.push(id);
    this.counter += 1;
    return id;
  }

  destroyBuffer(id: number): number {
    const record = this.buffers.get(id);
    if (record === undefined) return EBADF;
    this.buffers.delete(id);
    if (carriesUsage(record.usage, USAGE_STORAGE)) {
      const at = this.storageIds.indexOf(id);
      if (at >= this.frameStart) this.storageIds.splice(at, 1);
    }
    record.real.destroy();
    return 0;
  }

  createTexture(w: number, h: number, usage: number): number {
    if (!legalCount(w, 1, MAX_TEXTURE_SIDE) || !legalCount(h, 1, MAX_TEXTURE_SIDE)) return EINVAL;
    if (w * h > MAX_TEXTURE_AREA) return EINVAL;
    if (!legalUsage(usage, TEXTURE_USAGES)) return EINVAL;
    // The binding's texture usage bits translate: its order is its own.
    let flags = 0;
    if (carriesUsage(usage, TEX_COPY_SRC)) flags |= GPU_TEXTURE_USAGE.COPY_SRC;
    if (carriesUsage(usage, TEX_COPY_DST)) flags |= GPU_TEXTURE_USAGE.COPY_DST;
    if (carriesUsage(usage, TEX_TEXTURE_BINDING)) flags |= GPU_TEXTURE_USAGE.TEXTURE_BINDING;
    if (carriesUsage(usage, TEX_STORAGE_BINDING)) flags |= GPU_TEXTURE_USAGE.STORAGE_BINDING;
    if (carriesUsage(usage, TEX_RENDER_ATTACHMENT)) flags |= GPU_TEXTURE_USAGE.RENDER_ATTACHMENT;
    const real = this.gpu.createTexture({ size: [w, h], format: "rgba8unorm", usage: flags });
    const id = this.nextId;
    this.nextId += 1;
    this.textures.set(id, { real, w, h, usage });
    this.counter += 1;
    return id;
  }

  destroyTexture(id: number): number {
    const record = this.textures.get(id);
    if (record === undefined) return EBADF;
    this.textures.delete(id);
    record.real.destroy();
    return 0;
  }

  createShaderModule(src: string): number {
    const real = this.gpu.createShaderModule({ code: src });
    const id = this.nextId;
    this.nextId += 1;
    this.modules.set(id, real);
    this.counter += 1;
    return id;
  }

  createComputePipeline(module: number): number {
    const shader = this.modules.get(module);
    if (shader === undefined) return EBADF;
    // The auto layout + the module's "main" entry: the recorded sessions'
    // own convention (the fixtures' WGSL names its entry `main`).
    const real = this.gpu.createComputePipeline({
      layout: "auto",
      compute: { module: shader, entryPoint: "main" },
    });
    const id = this.nextId;
    this.nextId += 1;
    this.pipelines.set(id, real);
    this.counter += 1;
    return id;
  }

  // -- the stream

  writeBuffer(buffer: number, offset: number, data: Uint8Array): number {
    const record = this.buffers.get(buffer);
    if (record === undefined) return EBADF;
    if (!carriesUsage(record.usage, USAGE_COPY_DST)) return EINVAL;
    if (!Number.isSafeInteger(offset) || offset < 0) return EINVAL;
    if (data.length === 0) return EINVAL;
    if (offset + data.length > record.size) return EINVAL;
    this.gpu.queue.writeBuffer(record.real, offset, data);
    // The write is a real queue operation ordered before the next submit;
    // the shadow carries it too, so a settled read of a written buffer is
    // the write's own bytes even before any dispatch runs.
    record.shadow.set(data, offset);
    this.counter += 1;
    return 0;
  }

  createEncoder(): number {
    const real = this.gpu.createCommandEncoder();
    const id = this.nextId;
    this.nextId += 1;
    this.encoders.set(id, { real, count: 0, passOpen: false, pass: null, pipeline: null });
    this.counter += 1;
    return id;
  }

  copyBufferToBuffer(enc: number, src: number, srcOffset: number, dst: number, dstOffset: number, size: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return EBADF;
    const s = this.buffers.get(src);
    const d = this.buffers.get(dst);
    if (s === undefined || d === undefined) return EBADF;
    if (!carriesUsage(s.usage, USAGE_COPY_SRC) || !carriesUsage(d.usage, USAGE_COPY_DST)) return EINVAL;
    if (!Number.isSafeInteger(srcOffset) || !Number.isSafeInteger(dstOffset) || !Number.isSafeInteger(size)) return EINVAL;
    // The copy rides 4-byte words (the storage types' own width); a copy
    // whose block leaves its buffer, or overlaps itself, refuses.
    if (size < 4 || srcOffset % 4 !== 0 || dstOffset % 4 !== 0 || size % 4 !== 0) return EINVAL;
    if (srcOffset + size > s.size || dstOffset + size > d.size) return EINVAL;
    if (src === dst && srcOffset < dstOffset + size && dstOffset < srcOffset + size) return EINVAL;
    encoder.real.copyBufferToBuffer(s.real, srcOffset, d.real, dstOffset, size);
    encoder.count += 1;
    this.counter += 1;
    return 0;
  }

  copyBufferToTexture(enc: number, src: number, srcOffset: number, bytesPerRow: number, rowsPerImage: number, dst: number, w: number, h: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return EBADF;
    const s = this.buffers.get(src);
    const d = this.textures.get(dst);
    if (s === undefined || d === undefined) return EBADF;
    if (!carriesUsage(s.usage, USAGE_COPY_SRC) || !carriesUsage(d.usage, TEX_COPY_DST)) return EINVAL;
    const layout = this.checkLayout(s.size, srcOffset, bytesPerRow, rowsPerImage, w, h);
    if (layout !== 0) return layout;
    if (w > d.w || h > d.h) return EINVAL;
    encoder.real.copyBufferToTexture(
      { buffer: s.real, offset: srcOffset, bytesPerRow, rowsPerImage },
      { texture: d.real },
      [w, h],
    );
    encoder.count += 1;
    this.counter += 1;
    return 0;
  }

  copyTextureToBuffer(enc: number, src: number, dst: number, dstOffset: number, bytesPerRow: number, rowsPerImage: number, w: number, h: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return EBADF;
    const s = this.textures.get(src);
    const d = this.buffers.get(dst);
    if (s === undefined || d === undefined) return EBADF;
    if (!carriesUsage(s.usage, TEX_COPY_SRC) || !carriesUsage(d.usage, USAGE_COPY_DST)) return EINVAL;
    const layout = this.checkLayout(d.size, dstOffset, bytesPerRow, rowsPerImage, w, h);
    if (layout !== 0) return layout;
    if (w > s.w || h > s.h) return EINVAL;
    encoder.real.copyTextureToBuffer(
      { texture: s.real },
      { buffer: d.real, offset: dstOffset, bytesPerRow, rowsPerImage },
      [w, h],
    );
    encoder.count += 1;
    this.counter += 1;
    return 0;
  }

  /**
   * The stated layout law both copy directions run, checked against the
   * block's own buffer: the extent inside the law, the bytes-per-row
   * carrying the row (256-aligned when the copy carries more than one row
   * — the real spec's alignment law), the rows-per-image carrying the
   * extent, and the block fitting the buffer from its offset.
   */
  private checkLayout(bufferSize: number, offset: number, bytesPerRow: number, rowsPerImage: number, w: number, h: number): number {
    if (!legalCount(w, 1, MAX_TEXTURE_SIDE) || !legalCount(h, 1, MAX_TEXTURE_SIDE)) return EINVAL;
    if (!Number.isSafeInteger(offset) || offset < 0) return EINVAL;
    if (!Number.isSafeInteger(bytesPerRow) || bytesPerRow < w * TEXEL_BYTES) return EINVAL;
    if (h > 1 && bytesPerRow % BYTES_PER_ROW_ALIGN !== 0) return EINVAL;
    if (!Number.isSafeInteger(rowsPerImage) || rowsPerImage < h) return EINVAL;
    if (offset + bytesPerRow * (rowsPerImage - 1) + w * TEXEL_BYTES > bufferSize) return EINVAL;
    return 0;
  }

  beginComputePass(enc: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return EBADF;
    if (encoder.passOpen) return ESTATE;
    encoder.pass = encoder.real.beginComputePass();
    encoder.count += 1;
    encoder.passOpen = true;
    this.counter += 1;
    return 0;
  }

  setPipeline(enc: number, pipeline: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return EBADF;
    const pipe = this.pipelines.get(pipeline);
    if (pipe === undefined) return EBADF;
    if (!encoder.passOpen || encoder.pass === null) return ESTATE;
    encoder.pass.setPipeline(pipe);
    encoder.pipeline = pipe;
    encoder.count += 1;
    this.counter += 1;
    return 0;
  }

  dispatchWorkgroups(enc: number, x: number, y: number, z: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return EBADF;
    if (!encoder.passOpen || encoder.pass === null) return ESTATE;
    if (encoder.pipeline === null) return ESTATE;
    if (
      !legalCount(x, 1, this.maxComputeWorkgroupsPerDimension) ||
      !legalCount(y, 1, this.maxComputeWorkgroupsPerDimension) ||
      !legalCount(z, 1, this.maxComputeWorkgroupsPerDimension)
    ) {
      return EINVAL;
    }
    // The stream's own frame binds: the session's storage buffers created
    // since the last submit, in their creation order — the recorded
    // sessions' convention, and the one that stays right when a session
    // continues past a close (the re-armed stream's dispatch must touch
    // the re-armed buffers, never the previous pass's). Through the
    // pipeline's auto layout; a pipeline whose layout the frame's storage
    // set does not satisfy is the invalid-state answer, never a poisoned
    // device.
    const storages: GPUBuffer[] = [];
    for (const id of this.storageIds.slice(this.frameStart)) {
      const record = this.buffers.get(id);
      if (record !== undefined) storages.push(record.real);
    }
    let bind: GPUBindGroup;
    try {
      const layout = encoder.pipeline.getBindGroupLayout(0);
      bind = this.gpu.createBindGroup({
        layout,
        entries: storages.map((buffer, index) => ({ binding: index, resource: { buffer } })),
      });
    } catch {
      return ESTATE;
    }
    encoder.pass.setBindGroup(0, bind);
    encoder.pass.dispatchWorkgroups(x, y, z);
    encoder.count += 1;
    this.counter += 1;
    return 0;
  }

  endComputePass(enc: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return EBADF;
    if (!encoder.passOpen || encoder.pass === null) return ESTATE;
    encoder.pass.end();
    encoder.pass = null;
    encoder.count += 1;
    encoder.passOpen = false;
    encoder.pipeline = null;
    this.counter += 1;
    return 0;
  }

  finishEncoder(enc: number): number {
    const encoder = this.encoders.get(enc);
    if (encoder === undefined) return EBADF;
    if (encoder.passOpen) return ESTATE;
    const real = encoder.real.finish();
    this.encoders.delete(enc);
    this.commandBuffers.set(enc, { real, count: encoder.count });
    this.counter += 1;
    return encoder.count;
  }

  queueSubmit(cb: number): number {
    const record = this.commandBuffers.get(cb);
    if (record === undefined) return EBADF;
    this.gpu.queue.submit([record.real]);
    this.commandBuffers.delete(cb);
    // The submit closes the stream's frame: the next dispatch binds the
    // storage buffers created from here on.
    this.frameStart = this.storageIds.length;
    this.counter += 1;
    return 0;
  }

  // -- the mapping (the state beside the stream: no cursor, no counter)

  mapBuffer(buffer: number, mode: number): number {
    const record = this.buffers.get(buffer);
    if (record === undefined) return EBADF;
    // The subset's mappings read — the write-mapped half is the real
    // embedder's `mapWriteCommit`, not the binding's map call.
    if (mode !== 1) return EINVAL;
    if (!carriesUsage(record.usage, USAGE_MAP_READ)) return EINVAL;
    if (record.mapped) return ESTATE;
    record.mapped = true;
    return 0;
  }

  getMappedRange(buffer: number, offset: number, dst: Uint8Array): number {
    const record = this.buffers.get(buffer);
    if (record === undefined) return EBADF;
    if (!record.mapped) return ESTATE;
    if (!Number.isSafeInteger(offset) || offset < 0) return EINVAL;
    if (dst.length === 0) return EINVAL;
    if (offset + dst.length > record.size) return EINVAL;
    dst.set(record.shadow.subarray(offset, offset + dst.length));
    return dst.length;
  }

  unmap(buffer: number): number {
    const record = this.buffers.get(buffer);
    if (record === undefined) return EBADF;
    if (!record.mapped) return ESTATE;
    record.mapped = false;
    return 0;
  }

  // -- the settle pump and the write-mapped half (the embedder's own surface)

  /**
   * The settle law: await the queue's submitted work, then fill every
   * map-read buffer's shadow from the REAL execution — one real
   * `mapAsync` per buffer, the bytes copied out, the buffer unmapped.
   * The shadows' bytes are the platform's own answers.
   */
  async settle(): Promise<void> {
    await this.gpu.queue.onSubmittedWorkDone();
    for (const record of this.buffers.values()) {
      if (!carriesUsage(record.usage, USAGE_MAP_READ) || record.mapped) continue;
      await record.real.mapAsync(GPU_MAP_MODE.READ);
      const view = new Uint8Array(record.real.getMappedRange());
      record.shadow.set(view.subarray(0, record.size));
      record.real.unmap();
    }
  }

  /** The settled shadow of one buffer, as the page reads it for a later phase. */
  readShadow(buffer: number): Uint8Array | undefined {
    const record = this.buffers.get(buffer);
    if (record === undefined) return undefined;
    return record.shadow.slice();
  }

  /** The ids of the session's map-read buffers (the ones a settle fills). */
  mapReadBufferIds(): number[] {
    const ids: number[] = [];
    for (const [id, record] of this.buffers) {
      if (carriesUsage(record.usage, USAGE_MAP_READ)) ids.push(id);
    }
    return ids.sort((a, b) => a - b);
  }

  /**
   * The write-mapped half: create the buffer with the real spec's
   * write-mapped usage set, run the real `mapAsync(WRITE)`, write the
   * caller's bytes through the real mapped range, and commit them at the
   * real unmap. Answers the session id the binding's own copy-and-map law
   * then reads back.
   */
  async mapWriteCommit(size: number, bytes: Uint8Array): Promise<number> {
    const usage = USAGE_MAP_WRITE | USAGE_COPY_SRC;
    const real = this.gpu.createBuffer({ size, usage });
    const id = this.nextId;
    this.nextId += 1;
    this.buffers.set(id, { real, size, usage, shadow: new Uint8Array(size), mapped: false });
    await real.mapAsync(GPU_MAP_MODE.WRITE);
    const view = new Uint8Array(real.getMappedRange());
    view.set(bytes.subarray(0, size));
    real.unmap();
    return id;
  }

  /**
   * The session-level close: the binding's claim on this session ends.
   * The platform objects live until the host drops them — a re-opened
   * name continues the session, whose settled bytes a later call still
   * reads.
   */
  close(): void {}
}

/**
 * The real-hardware device maker over the platform's WebGPU: the adapter
 * is requested once (async — `initWebgpu`), and each accepted create
 * answers a fresh session view (a re-opened name continues its session).
 * `undefined` (the no-such-adapter refusal) for a name outside the host's
 * table and for every name when the platform answered no adapter.
 */
export class RealGpuHost {
  private adapter: GPUAdapter | null = null;
  /** The one platform device every session runs over — the adapter answers one (the real adapters' own law). */
  private platform: GPUDevice | null = null;
  private readonly sessions = new Map<string, RealGpuSession>();
  private readonly names: ReadonlySet<string>;

  constructor(names: readonly string[]) {
    this.names = new Set(names);
  }

  /** The async half of the setup: request the adapter once. False when the platform answers none. */
  async init(): Promise<boolean> {
    if (typeof navigator === "undefined") return false;
    const gpuHost = (navigator as unknown as { gpu?: { requestAdapter(): Promise<GPUAdapter | null> } }).gpu;
    if (gpuHost === undefined) return false;
    this.adapter = await gpuHost.requestAdapter();
    return this.adapter !== null;
  }

  /** True when the platform carries an adapter (the guard leg's data). */
  hasAdapter(): boolean {
    return this.adapter !== null;
  }

  /** The adapter's own feature set, as the platform spells it. */
  adapterFeatures(): string[] {
    if (this.adapter === null) return [];
    const out: string[] = [];
    const set = this.adapter.features as unknown as Iterable<string>;
    for (const feature of set) out.push(feature);
    return out;
  }

  /**
   * The async half of the setup: open one platform device — the adapter
   * answers one (requesting twice refuses: the adapter is consumed) — and
   * a session view per name over it, before any wasm runs (the maker is
   * synchronous). Each session keeps its own registry and call counter;
   * the queue they share is the settle pump's one clock. A name not
   * ensured answers the no-such-adapter refusal at the create.
   */
  async ensureSessions(names: readonly string[]): Promise<void> {
    if (this.adapter === null) throw new Error("the platform answered no WebGPU adapter");
    if (this.platform === null) this.platform = await this.adapter.requestDevice();
    for (const name of names) {
      if (this.sessions.has(name)) continue;
      this.sessions.set(name, new RealGpuSession(name, this.platform, this.adapter));
    }
  }

  /** The device maker the group binds: one session view per accepted create. */
  maker(): WebgpuDeviceMaker {
    return (name: string) => {
      const session = this.sessions.get(name);
      return session === undefined ? undefined : session.view();
    };
  }

  /** One session, for the page's settle/read/map-write calls. */
  sessionFor(name: string): RealGpuSession | undefined {
    return this.sessions.get(name);
  }

  /** One session by its ensured order (the bridge's device index). */
  sessionAt(index: number): RealGpuSession | undefined {
    let i = 0;
    for (const session of this.sessions.values()) {
      if (i === index) return session;
      i += 1;
    }
    return undefined;
  }
}

// --- THE SYNC BRIDGE -------------------------------------------------------
//
// The binding's device methods are synchronous (they answer inside one wasm
// call) and the platform's execution is asynchronous — so the embedder's
// shape is the two-thread bridge every real host of this kind runs: the
// wasm lives on a worker whose thread may block (`Atomics.wait`), the
// platform device lives on a thread whose loop stays free (the page), and
// each device call crosses a shared buffer — the caller fills the words,
// rings the doorbell, waits; the host serves the call (awaiting whatever
// the platform needs — the queue's submitted-work-done at a submit), writes
// the answer, and wakes the caller. No simulated byte anywhere: the wake
// carries the platform's own answer.
//
// THE SETTLE LAW rides the submit op: the host's serve of `queueSubmit`
// awaits the settle pump (the submitted work done, every map-read buffer's
// shadow re-read through a real `mapAsync`) before it answers, so the
// mapped reads of a program that maps after its submit meet the real
// execution's bytes.

/** The op ids the two sides spell (the bridge's whole vocabulary). */
export const WEBGPU_OPS = {
  createBuffer: 1,
  destroyBuffer: 2,
  createTexture: 3,
  destroyTexture: 4,
  createShaderModule: 5,
  createComputePipeline: 6,
  writeBuffer: 7,
  createEncoder: 8,
  copyBufferToBuffer: 9,
  copyBufferToTexture: 10,
  copyTextureToBuffer: 11,
  beginComputePass: 12,
  setPipeline: 13,
  dispatchWorkgroups: 14,
  endComputePass: 15,
  finishEncoder: 16,
  queueSubmit: 17,
  mapBuffer: 18,
  getMappedRange: 19,
  unmap: 20,
  callCounter: 21,
  liveResources: 22,
  close: 23,
  mapWriteCommit: 24,
  readShadow: 25,
  settle: 26,
} as const;

/** The bridge's shared-buffer layout: 32 header words, then the data area. */
const BRIDGE_HEADER_WORDS = 32;
const BRIDGE_DATA_OFFSET = BRIDGE_HEADER_WORDS * 4;
const BRIDGE_DATA_BYTES = 1 << 20;

/** The header word indices. */
const WORD_STATE = 0;
const WORD_OP = 1;
const WORD_DEV = 2;
const WORD_ARG0 = 3; // args occupy 3..15
const WORD_PAYLOAD_LEN = 16;
const WORD_RESULT = 17;
const WORD_RESULT_LEN = 18;
const STATE_IDLE = 0;
const STATE_CALL = 1;
const STATE_DONE = 2;

/** One bridge endpoint's shared buffer and views. */
export class WebgpuBridge {
  readonly sab: SharedArrayBuffer;
  private readonly words: Int32Array;
  private readonly data: Uint8Array;
  /**
   * The calling side's doorbell, run just before the wait: the SAB alone
   * cannot wake a serving thread that isn't waiting on it, so the caller
   * rings the host's message channel here.
   */
  onCall?: () => void;

  constructor(sab?: SharedArrayBuffer) {
    this.sab = sab ?? new SharedArrayBuffer(BRIDGE_DATA_OFFSET + BRIDGE_DATA_BYTES);
    this.words = new Int32Array(this.sab);
    this.data = new Uint8Array(this.sab, BRIDGE_DATA_OFFSET, BRIDGE_DATA_BYTES);
    Atomics.store(this.words, WORD_STATE, STATE_IDLE);
  }

  /** The header words' view (the serving side reads the call's shape). */
  readCall(): { op: number; dev: number; ints: number[]; payload: Uint8Array } {
    const op = Atomics.load(this.words, WORD_OP);
    const dev = Atomics.load(this.words, WORD_DEV);
    const ints = [];
    for (let i = 0; i < 13; i++) ints.push(Atomics.load(this.words, WORD_ARG0 + i));
    const len = Atomics.load(this.words, WORD_PAYLOAD_LEN);
    const payload = len > 0 ? this.data.slice(0, len) : new Uint8Array(0);
    return { op, dev, ints, payload };
  }

  /** The serving side's answer: the result word and any result bytes. */
  writeResult(value: number, bytes: Uint8Array | null): void {
    Atomics.store(this.words, WORD_RESULT, value);
    const len = bytes === null || bytes.length === 0 ? 0 : Math.min(bytes.length, BRIDGE_DATA_BYTES);
    if (bytes !== null && len > 0) this.data.set(bytes.subarray(0, len));
    Atomics.store(this.words, WORD_RESULT_LEN, len);
    Atomics.store(this.words, WORD_STATE, STATE_DONE);
    Atomics.notify(this.words, WORD_STATE);
  }

  /** The calling side's round trip: fill the call, ring, wait, read the answer. */
  call(op: number, dev: number, ints: number[], payload?: Uint8Array): { value: number; bytes: Uint8Array | null } {
    Atomics.store(this.words, WORD_OP, op);
    Atomics.store(this.words, WORD_DEV, dev);
    for (let i = 0; i < 13; i++) Atomics.store(this.words, WORD_ARG0 + i, ints[i] ?? 0);
    const len = payload === undefined ? 0 : Math.min(payload.length, BRIDGE_DATA_BYTES);
    if (payload !== undefined && len > 0) this.data.set(payload.subarray(0, len));
    Atomics.store(this.words, WORD_PAYLOAD_LEN, len);
    Atomics.store(this.words, WORD_RESULT, 0);
    Atomics.store(this.words, WORD_RESULT_LEN, 0);
    Atomics.store(this.words, WORD_STATE, STATE_CALL);
    // The doorbell first: the host's loop reads the call and serves it.
    // The host answers by writing STATE_DONE and notifying; a fast host
    // may have answered before the wait — Atomics.wait answers
    // "not-equal" and the read below carries it either way.
    this.onCall?.();
    const outcome = Atomics.wait(this.words, WORD_STATE, STATE_CALL, 60000);
    if (outcome === "timed-out") throw new Error("the webgpu bridge call timed out");
    return this.readAnswer();
  }

  private readAnswer(): { value: number; bytes: Uint8Array | null } {
    const value = Atomics.load(this.words, WORD_RESULT);
    const len = Atomics.load(this.words, WORD_RESULT_LEN);
    const bytes = len > 0 ? this.data.slice(0, len) : null;
    Atomics.store(this.words, WORD_STATE, STATE_IDLE);
    return { value, bytes };
  }
}

/**
 * The serving side's dispatch: one op against the host's sessions. The
 * submit op awaits the settle pump before it answers (the settle law).
 */
export async function serveWebgpuOp(
  host: RealGpuHost,
  op: number,
  dev: number,
  ints: number[],
  payload: Uint8Array,
): Promise<{ value: number; bytes: Uint8Array | null }> {
  const index = (dev: number): RealGpuSession => {
    const session = host.sessionAt(dev);
    if (session === undefined) throw new Error(`no ensured webgpu session at index ${dev}`);
    return session;
  };
  const a = (i: number) => ints[i] ?? 0;
  switch (op) {
    case WEBGPU_OPS.createBuffer: return { value: index(dev).createBuffer(a(0), a(1)), bytes: null };
    case WEBGPU_OPS.destroyBuffer: return { value: index(dev).destroyBuffer(a(0)), bytes: null };
    case WEBGPU_OPS.createTexture: return { value: index(dev).createTexture(a(0), a(1), a(2)), bytes: null };
    case WEBGPU_OPS.destroyTexture: return { value: index(dev).destroyTexture(a(0)), bytes: null };
    case WEBGPU_OPS.createShaderModule: {
      const src = new TextDecoder().decode(payload);
      return { value: index(dev).createShaderModule(src), bytes: null };
    }
    case WEBGPU_OPS.createComputePipeline: return { value: index(dev).createComputePipeline(a(0)), bytes: null };
    case WEBGPU_OPS.writeBuffer: return { value: index(dev).writeBuffer(a(0), a(1), payload), bytes: null };
    case WEBGPU_OPS.createEncoder: return { value: index(dev).createEncoder(), bytes: null };
    case WEBGPU_OPS.copyBufferToBuffer:
      return { value: index(dev).copyBufferToBuffer(a(0), a(1), a(2), a(3), a(4), a(5)), bytes: null };
    case WEBGPU_OPS.copyBufferToTexture:
      return { value: index(dev).copyBufferToTexture(a(0), a(1), a(2), a(3), a(4), a(5), a(6), a(7)), bytes: null };
    case WEBGPU_OPS.copyTextureToBuffer:
      return { value: index(dev).copyTextureToBuffer(a(0), a(1), a(2), a(3), a(4), a(5), a(6), a(7)), bytes: null };
    case WEBGPU_OPS.beginComputePass: return { value: index(dev).beginComputePass(a(0)), bytes: null };
    case WEBGPU_OPS.setPipeline: return { value: index(dev).setPipeline(a(0), a(1)), bytes: null };
    case WEBGPU_OPS.dispatchWorkgroups: return { value: index(dev).dispatchWorkgroups(a(0), a(1), a(2), a(3)), bytes: null };
    case WEBGPU_OPS.endComputePass: return { value: index(dev).endComputePass(a(0)), bytes: null };
    case WEBGPU_OPS.finishEncoder: return { value: index(dev).finishEncoder(a(0)), bytes: null };
    case WEBGPU_OPS.queueSubmit: {
      const value = index(dev).queueSubmit(a(0));
      // The settle law: the submitted execution lands before the answer.
      await index(dev).settle();
      return { value, bytes: null };
    }
    case WEBGPU_OPS.mapBuffer: return { value: index(dev).mapBuffer(a(0), a(1)), bytes: null };
    case WEBGPU_OPS.getMappedRange: {
      const dst = new Uint8Array(a(1));
      const value = index(dev).getMappedRange(a(0), a(2), dst);
      return { value, bytes: dst };
    }
    case WEBGPU_OPS.unmap: return { value: index(dev).unmap(a(0)), bytes: null };
    case WEBGPU_OPS.callCounter: return { value: index(dev).callCounter(), bytes: null };
    case WEBGPU_OPS.liveResources: return { value: index(dev).liveResources(), bytes: null };
    case WEBGPU_OPS.close: {
      index(dev).close();
      return { value: 0, bytes: null };
    }
    case WEBGPU_OPS.mapWriteCommit: {
      const id = await index(dev).mapWriteCommit(a(0), payload);
      return { value: id, bytes: null };
    }
    case WEBGPU_OPS.readShadow: {
      const bytes = index(dev).readShadow(a(0));
      return { value: bytes === undefined ? -1 : bytes.length, bytes: bytes ?? null };
    }
    case WEBGPU_OPS.settle: {
      await index(dev).settle();
      return { value: 0, bytes: null };
    }
    default:
      throw new Error(`unknown webgpu bridge op ${op}`);
  }
}

/**
 * The calling side's device proxy: a `WebgpuDevice` whose every method
 * marshals across the bridge — the implementation the runner's group
 * binding drives. The adapter facts ride the bootstrap (the identity and
 * limits are the session's own answers, read once at the ensure).
 */
export function createWebgpuProxyDevice(
  bridge: WebgpuBridge,
  dev: number,
  name: string,
  facts: {
    vendor: string;
    architecture: string;
    device: string;
    description: string;
    maxBufferSize: number;
    maxStorageBufferBindingSize: number;
    maxComputeWorkgroupsPerDimension: number;
    features: readonly string[];
  },
): WebgpuDevice {
  const call = (op: number, ints: number[], payload?: Uint8Array) => bridge.call(op, dev, ints, payload);
  return {
    name,
    vendor: facts.vendor,
    architecture: facts.architecture,
    device: facts.device,
    description: facts.description,
    maxBufferSize: facts.maxBufferSize,
    maxStorageBufferBindingSize: facts.maxStorageBufferBindingSize,
    maxComputeWorkgroupsPerDimension: facts.maxComputeWorkgroupsPerDimension,
    features: facts.features,
    callCounter: () => call(WEBGPU_OPS.callCounter, []).value,
    liveResources: () => call(WEBGPU_OPS.liveResources, []).value,
    createBuffer: (size, usage) => call(WEBGPU_OPS.createBuffer, [size, usage]).value,
    destroyBuffer: (id) => call(WEBGPU_OPS.destroyBuffer, [id]).value,
    createTexture: (w, h, usage) => call(WEBGPU_OPS.createTexture, [w, h, usage]).value,
    destroyTexture: (id) => call(WEBGPU_OPS.destroyTexture, [id]).value,
    createShaderModule: (src) =>
      call(WEBGPU_OPS.createShaderModule, [], new TextEncoder().encode(src)).value,
    createComputePipeline: (module) => call(WEBGPU_OPS.createComputePipeline, [module]).value,
    writeBuffer: (buffer, offset, data) => call(WEBGPU_OPS.writeBuffer, [buffer, offset], data).value,
    createEncoder: () => call(WEBGPU_OPS.createEncoder, []).value,
    copyBufferToBuffer: (enc, src, srcOffset, dst, dstOffset, size) =>
      call(WEBGPU_OPS.copyBufferToBuffer, [enc, src, srcOffset, dst, dstOffset, size]).value,
    copyBufferToTexture: (enc, src, srcOffset, bytesPerRow, rowsPerImage, dst, w, h) =>
      call(WEBGPU_OPS.copyBufferToTexture, [enc, src, srcOffset, bytesPerRow, rowsPerImage, dst, w, h]).value,
    copyTextureToBuffer: (enc, src, dst, dstOffset, bytesPerRow, rowsPerImage, w, h) =>
      call(WEBGPU_OPS.copyTextureToBuffer, [enc, src, dst, dstOffset, bytesPerRow, rowsPerImage, w, h]).value,
    beginComputePass: (enc) => call(WEBGPU_OPS.beginComputePass, [enc]).value,
    setPipeline: (enc, pipeline) => call(WEBGPU_OPS.setPipeline, [enc, pipeline]).value,
    dispatchWorkgroups: (enc, x, y, z) => call(WEBGPU_OPS.dispatchWorkgroups, [enc, x, y, z]).value,
    endComputePass: (enc) => call(WEBGPU_OPS.endComputePass, [enc]).value,
    finishEncoder: (enc) => call(WEBGPU_OPS.finishEncoder, [enc]).value,
    queueSubmit: (cb) => call(WEBGPU_OPS.queueSubmit, [cb]).value,
    mapBuffer: (buffer, mode) => call(WEBGPU_OPS.mapBuffer, [buffer, mode]).value,
    getMappedRange: (buffer, offset, dst) => {
      // The ask rides as the dst's length; the answer's bytes fill it.
      const r = call(WEBGPU_OPS.getMappedRange, [buffer, dst.length, offset]);
      if (r.bytes !== null && dst.length > 0) dst.set(r.bytes.subarray(0, dst.length));
      return r.value;
    },
    unmap: (buffer) => call(WEBGPU_OPS.unmap, [buffer]).value,
    close: () => {
      call(WEBGPU_OPS.close, []);
    },
  };
}

/** The adapter-fact fields a proxy device carries (the session's, served at the bootstrap). */
export function proxyDeviceFacts(session: RealGpuSession): {
  name: string;
  vendor: string;
  architecture: string;
  device: string;
  description: string;
  maxBufferSize: number;
  maxStorageBufferBindingSize: number;
  maxComputeWorkgroupsPerDimension: number;
  features: readonly string[];
} {
  return {
    name: session.name,
    vendor: session.vendor,
    architecture: session.architecture,
    device: session.device,
    description: session.description,
    maxBufferSize: session.maxBufferSize,
    maxStorageBufferBindingSize: session.maxStorageBufferBindingSize,
    maxComputeWorkgroupsPerDimension: session.maxComputeWorkgroupsPerDimension,
    features: session.features,
  };
}
