/**
 * Entry of the demo's `vendor/compiler.js`: the same browser-safe compiler
 * the website bundles (`packages/site/src/assets/compiler.ts`), pre-bundled
 * with esbuild for the Electron window. The renderer imports it to compile
 * and type-check; the run worker imports it to instantiate the wasm and to
 * decode a trap's record — one file, two contexts, both same-origin under
 * the app's `rho-demo://` protocol.
 *
 * The site's bundle cannot be reused byte for byte because its surface is
 * cut to what its pages read; this one adds the run side a desktop host
 * needs on top of it:
 *
 *   compileProject / checkProject   the pipelines (the demo's programs are
 *                                   multi-file projects over the std units
 *   instantiateRho                  the wasm host: WASI fd_write/fd_read,
 *                                   proc_exit, the ABI version check
 *   rhoClockGroupFor                binds the host clock exactly when the
 *                                   module declares `rho_clock` (std/clock)
 *   TRAP_RECORD_ADDR, TRAP_KIND_*   the checked-trap record the worker
 *                                   decodes into a human message
 *   offsetToLineCol / locateDiagnostic  diagnostic display
 *   simdSupported                   the v128 probe gating the SIMD demo
 *   VERSION                         shown in the header
 */

export {
  VERSION,
  compileProject,
  checkProject,
  offsetToLineCol,
  locateDiagnostic,
  simdSupported,
  instantiateRho,
  rhoClockGroupFor,
  TRAP_RECORD_ADDR,
  TRAP_KIND_NONE,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_OOM,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_STACK,
  TRAP_KIND_ASSERT,
  TRAP_KIND_RESULT_ERR,
} from "../../../packages/compiler/dist/src/index.js";
