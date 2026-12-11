/**
 * @play-rho/playground — framework-free building blocks for the rho playground.
 *
 * The compiler itself is not bundled here: pages load it as its own script
 * (`loadCompiler` / `compilerUrl`) and pass it in. Everything in this package
 * runs unchanged in browsers and in Node.js, with one exception: the
 * CodeMirror editor modules (`cm-editor`, `cm-lang`) are for the browser and
 * are only exercised there.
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
export { highlightToHtml, tokenSpansOf, escapeHtml, type TokenSpan } from "./highlight.js";
export {
  encodeProgram,
  decodeProgram,
  programFromUrl,
  urlWithProgram,
} from "./share.js";
export {
  attachCodeMirrorEditor,
  type Editor,
  type CodeMirrorEditorOptions,
} from "./cm-editor.js";
export {
  rhoCompletionSource,
  rhoHoverTooltip,
  rhoOccurrences,
} from "./cm-lang.js";
/**
 * The CodeMirror pieces a page needs beyond the editor itself: the
 * autocompletion config (the source comes from `rhoCompletionSource`), the
 * lint gutter and `setDiagnostics` for feeding diagnostics in. Re-exported
 * here so a page depends on this package alone, not on CodeMirror directly.
 */
export { autocompletion } from "@codemirror/autocomplete";
export { keymap } from "@codemirror/view";
export { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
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
