// the graphics unit's second leg: the tone and color additions — the
// Gaussian blur, the levels/curves LUTs, the premultiplied Porter-Duff
// family and the canvas bridge (std/tests/image_tone_api.rho), the
// Lanczos-3 and area resamplers (std/tests/image_resample_api.rho), and
// the sRGB/linear/OKLab conversions (std/tests/color_space_api.rho).
// Each std/test driver judges its own laws by its exit code; this file
// is their fast-suite wiring and carries the JS oracles the drivers'
// recorded vectors name — the same integer walks in TypeScript, held to
// the same bytes (a drifting oracle is the failure, not the library).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { format } from "../packages/compiler/dist/src/index.js";
import { gatedDescribe, suiteDriver, testsDir } from "./std-test-shared.mjs";

// The image the rho drivers build: w x h, RGB, all channels v.
function constImage(w, h, v) {
  return { w, h, pixels: new Array(w * h * 3).fill(v) };
}

// The Gaussian's JS twin: the fixed-point kernel at GAUSS_SCALE = 2^20 —
// each weight truncates out of exp(-d^2 / (2 sigma^2)) * SCALE, the
// whole kernel renormalizes to sum exactly SCALE with the rounding
// drift on the center tap — then the horizontal and vertical passes,
// edge-clamped, each sample rounded half up into bytes.
const GAUSS_SCALE = 1048576;

function jsBlurGaussian(img, sigma) {
  const tripled = 3.0 * sigma;
  let radius = Math.trunc(tripled);
  if (tripled - radius > 0.0) radius += 1;
  const k = 2 * radius + 1;
  const raw = [];
  let sum = 0;
  const twoSigma2 = 2.0 * sigma * sigma;
  for (let d = -radius; d <= radius; d++) {
    const wt = Math.trunc(Math.exp((-(d * d)) / twoSigma2) * GAUSS_SCALE);
    raw.push(wt);
    sum += wt;
  }
  const kernel = [];
  let acc = 0;
  for (let j = 0; j < k; j++) {
    const wt = Math.trunc((raw[j] * GAUSS_SCALE * 2 + sum) / (sum * 2));
    acc += wt;
    kernel.push(wt);
  }
  kernel[radius] += GAUSS_SCALE - acc;
  const gaussRound = (s) => Math.trunc((s + GAUSS_SCALE / 2) / GAUSS_SCALE);
  const clamp = (b) => (b < 0 ? 0 : b > 255 ? 255 : b);
  const pass = [];
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      const sums = [0, 0, 0];
      for (let t = 0; t < k; t++) {
        let sx = x + t - radius;
        sx = sx < 0 ? 0 : sx >= img.w ? img.w - 1 : sx;
        const sc = sx * 3;
        for (let c = 0; c < 3; c++) sums[c] += img.pixels[y * img.w * 3 + sc + c] * kernel[t];
      }
      for (let c = 0; c < 3; c++) pass.push(gaussRound(sums[c]));
    }
  }
  const out = [];
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      const sums = [0, 0, 0];
      for (let t = 0; t < k; t++) {
        let sy = y + t - radius;
        sy = sy < 0 ? 0 : sy >= img.h ? img.h - 1 : sy;
        const sc = (sy * img.w + x) * 3;
        for (let c = 0; c < 3; c++) sums[c] += pass[sc + c] * kernel[t];
      }
      for (let c = 0; c < 3; c++) out.push(gaussRound(sums[c]));
    }
  }
  return out;
}

// The Lanczos-3 axis walk's JS twin (the upscale the rho driver pins):
// support 3 on an upscale, the weights the kernel at the pixel centers
// over their exact-1.0 renormalization, each sample clamped.
function jsLanczosKernel(x, a) {
  const ax = Math.abs(x);
  if (ax >= a) return 0.0;
  if (ax === 0.0) return 1.0;
  const piX = Math.PI * ax;
  const s = Math.sin(piX) / piX;
  const piXa = piX / a;
  return (s * Math.sin(piXa)) / piXa;
}

function jsLanczosRow(row, w2) {
  const srcSize = row.length;
  const scale = w2 < srcSize ? srcSize / w2 : 1.0;
  const support = 3.0 * scale;
  const out = [];
  for (let d = 0; d < w2; d++) {
    const center = ((d + 0.5) * srcSize) / w2 - 0.5;
    let first = Math.trunc(center - support) - 1;
    if (first < 0) first = 0;
    let last = Math.trunc(center + support) + 1;
    if (last > srcSize - 1) last = srcSize - 1;
    const ws = [];
    let sum = 0.0;
    for (let s = first; s <= last; s++) {
      const wt = jsLanczosKernel((s - center) / scale, 3.0);
      ws.push(wt);
      sum += wt;
    }
    let peak = 0;
    for (let pk = 1; pk < ws.length; pk++) {
      if (ws[pk] > ws[peak]) peak = pk;
    }
    ws[peak] += 1.0 - sum;
    let acc = 0.0;
    for (let wi = 0; wi < ws.length; wi++) acc += ws[wi] * row[first + wi];
    const b = Math.trunc(acc + 0.5);
    out.push(b < 0 ? 0 : b > 255 ? 255 : b);
  }
  return out;
}

// The area walk's JS twin: each destination pixel the exact source
// rectangle average, the overlaps in exact integers, the one divide
// rounded half up.
function jsAreaRow(row, w2) {
  const sw = row.length;
  const denom = sw; // one-row image: the denominator is sw * 1
  const out = [];
  for (let dx = 0; dx < w2; dx++) {
    const xLeft = dx * sw;
    const xEdge = (dx + 1) * sw;
    const x0 = Math.trunc(xLeft / w2);
    let x1 = Math.trunc((xEdge + w2 - 1) / w2);
    if (x1 > sw) x1 = sw;
    let acc = 0;
    for (let sx = x0; sx < x1; sx++) {
      const ox = Math.min((sx + 1) * w2, xEdge) - Math.max(sx * w2, xLeft);
      acc += row[sx] * ox;
    }
    out.push(Math.trunc((acc * 2 + denom) / (denom * 2)));
  }
  return out;
}

// The OKLab walk's JS twin: the sRGB transfer, the M1 lms matrix, the
// cube roots, the M2 lab matrix — the exact doubles the rho driver
// pins (a drifting constant here is the oracle's failure).
function jsToLinear(c) {
  const cd = c / 255;
  return cd <= 0.04045 ? cd / 12.92 : Math.pow((cd + 0.055) / 1.055, 2.4);
}

function jsOkLabOfLinear(r, g, b) {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const cube = 1.0 / 3.0;
  const lc = Math.pow(l, cube);
  const mc = Math.pow(m, cube);
  const sc = Math.pow(s, cube);
  return {
    l: 0.2104542553 * lc + 0.793617785 * mc - 0.0040720468 * sc,
    a: 1.9779984951 * lc - 2.428592205 * mc + 0.4505937099 * sc,
    b: 0.0259040371 * lc + 0.7827717662 * mc - 0.808675766 * sc,
  };
}

gatedDescribe("std/graphics tone additions (std/tests drivers)", () => {
  for (const name of ["image_tone_api.rho", "image_resample_api.rho", "color_space_api.rho",
    "yuv_simd_api.rho"]) {
    it(`${name}: every check passes, leaks nothing, is formatter-clean`, async () => {
      const { rc, live, source } = await suiteDriver(name);
      assert.equal(rc, 0, `${name}: test.exitCode must be 0 — a check failed:\n${source && ""}`);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(format(source), source, `${name}: test suites must be in canonical format`);
    });
  }

  it("the JS oracle walks the Gaussian spike to the recorded bytes", () => {
    // The 5x1 image with one bright pixel: the rho driver pins
    // 14 / 62 / 102 / 62 / 14 — the oracle answers the same bytes.
    const img = constImage(5, 1, 0);
    img.pixels[6] = 255;
    img.pixels[7] = 255;
    img.pixels[8] = 255;
    const out = jsBlurGaussian(img, 1.0);
    assert.deepEqual(
      [out[0], out[3], out[6], out[9], out[12]],
      [14, 62, 102, 62, 14],
    );
    // The constant law in the oracle too: flat 100 passes through.
    assert.deepEqual(jsBlurGaussian(constImage(6, 5, 100), 1.5), new Array(90).fill(100));
  });

  it("the JS oracle walks the Lanczos upscale to the recorded bytes", () => {
    // The 2x1 black/white gradient to 4x1: the rho driver pins
    // 0 / 65 / 175 / 255 — the oracle answers the same bytes.
    assert.deepEqual(jsLanczosRow([0, 240], 4), [0, 65, 175, 255]);
    // The identity: same size in, same bytes out, bit for bit.
    assert.deepEqual(jsLanczosRow([10, 20, 30, 40, 50, 60], 6), [10, 20, 30, 40, 50, 60]);
    // The constant passes through.
    assert.deepEqual(jsLanczosRow([90, 90, 90, 90, 90], 3), [90, 90, 90]);
  });

  it("the JS oracle walks the area shrink to the recorded bytes", () => {
    // The 2x2 block to 1x1: the plain block average 55/65/75.
    assert.deepEqual(jsAreaRow([10, 40, 70, 100], 1), [55]);
    // The uneven 3-wide to 2: the middle pixel splits its weight
    // (1:1.5), the exact averages 40 and 80.
    assert.deepEqual(jsAreaRow([30, 60, 90], 2), [40, 80]);
    // The identity and the constant.
    assert.deepEqual(jsAreaRow([10, 20, 30], 3), [10, 20, 30]);
    assert.deepEqual(jsAreaRow([33, 33, 33, 33, 33], 2), [33, 33]);
  });

  it("the JS oracle answers the OKLab anchors the driver pins", () => {
    // White: NOT exactly 1 — the M1 matrix's second row sums to
    // 0.9999999999, and the walk carries that into l. Both sides answer
    // the same double.
    const white = jsOkLabOfLinear(1, 1, 1);
    assert.equal(white.l, 0.9999999934735462);
    assert.equal(white.a, 8.095285553011422e-11);
    assert.equal(white.b, 3.727390762708893e-8);
    // Black is exact zeros.
    const black = jsOkLabOfLinear(0, 0, 0);
    assert.equal(black.l, 0);
    assert.equal(black.a, 0);
    assert.equal(black.b, 0);
    // The 50% byte's linear reading: the transfer's own anchor.
    assert.equal(jsToLinear(128), 0.21586050011389926);
  });
});
