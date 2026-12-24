/**
 * The package's public surface: the exact names the two entries export, so a
 * page that depends on `@play-rho/playground` (or on the compiler-free
 * `./core` subpath the landing page and the run worker import) can be built
 * against the list and a silent rename shows up as a test failure. The core
 * entry's list is also the editor-free law: no CodeMirror name may appear in
 * it, because the pages that must stay small import from that subpath alone.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as playground from "../src/index.js";
import * as coreEntry from "../src/core-index.js";

describe("the package's public surface", () => {
  it("the main entry exports exactly the building blocks the README lists", () => {
    assert.deepEqual(Object.keys(playground).sort(), [
      "BrowserDebugRunner",
      "SECTION_NAMES",
      "applyQuickFix",
      "attachCodeMirrorEditor",
      "attachExportsPanel",
      "attachFixStrip",
      "attachPlaygroundDebugger",
      "autocompletion",
      "callRhoExport",
      "checkProjectProgram",
      "compileProgram",
      "compileProjectProgram",
      "compilerUrl",
      "compositeMapper",
      "createLanguageService",
      "debugGutter",
      "decodeProgram",
      "downloadBlob",
      "downloadWasm",
      "encodeProgram",
      "escapeHtml",
      "executeProgram",
      "executeProgramInteractive",
      "exportRows",
      "fixToggleLabel",
      "formatSignature",
      "formatValue",
      "highlightToHtml",
      "invalidFileNameReason",
      "isCallableExport",
      "jspiAvailable",
      "keymap",
      "lintGutter",
      "loadCompiler",
      "locateDiagnostics",
      "parseScalarArgument",
      "programFromUrl",
      "projectResolver",
      "quickFixesOf",
      "readWasmSections",
      "rhoCompletionSource",
      "rhoHoverTooltip",
      "rhoOccurrences",
      "rhoSignatureHelp",
      "runProgram",
      "runProjectProgram",
      "scalarInputKind",
      "setDiagnostics",
      "summarizeWasmSections",
      "tokenSpansOf",
      "urlWithProgram",
      "wasmBlob",
      "withExecution",
    ]);
  });

  it("the core entry exports the compiler-free subset, host groups included", () => {
    assert.deepEqual(Object.keys(coreEntry).sort(), [
      "BOUND_HOST_GROUPS",
      "SECTION_NAMES",
      "boundaryValueName",
      "browserCanvasSurface",
      "browserCanvasSurfaceMaker",
      "callRhoExport",
      "checkProjectProgram",
      "compileProgram",
      "compileProjectProgram",
      "compilerUrl",
      "decodeProgram",
      "downloadBlob",
      "downloadWasm",
      "encodeProgram",
      "executeProgram",
      "executeProgramInteractive",
      "exportRows",
      "formatSignature",
      "formatValue",
      "invalidFileNameReason",
      "isCallableExport",
      "jspiAvailable",
      "loadCompiler",
      "locateDiagnostics",
      "opfsFileRootImports",
      "parseScalarArgument",
      "programFromUrl",
      "projectResolver",
      "readWasmSections",
      "runProgram",
      "runProjectProgram",
      "scalarInputKind",
      "summarizeWasmSections",
      "urlWithProgram",
      "wasiFileRootImports",
      "wasmBlob",
      "withExecution",
    ]);
  });

  it("the core entry carries no editor name: small pages never reach CodeMirror", () => {
    const editorNames = [
      "attachCodeMirrorEditor",
      "rhoCompletionSource",
      "rhoHoverTooltip",
      "rhoOccurrences",
      "rhoSignatureHelp",
      "autocompletion",
      "keymap",
      "lintGutter",
      "setDiagnostics",
      "createLanguageService",
      "quickFixesOf",
      "applyQuickFix",
      "attachFixStrip",
      "fixToggleLabel",
      "attachPlaygroundDebugger",
      "debugGutter",
      "compositeMapper",
      "BrowserDebugRunner",
    ];
    const coreNames = new Set(Object.keys(coreEntry));
    for (const name of editorNames) {
      assert.equal(
        coreNames.has(name),
        false,
        `'${name}' must stay out of the core entry`,
      );
    }
  });
});
