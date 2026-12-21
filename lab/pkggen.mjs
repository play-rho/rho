// Lane-local generator for the @rho-libs package manifests. Not part of the
// build; run once with node lab/pkggen.mjs from the repo root.
import { writeFileSync, copyFileSync } from "node:fs";

const VERSION = "0.1.0";
const PKGS = [
  ["collections", "The ordered containers: the ordered map (persistent insert), the ring deque, the binary pqueue, the bitset and the LRU/LFU caches.", ["omap", "deque", "pqueue", "bitset", "lru"], false],
  ["binary", "The byte-level kit: the pure Bytes Reader/Writer cursors, the wire-format codec (varints, tagged fields, COBS, CRC-32) and the DEFLATE/GZIP inflate.", ["io", "codec", "inflate"], false],
  ["crypto", "SHA-256 and SHA-512 with their RFC 2104 HMACs and the constant-time equality, pure rho.", ["crypto"], false],
  ["decimal", "The money fixed-point: a five-limb decimal value with the total saturating overflow law, exact arithmetic, quantize modes and a strict positioned parse.", ["decimal"], false],
  ["csv", "RFC 4180 CSV: parse over plain, quoted, escaped and multi-line fields, the record-shape laws, strict positioned errors and both writers.", ["csv"], false],
  ["ini", "The INI config grammar: sections, keys, values and comments with the strict positioned errors.", ["ini"], false],
  ["xml", "The lenient XML/HTML tokenizer: eight token kinds positioned by character index, references riding raw, the recoveries the hostile driver pins.", ["xml"], false],
  ["graphics", "The image and geometry kit: PNG/PPM images and the RGBA toolkit, the 2D geometry surface, the 3D linear algebra, color spaces, fonts, the SVG subset, the design compositor, hyphenation, the TeX typesetting kernel and the PDF writer.", ["image", "geom", "linalg", "color", "font", "svg", "design", "hyphen", "tex", "pdf"], true],
  ["audio", "The audio and video kit: the DSP primitives (FFT, filters, windows), the host audio graph surface, the WAV reader/writer and the y4m video frames.", ["audio", "dsp", "wav", "video"], false],
  ["web", "The host web surfaces: the 2D canvas drawing surface and the offline WebAudio graph, through the rho_canvas and rho_webaudio extern groups.", ["canvas", "webaudio"], false],
  ["nn", "The neural-network kit: dense layers with the ReLU/softmax activations, the training half (gradients, backward passes, optimizers) and the SIMD-accelerated matmul.", ["nn"], false],
];

for (const [name, desc, mods, isGraphics] of PKGS) {
  const deps = [`std = { npm = "@play-rho/std" }`];
  if (isGraphics) deps.push(`binary = { npm = "@rho-libs/binary" }`);
  const toml = [
    `# The @rho-libs/${name} package: rho sources shipped at the package`,
    "# root, so an import whose first path segment names the dependency key",
    `# ("${name}/<module>") resolves under this directory - the npm law,`,
    "# node_modules/<package>/<module>.rho. The version is the toolchain's:",
    "# every package of this repo releases at one version (spec/versions.md).",
    "[package]",
    `name = "${name}"`,
    `version = "${VERSION}"`,
    "",
    "[dependencies]",
    ...deps,
    "",
  ].join("\n");
  writeFileSync(`packages/rho-libs/${name}/rho.toml`, toml);
  const pkgjson = {
    name: `@rho-libs/${name}`,
    version: VERSION,
    description: desc,
    keywords: ["rho", "webassembly", "wasm", "language", "library"],
    license: "MIT",
    homepage: "https://github.com/play-rho/rho#readme",
    repository: { type: "git", url: "git+https://github.com/play-rho/rho.git", directory: `packages/rho-libs/${name}` },
    bugs: "https://github.com/play-rho/rho/issues",
    engines: { node: ">=24" },
    type: "module",
    sideEffects: false,
    exports: { "./*": "./*" },
    files: [...mods.map((m) => `${m}.rho`), "README.md", "LICENSE"],
    scripts: { prepublishOnly: "pnpm -w test" },
  };
  writeFileSync(`packages/rho-libs/${name}/package.json`, JSON.stringify(pkgjson, null, 2) + "\n");
  const readme = [
    `# @rho-libs/${name}`,
    "",
    desc,
    "",
    "The package ships rho sources at its root: a project depending on it",
    "with",
    "",
    "```toml",
    "[dependencies]",
    `${name} = { npm = "@rho-libs/${name}" }`,
    "```",
    "",
    `resolves import "${name}/<module>"; under node_modules/@rho-libs/${name}/`,
    "(npm installs; the compiler never fetches). Every module imports the",
    'toolchain std through the builtin std dependency (import "std/text";),',
    "and the package's version is the toolchain's one version",
    "(spec/versions.md).",
    "",
  ].join("\n");
  writeFileSync(`packages/rho-libs/${name}/README.md`, readme);
  copyFileSync("LICENSE", `packages/rho-libs/${name}/LICENSE`);
}
console.log("manifests written");
