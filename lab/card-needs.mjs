// Lane-local: recompute every data-example card's data-needs from the real
// import closure (the same walk checkStdCards runs), and rewrite the
// data-needs attributes across the site sources. Run from the repo root:
//   node lab/card-needs.mjs
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../", import.meta.url));
const STD = join(REPO, "packages", "std", "src");

const STD_UNITS = new Set([
  "arrays", "base64", "bench", "bigint", "bits", "bytesio", "case", "checked", "clock", "fmt", "hash", "hex",
  "io", "iter", "json", "log", "math", "parse", "props", "random", "regex", "securerandom", "simd", "sort",
  "test", "text", "time", "unicode",
]);
const LIB_PKG = new Map([
  ["collections", ["omap", "deque", "pqueue", "bitset", "lru"]],
  ["binary", ["io", "codec", "inflate"]],
  ["crypto", ["crypto"]],
  ["decimal", ["decimal"]],
  ["csv", ["csv"]],
  ["ini", ["ini"]],
  ["xml", ["xml"]],
  ["graphics", ["image", "geom", "linalg", "color", "font", "svg", "design", "hyphen", "tex", "pdf"]],
  ["audio", ["audio", "dsp", "wav", "video"]],
  ["web", ["canvas", "webaudio"]],
  ["nn", ["nn"]],
]);
const LIB_UNITS = new Map();
for (const [pkg, mods] of LIB_PKG) {
  for (const mod of mods) LIB_UNITS.set(mod, pkg);
}

function stdUnitName(imported) {
  const std = /^(?:\.\.\/)?std\/([\w-]+?)(?:\.rho)?$/.exec(imported);
  if (std !== null) return std[1];
  const bare = /^([\w-]+?)(?:\.rho)?$/.exec(imported);
  return bare === null ? undefined : bare[1];
}
function libUnitPath(imported) {
  const pair = /^([\w-]+)\/([\w-]+?)(?:\.rho)?$/.exec(imported);
  if (pair === null) return undefined;
  const [pkg, mod] = [pair[1], pair[2]];
  if (LIB_PKG.get(pkg)?.includes(mod) !== true) return undefined;
  return [pkg, mod];
}
function importsOf(source) {
  return [...source.matchAll(/^\s*import\s+"([^"]+)";\s*$/gm)].map((m) => m[1]);
}

function closureOf(file) {
  const required = new Set();
  const queue = [{ path: file, dir: "examples" }];
  while (queue.length > 0) {
    const { path, dir } = queue.shift();
    const source = readFileSync(join(REPO, dir, path), "utf8");
    const nextDir = dirname(join(dir, path));
    const ownLib = /packages\/rho-libs\/([\w-]+)/.exec(dir.split("\\").join("/"))?.[1];
    for (const imported of importsOf(source)) {
      const unit = stdUnitName(imported);
      const isStd = unit !== undefined && existsSync(join(STD, `${unit}.rho`));
      const lib = libUnitPath(imported);
      const ownSibling = ownLib !== undefined && !imported.includes("/") &&
        LIB_PKG.get(ownLib)?.includes(imported) === true;
      const key = ownSibling ? `${ownLib}/${imported}` : isStd ? `std:${unit}` : imported;
      if (required.has(key)) continue;
      required.add(key);
      if (isStd && !ownSibling) queue.push({ path: `${unit}.rho`, dir: "std" });
      else if (ownSibling) queue.push({ path: `${imported}.rho`, dir });
      else if (lib !== undefined) {
        queue.push({ path: `${lib[1]}.rho`, dir: join("packages", "rho-libs", lib[0]) });
      } else queue.push({ path: imported, dir: nextDir });
    }
  }
  // Needs spellings: std units as std/<unit>, everything else as-written.
  return [...required]
    .map((key) => (key.startsWith("std:") ? `std/${key.slice(4)}` : key))
    .sort();
}

const sources = [];
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.endsWith(".html") || e.name.endsWith(".ts")) sources.push(full);
  }
};
walk(join(REPO, "packages", "site", "src"));

let cards = 0;
let inlineMoved = 0;
for (const file of sources) {
  let src = readFileSync(file, "utf8");
  const before = src;
  // Example cards: rewrite needs to the exact closure.
  src = src.replace(/(<figure class="code-card[^"]*")([^>]*data-example="([^"]+)"[^>]*data-needs=")([^"]*)(")/g,
    (m, head, mid, example, needs, tail) => {
      cards++;
      const closure = closureOf(example);
      return `${head}${mid}${closure.join(" ")}${tail}`;
    });
  // Inline cards (not walk-checked): update the moved-unit spellings only.
  src = src.replace(/data-needs="([^"]*)"/g, (m, needs) => {
    if (!/(?:std\/|\b)(omap|deque|pqueue|bitset|lru|codec|inflate|crypto|decimal|csv|ini|xml|image|geom|linalg|color|font|svg|design|hyphen|tex|pdf|audio|dsp|wav|video|canvas|webaudio|nn)\b/.test(needs)) return m;
    const out = needs.split(/\s+/).map((need) => {
      const stem = need.startsWith("std/") ? need.slice(4) : need;
      if (LIB_UNITS.has(stem)) return `${LIB_UNITS.get(stem)}/${stem}`;
      const unit = stdUnitName(need);
      if (unit !== undefined && STD_UNITS.has(unit)) return `std/${unit}`;
      return need;
    }).join(" ");
    if (out !== needs) inlineMoved++;
    return `data-needs="${out}"`;
  });
  if (src !== before) writeFileSync(file, src);
}
console.log(`example cards recomputed: ${cards}; inline needs updated: ${inlineMoved}`);
