/**
 * The toolchain's version — one number for every `@play-rho/*` package
 * (spec/versions.md's one-version law). A leaf module so the emitter's
 * dynamic-core law can read it without reaching through the barrel: the
 * core identity a dynamic library loads against is the toolchain version
 * itself, and the emitter must not import the barrel to name it.
 */

export const VERSION = "0.1.0";
