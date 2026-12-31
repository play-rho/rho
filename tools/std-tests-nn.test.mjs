// std/nn and std/linalg: the differential line-up against the naive
// references, the generic instantiations, the training losses and
// optimizers against finite differences, and the blocked matmul at its
// second tile (nn at scale). The shared drivers and oracles live in
// tools/std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  compileProject,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { gatedDescribe, stdDir, testsDir, driverLines, f32str, rhoFloat } from "./std-test-shared.mjs";

// --------------------------------------------------------------------- nn --
//
// std/nn: the differential line-up — matmul over square, non-square, 1x1
// and single row/col shapes against a naive triple loop (every comparison
// bit-exact: the quarter-step grid keeps every f32 product exact), the
// blocked twin bit-identical to the plain one, transpose, the elementwise
// family, sigmoid/tanh/softmax against formula-level references, the
// stable softmax on huge and tiny logits, argmax's first-index tie law,
// sum/mean/mse, the dense layer, conv2d valid and same against naive
// zero-padded loops, the 2x2 max pool, the seeded init pair, and every
// documented error path with the inputs left untouched.

gatedDescribe("std/nn", () => {
  it("pins the matmul, elementwise, activation, conv and init lines, and every error path", async () => {
    const out = await driverLines("nn_api.rho");
    // JS twin of convSameBig's seeded grid BEFORE the pin: a 40x40 LCG
    // input with a 3x3 LCG kernel through the zero-padded walk, every
    // product and add f32-rounded like rho's f32 ops. The inputs are NOT
    // dyadic quarters, so this pin catches a reassociation slip in the
    // unit's four-cells-per-step walk, not just a value slip.
    const lcgSeed = (seed) => {
      let s = seed;
      return () => {
        s = (Math.imul(s, 1103515245) + 12345) | 0;
        const u = (s >> 8) & 0xffffff;
        return u / 8388608;
      };
    };
    const lcgValue = (next, i) => (i % 11 === 0 ? -next() : next());
    const convIn = [];
    const nextIn = lcgSeed(123456789);
    for (let i = 0; i < 40 * 40; i++) convIn.push(lcgValue(nextIn, i));
    const kern = [];
    const nextK = lcgSeed(424242424);
    for (let i = 0; i < 9; i++) kern.push(lcgValue(nextK, i));
    const at0 = (y, x) => (y < 0 || y >= 40 || x < 0 || x >= 40 ? 0 : convIn[y * 40 + x]);
    const convFlat = [];
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x < 40; x++) {
        let acc = 0;
        for (let ky = 0; ky < 3; ky++) {
          for (let kx = 0; kx < 3; kx++) {
            acc = Math.fround(acc + Math.fround(kern[ky * 3 + kx] * at0(y + ky - 1, x + kx - 1)));
          }
        }
        convFlat.push(acc);
      }
    }
    const f32bits = new DataView(new ArrayBuffer(4));
    let convBits = 0;
    for (const v of convFlat) {
      f32bits.setFloat32(0, v);
      convBits += f32bits.getUint32(0);
    }
    const convHead = convFlat.slice(0, 12).map(f32str).join(",");
    // The walk's coverage at this shape: columns left of w - k + 1 = 38
    // run vector groups at x = 1, 5 .. 33 (nine per interior row), rows
    // 1..38 are interior, the rim row pair and columns 37+ stay scalar.
    assert.equal(40 - 3 + 1, 38);
    assert.equal(Math.ceil((38 - 1 - 4 + 1) / 4), 9);
    assert.deepEqual(out.split("\n"), [
      "matmul sq=0 ns=0 one=10.0 rowcol=0 blocked=0 ident=true",
      "transpose -2.5,-0.75,0.75,2.5,-1.25,0.5 shape=3x2 twice=true",
      "elem add=0 sub=0 had=0 scale=0 relu=0",
      "acts sig=0 tanh=0 sig0=0.5 tanh0=0.0",
      "softmax big=0.5,0.5,0.0,0.0 half=1.0,0.0 huge=1.0,0.0,0.0 uniform=0.25,0.25,0.25,0.25 rowsum=true",
      "argmax tie=1 all=0 pick=3 empty=err: empty input",
      "stats sum=7.5 mean=2.5 mseSelf=0.0 mse=2.5 emptySum=0.0",
      "statsEdge one=2.5 mean=2.5 tail=3079.0 bigFirst=16777218.0",
      "dense dev=0 head=1.5,1.5 devBig=0",
      "conv valid=0 same=0 eye=true",
      `convSameBig dev=0 shape=40x40 bits=${convBits} head=${convHead}`,
      "pool 8.0,12.0,9.0,7.0 twice=12.0",
      "init replay=true xb=true hb=true hm=true adv=true",
      "errors err: rows and cols must be positive err: rows and cols must be positive err: data length does not fill the shape err: matrix size overflows the index range err: row index outside the matrix err: col index outside the matrix err: row index outside the matrix err: col index outside the matrix err: inner dimensions do not match err: shapes differ err: bias length does not match the output width err: inner dimensions do not match err: kernel must be square err: kernel must be odd for same padding err: kernel larger than the input err: height must be even err: width must be even err: lengths differ err: empty input err: empty input err: empty input err: rows and cols must be positive untouched=true",
      "",
    ]);
    // JS recomputation of the grid weights and the pinned numbers: the
    // quarter-step grid, the transpose it feeds, the 1x1 product, the
    // dense head, the pool windows, and the softmax row against Math.exp.
    const grid = (r, c) => (((r * 7 + c * 13) % 21) - 10) * 0.25;
    const g = [...Array(2)].map((_, r) => [...Array(3)].map((_, c) => grid(r, c)));
    const t = [g[0][0], g[1][0], g[0][1], g[1][1], g[0][2], g[1][2]];
    assert.deepEqual(t, [-2.5, -0.75, 0.75, 2.5, -1.25, 0.5]);
    assert.equal(2.5 * 4, 10);
    assert.equal(1 * 1 + 2 * 0 + 0.5, 1.5);
    assert.equal(1 * 0 + 2 * 1 - 0.5, 1.5);
    const poolIn = [
      [8, 2, 10, 1],
      [4, 6, 12, 0],
      [3, 9, 7, 5],
      [1, 0, 2, 4],
    ];
    const pooled = [0, 1, 2, 3].map((q) =>
      Math.max(poolIn[Math.floor(q / 2) * 2][ (q % 2) * 2 ], poolIn[Math.floor(q / 2) * 2][(q % 2) * 2 + 1],
        poolIn[Math.floor(q / 2) * 2 + 1][(q % 2) * 2], poolIn[Math.floor(q / 2) * 2 + 1][(q % 2) * 2 + 1]),
    );
    assert.deepEqual(pooled, [8, 12, 9, 7]);
    assert.equal(Math.max(...pooled), 12);
    const logits = [1000, 1000, -1000, 0];
    const exps = logits.map((v) => Math.exp(v - Math.max(...logits)));
    const softmax = exps.map((e) => e / exps.reduce((a, b) => a + b, 0));
    assert.deepEqual(softmax, [0.5, 0.5, 0, 0]);
    // sigmoid(0) and tanh(0) to f32 precision.
    assert.equal(Math.fround(1 / (1 + Math.exp(-0))), 0.5);
    assert.equal(Math.fround(Math.tanh(0)), 0);
    // The statsEdge line's numbers, recomputed: 1027 ones then 1026 twos
    // sum exactly in f32 (3079, every partial exact below 2^24), and the
    // big-first triple pins the left-to-right order — 2^24 + 1 rounds back
    // to 2^24, then + 2 lands 16777218, while any reassociation
    // ((1 + 2) first) rounds the halfway 16777219 up to 16777220.
    assert.equal(1027 * 1 + 1026 * 2, 3079);
    assert.equal(Math.fround(Math.fround(16777216) + 1), 16777216);
    assert.equal(Math.fround(16777216 + 2), 16777218);
    assert.notEqual(Math.fround(Math.fround(1 + 2) + 16777216), 16777218);
    // He's sigma for an 8-row weight matrix and Xavier's limit for 4x3:
    // the bounds the driver checks its draws against.
    assert.equal(Math.sqrt(2 / 8), 0.5);
    assert.ok(Math.abs(Math.sqrt(6 / 7) - 0.9258200997725514) < 1e-15);
  });
});

// The training-side driver: the losses (mseGrad, softmaxCrossEntropy and
// its gradient) against naive formula twins AND finite differences of the
// pinned losses, the backward primitives against restated twins AND
// finite differences of the forward ops, the optimizers against restated
// formulas with pinned one-step values, and the seeded XOR MLP carried
// from heInit through trainLoop to convergence — its trajectory endpoints
// and predictions are pure functions of the seed, so they pin exactly.
// The JS spot-checks below recompute the hand-checkable numbers
// independently (the mse pair, the sCE endpoints, the sgd/momentum/adam
// one-step values, the conv2dBackward tiny case).
// The JS twin of the std/linalg driver: every printed value recomputed
// with the same formula (Math.fround after every op for the f32 legs,
// plain doubles for the f64 legs), compared bit-for-bit where the
// operation is exact and within 4 ulp where a transcendental is inside
// (rho's sin/cos/tan/acos kernels vs the host libm — the std/math ulp law).
const f32bitsView = new DataView(new ArrayBuffer(4));
function b32(v) {
  f32bitsView.setFloat32(0, v);
  return f32bitsView.getUint32(0) | 0;
}
const f64bitsView = new DataView(new ArrayBuffer(8));
function b64(v) {
  f64bitsView.setFloat64(0, v);
  return f64bitsView.getBigInt64(0);
}
/** Same-sign ulp distance of two doubles (the twin's values never straddle zero). */
function ulp64(a, b) {
  if (Object.is(a, b)) return 0;
  if (Number.isNaN(a) && Number.isNaN(b)) return 0;
  const ia = b64(a);
  const ib = b64(b);
  const magA = ia < 0n ? -ia : ia;
  const magB = ib < 0n ? -ib : ib;
  return Number(magA >= magB ? magA - magB : magB - magA);
}
/** Parse one printed rho float; `f32` rounds to the f32 grid (a printed f32 is its shortest f32 spelling). */
function num(token, f32 = false) {
  let v;
  if (token === "inf") v = Infinity;
  else if (token === "-inf") v = -Infinity;
  else if (token === "nan") v = NaN;
  else v = Number(token);
  return f32 ? Math.fround(v) : v;
}
/**
 * One driver line's law: the label matches, the token count matches, and
 * each token agrees with the twin. Token kinds: an "=" token compares as
 * literal text; an f32 token compares on the f32 grid; an ulp token
 * within 4 ulp of the twin's transcendental value; everything else
 * bit-for-bit.
 */
function expectLine(lines, at, label, want, { ulpTokens = [], f32Tokens = [], nan16Tokens = [] } = {}) {
  const got = lines[at];
  assert.ok(got !== undefined, `line ${at} missing: expected ${label}`);
  const eq = got.indexOf("=");
  assert.ok(eq > 0, `line ${at} has no label: ${got}`);
  assert.equal(got.slice(0, eq), label, `line ${at}: label is ${got.slice(0, eq)}, want ${label}`);
  const gotTokens = got.slice(eq + 1).trim().split(/\s+/);
  const wantTokens = String(want).trim().split(/\s+/);
  assert.equal(
    gotTokens.length,
    wantTokens.length,
    `line ${at} (${label}): token count ${gotTokens.length} != ${wantTokens.length} — ${got}`,
  );
  for (const [i, w] of wantTokens.entries()) {
    const g = gotTokens[i];
    if (nan16Tokens.includes(i)) {
      // The token is a half-float bit pattern read as an integer, and the
      // NaN sign is the spec's implementation-defined corner: which sign a
      // narrowing or fused path propagates is the engine's answer,
      // machine-dependent (the engine-matrix workflow's first CI run red
      // this line with the sign flipped, run 51914150299). A NaN
      // expectation accepts any quiet NaN in the half-float encoding; every
      // non-NaN value still compares exactly.
      const gw = BigInt(g);
      const ww = BigInt(w);
      const isNan16 = (v) => (v & 0x7c00n) === 0x7c00n && (v & 0x03ffn) !== 0n;
      if (isNan16(ww)) {
        assert.ok(
          isNan16(gw) && (gw & 0x0200n) !== 0n,
          `line ${at} (${label}) token ${i}: expected a quiet NaN, got ${g}`,
        );
      } else {
        assert.equal(gw, ww, `line ${at} (${label}) token ${i}: got ${g}, twin ${w}`);
      }
      continue;
    }
    if (w.includes("=")) {
      // A labeled token ("m4pt=11.0"): the label compares as text, the
      // value after the first "=" numerically (on the f32 grid when the
      // line's f32 tokens name this slot).
      const gAt = g.indexOf("=");
      const wAt = w.indexOf("=");
      assert.equal(g.slice(0, gAt), w.slice(0, wAt), `line ${at} (${label}) token ${i} label: ${g} != ${w}`);
      const gv2 = num(g.slice(gAt + 1), f32Tokens.includes(i));
      const wv2 = num(w.slice(wAt + 1), f32Tokens.includes(i));
      if (f32Tokens.includes(i)) {
        assert.equal(b32(gv2), b32(wv2), `line ${at} (${label}) token ${i}: ${g} != ${w}`);
      } else {
        assert.equal(b64(gv2), b64(wv2), `line ${at} (${label}) token ${i}: ${g} != ${w}`);
      }
      continue;
    }
    if (w === "true" || w === "false") {
      assert.equal(g, w, `line ${at} (${label}) token ${i}: ${g} != ${w}`);
      continue;
    }
    if (f32Tokens.includes(i)) {
      assert.equal(b32(num(g, true)), b32(num(w, true)), `line ${at} (${label}) f32 token ${i}: ${g} != ${w}`);
      continue;
    }
    const gv = typeof w === "number" ? w : num(w);
    const gnum = num(g);
    if (ulpTokens.includes(i)) {
      assert.ok(
        ulp64(gnum, gv) <= 4,
        `line ${at} (${label}) token ${i}: got ${g}, twin ${gv} (${ulp64(gnum, gv)} ulp)`,
      );
    } else {
      assert.equal(b64(gnum), b64(gv), `line ${at} (${label}) token ${i}: got ${g}, twin ${gv}`);
    }
  }
}

gatedDescribe("std/linalg", () => {
  it("answers every operator, transform, slerp, ray and half-float law bit-exactly against the JS twin", async () => {
    const out = await driverLines("linalg.rho");
    const lines = out.split("\n");

    // -- the f32 operator legs: dyadic inputs, so the bits pin everything --
    expectLine(lines, 0, "v2", [b32(1.75), b32(1.5), b32(1.25), b32(-6.5), b32(3.0), b32(2.5)].join(" "));
    expectLine(lines, 1, "v2acc", `${b32(1.75)} ${b32(1.5)} eq=true div=${b32(-1.25)}`);

    // -- the f64 exact algebra ----------------------------------------------
    expectLine(lines, 2, "v3dot", "3.0 cross=2.5 -14.0 8.5 sub=5.0 1.5 1.0 neg=-1.0 -2.0 -3.0");
    expectLine(lines, 3, "v3len", "5.0 lenSq=25.0 norm=0.6 0.0 0.8 dist=3.0");
    expectLine(lines, 4, "v3reflect", "1.0 1.0 0.0");
    expectLine(lines, 5, "v3lerp", "true true -0.25 1.625 2.75");
    expectLine(lines, 6, "v3zero", "true");
    expectLine(lines, 7, "v4", [b32(4.5), b32(2.5), b32(0.5), b32(1.0), b32(-4.0), "eq=true"].join(" "));

    // -- Mat3 ------------------------------------------------------------------
    expectLine(lines, 8, "m3apply", "2.0 4.0 8.0 det=64.0 inv=1.0 1.0 1.0");
    expectLine(lines, 9, "m3transpose", "0.0 0.0 sing=true fb=2.0");
    // The quarter-turn Mat3 through the trace branch: z and w split the same
    // (tr + 1).sqrt() by / and *0.25 — the twin repeats those exact ops.
    const s2 = 2 * Math.sqrt(2);
    expectLine(lines, 10, "m3toquat", [0, 0, 2 / s2, 0.25 * s2].join(" "));

    // -- Mat4 applications ---------------------------------------------------
    expectLine(lines, 11, "m4mv4", "11.0 22.0 33.0 1.0 m4pt=11.0 22.0 33.0 m4dir=1.0 2.0 3.0");
    expectLine(lines, 12, "m4w", "4.0 4.0 4.0");
    expectLine(lines, 13, "m4det", "1.0 16.0 inv=true 0.5");
    expectLine(lines, 14, "m4sing", "true fb=10.0");
    expectLine(lines, 15, "m4assoc", "true euler=true");

    // -- the quarter turns: transcendental, 4 ulp ------------------------------
    const c90 = Math.cos(Math.PI / 2);
    const s90 = Math.sin(Math.PI / 2);
    expectLine(lines, 16, "rotx", [c90, -s90, s90, c90].join(" "), { ulpTokens: [0, 1, 2, 3] });
    expectLine(lines, 17, "roty", [c90, s90, -s90, c90].join(" "), { ulpTokens: [0, 1, 2, 3] });
    expectLine(lines, 18, "rotz", [c90, -s90, s90, c90].join(" "), { ulpTokens: [0, 1, 2, 3] });
    // The axis-angle path normalizes (0, 0, 2) to (0, 0, 1) — the /2 and the
    // sqrt are exact, so the same trig lands within 4 ulp.
    expectLine(lines, 19, "rotaxis", [c90, -s90, s90, "zero=true"].join(" "), { ulpTokens: [0, 1, 2] });
    expectLine(lines, 20, "lookat", "1.0 1.0 1.0 -5.0 eye=0.0 0.0 0.0 ahead=0.0 0.0 -2.0");
    expectLine(lines, 21, "lookatdegen", "true true");

    // -- perspective ---------------------------------------------------------
    // f = 1/tan(fov/2); the 90-degree fov's tan is 0.9999999999999999, so
    // f = 1.0000000000000002 and the whole depth column stays dyadic-exact.
    const f90 = 1 / Math.tan(Math.PI / 4);
    expectLine(lines, 22, "persp", [f90, -2, -3, -1, "ndc=-1.0", "1.0"].join(" "), { ulpTokens: [0] });
    const f45 = 1 / Math.tan(Math.PI / 8);
    expectLine(lines, 23, "persp45", [f45 / 2, f45, 10.5 / -9.5, (2 * 10 * 0.5) / -9.5].join(" "), {
      ulpTokens: [0, 1, 2, 3],
    });
    expectLine(lines, 24, "ortho", "1.0 1.0 -1.0 1.0 -0.0 shift=1.0 -1.0 0.5 -1.0 -1.0 -2.0");

    // -- quaternions ------------------------------------------------------------
    // pz = the unit z quarter turn: (0, 0, sin(pi/4), cos(pi/4)) — rho's
    // kernels, within 4 ulp of the host's, feed every formula below.
    const hs = Math.sin(Math.PI / 4);
    const hc = Math.cos(Math.PI / 4);
    expectLine(lines, 25, "qid", ["0", "1", "rotid=true", `rotz=${1 - 2 * hs * hs}`, 1, 0].join(" "), { ulpTokens: [3] });
    // Hamilton pz * pz: x = 0 exactly (the x terms cancel), w = c*c - s*s.
    expectLine(lines, 26, "qham", [0, hc * hc - hs * hs, "conj=-0.0", hc, "inv=-0.0", hc].join(" "), {
      ulpTokens: [1, 3, 5],
    });
    // toMat3: m00 = 1 - 2(y^2 + z^2), m01 = 2(xy - z*w), m10 = 2(xy + z*w).
    const m00 = 1 - 2 * (0 * 0 + hs * hs);
    const m01 = 2 * (0 * 0 - hs * hc);
    const m10 = 2 * (0 * 0 + hs * hc);
    expectLine(lines, 27, "qtom3", [m00, m01, m10, m00].join(" "), { ulpTokens: [0, 1, 2, 3] });
    // The Mat3 round trip (toMat3 then toQuat): the trace branch again, its
    // inputs the toMat3 products of rho's kernels — 4 ulp on z and w.
    const rtTrace = m00 + m00 + 1;
    const rtS = 2 * Math.sqrt(rtTrace + 1);
    expectLine(lines, 28, "m3toq", [0, (m10 - m01) / rtS, 0.25 * rtS].join(" "), { ulpTokens: [1, 2] });
    expectLine(lines, 29, "qlen", [Math.sqrt(9 + 16), 25, "n=0.6", "0.8"].join(" "));
    // slerp endpoints bit-exact; the midpoint through rho's acos/sin — 4 ulp.
    const omega = Math.acos(hc);
    const so = Math.sin(omega);
    const wh = Math.sin(0.5 * omega) / so;
    expectLine(lines, 30, "qslerp", ["true", "true", 0, hs * wh, 1 * wh + hc * wh].join(" "), { ulpTokens: [3, 4] });
    // The antipodal flip: dot(id, -pz) = -hc < 0 flips -pz back to pz, so the
    // midpoint is the same rotation the un-flipped path answers.
    expectLine(lines, 31, "qslerpflip", [0, hs * wh, 1 * wh + hc * wh].join(" "), { ulpTokens: [1, 2] });
    expectLine(lines, 32, "m4fromq", "true 1.0 2.0 1.0");

    // -- bounds and rays ----------------------------------------------------------
    expectLine(lines, 33, "aabb", "-1.0 -3.0 3.0 2.0 4.0");
    expectLine(lines, 34, "aabbpt", "true false");
    expectLine(lines, 35, "raybox", "4.0 miss=true behind=true");
    expectLine(lines, 36, "rayboxin", "0.0");
    expectLine(lines, 37, "raysph", "3.0 miss=false in=2.0 has=true false");

    // -- half floats -----------------------------------------------------------------
    expectLine(lines, 38, "f16", [0x3c00, 0xbc00, 0x3800, 0x4000, 0x7bff].join(" "));
    expectLine(lines, 39, "f16ovf", [0x7c00, 0x7c00, 0xfc00].join(" "));
    expectLine(lines, 40, "f16sub", [0x0001, 0x0002, 0x0000, 0x8000].join(" "));
    expectLine(lines, 41, "f16nan", "32256", { nan16Tokens: [0] });
    // f16 -> f32 is the exact expansion; token 1 is a printed f32 (its
    // shortest f32 spelling — parse and round to the f32 grid).
    expectLine(lines, 42, "f16back", [1.0, Math.fround(2 ** -24), Infinity, -Infinity].join(" "), {
      f32Tokens: [1],
    });
    expectLine(lines, 43, "f16rt", "true");

    // -- the 100 000-vertex frame: the twin walks the same f32 ops --------
    // frameM = rotZ(pi/2) * translate(1, 2, 3) in f64, narrowed entry-wise
    // to f32: the rotation's c rounds, s = 1 is exact, and the translated
    // columns c - 2 and 1 + 2c round to -2.0 and 1.0.
    const c = Math.fround(c90);
    const fm = {
      m00: c, m10: 1, m20: 0, m30: 0,
      m01: -1, m11: c, m21: 0, m31: 0,
      m02: 0, m12: 0, m22: 1, m32: 0,
      m03: Math.fround(c90 - 2), m13: Math.fround(1 + 2 * c90), m23: 3, m33: 1,
    };
    const fr = (v) => Math.fround(v);
    const dot4 = (a, b, cc, d, x, y, z) =>
      fr(fr(fr(fr(a * x) + fr(b * y)) + fr(cc * z)) + fr(d));
    const mulPoint = (x, y, z) => {
      const w = dot4(fm.m30, fm.m31, fm.m32, fm.m33, x, y, z);
      const px = dot4(fm.m00, fm.m01, fm.m02, fm.m03, x, y, z);
      const py = dot4(fm.m10, fm.m11, fm.m12, fm.m13, x, y, z);
      const pz2 = dot4(fm.m20, fm.m21, fm.m22, fm.m23, x, y, z);
      return [fr(px / w), fr(py / w), fr(pz2 / w)];
    };
    let checksum = 0;
    const n = 100000;
    let first = null;
    let last = null;
    // The driver's buffer value at element i is ((i % 7) - 3) * 0.5 — every
    // vertex is three consecutive values, so the twin walks the same flat
    // buffer.
    const valueAt = (i) => fr((i % 7) - 3) * 0.5;
    for (let v = 0; v < n; v++) {
      const [tx, ty, tz] = mulPoint(valueAt(v * 3), valueAt(v * 3 + 1), valueAt(v * 3 + 2));
      if (v === 0) first = [tx, ty, tz];
      if (v === n - 1) last = [tx, ty, tz];
      checksum += tx;
      checksum += ty;
      checksum += tz;
    }
    expectLine(
      lines,
      44,
      "loop100k",
      [checksum, `first=${first[0]}`, first[1], first[2], `last=${last[0]}`, last[1], last[2]].join(" "),
      { f32Tokens: [1, 2, 3, 4, 5, 6] },
    );
    // The scaling constructor (the doc's own example): the unit
    // neighborhood scaled exactly.
    expectLine(lines, 45, "m4scale", "2.0 3.0 4.0");
    assert.equal(lines[46], "");
  });

  it("the 100 000-vertex frame allocates nothing: the IR scan of the transform loop", () => {
    const src = readFileSync(join(testsDir, "linalg.rho"), "utf8");
    const project = compileProject(src, {
      path: join(testsDir, "linalg.rho"),
      scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
      // The candidate law probes both module shapes; a missing shape is a
      // null answer, not an error.
      resolve: diskResolver(),
    });
    assert.equal(project.result.ok, true);
    const ir = project.result.ir;
    const heapAllocations = (fnName) => {
      let count = 0;
      const walk = (instrs) => {
        for (const ins of instrs) {
          if (ins.k === "allocStruct" || ins.k === "allocEnum" || ins.k === "allocClosure") count++;
          if (ins.k === "call" && ins.func === "rho_alloc") count++;
          for (const key of ["then", "else", "body", "condInstrs"]) {
            if (ins[key] !== undefined) walk(ins[key]);
          }
        }
      };
      const fn = ir.funcs.find((f) => f.name === fnName);
      assert.ok(fn !== undefined, `function ${fnName} missing from the IR`);
      if (fn.extern !== undefined) return 0;
      walk(fn.body);
      return count;
    };
    assert.equal(heapAllocations("transformFrame"), 0, "the frame loop must allocate nothing");
  });
});

gatedDescribe("std/nn training", () => {
  it("pins the loss, backward, finite-difference, optimizer and seeded-XOR lines", async () => {
    const out = await driverLines("nn_train.rho");
    assert.deepEqual(out.split("\n"), [
      "losses mse=3.1666667|-0.6666667,-1.0,1.6666667 dev=00 ln2=0.6931472 won=0.0 lost=2000.0 sce=0 g=0 errs=shapes differ;shapes differ;target weights must lie in [0, 1];target weights must lie in [0, 1]",
      "denseB devW=0 devB=0 devX=0 tiny=8.0,4.0,12.0 errs=inner dimensions do not match;upstream gradient does not match the output shape",
      "convB devK=0 devX=0 tiny=12.0,16.0,24.0,28.0|1.0,3.0,2.0,4.0,10.0,6.0,3.0,7.0,4.0 errs=kernel must be square;ok",
      "poolB 1.0,0.0,0.0,0.0,0.0,0.0,1.0,0.0,0.0,1.0,1.0,0.0,0.0,0.0,0.0,0.0 twin=0 tieTopleft=7.0,0.0,0.0,0.0 errs=height must be even;upstream gradient does not match the pooled shape",
      "fd mse=0.0000129 sce=0.0000070 dw=0.0001106 db=0.0000916 dx=0.0001221 dk=0.0006409 convx=0.0004272 pool=0.0002136 bce=0.0007796 l1=0.0000003 huber=0.0000116 ok=true",
      "opt sgd=0.95,-2.05 twin=0 fresh=0 mom=0.855,-2.145|0.95,0.95 mdev=00 adam m=0.0500000 v=0.0002500 p=0.9000000 adev=000 two=0.8000000 errs=step count must be at least 1;betas must lie in [0, 1);epsilon must not be negative;shapes differ",
      "train first=0.7977763 last=0.0024282 preds=0.0013174157,0.99768466,0.99757016,0.0036279955 hit=4 replay=true",
      "losses2 bce=100.0,100.0,0.0,0.6931472 dev=00 sat=1,1,0.0 l1=1.8333334|0.33333334,-0.33333334,0.33333334 l1dev=00 tie=0.0|0.0,0.0,0.0 huber=1.3750000|0.16666667,0.33333334,-0.33333334 bnd=0.5 hdev=00 errs=shapes differ;probabilities and targets must lie in [0, 1];probabilities and targets must lie in [0, 1];probabilities and targets must lie in [0, 1];shapes differ;delta must be positive;delta must be positive;shapes differ",
      "opt2 collapse=000 adamW m=0.0500000 p=0.8990000 wdev=000000 still=000 rms v=0.0250000 p=0.6837723 rdev=00000 nest=0.76949996,-2.2305|0.95,0.95 ndev=00 still=00 replay=00 errs=shapes differ;step count must be at least 1;betas must lie in [0, 1);epsilon must not be negative;shapes differ;decay must lie in [0, 1);epsilon must not be negative;shapes differ",
      "sched sd=1.0,1.0,0.5,0.25,1.0,1.0 cos=0.08,0.0400000,0.0,0.08,0.0 warm=0.0,0.0400000,0.08,0.0,0.08 loop=2.0000000,0.5000000 lrs=1.0,0.5,0.25 none=0.0,0.0",
      "",
    ]);
    // JS recomputation of the pinned numbers: the mse pair (loss 2/3, 9/4,
    // 25/4 over 3 -> 19/6; gradient 2*(p-t)/3), the sCE endpoints, the sgd
    // and momentum steps, adam's bias-corrected first two steps, and the
    // conv2dBackward tiny case (patch sums and the full-convolution
    // triangle).
    const mse = [0.5, -1.25, 2.0].map((p, i) => [p, [1.5, 0.25, -0.5][i]]);
    const mseLoss = mse.reduce((acc, [p, t]) => acc + (p - t) ** 2, 0) / 3;
    assert.ok(Math.abs(mseLoss - 19 / 6) < 1e-12);
    assert.ok(Math.abs((19 / 6) - 3.1666666666666665) < 1e-15);
    // The unit's law: the f32 difference times the f32 scale 2/n (rounded
    // once), so the twin applies fround at the same two points.
    const twoOverN = Math.fround(2 / 3);
    const mseGrad = mse.map(([p, t]) => Math.fround(Math.fround(p - t) * twoOverN));
    assert.deepEqual(mseGrad, [-0.6666667, -1, 1.6666667].map((v) => Math.fround(v)));
    assert.equal(Math.fround(Math.log(2)), Math.fround(0.6931471805599453));
    // won: logsumexp([1000,-1000]) - 1000 collapses to exactly 0; lost:
    // the same logits against the other class answer exactly 2000.
    assert.equal(Math.fround(Math.log(1 + Math.exp(-2000)) + 1000 - 1000), 0);
    assert.equal(Math.fround(Math.log(1 + Math.exp(-2000)) + 1000 + 1000), 2000);
    // sgd: [1, -2] - 0.1 * [0.5, 0.5]; momentum's second step carries
    // v2 = 0.9 * 0.5 + 0.5 = 0.95 into p2 = 0.95 - 0.1 * 0.95 = 0.855.
    assert.deepEqual([1 - 0.05, -2 - 0.05].map(Math.fround), [0.95, -2.05].map(Math.fround));
    assert.equal(Math.fround(0.95 - 0.1 * 0.95), Math.fround(0.855));
    // adam t=1: m'=0.05, v'=1e-3*0.25, mHat=0.5, vHat=0.25, step
    // 0.1 * 0.5 / (sqrt(0.25) + eps) = 0.1; t=2 repeats to 0.8.
    assert.equal(Math.fround(0.1 * (0.05 / (1 - 0.9)) / (Math.sqrt(0.00025 / (1 - 0.999)) + 1e-8)), Math.fround(0.1));
    assert.equal(Math.fround(0.9 - 0.1), Math.fround(0.8));
    // conv2dBackward tiny case: input 1..9, kernel [1,2,3,4], upstream
    // ones — the kernel gradient is the four 2x2 patch sums; the input
    // gradient follows the derivative law directly (each input cell sums
    // gradOut[y][x] * kernel[dv-y][du-x] over the upstream cells whose
    // forward window covered it), the triangle 1,3,2,4,10,6,3,7,4.
    const a = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const at = (r, c) => a[r * 3 + c];
    const patch = (r, c) => at(r, c) + at(r, c + 1) + at(r + 1, c) + at(r + 1, c + 1);
    assert.deepEqual([patch(0, 0), patch(0, 1), patch(1, 0), patch(1, 1)], [12, 16, 24, 28]);
    const k = [1, 2, 3, 4];
    const g = [1, 1, 1, 1];
    const din = [];
    for (let dv = 0; dv < 3; dv++) {
      for (let du = 0; du < 3; du++) {
        let acc = 0;
        for (let y = 0; y < 2; y++) {
          for (let x = 0; x < 2; x++) {
            const ky = dv - y;
            const kx = du - x;
            if (ky >= 0 && ky < 2 && kx >= 0 && kx < 2) acc += g[y * 2 + x] * k[ky * 2 + kx];
          }
        }
        din.push(acc);
      }
    }
    assert.deepEqual(din, [1, 3, 2, 4, 10, 6, 3, 7, 4]);
    // The new losses: the BCE endpoints (a perfectly-wrong cell costs
    // exactly 100 through the -100 clamp, the midpoint ln 2), the l1 pair
    // ((0.5 + 2.5 + 2.5)/3 and sign/n), and the Huber pair at delta 1
    // (0.125 + 1.5 + 2.5 over 3, the boundary riding the squared branch).
    assert.equal(Math.fround(-(0 * Math.log(1) + 1 * -100)), 100);
    assert.equal(Math.fround(-(0.5 * Math.log(0.5) + 0.5 * Math.log(0.5))), Math.fround(Math.log(2)));
    assert.equal(Math.fround(Math.fround(Math.fround(0.5 + 2.5) + 2.5) / 3).toFixed(7), "1.8333334");
    assert.equal(Math.fround(Math.fround(Math.fround(0.125 + 1.5) + 2.5) / 3).toFixed(7), "1.3750000");
    // The new optimizers: adamW's decay-then-step chain (the f32 factor
    // 1 - lr*wd rounds once, the decayed start carries the step), rmsprop's
    // averaged square, and the Nesterov lookahead's two steps — each value
    // the same f32-rounded chain the unit spells, each printed string the
    // f32 it parses back to.
    const betaPow = (b, t) => {
      let r = 1;
      for (let i = 0; i < t; i++) r = r * b;
      return r;
    };
    const b1 = Math.fround(0.9);
    const b2 = Math.fround(0.999);
    const adamW = (() => {
      const lr = Math.fround(0.1);
      const decayK = Math.fround(1 - Math.fround(lr * Math.fround(0.01)));
      const mNew = Math.fround(Math.fround(1 - b1) * 0.5);
      const vNew = Math.fround(Math.fround(1 - b2) * Math.fround(0.25));
      const mHat = Math.fround(mNew / Math.fround(1 - betaPow(b1, 1)));
      const vHat = Math.fround(vNew / Math.fround(1 - betaPow(b2, 1)));
      const step = Math.fround(lr * Math.fround(mHat / Math.fround(Math.sqrt(vHat) + 1e-8)));
      return Math.fround(decayK - step);
    })();
    assert.equal(adamW.toFixed(7), "0.8990000");
    const rmsV = Math.fround(Math.fround(1 - Math.fround(0.9)) * 0.25);
    const rmsDenom = Math.fround(Math.sqrt(rmsV) + 1e-8);
    const rmsP = Math.fround(1 - Math.fround(Math.fround(0.1) * Math.fround(0.5 / rmsDenom)));
    assert.equal(rmsV.toFixed(7), "0.0250000");
    assert.equal(rmsP.toFixed(7), "0.6837723");
    const mu = Math.fround(0.9);
    const negLr = Math.fround(-0.1);
    const nV1 = Math.fround(Math.fround(mu * 0) + 0.5);
    const nD1 = Math.fround(Math.fround(mu * nV1) + 0.5);
    const nP1a = Math.fround(1 + Math.fround(negLr * nD1));
    const nP1b = Math.fround(-2 + Math.fround(negLr * nD1));
    const nV2 = Math.fround(Math.fround(mu * nV1) + 0.5);
    const nD2 = Math.fround(Math.fround(mu * nV2) + 0.5);
    const nP2a = Math.fround(nP1a + Math.fround(negLr * nD2));
    const nP2b = Math.fround(nP1b + Math.fround(negLr * nD2));
    assert.equal(nV2, Math.fround(parseFloat("0.95")));
    assert.equal(nP2a, Math.fround(parseFloat("0.76949996")));
    assert.equal(nP2b, Math.fround(parseFloat("-2.2305")));
    // The schedules: step decay's drops at the quotient's boundaries, the
    // cosine's exact base and floor endpoints (cos of the f64 pi is -1),
    // the warmup ramp's midpoint, and the scheduled loop's own endpoints
    // (drop 0.5 every epoch over three epochs: rates 1, 0.5, 0.25).
    assert.equal(Math.fround(1 * betaPow(Math.fround(0.5), 1)), 0.5);
    assert.equal(Math.fround(1 * betaPow(Math.fround(0.5), 2)), 0.25);
    assert.equal(Math.fround(0.5 * 0.08 * (1 + Math.cos(Math.PI / 2))), Math.fround(0.04));
    assert.equal(Math.fround(0.5 * 0.08 * (1 + Math.cos(Math.PI))), 0);
    assert.equal(Math.fround(Math.fround(0.08) * (5 / 10)), Math.fround(0.04));
    assert.equal(Math.fround(1.0 * 2), 2);
    assert.equal(Math.fround(0.25 * 2), 0.5);
  });
});

// ------------------------------------------------------------------- nn --
//
// std/nn at scale: the blocked matmul's SECOND tile. The api driver's
// largest blocked call is 5x7 * 7x6 — everything below the 32-wide tile —
// so every clamp edge (iEnd, kEnd, jEnd) is dead there. The scale driver
// runs gridM(40,33) x gridM(33,37): two tiles in every dimension with
// remainders 8 x 1 x 5, bit-equal to the naive i-k-j twin and pinned
// cell for cell (the same quarter-step grid, f32-rounded the same way).
// The ofShape alias law, the sigmoid infinities and the shape accessor
// close the driver.

gatedDescribe("std/nn at scale", () => {
  it("runs matmulBlocked across a second tile in every dimension, bit-equal to the naive twin", async () => {
    const out = await driverLines("nn_scale_api.rho");
    const lines = out.split("\n");
    assert.equal(lines.length, 4);
    // The quarter-step grid, f32-exact (every value is a dyadic quarter).
    const grid = (r, c) => Math.fround((((r * 7 + c * 13) % 21) - 10) * 0.25);
    const A = [...Array(40)].map((_, r) => [...Array(33)].map((_, c) => grid(r, c)));
    const B = [...Array(33)].map((_, r) => [...Array(37)].map((_, c) => grid(r, c)));
    // 40 = 32 + 8, 33 = 32 + 1, 37 = 32 + 5: the blocked walk needs two
    // tiles in i, k and j, so all three clamp edges fire on real data.
    assert.equal(40 - 32, 8);
    assert.equal(33 - 32, 1);
    assert.equal(37 - 32, 5);
    // The naive i-k-j product with rho's f32 rounding per multiply-add.
    const flat = [];
    for (let r = 0; r < 40; r++) {
      for (let c = 0; c < 37; c++) {
        let acc = 0;
        for (let k = 0; k < 33; k++) {
          acc = Math.fround(acc + Math.fround(A[r][k] * B[k][c]));
        }
        flat.push(acc);
      }
    }
    let sum = 0;
    for (const v of flat) sum += v; // f64, left to right: the driver's order
    const aSum = A.flat().reduce((a, v) => a + v, 0);
    const bSum = B.flat().reduce((a, v) => a + v, 0);
    assert.deepEqual(lines.slice(0, 3), [
      `gen aSum=${rhoFloat(aSum)} bSum=${rhoFloat(bSum)}`,
      `blocked diff=0 plain=0 shape=40x37 sum=${rhoFloat(sum)} head=${flat.slice(0, 12).map(f32str).join(",")}`,
      "laws alias=true sig=1.0,0.0 shape=40x33",
    ]);
    // The formula-level infinities: +inf rides exp(-inf) = 0 to 1, -inf
    // rides exp(+inf) = +inf to 0.
    assert.equal(1 / (1 + Math.exp(-Infinity)), 1);
    assert.equal(1 / (1 + Math.exp(Infinity)), 0);
  });
});


