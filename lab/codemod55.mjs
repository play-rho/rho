// Lane-local codemod for the package-layout migration (phases a+b):
//  1. deletes every `// version: x.y.z` line from the library units,
//  2. migrates import spellings to the package law:
//     - a moved unit's import of a std unit gains the `std/` prefix,
//     - a consumer's `import "std/<moved>";` becomes `import "<pkg>/<moved>";`,
//     - a std/tests driver's climb `import "../<moved>";` becomes the
//       dependency spelling `import "<pkg>/<moved>";`,
//     - prose/doc mentions of `std/<moved>` become `<pkg>/<moved>`.
// Idempotent: a second run changes nothing. Run from the repo root:
//   node lab/codemod55.mjs
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const PKG = {
  omap: "collections", deque: "collections", pqueue: "collections", bitset: "collections", lru: "collections",
  io: "binary", codec: "binary", inflate: "binary",
  crypto: "crypto", decimal: "decimal", csv: "csv", ini: "ini", xml: "xml",
  image: "graphics", geom: "graphics", linalg: "graphics", color: "graphics", font: "graphics",
  svg: "graphics", design: "graphics", hyphen: "graphics", tex: "graphics", pdf: "graphics",
  audio: "audio", dsp: "audio", wav: "audio", video: "audio",
  canvas: "web", webaudio: "web", serial: "web",
  nn: "nn",
};
const STD_UNITS = new Set([
  "text", "case", "unicode", "fmt", "parse", "math", "bits", "bytesio", "hex", "base64", "hash",
  "sort", "iter", "arrays", "json", "bigint", "checked", "random", "time", "regex", "test",
  "props", "simd", "clock", "log", "securerandom", "bench", "io",
]);
// The two io modules name each other deliberately: binary/io's pointers to
// the std adapter and the adapter's own import spellings stay, so both files
// are exempt from the `std/io` rewrites (their doc blocks spell the two
// sides of the composition exactly as a reader writes them).
const IO_ADAPTER_POINTERS = new Set(["packages/rho-libs/binary/io.rho", "std/io.rho"]);

const roots = ["std", "packages/rho-libs", "examples", "examples/projects", "tests", "showcase", "demo", "lab", "seeds"];
const files = [];
const walk = (dir) => {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "target" || e.name === "node_modules") continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.endsWith(".rho")) files.push(full);
  }
};
for (const r of roots) walk(r);

let versionLines = 0;
let importSites = 0;
let mentionSites = 0;
const touched = [];
for (const file of files) {
  const norm = file.split("\\").join("/");
  const inMoved = norm.includes("packages/rho-libs/");
  let src = readFileSync(file, "utf8");
  const before = src;

  // 1. The version line: the file's first line when it matches.
  const vl = /^\/\/ version: \d+\.\d+\.\d+\n/;
  if (vl.test(src)) {
    src = src.replace(vl, "");
    versionLines++;
  }

  // 2a. Moved units: bare sibling imports of std units gain the prefix. A
  // bare import of a unit that lives in the SAME package stays bare (the
  // package-root tier) — io is both a std unit (the adapter) and binary's
  // own sibling, so the file's package decides.
  const ownPkg = /^packages\/rho-libs\/([\w-]+)\//.exec(norm)?.[1];
  if (inMoved) {
    src = src.replace(/^import "([a-z][\w-]*)";/gm, (m, unit) => {
      if (ownPkg !== undefined && PKG[unit] === ownPkg) return m;
      if (!STD_UNITS.has(unit)) return m;
      importSites++;
      return `import "std/${unit}";`;
    });
    // image's inflate import routes through the binary dependency.
    src = src.replace(/^import "inflate";/gm, () => {
      importSites++;
      return `import "binary/inflate";`;
    });
  }

  // 2b. Consumers: `import "std/<moved>";` and std/tests climbs
  // `import "../<moved>";` become the dependency spelling. A doc block's
  // import (`/// import "std/<moved>";`) rides the same rule; so does a
  // driver importing a staying std unit by its climb — std stays put, so
  // `../<std unit>` keeps resolving beside the importing driver.
  src = src.replace(/(\/\/\/ ?)?import "(?:std\/|\.\.\/)(omap|deque|pqueue|bitset|lru|io|codec|inflate|crypto|decimal|csv|ini|xml|image|geom|linalg|color|font|svg|design|hyphen|tex|pdf|audio|dsp|wav|video|canvas|webaudio|serial|nn)";/g,
    (m, doc, unit) => {
      const pkg = PKG[unit];
      // binary/io's deliberate pointers to the std adapter stay; every
      // other std/io reference names the cursor module now.
      if (unit === "io" && IO_ADAPTER_POINTERS.has(norm)) return m;
      importSites++;
      return `${doc ?? ""}import "${pkg}/${unit}";`;
    });

  // 2c. Mentions in prose and doc prose: `std/<moved>` names the unit's new
  // home. Guarded the same way for binary/io.rho's adapter pointers.
  if (!IO_ADAPTER_POINTERS.has(norm)) {
    src = src.replace(/std\/(omap|deque|pqueue|bitset|lru|io|codec|inflate|crypto|decimal|csv|ini|xml|image|geom|linalg|color|font|svg|design|hyphen|tex|pdf|audio|dsp|wav|video|canvas|webaudio|serial|nn)\b/g,
      (m, unit) => {
        mentionSites++;
        return `${PKG[unit]}/${unit}`;
      });
  }

  if (src !== before) {
    writeFileSync(file, src);
    touched.push(norm);
  }
}
console.log(`version lines deleted: ${versionLines}`);
console.log(`import/mention sites rewritten: ${importSites} imports, ${mentionSites} mentions`);
console.log(`files touched: ${touched.length}`);
