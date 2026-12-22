/**
 * The compiler-free, editor-free core of the playground package: compiling
 * and running programs, loading the compiler bundle, share links. Pages that
 * must stay small (the landing page, the run worker) import from this
 * subpath, so the CodeMirror editor never reaches their bundles.
 */

export * from "./api.js";
export * from "./core.js";
export * from "./download.js";
export * from "./scalars.js";
export * from "./sections.js";
export * from "./share.js";
export { browserCanvasSurface, browserCanvasSurfaceMaker } from "./canvas.js";
export {
  checkProjectProgram,
  compileProjectProgram,
  projectResolver,
  runProjectProgram,
  invalidFileNameReason,
  type PlaygroundProject,
  type ProjectCheckOutcome,
  type ProjectCompileOutcome,
} from "./project.js";
export { wasiFileRootImports, opfsFileRootImports, type FsSeedFiles } from "./fs.js";
