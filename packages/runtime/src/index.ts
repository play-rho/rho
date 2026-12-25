/**
 * @play-rho/runtime — the toolchain's runtime package: the wire protocol
 * the generated glue shares, written once. Everything here is
 * browser-usable by construction (no Node-only APIs); the generated glue
 * imports its machinery from this package instead of re-implementing it
 * inline, so a consumer can `instanceof` the error classes, share one
 * compiled `WebAssembly.Module` across instances, and load a library that
 * uses std's system services with no hand-written bindings.
 */

export {
  RhoExit,
  RhoOOM,
  RhoAbiMismatch,
  RhoFeatureUnsupported,
  RhoFsUnavailable,
  RhoError,
} from "./errors.js";
export {
  parseWasmSourceMap,
  translateWasmStack,
  topWasmFrameLocation,
  type WasmStackFrameTable,
} from "./sourcemap.js";
export { RHO_ABI_MAJOR, RHO_ABI_MINOR, readRhoAbiVersion, moduleAbiVersion, checkAbiVersion, type AbiIdentity } from "./gate.js";
export { makeViews, isDetached, type RhoMemoryViews } from "./views.js";
export { makeImportCodec, type ImportCodec, type ImportCodecEnv } from "./codec.js";
export {
  makeCompositeWalk,
  LEAF_EXPECTED,
  BYTE_VIEW_EXPECTED,
  BYTE_VIEW_LIVE,
  isByteView,
  byteViewBufferIsDetached,
  bytesOfView,
  byteViewBytes,
  byteViewLength,
  ARRAY_INFO,
  ELEM_CHECK,
  descPhrase,
  checkSpan,
  spanRefused,
  MAX_BYTES,
  type CompositeEnv,
  type ArrayRow,
} from "./walk.js";
export { wasiStreams, type WasiStreams, type WasiStreamsOptions, type WasiWrite, type WasiRead } from "./wasi.js";
export { wasiFileRootImports, type FsSeedFiles, type FsWrite } from "./wasi-fs.js";
export { opfsFileRootImports, type OpfsSyncAccessHandle, type OpfsFileHandle, type OpfsDirectoryHandle } from "./opfs.js";
export { compileRhoModule, instantiateModule, type InstantiateOptions } from "./instantiate.js";
export {
  RHO_CORE_MAJOR,
  RHO_CORE_MINOR,
  createCore,
  loadCore,
  loadCoreModule,
  coreVersionOf,
  type CoreCreateOptions,
  type RhoCoreExports,
} from "./core.js";
export { defaultBinding, isBuiltinImport } from "./bindings.js";
export { wasmBridgeFunction, bridgeValType, type BridgeValType } from "./bridges.js";
export { dynamicJsonOf, dynamicIteratorOf, dynamicNextOf } from "./dynbridge.js";
export {
  spawnRhoGlueWorker,
  rhoGlueWorkerBody,
  type RhoGlueWorkerHandle,
  type RhoGlueWorkerOptions,
  type RhoGlueWorkerError,
} from "./worker.js";
export {
  readSharedMemoryImport,
  spawnRhoWorkerPool,
  rhoPoolWorkerBody,
  POOL_WORKER_SOURCE,
  type RhoPoolTask,
  type RhoWorkerVerdict,
  type RhoWorkerPoolOptions,
  type RhoWorkerPool,
} from "./pool.js";
