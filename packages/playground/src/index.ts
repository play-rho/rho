/**
 * @play-rho/playground — framework-free building blocks for the rho playground.
 *
 * The compiler itself is not bundled here: pages load it as its own script
 * (`loadCompiler` / `compilerUrl`) and pass it in. Everything in this package
 * runs unchanged in browsers and in Node.js.
 */

export { type CompilerApi, loadCompiler, compilerUrl } from "./api.js";
export {
  type RunResult,
  type ExecutionResult,
  type CompileOutcome,
  type LocatedDiagnostic,
  locateDiagnostics,
  compileProgram,
  executeProgram,
  withExecution,
  runProgram,
  formatValue,
} from "./core.js";
export { highlightToHtml, escapeHtml } from "./highlight.js";
export {
  encodeProgram,
  decodeProgram,
  programFromUrl,
  urlWithProgram,
} from "./share.js";
export { type Editor, attachEditor } from "./editor.js";
export {
  createLanguageService,
  type LanguageService,
  type ServiceCompletion,
  type ServiceCompletionKind,
  type ServiceHighlight,
  type ServiceHover,
  type ServiceRename,
  type ServiceRenameError,
  type ServiceRenameTarget,
  type ServiceSymbol,
  type ServiceSymbolKind,
  type ServiceTextEdit,
} from "./lang.js";
