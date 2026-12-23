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
/**
 * The decoded `rho_abi` section the exports panel reads (via `readRhoAbi` on
 * the compiler API): a page passes one to `ExportsPanel.setModule` without
 * importing the compiler barrel's other names.
 */
export type { RhoAbi, RhoAbiExport } from "@play-rho/compiler";
export {
  type RunResult,
  type ExecutionResult,
  type CompileOutcome,
  type LocatedDiagnostic,
  type RhoExportSignature,
  locateDiagnostics,
  compileProgram,
  executeProgram,
  executeProgramInteractive,
  jspiAvailable,
  callRhoExport,
  withExecution,
  runProgram,
  formatValue,
} from "./core.js";
export {
  type ScalarValue,
  type ScalarInputKind,
  type ExportRow,
  type ParsedArgument,
  isCallableExport,
  exportRows,
  formatSignature,
  scalarInputKind,
  parseScalarArgument,
} from "./scalars.js";
export {
  type PlaygroundProject,
  type ProjectCheckOutcome,
  type ProjectCompileOutcome,
  projectResolver,
  invalidFileNameReason,
  checkProjectProgram,
  compileProjectProgram,
  runProjectProgram,
} from "./project.js";
export {
  type WasmSection,
  type WasmSections,
  type SectionSummaryRow,
  SECTION_NAMES,
  readWasmSections,
  summarizeWasmSections,
} from "./sections.js";
export { wasmBlob, downloadBlob, downloadWasm } from "./download.js";
export {
  attachExportsPanel,
  type ExportsPanel,
  type ExportsPanelStrings,
  type ExportCall,
  type ExportRunner,
} from "./exports-panel.js";
export {
  attachPlaygroundDebugger,
  BrowserDebugRunner,
  compositeMapper,
  debugGutter,
  type BrowserDebugRunnerOptions,
  type BrowserExitEvent,
  type BrowserStopEvent,
  type CompositeMapper,
  type CompositeModuleInfo,
  type DebugCompileOutcome,
  type DebuggerEditor,
  type DebuggerStrings,
  type DebugFinishedResult,
  type DebugGutter,
  type DebugPanelState,
  type DebugPhase,
  type DebugWorkerFactory,
  type PlaygroundDebugger,
  type PlaygroundDebuggerOptions,
  type ResumeMode,
} from "./debug.js";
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
  rhoSignatureHelp,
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
  type ServiceProjectRename,
  type ServiceRename,
  type ServiceRenameError,
  type ServiceRenameTarget,
  type ServiceSignature,
  type ServiceSignatureHelp,
  type ServiceSymbol,
  type ServiceSymbolKind,
  type ServiceTextEdit,
} from "./lang.js";
export {
  quickFixesOf,
  applyQuickFix,
  attachFixStrip,
  fixToggleLabel,
  type ServiceQuickFix,
  type SiblingSource,
} from "./fixes.js";
