/**
 * The package catalog — the one table the repo's harnesses read when they
 * play the host: which package each unit belongs to, where the packages
 * live on disk, and the dependency table every compile of a repo-side
 * driver registers (the builtin `std` over the repo's std/ tree, plus the
 * @rho-libs packages over their own roots, keyed by the dependency name
 * their imports spell — `collections/omap`, `binary/inflate`,
 * `graphics/image`).
 *
 * The catalog is the item 55 law in data form: every unit lives in exactly
 * one package of this table (tools/packages.test.mjs pins the disk against
 * it, set-equal both ways), std's set is what the toolchain bundles, and a
 * @rho-libs package's modules sit at its package root (the npm layout law)
 * under packages/rho-libs/<name>. The manifests carry the same shape in
 * rho.toml form; this module is what the JavaScript harnesses read so a
 * package cut cannot drift from the suites that compile it.
 */
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const REPO = fileURLToPath(new URL("../", import.meta.url));

/** The repo's std tree: @play-rho/std's source of truth. */
export const STD_ROOT = join(REPO, "std");

/** The directory a @rho-libs package lives in. */
export function libRoot(pkg) {
  return join(REPO, "packages", "rho-libs", pkg);
}

/**
 * The @rho-libs catalog, in dependency order: each entry names the package
 * (the dependency key its consumers' imports spell — also the npm scope
 * suffix), the modules it ships, and the sibling packages it depends on.
 * Everything depends on std implicitly; graphics alone adds binary.
 */
export const LIBRARIES = [
  { pkg: "collections", modules: ["omap", "deque", "pqueue", "bitset", "lru"], depends: [] },
  { pkg: "binary", modules: ["io", "codec", "inflate"], depends: [] },
  { pkg: "crypto", modules: ["crypto"], depends: [] },
  { pkg: "decimal", modules: ["decimal"], depends: [] },
  { pkg: "csv", modules: ["csv"], depends: [] },
  { pkg: "ini", modules: ["ini"], depends: [] },
  { pkg: "xml", modules: ["xml"], depends: [] },
  { pkg: "graphics", modules: ["image", "geom", "linalg", "color", "font", "svg", "design", "hyphen", "tex", "pdf"], depends: ["binary"] },
  { pkg: "audio", modules: ["audio", "dsp", "wav", "video"], depends: [] },
  { pkg: "web", modules: ["canvas", "webaudio", "serial", "webgl", "webcodecs", "webgpu"], depends: [] },
  { pkg: "nn", modules: ["nn"], depends: [] },
];

/** The std units, as the `.rho` stems under the repo's std/ tree, sorted. */
export function stdUnits() {
  return readdirSync(STD_ROOT)
    .filter((name) => name.endsWith(".rho"))
    .map((name) => name.slice(0, -".rho".length))
    .sort();
}

/** A @rho-libs package's units, as the `.rho` stems at its package root, sorted. */
export function libUnits(pkg) {
  return readdirSync(libRoot(pkg))
    .filter((name) => name.endsWith(".rho"))
    .map((name) => name.slice(0, -".rho".length))
    .sort();
}

/** The builtin `std` dependency over the repo's std tree, exactly as every host registers it. */
export function stdDependency() {
  return { name: "std", root: STD_ROOT };
}

/** One @rho-libs dependency entry, keyed by the name its imports spell. */
export function libDependency(pkg) {
  return { name: pkg, root: libRoot(pkg) };
}

/**
 * The full dependency table a repo-side driver compiles with: the builtin
 * std plus every @rho-libs package. Registering the whole table is honest
 * — the resolver pulls only the modules the driver actually imports — and
 * keeps the drivers' scope tables from drifting as units move.
 */
export function repoDependencyTable() {
  return [stdDependency(), ...LIBRARIES.map((lib) => libDependency(lib.pkg))];
}
