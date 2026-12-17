/**
 * Entry of `assets/compiler.js`: the compiler as one lazily loaded script,
 * shared by every page that compiles or highlights rho.
 *
 * The page chunks load this file at runtime by URL (`loadCompiler`), so the
 * bundler cannot tree-shake it against call sites: only what some consumer
 * actually reads off the module may be exported. That surface is exactly the
 * one `@play-rho/playground` drives through its `CompilerApi`, plus the
 * language services' `AnalysisCompiler` pick (`@play-rho/lsp/analysis`,
 * which the playground passes the same loaded module into), plus the
 * interop page's ABI reader:
 *
 *   compile / compileProject / checkProject   the pipelines (core, project)
 *   check                                     the language services' analysis
 *                                             pass (diagnostics, hover,
 *                                             completions, the outline)
 *   tokenize / parse / scanComments           the highlighter and fixes
 *   formatResult                              the Reformat button and fixes
 *   offsetToLineCol / locateDiagnostic        diagnostic display
 *   readRhoAbi                                the exports panel, the interop page
 *   simdSupported                             the bench page's SIMD capability
 *                                             toggle (the same v128 probe the
 *                                             host shim validates against)
 *   VERSION                                   the playground's share links
 *
 * Everything else the barrel exports (`instantiateRho`, the dts generator,
 * the trap constants, the test-only RC injection point, ...) is served to the
 * browser through the page chunks that import it at their own bundle time, or
 * never leaves Node; re-exporting it here would ship it twice.
 */
export {
  VERSION,
  compile,
  compileProject,
  checkProject,
  check,
  tokenize,
  parse,
  scanComments,
  formatResult,
  offsetToLineCol,
  locateDiagnostic,
  readRhoAbi,
  simdSupported,
} from "@play-rho/compiler";
