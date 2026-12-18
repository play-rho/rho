/**
 * Types for the generated `vendor/compiler.js`: the whole surface comes from
 * the workspace compiler's own declarations (resolved across the repo
 * boundary by this relative path, so a surface drift is a type error here,
 * not a runtime surprise). The file is hand-written and tracked — esbuild
 * never touches it — exactly one declaration per re-export the entry carries.
 */

export * from "../../../packages/compiler/dist/src/index.js";
