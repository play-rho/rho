// showcase/imgkit — the layered vector-design program, tested through the
// REAL pipeline the way the std units and showcase/mathpaper are: every
// driver here is compiled as a multi-file project (the showcase sources
// plus std) and run in wasm, and this file pins the exact stdout. The pins:
//   - tests/pipeline_api.rho — the alpha model's exact vectors, the
//     transform pipeline order, z-order cover and blend, the gradient's
//     exact per-pixel bytes, the winding rules through the mask
//     machinery, the ellipse and stroke geometry, the round-cap law
//     (restored by the std/geom sweep fix this showcase found), the
//     cross-render byte-equality against std/svg's own renderer, the
//     determinism replay, and 16 positioned refusals.
//   - tests/golden_png.rho   — one line per design: PNG bytes + crc32 +
//     xxh64 and the SVG twin's size + checksum (the byte-stability pin).
//   - tests/site_art.rho     — the @@-marked base64 PNGs the site build
//     embeds; the markers pin here and the bytes cross-check against the
//     golden line's checksums.
//   - tests/aa_layer.rho     — the std coverage surface adopted beside the
//     pipeline: the moved laws pinned equal to color.rho's spellings, the
//     hard seam law's own bytes, and the SAME device paths through
//     fillRingsCov -> maskOnto -> the RGBA PNG codec (the exact
//     quarter-grid bytes and blends recomputed by hand).
//   - tests/poster.rho       — the std/design poster: six layers (the
//     gradient sky, the Screen glow, the rotated gradient tile, the
//     EvenOdd annulus cutout, the stroked wave, the fixture-face text)
//     composited and encoded through encodePngRgba, the exact
//     blend/transform/cutout laws, and the golden line + replay pin.
//   - main.rho               — the demo entry runs end to end.
// Plus the repo laws: every showcase .rho file is formatter-clean, the
// compile is deterministic (two compiles, one wasm), and every run ends
// with zero live heap objects.
import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, format, instantiateRho } from "../packages/compiler/dist/src/index.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const ikDir = join(root, "showcase", "imgkit");
const testsDir = join(ikDir, "tests");
const stdDir = join(root, "std");

/**
 * Compile + run one showcase driver through the real pipeline. The scope
 * registers the builtin std dependency exactly the way the CLI's host
 * law does; the showcase modules reach each other through relative
 * imports, which the resolver answers from disk.
 */
async function runDriver(source, entryPath) {
  const project = compileProject(source, {
    path: entryPath,
    scopes: [
      {
        dir: dirname(entryPath),
        dependencies: repoDependencyTable(),
      },
    ],
    resolve: (p, importingFile) => {
      const target = p.startsWith("/") ? p : join(dirname(importingFile), p);
      try {
        return readFileSync(target, "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  const stdout = { text: "" };
  const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const ret = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
  return { ret, stdout: stdout.text, wasm: project.result.wasm };
}

function driver(name) {
  return join(testsDir, name);
}

// ---------------------------------------------------------------- pins --

// The pipeline driver's whole stdout: the laws, checked one line each.
const PIPELINE_OUT = `A.quant ok
A.combine-id ok
A.combine ok
A.blend-id ok
A.blend ok
A.lerp ok
A.mid ok
A.pixel ok
T.rot-square ok
T.rot-90 ok
T.scale ok
T.trans ok
T.compose ok
Z.cover ok
Z.blend ok
G.exact ok
G.dir ok
W.nonzero ok
W.evenodd ok
W.seam ok
E.area ok
E.shape ok
S.band ok
S.cap ok
CR true
DET true
R.layer a shape needs a layer above it (write 'layer' first) @19 L2
R.head the scene starts with 'canvas W H', not 'layer' @0 L1
R.op op out of range (0.0..1.0) @54 L3
R.dup duplicate attribute 'fill' @51 L3
R.attr unknown attribute 'fills' (a shape's attrs: fill op rule rot scale trans stroke cap join limit) @38 L3
R.line unknown line 'circle' (the scene's lines: canvas layer rect ellipse ngon star poly line) @25 L3
R.hex bad fill: a color is #rgb or #rrggbb @46 L3
R.openfill an open line takes no fill (a closed path fills nothing) @25 L3
R.nothing a shape paints nothing: give it 'fill' or 'stroke' @25 L3
R.ngon ngon n must be at least 3 @36 L3
R.canvas2 canvas twice (one scene, one canvas) @19 L2
R.num 'abc' is not a number @30 L3
R.pair poly wants at least 3 x,y points @30 L3
R.strokegrad a stroke takes a solid color (the svg subset strokes no gradients) @47 L3
R.empty the scene has no canvas (start with 'canvas W H') @0 L1
R.positive rect w and h must be positive @34 L3
`;

// The golden line per design: PNG bytes and checksums, SVG twin size and
// checksum. Byte-stability: any pixel change moves these.
const GOLDEN_OUT = `nightlaunch png=5057 crc=10555e1b xxh=5c0294d549c27544 svg=14756 scrc=a325d2ee
dunes png=4513 crc=ac88adbd xxh=8259bda3569d6999 svg=2914 scrc=5bc89d8d
orbit png=13289 crc=b3981a5b xxh=d54e779a50dc4a03 svg=6001 scrc=7f483f13
kitcard png=4286 crc=ffbbc49f xxh=e1742a0fd1685cf0 svg=4090 scrc=2a0e740e
`;

// The site driver's marker lines (the base64 lines between them are
// cross-checked against the golden checksums below, not spelled here).
const SITE_MARKERS = [
  "@@nightlaunch 480x680",
  "@@dunes 640x400",
  "@@orbit 512x512",
  "@@kitcard 480x320",
];

// crc32 (the IEEE table the std unit runs), matching std/hash's u32Hex.
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32Hex(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ((c ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0");
}

// ------------------------------------------------------- formatter law --

describe("showcase/imgkit sources are formatter-clean", () => {
  it("every .rho file under showcase/imgkit is in canonical format", () => {
    const files = [];
    for (const dir of [ikDir, testsDir]) {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (f.endsWith(".rho") && statSync(p).isFile()) files.push(p);
      }
    }
    assert.ok(files.length >= 8, "expected the six modules, the entry and the drivers");
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      assert.equal(format(src), src, `${f} is not formatter-clean`);
    }
  });
});

// ------------------------------------------------------- the pipeline --

describe("showcase/imgkit pipeline", () => {
  it("the alpha, transform, z-order, gradient, winding, stroke and cross-render laws pin exactly", async () => {
    const r = await runDriver(readFileSync(driver("pipeline_api.rho"), "utf8"), driver("pipeline_api.rho"));
    assert.equal(r.ret, 0, "the law driver must pass");
    assert.equal(r.stdout, PIPELINE_OUT);
  });

  it("the gallery's PNGs and SVG twins are byte-stable (golden checksums)", async () => {
    const r = await runDriver(readFileSync(driver("golden_png.rho"), "utf8"), driver("golden_png.rho"));
    assert.equal(r.ret, 0);
    assert.equal(r.stdout, GOLDEN_OUT);
  });

  it("the site driver's markers and PNG bytes match the golden checksums", async () => {
    const r = await runDriver(readFileSync(driver("site_art.rho"), "utf8"), driver("site_art.rho"));
    assert.equal(r.ret, 0);
    const lines = r.stdout.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    assert.equal(lines.length, 8, "four designs, a marker and a base64 line each");
    for (let i = 0; i < 4; i++) {
      assert.equal(lines[i * 2], SITE_MARKERS[i], `marker ${i} drifted`);
      const bytes = Buffer.from(lines[i * 2 + 1], "base64");
      // The cross-pin: these are the SAME bytes the golden driver hashed.
      const want = GOLDEN_OUT.split("\n")[i];
      const m = /crc=([0-9a-f]{8})/.exec(want);
      assert.equal(crc32Hex(bytes), m[1], `design ${i}'s PNG bytes drifted from the golden pin`);
      assert.equal(bytes.length, parseInt(/png=(\d+)/.exec(want)[1], 10), `design ${i}'s PNG length drifted`);
    }
  });

  it("the demo entry runs end to end and reports the golden artifacts", async () => {
    const r = await runDriver(readFileSync(join(ikDir, "main.rho"), "utf8"), join(ikDir, "main.rho"));
    assert.equal(r.ret, 0);
    const lines = r.stdout.split("\n");
    for (let i = 0; i < 4; i++) {
      // The demo's artifact line carries the same name, PNG length and
      // checksums as the golden pin (the demo adds the canvas size; the
      // thumbnails follow).
      const want = GOLDEN_OUT.split("\n")[i];
      const name = want.split(" ")[0];
      const got = lines.find((l) => l.startsWith(`${name} `));
      assert.ok(got !== undefined, `the demo never printed a ${name} line`);
      for (const field of ["png", "crc", "xxh"]) {
        assert.equal(
          new RegExp(`${field}=(\\S+)`).exec(got)?.[1],
          new RegExp(`${field}=(\\S+)`).exec(want)?.[1],
          `the demo's ${name} ${field} drifted from the golden pin`,
        );
      }
    }
    assert.ok(r.stdout.includes("replay: render and encode byte-identical = true"), "the replay law must hold");
  });

  it("the adopted std coverage surface composites the layers with the exact soft bytes", async () => {
    const r = await runDriver(readFileSync(driver("aa_layer.rho"), "utf8"), driver("aa_layer.rho"));
    assert.equal(r.ret, 0, "the AA layer driver must pass");
    assert.equal(
      r.stdout,
      `L.laws ok
L.render ok
L.hard ok
L.aa ok
L.over ok
L.png ok
`,
    );
  });

  // The std/design poster: the composed design's law lines, the golden
  // PNG bytes, and the replay. Byte-stability: any pixel change moves
  // the golden line.
  const POSTER_OUT = `P.layers ok
P.transform ok
P.tile ok
P.cutout ok
P.stroke ok (2337)
poster 480x320 png=65800 crc=668d38ad xxh=2328d79bb6c923b6
poster replay render and encode byte-identical = true
`;

  it("the std/design poster composes six layers and pins its golden RGBA PNG", async () => {
    const r = await runDriver(readFileSync(driver("poster.rho"), "utf8"), driver("poster.rho"));
    assert.equal(r.ret, 0, "the poster driver must pass");
    assert.equal(r.stdout, POSTER_OUT);
  });

  it("compiling the showcase twice produces the same wasm (determinism)", async () => {
    const src = readFileSync(driver("golden_png.rho"), "utf8");
    const opts = {
      path: driver("golden_png.rho"),
      scopes: [
        {
          dir: testsDir,
          dependencies: repoDependencyTable(),
        },
      ],
      resolve: (p, importingFile) => {
        const target = p.startsWith("/") ? p : join(dirname(importingFile), p);
        try {
          return readFileSync(target, "utf8");
        } catch {
          return null;
        }
      },
    };
    const a = compileProject(src, opts);
    const b = compileProject(src, opts);
    assert.equal(a.result.ok, true);
    assert.equal(b.result.ok, true);
    const ha = createHash("sha256").update(a.result.wasm).digest("hex");
    const hb = createHash("sha256").update(b.result.wasm).digest("hex");
    assert.equal(ha, hb, "two compiles of the same sources produced different wasm");
  });
});
