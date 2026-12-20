// @ts-check
/**
 * The recorded-data generator for the canvas-host demo: rebuilds the
 * recorded scene from the two oracles the recorded file stands for and
 * checks (or, with --write, updates) `recorded/scene.json`.
 *
 * - The RENDER oracle draws the demo scene on the toolchain's own
 *   software canvas — the same deterministic surface `rho run` binds —
 *   recomputing src/main.rho's paint list directly, so the recorded file
 *   documents exactly which paints produced it.
 * - The FILTER oracle is the same 3x3 edge-clamped truncated-average box
 *   blur filter.rho implements, in JS.
 *
 * Without `--write` the script REGENERATES the recorded bytes and
 * compares them against the committed file — exit 0 only when they match,
 * so the committed data cannot drift from the oracles silently. Run from
 * this directory:
 *
 *   node record.mjs            # check the committed recording
 *   node record.mjs --write    # re-record after a deliberate law change
 *
 * The compiler resolves through the workspace build the same way
 * build.mjs resolves the CLI (this demo ships no node_modules).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const write = process.argv.includes("--write");

// The workspace compiler build — the same substitution build.mjs applies
// to the CLI (the checkout's own build stands in for the installed
// package).
const compilerUrl = new URL("../../../packages/compiler/dist/src/index.js", import.meta.url);
const { SoftwareCanvas } = await import(compilerUrl.href);

const W = 16;
const H = 12;

/** The render oracle: src/main.rho's paint list, on the software canvas. */
function renderScene() {
  const c = new SoftwareCanvas(W, H);
  c.setFill(200, 30, 40, 255);
  c.fillRect(0, 0, W, H);
  c.setFill(30, 120, 220, 255);
  c.fillRect(3, 2, 6, 5);
  c.setFill(250, 210, 60, 255);
  c.fillRect(11, 8, 3, 3);
  // The gradient strip render() builds and puts at (2, 9), 4x1.
  const strip = new Uint8Array(16);
  for (let i = 0; i < 4; i++) {
    strip[i * 4 + 0] = 10 + i * 60;
    strip[i * 4 + 1] = 20 + i * 40;
    strip[i * 4 + 2] = 30 + i * 20;
    strip[i * 4 + 3] = 255;
  }
  if (!c.putPixels(strip, 2, 9, 4, 1)) throw new Error("the strip put refused");
  const out = new Uint8Array(W * H * 4);
  if (!c.getPixels(out, 0, 0, W, H)) throw new Error("the scene get refused");
  return out;
}

/** The filter oracle: filter.rho's boxBlur law, in JS. */
function boxBlur(src) {
  const dst = new Uint8Array(src.length);
  const clampEdge = (v, size) => (v < 0 ? 0 : v >= size ? size - 1 : v);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const sx = clampEdge(x + dx, W);
            const sy = clampEdge(y + dy, H);
            sum += src[(sy * W + sx) * 4 + c];
          }
        }
        dst[(y * W + x) * 4 + c] = Math.trunc(sum / 9);
      }
    }
  }
  return dst;
}

const rendered = renderScene();
const filtered = boxBlur(rendered);
const fresh = {
  width: W,
  height: H,
  rendered: [...rendered],
  filtered: [...filtered],
};

const path = fileURLToPath(new URL("./recorded/scene.json", import.meta.url));
if (write) {
  writeFileSync(path, JSON.stringify(fresh, null, 1) + "\n");
  console.log(`recorded ${fresh.rendered.length} + ${fresh.filtered.length} bytes -> recorded/scene.json`);
} else {
  const committed = JSON.parse(readFileSync(path, "utf8"));
  const same = JSON.stringify(committed) === JSON.stringify(fresh);
  if (!same) {
    console.error("recorded/scene.json drifted from the oracles — re-record with --write after a deliberate law change");
    process.exit(1);
  }
  console.log("recorded/scene.json matches the oracles");
}
