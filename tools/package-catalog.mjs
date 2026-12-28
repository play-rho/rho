/**
 * The package catalog — the one table the repo's harnesses read when they
 * play the host: which package each unit belongs to, where the packages
 * live on disk, and the dependency table every compile of a repo-side
 * driver registers (the builtin `std` over @play-rho/std's source root,
 * plus the @rho-libs packages over their own source roots, keyed by the
 * dependency name their imports spell — `collections/deque`,
 * `binary/inflate`, `graphics/image`).
 *
 * The catalog is the packages law in data form: every unit lives in exactly
 * one package of this table (tools/packages.test.mjs pins the disk against
 * it, set-equal both ways), std's set is what the toolchain bundles, and a
 * @rho-libs package's modules sit under its source root (`src/`, the tree
 * its rho.toml declares) at packages/rho-libs/<name>. The manifests carry
 * the same shape in rho.toml form; this module is what the JavaScript
 * harnesses read so a package cut cannot drift from the suites that compile
 * it.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const REPO = fileURLToPath(new URL("../", import.meta.url));

/** @play-rho/std's source root: the units `import "std/<unit>";` resolves. */
export const STD_ROOT = join(REPO, "packages", "std", "src");

/** The std package's root: rho.toml, package.json, README, LICENSE. */
export const STD_PKG = join(REPO, "packages", "std");

/** The directory a @rho-libs package lives in (its manifest and metadata). */
export function libPackageDir(pkg) {
  return join(REPO, "packages", "rho-libs", pkg);
}

/** A @rho-libs package's source root: the units its imports resolve. */
export function libRoot(pkg) {
  return join(libPackageDir(pkg), "src");
}

/**
 * The @rho-libs catalog, in dependency order: each entry names the package
 * (the dependency key its consumers' imports spell — also the npm scope
 * suffix), the modules it ships, and the sibling packages it depends on.
 * Everything depends on std (the manifests declare it); graphics adds
 * binary and the kernels its byte-window stages share (graphics' png
 * row pair and YUV byte stages ride kernels/bytes); audio,
 * nn and ndarray add the kernels their FIR, reductions and copies share.
 */
export const LIBRARIES = [
  { pkg: "collections", modules: ["deque", "pqueue", "bitset", "lru"], depends: [] },
  { pkg: "binary", modules: ["io", "codec", "protocol", "inflate"], depends: [] },
  { pkg: "crypto", modules: ["crypto"], depends: [] },
  { pkg: "decimal", modules: ["decimal"], depends: [] },
  { pkg: "csv", modules: ["csv"], depends: [] },
  { pkg: "ini", modules: ["ini"], depends: [] },
  { pkg: "xml", modules: ["xml"], depends: [] },
  { pkg: "graphics", modules: ["image", "geom", "linalg", "color", "font", "svg", "design", "hyphen", "tex", "pdf", "mesh"], depends: ["binary", "kernels"] },
  { pkg: "audio", modules: ["audio", "dsp", "wav", "video", "blocks"], depends: ["kernels"] },
  { pkg: "web", modules: ["canvas", "webaudio", "serial", "midi", "webgl", "webcodecs", "webgpu"], depends: [] },
  { pkg: "nn", modules: ["nn"], depends: ["kernels"] },
  { pkg: "kernels", modules: ["vector", "vectorf32", "intvector", "bytes", "gemm", "conv", "shared", "protocol", "markers", "convert", "ops", "reduce", "mask", "broadcast", "smallint", "matmul", "convolve", "quant", "mixed"], depends: [] },
  { pkg: "ndarray", modules: ["core", "dense", "densef32", "densei32", "densei64", "storage", "array", "linalg"], depends: ["kernels"] },
  { pkg: "tensors", modules: ["tensors"], depends: ["kernels", "ndarray"] },
  { pkg: "kernels", modules: ["vector", "vectorf32", "intvector", "bytes", "gemm", "conv", "shared", "protocol", "markers", "convert", "ops", "reduce", "mask", "broadcast", "smallint", "matmul", "convolve", "quant", "mixed", "cmath"], depends: [] },
  { pkg: "ndarray", modules: ["core", "dense", "densef32", "densei32", "densei64", "storage", "array", "fft"], depends: ["kernels"] },
];

/**
 * A directory's units, sorted: the `.rho` stems directly under `dir` plus
 * the directory modules — the `x/` folders holding an entry `mod.rho` (the
 * module law's two shapes; a directory without `mod.rho` is a plain folder
 * of file modules and contributes its files, never its own name).
 */
export function unitNames(dir) {
  const names = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".rho")) {
      names.push(entry.name.slice(0, -".rho".length));
    } else if (entry.isDirectory() && existsSync(join(dir, entry.name, "mod.rho"))) {
      names.push(entry.name);
    }
  }
  return names.sort();
}

/** The std units, as @play-rho/std's source root spells them, sorted. */
export function stdUnits() {
  return unitNames(STD_ROOT);
}

/** A @rho-libs package's units, as its source root spells them, sorted. */
export function libUnits(pkg) {
  return unitNames(libRoot(pkg));
}

/**
 * One unit's sources: the module's files, entry first, then its siblings —
 * a file module answers alone, a directory module's whole folder. Each
 * entry is `{ path, source }` with `path` the file's name inside the unit's
 * directory (a directory module's entry is `mod.rho`, its siblings sorted,
 * the `*.test.rho` drivers excluded).
 */
export function unitSources(dir, unit) {
  const file = join(dir, `${unit}.rho`);
  if (existsSync(file)) return [{ path: `${unit}.rho`, source: readFileSync(file, "utf8") }];
  const moduleDir = join(dir, unit);
  const entry = join(moduleDir, "mod.rho");
  if (!existsSync(entry)) return [];
  const sources = [{ path: "mod.rho", source: readFileSync(entry, "utf8") }];
  // The tree walk, depth-first, names sorted at each level: the sibling
  // units, then each sub-module directory (a folder holding its own
  // `mod.rho`) contributing its entry and its files to the same composite —
  // the namespace merge the resolver answers a compile.
  const walk = (base, prefix) => {
    for (const item of readdirSync(base, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.isFile() && item.name.endsWith(".rho") && !item.name.endsWith(".test.rho")) {
        if (item.name === "mod.rho" && prefix === "") continue;
        sources.push({ path: `${prefix}${item.name}`, source: readFileSync(join(base, item.name), "utf8") });
      } else if (item.isDirectory() && existsSync(join(base, item.name, "mod.rho"))) {
        walk(join(base, item.name), `${prefix}${item.name}/`);
      }
    }
  };
  walk(moduleDir, "");
  return sources;
}

/**
 * One unit's composite source: the module's files joined the way the
 * compiler builds a project's composite (one newline between files, entry
 * first) — the text the doc tooling parses when it documents a directory
 * module through the single-source API, byte for byte the module the
 * compiler loads.
 */
export function unitComposite(dir, unit) {
  return unitSources(dir, unit)
    .map((f) => f.source)
    .join("\n");
}

/** The builtin `std` dependency over @play-rho/std's source root, exactly as every host registers it. */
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
