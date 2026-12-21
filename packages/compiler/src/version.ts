/**
 * The toolchain's version — one number for every `@play-rho/*` package
 * (spec/versions.md's one-version law). A leaf module so the emitter's
 * dynamic-core law can read it without reaching through the barrel: the
 * core identity a dynamic library loads against is the toolchain version
 * itself, and the emitter must not import the barrel to name it.
 */

export const VERSION = "0.1.0";

/** The version's major.minor pair — the core identity the ABI's dynamic shape loads on. */
export interface CoreVersion {
  /** The major: incompatible moves bump it, and a loader refuses a differing one. */
  major: number;
  /** The minor: additive moves bump it, and a loader refuses a module whose required minor the running core does not meet. */
  minor: number;
}

/**
 * Parse the toolchain version's major.minor pair. The published shape is
 * `major.minor.patch`; a version that does not spell one is a toolchain bug
 * and refuses loudly here — the identity must never silently degrade.
 */
export function toolchainCoreVersion(version: string = VERSION): CoreVersion {
  const match = /^(\d+)\.(\d+)\./.exec(version);
  if (match === null) {
    throw new Error(`toolchainCoreVersion: the toolchain version '${version}' spells no major.minor pair`);
  }
  return { major: Number(match[1]), minor: Number(match[2]) };
}
