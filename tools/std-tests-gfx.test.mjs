// the drawing units: geom and svg (the affine law and the exact path
// and crc pins), color and design. Split out of tools/std.test.mjs
// (todo 54); the shared drivers and oracles live in
// tools/std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { gatedDescribe, runDriver, driverLines, toNum, ulpDiff, jsCombineAlpha, jsBlendChannel, suiteDriver } from "./std-test-shared.mjs";

// ------------------------------------------------- std/geom + std/svg --
//
// std/geom and std/svg: the affine constructors, the compose order and the
// exact inverse are pinned by the driver's own probe points (recomputed
// here from the matrix algebra, the rotation to a 1e-9 tolerance because
// std/math's sin/cos carry 1 ulp); the Bernstein evaluators at t = 0, 0.5
// and 1 are exact algebra; the flatteners' point runs are reproduced by an
// operation-for-operation JS twin (identical IEEE doubles — same splits,
// same flatness measures, same right-first stack order — so the twin's
// output is bit-identical, and every chord is then verified against the
// EXACT curve independently); the clip table and the point test are hand
// algebra; and every fill coverage count and pixel-byte sum is recomputed
// by a JS twin of THE FILL law (pixel centers, the half-open vertex rule,
// the half-open span seam). The svg block walks the same twins over the
// parser's output (the S/T reflection control points derived by hand from
// THE WALK law), inflates the driver's pngidat through Node's zlib, and
// demands the decoded raster equal the twin's — the whole SVG pipeline
// cross-checked without sharing a line of rho code.

/**
 * The JS twin of std/geom's flattening (THE FLATTENING law, operation for
 * operation so the IEEE doubles land bit-identical): the explicit
 * right-first segment stack, the chord-distance flatness measure, the
 * t = 0.5 de Casteljau split. Answers an interleaved [x0, y0, ...] array
 * including both endpoints.
 */
function jsFlattenQuad(p0, p1, p2, tol) {
  const out = [p0[0], p0[1]];
  const stack = [[p0, p1, p2]];
  while (stack.length > 0) {
    const [a, b, c] = stack.pop();
    const vx = c[0] - a[0], vy = c[1] - a[1];
    const len2 = vx * vx + vy * vy;
    let d;
    if (len2 === 0) {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      d = Math.sqrt(dx * dx + dy * dy);
    } else {
      const cross = vx * (b[1] - a[1]) - vy * (b[0] - a[0]);
      d = Math.abs(cross) / Math.sqrt(len2);
    }
    if (d <= tol) {
      out.push(c[0], c[1]);
    } else {
      const ab = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const bc = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
      const m = [(ab[0] + bc[0]) / 2, (ab[1] + bc[1]) / 2];
      stack.push([m, bc, c], [a, ab, m]);
    }
  }
  return out;
}

/** The cubic twin, the same law with the two-interior-point measure. */
function jsFlattenCubic(p0, p1, p2, p3, tol) {
  const out = [p0[0], p0[1]];
  const stack = [[p0, p1, p2, p3]];
  const chordDist = (px, py, a, c) => {
    const vx = c[0] - a[0], vy = c[1] - a[1];
    const len2 = vx * vx + vy * vy;
    if (len2 === 0) {
      const dx = px - a[0], dy = py - a[1];
      return Math.sqrt(dx * dx + dy * dy);
    }
    const cross = vx * (py - a[1]) - vy * (px - a[0]);
    return Math.abs(cross) / Math.sqrt(len2);
  };
  while (stack.length > 0) {
    const [a, b, c, d3] = stack.pop();
    const dd = Math.max(chordDist(b[0], b[1], a, d3), chordDist(c[0], c[1], a, d3));
    if (dd <= tol) {
      out.push(d3[0], d3[1]);
    } else {
      const ab = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const bc = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
      const cd = [(c[0] + d3[0]) / 2, (c[1] + d3[1]) / 2];
      const abc = [(ab[0] + bc[0]) / 2, (ab[1] + bc[1]) / 2];
      const bcd = [(bc[0] + cd[0]) / 2, (bc[1] + cd[1]) / 2];
      const m = [(abc[0] + bcd[0]) / 2, (abc[1] + bcd[1]) / 2];
      stack.push([m, bcd, cd, d3], [a, ab, abc, m]);
    }
  }
  return out;
}

/**
 * The JS twin of THE FILL law: pixel centers at (x + 0.5, y + 0.5), the
 * half-open vertex rule min(y) <= sy < max(y), crossings sorted (stable,
 * ties keep edge order), nonzero by winding counter / even-odd by pairs,
 * spans half-open [xa, xb) at center granularity, colors already clamped.
 * Answers { painted, pixels } — pixels the full RGB8 raster.
 */
function jsFill(w, h, rings, rule, color) {
  const pixels = new Uint8Array(w * h * 3);
  const edges = [];
  for (const ring of rings) {
    const n = ring.length / 2;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = i, b = (i + 1) % n;
      const y0 = ring[a * 2 + 1], y1 = ring[b * 2 + 1];
      if (y0 !== y1) edges.push([ring[a * 2], y0, ring[b * 2], y1]);
    }
  }
  let painted = 0;
  for (let y = 0; y < h; y++) {
    const sy = y + 0.5;
    const xs = [], dirs = [];
    for (const [x0, y0, x1, y1] of edges) {
      const inside = y0 < y1 ? sy >= y0 && sy < y1 : sy >= y1 && sy < y0;
      if (inside) {
        const t = (sy - y0) / (y1 - y0);
        xs.push(x0 + t * (x1 - x0));
        dirs.push(y1 > y0 ? 1 : -1);
      }
    }
    const order = xs.map((v, i) => i).sort((i, j) => xs[i] - xs[j]);
    const sx = order.map((i) => xs[i]);
    const sd = order.map((i) => dirs[i]);
    const paint = (xa, xb) => {
      let start = Math.ceil(xa - 0.5);
      let end = Math.ceil(xb - 0.5) - 1;
      if (start < 0) start = 0;
      if (end > w - 1) end = w - 1;
      for (let x = start; x <= end; x++) {
        const at = (y * w + x) * 3;
        pixels[at] = color[0];
        pixels[at + 1] = color[1];
        pixels[at + 2] = color[2];
        painted++;
      }
    };
    if (sx.length >= 2) {
      if (rule === "nz") {
        let w2 = 0, span = 0;
        for (let i = 0; i < sx.length; i++) {
          const after = w2 + sd[i];
          if (w2 === 0 && after !== 0) span = sx[i];
          else if (w2 !== 0 && after === 0) paint(span, sx[i]);
          w2 = after;
        }
      } else {
        for (let i = 0; i + 1 < sx.length; i += 2) paint(sx[i], sx[i + 1]);
      }
    }
  }
  return { painted, pixels };
}

/**
 * THE COVERAGE twin (fillRingsCov): the same edge table and scanline walk
 * as jsFill, but a pixel row samples FOUR sub-scanlines (y + 1/8, 3/8,
 * 5/8, 7/8 — quarter-weight vertical supersampling) while the horizontal
 * integral stays exact — the span [xa, xb) the rule walk answers is the
 * span's own interval, and pixel x accumulates its exact overlap with
 * [x, x+1). The row's four overlaps quantize round-half-up into one
 * coverage byte, floor((sum * 255 + 2) / 4); a 0 byte writes nothing.
 */
function jsCoverageFill(w, h, rings, rule) {
  const cov = new Uint8Array(w * h);
  const edges = [];
  for (const ring of rings) {
    const n = ring.length / 2;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = i, b = (i + 1) % n;
      const y0 = ring[a * 2 + 1], y1 = ring[b * 2 + 1];
      if (y0 !== y1) edges.push([ring[a * 2], y0, ring[b * 2], y1]);
    }
  }
  let painted = 0;
  for (let y = 0; y < h; y++) {
    const acc = new Array(w).fill(0);
    for (let q = 0; q < 4; q++) {
      const sy = y + (2 * q + 1) * 0.125;
      const xs = [], dirs = [];
      for (const [x0, y0, x1, y1] of edges) {
        const inside = y0 < y1 ? sy >= y0 && sy < y1 : sy >= y1 && sy < y0;
        if (inside) {
          const t = (sy - y0) / (y1 - y0);
          xs.push(x0 + t * (x1 - x0));
          dirs.push(y1 > y0 ? 1 : -1);
        }
      }
      const order = xs.map((v, i) => i).sort((i, j) => xs[i] - xs[j]);
      const sx = order.map((i) => xs[i]);
      const sd = order.map((i) => dirs[i]);
      const spans = [];
      if (sx.length >= 2) {
        if (rule === "nz") {
          let w2 = 0, span = 0;
          for (let i = 0; i < sx.length; i++) {
            const after = w2 + sd[i];
            if (w2 === 0 && after !== 0) span = sx[i];
            else if (w2 !== 0 && after === 0) spans.push([span, sx[i]]);
            w2 = after;
          }
        } else {
          for (let i = 0; i + 1 < sx.length; i += 2) spans.push([sx[i], sx[i + 1]]);
        }
      }
      for (const [ga, gb] of spans) {
        if (gb > ga) {
          const start = Math.max(0, Math.ceil(ga - 1));
          const end = Math.min(w, Math.ceil(gb));
          for (let x = start; x < end; x++) {
            const ov = Math.min(1, Math.max(0, Math.min(x + 1, gb) - Math.max(x, ga)));
            acc[x] += ov;
          }
        }
      }
    }
    for (let x = 0; x < w; x++) {
      const byte = Math.min(255, Math.floor((acc[x] * 255 + 2) / 4));
      if (byte > 0) {
        cov[y * w + x] = byte;
        painted++;
      }
    }
  }
  return { cov, painted };
}

/** The driver's covLine: the whole coverage run, comma-separated. */
function covStrTwin(twin) {
  return Array.from(twin.cov).join(",");
}

/** The driver's covSum: the coverage-byte sum. */
function covSumTwin(twin) {
  return Array.from(twin.cov).reduce((a, v) => a + v, 0);
}

/** The driver's whole coverage pin line: "<tag> <painted> sum=<sum> <bytes>". */
function covLineTwin(tag, twin) {
  return `${tag} ${twin.painted} sum=${covSumTwin(twin)} ${covStrTwin(twin)}`;
}

/** The painted byte sum of a twin raster (the driver's imgSum pin). */
function jsSum(pixels) {
  let s = 0;
  for (const v of pixels) s += v;
  return s;
}

/** Max distance from the exact curve to each flattened chord (the
 * tolerance law's independent verification: every chord's whole arc must
 * sit within tol). Samples the arc finely by its Bernstein form. */
function jsMaxChordError(kind, pts, tol) {
  const bez = (ctrl, t) => {
    const u = 1 - t;
    if (ctrl.length === 3) {
      const w0 = u * u, w1 = 2 * u * t, w2 = t * t;
      return [w0 * ctrl[0][0] + w1 * ctrl[1][0] + w2 * ctrl[2][0], w0 * ctrl[0][1] + w1 * ctrl[1][1] + w2 * ctrl[2][1]];
    }
    const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
    return [
      w0 * ctrl[0][0] + w1 * ctrl[1][0] + w2 * ctrl[2][0] + w3 * ctrl[3][0],
      w0 * ctrl[0][1] + w1 * ctrl[1][1] + w2 * ctrl[2][1] + w3 * ctrl[3][1],
    ];
  };
  const distToSegment = (px, py, a, b) => {
    const vx = b[0] - a[0], vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy;
    if (len2 === 0) return Math.hypot(px - a[0], py - a[1]);
    const t = Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / len2));
    return Math.hypot(px - (a[0] + t * vx), py - (a[1] + t * vy));
  };
  const n = pts.length / 2;
  let maxErr = 0;
  // Walk consecutive chord pairs alongside the curve parameter: the
  // polyline's i-th chord corresponds to an arc slice; sampling the WHOLE
  // curve against each chord over-covers, so per-chord slices ride the
  // chord's own endpoints projected onto t. Simplest honest bound: sample
  // the whole curve finely and take, per sample, the distance to its
  // NEAREST chord — a point on the curve must sit on the polyline within
  // tol everywhere.
  for (let s = 0; s <= 4000; s++) {
    const p = bez(kind, s / 4000);
    let best = Infinity;
    for (let i = 0; i + 1 < n; i++) {
      const d = distToSegment(p[0], p[1], [pts[i * 2], pts[i * 2 + 1]], [pts[(i + 1) * 2], pts[(i + 1) * 2 + 1]]);
      if (d < best) best = d;
    }
    if (best > maxErr) maxErr = best;
  }
  return maxErr;
}

// ------------------------------------------------------------------
// THE STROKE twin: geom.strokeOutline's construction ported operation
// for operation off the module header's laws (offsets half a width to the
// traversal-left/right, joins between, caps on the open ends, the miter
// limit as 2/(1+dot) against the squared limit, the round forms sampled
// at the sagitta step). JS doubles are f64, so the algebra-only vectors
// land bit-identical; only the round forms' trig carries std/math's 1-ulp
// allowance.
function jsClampUnit(v) {
  return v > 1 ? 1 : v < -1 ? -1 : v;
}

function jsArcStep(r, tol) {
  const piHalf = Math.PI / 2; // rho spells the literal 1.5707963267948966
  const ratio = tol / r;
  if (ratio >= 1) return piHalf;
  const d = 2 * Math.acos(1 - ratio);
  return d > piHalf ? piHalf : d;
}

function jsRoundCount(sweep, dstep) {
  const a = Math.abs(sweep);
  const kf = dstep > 0 ? a / dstep : 16777216.0;
  let k = kf > 16777216.0 ? 16777216 : Math.ceil(kf);
  if (k < 1) k = 1;
  return k - 1;
}

/** One join's pieces between two segments' offset end points; pushes onto
 * `out`, answers the number of points added (the counting twin walks the
 * same decisions). */
function jsJoinCount(inx, iny, outx, outy, join, miterLimit, dstep) {
  if (inx === outx && iny === outy) return 0;
  let n = 0;
  if (join === "bevel") {
    n = 0;
  } else if (join === "miter") {
    const op = 1 + jsClampUnit(inx * outx + iny * outy);
    n = op > 0 && 2 / op <= miterLimit * miterLimit ? 1 : 0;
  } else {
    const sweep = Math.atan2(inx * outy - iny * outx, jsClampUnit(inx * outx + iny * outy));
    n = jsRoundCount(sweep, dstep);
  }
  return n + 1;
}

function jsJoinEmit(out, vx, vy, inx, iny, outx, outy, h, join, miterLimit, dstep) {
  if (inx === outx && iny === outy) return 0;
  const nix = -iny, niy = inx, nox = -outy, noy = outx;
  let n = 0;
  if (join === "miter") {
    const op = 1 + jsClampUnit(inx * outx + iny * outy);
    if (op > 0) {
      const ratio2 = 2 / op;
      if (ratio2 <= miterLimit * miterLimit) {
        const bx = nix + nox, by = niy + noy;
        const bl = Math.sqrt(bx * bx + by * by);
        const td = h * Math.sqrt(ratio2);
        out.push(vx + (bx / bl) * td);
        out.push(vy + (by / bl) * td);
        n += 1;
      }
    }
  } else if (join === "round") {
    const dot = jsClampUnit(inx * outx + iny * outy);
    const sweep = Math.atan2(inx * outy - iny * outx, dot);
    const k = jsRoundCount(sweep, dstep) + 1;
    const a0 = Math.atan2(niy, nix);
    for (let t = 1; t < k; t++) {
      const a = a0 + (sweep * t) / k;
      out.push(vx + h * Math.cos(a));
      out.push(vy + h * Math.sin(a));
    }
    n += k - 1;
  }
  out.push(vx + h * nox);
  out.push(vy + h * noy);
  n += 1;
  return n;
}

function jsCapCount(cap, dstep) {
  if (cap === "butt") return 0;
  if (cap === "square") return 2;
  return jsRoundCount(Math.PI, dstep);
}

function jsCapEmit(out, ex, ey, dx, dy, h, cap, dstep) {
  const nx = -dy, ny = dx;
  let n = 0;
  if (cap === "square") {
    out.push(ex + h * (dx + nx));
    out.push(ey + h * (dy + ny));
    out.push(ex + h * (dx - nx));
    out.push(ey + h * (dy - ny));
    n = 2;
  } else if (cap === "round") {
    // The half-disc bulges in the direction of travel: the arc runs from
    // the traversal-left offset to the traversal-right one THROUGH the
    // forward direction, so the angle decreases from a0 by pi (the twin
    // of the geom fix that stopped the cap biting into the stroke).
    const k = jsRoundCount(Math.PI, dstep) + 1;
    const a0 = Math.atan2(ny, nx);
    for (let t = 1; t < k; t++) {
      const a = a0 - (Math.PI * t) / k;
      out.push(ex + h * Math.cos(a));
      out.push(ey + h * Math.sin(a));
    }
    n = k - 1;
  }
  return n;
}

/** The outline rings a stroke of `width` covers: an open path answers one
 * ring, a closed ring two (opposite windings — the fills' ring law does
 * the band). The zero-length law answers the dot forms. */
function jsStrokeOutline(xy, closed, width, cap, join, miterLimit, tol) {
  const h = width / 2;
  const dstep = jsArcStep(h, tol);
  const nP = xy.length / 2;
  const segs = [];
  for (let i = 0; i + 1 < nP; i++) jsPushSeg(segs, xy, i, i + 1);
  if (closed && nP > 1) jsPushSeg(segs, xy, nP - 1, 0);
  const nS = segs.length / 6;
  if (nS === 0) {
    // THE STROKE's zero-length law: butt nothing, square an axis-aligned
    // square of the width, round a disc of the radius — and an EMPTY run
    // has no point for a dot to sit on, so it strokes nothing under every
    // cap (the no-trap law, pinned by sEmpty/sEmptyS).
    const out = [];
    if (xy.length === 0) return [];
    const x = xy[0], y = xy[1];
    if (cap === "square") {
      out.push(x - h, y - h, x + h, y - h, x + h, y + h, x - h, y + h);
      return [out];
    }
    if (cap === "round") {
      const k = jsRoundCount(2 * Math.PI, dstep) + 1;
      for (let t = 0; t < k; t++) {
        const a = ((2 * Math.PI) * t) / k;
        out.push(x + h * Math.cos(a), y + h * Math.sin(a));
      }
      return [out];
    }
    return [];
  }
  const rings = [];
  if (closed) {
    let joins = 0;
    for (let j = 0; j < nS; j++) {
      const b = j + 1 === nS ? 0 : j + 1;
      joins += jsJoinCount(segs[6 * j], segs[6 * j + 1], segs[6 * b], segs[6 * b + 1], join, miterLimit, dstep);
    }
    const v0x = segs[2], v0y = segs[3];
    // RING A: the traversal-left offsets, closed through the wrap join.
    const ringA = [v0x - h * segs[1], v0y + h * segs[0]];
    for (let i2 = 0; i2 < nS; i2++) {
      const inx = segs[6 * i2], iny = segs[6 * i2 + 1];
      const ex = segs[6 * i2 + 4], ey = segs[6 * i2 + 5];
      ringA.push(ex - h * iny, ey + h * inx);
      if (i2 + 1 < nS) {
        jsJoinEmit(ringA, ex, ey, inx, iny, segs[6 * (i2 + 1)], segs[6 * (i2 + 1) + 1], h, join, miterLimit, dstep);
      }
    }
    jsJoinEmit(ringA, v0x, v0y, segs[6 * (nS - 1)], segs[6 * (nS - 1) + 1], segs[0], segs[1], h, join, miterLimit, dstep);
    rings.push(ringA);
    // RING B: the traversal-right loop, walked against the traversal (the
    // directions enter negated, so the winding comes out opposite).
    const lbx = segs[6 * (nS - 1)], lby = segs[6 * (nS - 1) + 1];
    const ringB = [v0x + h * lby, v0y - h * lbx];
    for (let j2 = nS - 1; j2 >= 0; j2--) {
      const jx = segs[6 * j2], jy = segs[6 * j2 + 1];
      const sx = segs[6 * j2 + 2], sy = segs[6 * j2 + 3];
      ringB.push(sx + h * jy, sy - h * jx);
      if (j2 > 0) {
        jsJoinEmit(ringB, sx, sy, -jx, -jy, -segs[6 * (j2 - 1)], -segs[6 * (j2 - 1) + 1], h, join, miterLimit, dstep);
      }
    }
    jsJoinEmit(ringB, v0x, v0y, -segs[0], -segs[1], -lbx, -lby, h, join, miterLimit, dstep);
    rings.push(ringB);
  } else {
    let joins = 0;
    for (let j = 0; j + 1 < nS; j++) {
      joins += jsJoinCount(segs[6 * j], segs[6 * j + 1], segs[6 * (j + 1)], segs[6 * (j + 1) + 1], join, miterLimit, dstep);
    }
    const s0x = segs[2], s0y = segs[3];
    // LEFT: the head point, then every segment's offset end with joins.
    const ring = [s0x - h * segs[1], s0y + h * segs[0]];
    for (let i2 = 0; i2 < nS; i2++) {
      const inx = segs[6 * i2], iny = segs[6 * i2 + 1];
      const ex = segs[6 * i2 + 4], ey = segs[6 * i2 + 5];
      ring.push(ex - h * iny, ey + h * inx);
      if (i2 + 1 < nS) {
        jsJoinEmit(ring, ex, ey, inx, iny, segs[6 * (i2 + 1)], segs[6 * (i2 + 1) + 1], h, join, miterLimit, dstep);
      }
    }
    jsCapEmit(ring, segs[6 * (nS - 1) + 4], segs[6 * (nS - 1) + 5], segs[6 * (nS - 1)], segs[6 * (nS - 1) + 1], h, cap, dstep);
    // RIGHT: walked against the traversal, then the start cap.
    const lbx = segs[6 * (nS - 1)], lby = segs[6 * (nS - 1) + 1];
    ring.push(segs[6 * (nS - 1) + 4] + h * lby, segs[6 * (nS - 1) + 5] - h * lbx);
    for (let i3 = nS - 1; i3 >= 1; i3--) {
      const jx = segs[6 * i3], jy = segs[6 * i3 + 1];
      const sx = segs[6 * i3 + 2], sy = segs[6 * i3 + 3];
      ring.push(sx + h * jy, sy - h * jx);
      jsJoinEmit(ring, sx, sy, -jx, -jy, -segs[6 * (i3 - 1)], -segs[6 * (i3 - 1) + 1], h, join, miterLimit, dstep);
    }
    ring.push(s0x + h * segs[1], s0y - h * segs[0]);
    jsCapEmit(ring, s0x, s0y, -segs[0], -segs[1], h, cap, dstep);
    rings.push(ring);
  }
  return rings;
}

function jsPushSeg(segs, xy, a, b) {
  const dx = xy[b * 2] - xy[a * 2], dy = xy[b * 2 + 1] - xy[a * 2 + 1];
  const l2 = dx * dx + dy * dy;
  if (l2 > 0) {
    const l = Math.sqrt(l2);
    segs.push(dx / l, dy / l, xy[a * 2], xy[a * 2 + 1], xy[b * 2], xy[b * 2 + 1]);
  }
}

/** The painted count of a stroked path: the outline's rings through the
 * fill twin with the nonzero rule (the stroke law). */
function jsStrokeFill(w, hPix, xy, closed, width, cap, join, miterLimit, tol, color) {
  return jsFill(w, hPix, jsStrokeOutline(xy, closed, width, cap, join, miterLimit, tol), "nz", color);
}

/** Parse a driver `rings=N: x,y x,y …` line into flat numbers. */
function jsRunPoints(line) {
  const body = line.slice(line.indexOf(":") + 1).trim();
  if (body.length === 0) return [];
  return body.split(/\s+/).map((pair) => pair.split(",").map(Number)).flat();
}

/** SVG 1.1 appendix F.6's endpoint-to-center conversion, the driver's twin:
 * answers the corrected radii, Lambda, the center's radicand, the center,
 * and the two angles. rho's appendArc runs these exact steps in this exact
 * order, so the doubles land bit-identical. */
function jsArcCenter(x1, y1, rxIn, ryIn, rotDeg, largeArc, sweep, x2, y2) {
  let rx = Math.abs(rxIn), ry = Math.abs(ryIn);
  const phi = (rotDeg * Math.PI) / 180;
  const cosP = Math.cos(phi), sinP = Math.sin(phi);
  const dx2 = (x1 - x2) / 2, dy2 = (y1 - y2) / 2;
  const x1p = cosP * dx2 + sinP * dy2;
  const y1p = -sinP * dx2 + cosP * dy2;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) {
    const s = Math.sqrt(lam);
    rx = s * rx;
    ry = s * ry;
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const rad = num / den;
  const coeff = rad > 0 ? Math.sqrt(rad) : 0;
  const sgn = largeArc !== sweep ? 1 : -1;
  const cXp = sgn * ((rx * y1p) / ry * coeff);
  const cYp = -sgn * ((ry * x1p) / rx * coeff);
  const cX = cosP * cXp - sinP * cYp + (x1 + x2) / 2;
  const cY = sinP * cXp + cosP * cYp + (y1 + y2) / 2;
  const ux = (x1p - cXp) / rx, uy = (y1p - cYp) / ry;
  const vx = (-x1p - cXp) / rx, vy = (-y1p - cYp) / ry;
  const th1 = Math.atan2(uy, ux);
  let dth = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  if (!sweep && dth > 0) dth = dth - 2 * Math.PI;
  if (sweep && dth < 0) dth = dth + 2 * Math.PI;
  return { rx, ry, lam, coeff, cX, cY, th1, dth };
}

/** The flattened point run one A/a segment walks into (identity transform):
 * the conversion above split into at most ceil(|dth|/90deg) exact cubic
 * slices (k = 4/3 tan(span/4)), each through the flatten twin, the declared
 * endpoints pinned bit-exact as slice anchors. */
function jsArcRun(x1, y1, rxIn, ryIn, rotDeg, largeArc, sweep, x2, y2, tol) {
  // rx/ry from here on are the CORRECTED radii (F.6.6's step 3 — rho's
  // appendArc mutates them at the top and uses the corrected values in
  // every derivative and point).
  const { rx, ry, cX, cY, th1, dth } = jsArcCenter(x1, y1, rxIn, ryIn, rotDeg, largeArc, sweep, x2, y2);
  const halfPi = Math.PI / 2;
  const aDth = Math.abs(dth);
  let n = Math.trunc(aDth / halfPi);
  if (aDth / halfPi > n) n += 1;
  if (n < 1) n = 1;
  const span = dth / n;
  const k = (4 / 3) * Math.tan(span / 4);
  const cosP = Math.cos((rotDeg * Math.PI) / 180);
  const sinP = Math.sin((rotDeg * Math.PI) / 180);
  const out = [];
  for (let i = 1; i <= n; i++) {
    const ta = th1 + span * (i - 1);
    const tb = th1 + span * i;
    const cta = Math.cos(ta), sta = Math.sin(ta);
    const ctb = Math.cos(tb), stb = Math.sin(tb);
    const dax = -rx * sta * cosP - ry * cta * sinP;
    const day = -rx * sta * sinP + ry * cta * cosP;
    const dbx = -rx * stb * cosP - ry * ctb * sinP;
    const dby = -rx * stb * sinP + ry * ctb * cosP;
    // The declared endpoints stay bit-exact slice anchors (t = 0 / t = 1
    // pinned): the trig's re-derivation of them shifts onto the controls.
    const ax = i === 1 ? x1 : cX + rx * cta * cosP - ry * sta * sinP;
    const ay = i === 1 ? y1 : cY + rx * cta * sinP + ry * sta * cosP;
    const bx = i === n ? x2 : cX + rx * ctb * cosP - ry * stb * sinP;
    const by = i === n ? y2 : cY + rx * ctb * sinP + ry * stb * cosP;
    const flat = jsFlattenCubic(
      [ax, ay],
      [ax + k * dax, ay + k * day],
      [bx - k * dbx, by - k * dby],
      [bx, by],
      tol,
    );
    out.push(...(i === 1 ? flat : flat.slice(2)));
  }
  return out;
}

gatedDescribe("std/geom", () => {
  it("pins the affines, the evaluators, the flattener, the point test, the clip table, and every fill law", async () => {
    const out = await driverLines("geom_api.rho");
    const lines2 = out.split("\n");
    // THE COVERAGE twin cases (the array below pins the twin's recompute);
    // the maskOnto composite twin walks the triangle's coverage through
    // the alpha laws against the opaque green background.
    const covTri = jsCoverageFill(4, 4, [[0.0, 0.0, 4.0, 0.0, 0.0, 4.0]], "nz");
    const combineA = (a, b) => Math.floor((a * b + 127) / 255);
    const blendC = (s, d, ea) => Math.floor((s * ea + d * (255 - ea) + 127) / 255);
    const covPx = (x, y) => {
      const ea = combineA(covTri.cov[y * 4 + x], 255);
      if (ea === 0) return "0,200,0,255";
      return [blendC(0, 0, ea), blendC(0, 200, ea), blendC(255, 0, ea), blendC(255, 255, ea)].join(",");
    };
    assert.deepEqual(lines2, [
      "id 3.5,-2.0",
      "tr 7.0,10.0",
      "sc 8.0,4.0",
      "sh 11.0,4.0",
      "rot 6.123233995736766e-17,1.0",
      "ct1 10.0,1.0",
      "ct2 6.735557395310443e-16,11.0",
      "inv 4.0,1.5",
      "invI 9.0,-4.0",
      "sing singular matrix",
      "infm non-finite matrix field",
      "q 0.0,0.0 2.0,2.0 4.0,0.0",
      "c 0.0,0.0 5.0,7.5 10.0,0.0",
      "qbox 0.0,0.0,4.0,4.0",
      "cbox 0.0,0.0,10.0,10.0",
      "pbox 0.0,0.0,4.0,5.0",
      "u box=0.0,0.0,4.0,9.0 in=true out=false",
      "empty isEmpty=true contains=false",
      "fq 0.0,0.0 1.0,1.5 2.0,2.0 3.0,1.5 4.0,0.0",
      "fc 9 first=0.0,0.0 last=10.0,0.0 sum=84.375",
      "fdeg 2 first=1.0,1.0 last=1.0,1.0 sum=4.0",
      "ftol err tolerance must be positive and finite",
      "fnan err non-finite control point",
      "pip true false false false",
      "pip2 false",
      "clip-in hit 1.0,1.0 5.0,5.0",
      "clip-out miss",
      "clip-cross hit 0.0,5.0 10.0,5.0",
      "clip-diag hit 0.0,0.0 10.0,10.0",
      "clip-par miss",
      "clip-parin hit 1.0,3.0 5.0,3.0",
      "clip-pt hit 3.0,3.0 3.0,3.0",
      "clip-ptout miss",
      "clip-empty miss",
      "clip-nan err non-finite clip input",
      "tri 6 sum=1530",
      "rect 4 px00=10,20,30 px20=0,0,0",
      "bowNz 8 sum=168",
      "bowEo 8 sum=168",
      "holeNz 25 sum=675",
      "holeNzRev 21 sum=567",
      "holeEo 21 sum=567",
      "clamp 1 px=0,255,128",
      "z fill needs a non-empty image",
      "odd odd-length point run",
      "nan non-finite coordinate",
      "det 16=16 bytes=true",
      "w2Nz 6 sum=90",
      "w2Eo 0 sum=0",
      "cancelNz 0 sum=0",
      "cancelEo 0 sum=0",
      "clip-edge hit 0.0,0.0 10.0,10.0",
      "clip-topedge hit 0.0,10.0 10.0,10.0",
      "clip-topout miss",
      "clip-cornerpt hit 10.0,10.0 10.0,10.0",
      "clip-revdir hit 5.0,5.0 0.0,5.0",
      "pip-corner true edge=true",
      "pip-empty false",
      "fill-empty 0",
      "sB rings=1: 1.0,2.0 4.0,2.0 4.0,0.0 1.0,0.0",
      "sS rings=1: 1.0,2.0 4.0,2.0 5.0,2.0 5.0,0.0 4.0,0.0 1.0,0.0 0.0,0.0 0.0,2.0",
      // The round cap bulges in the direction of travel (the sweep-direction
      // fix): the end-cap arc sits at +x past the segment end, the start
      // cap at -x before the start.
      "sR rings=1: 1.0,2.0 4.0,2.0 4.866025403784438,1.5 4.866025403784438,0.5000000000000002 4.0,0.0 1.0,0.0 0.13397459621556151,0.49999999999999967 0.13397459621556118,1.4999999999999998",
      "sM rings=1: 1.0,2.0 4.0,2.0 3.0,2.0 3.0,1.0 3.0,4.0 5.0,4.0 5.0,1.0 5.0,0.0 4.0,0.0 1.0,0.0",
      "sV rings=1: 1.0,2.0 4.0,2.0 3.0,1.0 3.0,4.0 5.0,4.0 5.0,1.0 4.0,0.0 1.0,0.0",
      "sJ rings=1: 1.0,2.0 4.0,2.0 3.2928932188134525,1.7071067811865475 3.0,1.0 3.0,4.0 5.0,4.0 5.0,1.0 4.707106781186548,0.29289321881345254 4.0,0.0 1.0,0.0",
      "sKeep rings=1: 1.0,2.0 4.0,2.0 2.2679491924311224,2.0 3.133974596215561,0.5 1.6339745962155612,3.098076211353316 3.366025403784439,4.098076211353316 4.866025403784438,1.5 5.732050807568878,0.0 4.0,0.0 1.0,0.0",
      "sFlip rings=1: 1.0,2.0 4.0,2.0 3.133974596215561,0.5 1.6339745962155612,3.098076211353316 3.366025403784439,4.098076211353316 4.866025403784438,1.5 4.0,0.0 1.0,0.0",
      "sLow rings=1: 1.0,2.0 4.0,2.0 3.0,1.0 3.0,4.0 5.0,4.0 5.0,1.0 4.0,0.0 1.0,0.0",
      "sRing rings=2: 1.0,1.5 3.0,1.5 2.5,1.5 2.5,1.0 2.5,3.0 2.5,2.5 3.0,2.5 1.0,2.5 1.5,2.5 1.5,3.0 1.5,1.0 1.5,1.5 1.0,1.5 0.5,1.0 0.5,3.0 0.5,3.5 1.0,3.5 3.0,3.5 3.5,3.5 3.5,3.0 3.5,1.0 3.5,0.5 3.0,0.5 1.0,0.5 0.5,0.5 0.5,1.0",
      "sDotB rings=0:",
      "sDotR rings=1: 3.0,2.0 2.3090169943749475,2.9510565162951536 1.1909830056250525,2.5877852522924734 1.1909830056250525,1.412214747707527 2.3090169943749475,1.0489434837048464",
      "sDotS rings=1: 1.0,1.0 3.0,1.0 3.0,3.0 1.0,3.0",
      "sZero rings=1: 1.0,2.0 4.0,2.0 4.0,0.0 1.0,0.0",
      "sEmpty rings=0:",
      "sEmptyS rings=0:",
      "sPaint 32 band=9,9,9 hole=0,0,0",
      "sz stroke needs a non-empty image",
      "sw width must be positive and finite",
      "sm miter limit must be non-negative and finite",
      "sn non-finite coordinate",
      "st tolerance must be positive and finite",
      // THE COVERAGE lines: every byte below is the JS twin's recompute
      // (the twin lives with the assertions, after the array).
      covLineTwin("cRect", jsCoverageFill(4, 4, [[0.5, 0.5, 2.5, 0.5, 2.5, 2.5, 0.5, 2.5]], "nz")),
      covLineTwin("cEdge", jsCoverageFill(4, 4, [[2.0, 0.5, 4.0, 0.5, 4.0, 2.5, 2.0, 2.5]], "nz")),
      covLineTwin("cTri", jsCoverageFill(4, 4, [[0.0, 0.0, 4.0, 0.0, 0.0, 4.0]], "nz")),
      covLineTwin(
        "cHole",
        jsCoverageFill(4, 4, [[0.5, 0.5, 4.5, 0.5, 4.5, 4.5, 0.5, 4.5], [1.5, 3.5, 3.5, 3.5, 3.5, 1.5, 1.5, 1.5]], "nz"),
      ),
      "cTwin same=true",
      "cOver 128,200,255,255 get=255,0,0",
      "cOverMis maskOver needs two same-sized masks",
      // The maskOnto composite: interior full blue, the hypotenuse edge
      // blended through the coverage (the twin recomputes all three
      // pixels), and the untouched pixel keeps green.
      `cPaint ${covTri.painted} in=${covPx(0, 1)} edge=${covPx(3, 0)} out=${covPx(3, 3)} sum=${covSumTwin(covTri)}`,
      "cZ coverage fill needs a non-empty mask",
      "cOdd odd-length point run",
      "cNan non-finite coordinate",
      "",
    ]);
    // The rotation line recomputed: std/math's sin/cos agree with the
    // host libm to 1 ulp on this domain, and the compose order law lands
    // (1,0) on (10,1) and (0,11) — pinned numerically.
    const rotLine = out.split("\n").find((l) => l.startsWith("rot "));
    const [rx, ry] = rotLine.slice(4).split(",").map(toNum);
    assert.ok(Math.abs(rx - Math.cos(Math.PI / 2)) < 1e-9, "rot x");
    assert.ok(Math.abs(ry - Math.sin(Math.PI / 2)) < 1e-9, "rot y");
    // The flatten twins: bit-identical point runs, then the tolerance law
    // verified against the EXACT curve (every curve point within tol of
    // the polyline).
    const fq = jsFlattenQuad([0, 0], [2, 4], [4, 0], 0.5);
    assert.deepEqual(fq, [0, 0, 1, 1.5, 2, 2, 3, 1.5, 4, 0], "quad flatten twin");
    assert.equal(jsMaxChordError([[0, 0], [2, 4], [4, 0]], fq, 0.5) <= 0.5, true, "quad chord tolerance");
    const fc = jsFlattenCubic([0, 0], [0, 10], [10, 10], [10, 0], 0.25);
    assert.equal(fc.length / 2, 9, "cubic flatten count");
    assert.equal(fc[0], 0, "cubic start x exact");
    assert.equal(fc[1], 0, "cubic start y exact");
    assert.equal(fc[fc.length - 2], 10, "cubic end x exact");
    assert.equal(fc[fc.length - 1], 0, "cubic end y exact");
    const fcSum = fc.reduce((a, v) => a + v, 0);
    assert.ok(Math.abs(fcSum - 84.375) < 1e-9, "cubic flatten sum");
    assert.equal(jsMaxChordError([[0, 0], [0, 10], [10, 10], [10, 0]], fc, 0.25) <= 0.25, true, "cubic chord tolerance");
    // The fill twins: every coverage count and byte sum above recomputed
    // from THE FILL law, independent of rho's code.
    const col = [255, 0, 0];
    const tri = jsFill(6, 6, [[1, 1, 4, 1, 4, 4]], "nz", col);
    assert.equal(tri.painted, 6, "triangle coverage");
    assert.equal(jsSum(tri.pixels), 1530, "triangle sum");
    const rect = jsFill(4, 4, [[0.5, 0.5, 2.5, 0.5, 2.5, 2.5, 0.5, 2.5]], "nz", [10, 20, 30]);
    assert.equal(rect.painted, 4, "seam rectangle coverage");
    assert.deepEqual(
      [rect.pixels[0], rect.pixels[1], rect.pixels[2], rect.pixels[24], rect.pixels[25], rect.pixels[26]],
      [10, 20, 30, 0, 0, 0],
      "seam rectangle pixels",
    );
    const bow = [0, 0, 4, 4, 4, 0, 0, 4];
    assert.equal(jsFill(5, 5, [bow], "nz", [7, 7, 7]).painted, 8, "bowtie nonzero");
    assert.equal(jsFill(5, 5, [bow], "eo", [7, 7, 7]).painted, 8, "bowtie evenodd");
    const outer = [0, 0, 5, 0, 5, 5, 0, 5];
    const inner = [2, 2, 4, 2, 4, 4, 2, 4];
    const innerRev = [2, 2, 2, 4, 4, 4, 4, 2];
    assert.equal(jsFill(5, 5, [outer, inner], "nz", [9, 9, 9]).painted, 25, "hole nonzero same winding");
    assert.equal(jsSum(jsFill(5, 5, [outer, inner], "nz", [9, 9, 9]).pixels), 675);
    assert.equal(jsFill(5, 5, [outer, innerRev], "nz", [9, 9, 9]).painted, 21, "hole nonzero reversed");
    assert.equal(jsFill(5, 5, [outer, inner], "eo", [9, 9, 9]).painted, 21, "hole evenodd");
    // The winding edges: one ring traversed TWICE carries winding number
    // two inside — Nonzero keeps the fill (6 pixels, 90 = 6 * 15),
    // EvenOdd cancels it; a ring plus its own reversal cancels under
    // BOTH rules. The empty ring paints nothing anywhere.
    const twice = [0.5, 0.5, 3.5, 0.5, 3.5, 3.5, 0.5, 0.5, 3.5, 0.5, 3.5, 3.5];
    const w2Nz = jsFill(4, 4, [twice], "nz", [5, 5, 5]);
    assert.equal(w2Nz.painted, 6, "winding-two nonzero keeps the fill");
    assert.equal(jsSum(w2Nz.pixels), 90, "winding-two sum");
    assert.equal(jsFill(4, 4, [twice], "eo", [5, 5, 5]).painted, 0, "winding-two evenodd cancels");
    const fwd = [0.5, 0.5, 3.5, 0.5, 3.5, 3.5];
    const rev = [0.5, 0.5, 3.5, 3.5, 3.5, 0.5];
    assert.equal(jsFill(4, 4, [fwd, rev], "nz", [5, 5, 5]).painted, 0, "reversed ring cancels nonzero");
    assert.equal(jsFill(4, 4, [fwd, rev], "eo", [5, 5, 5]).painted, 0, "reversed ring cancels evenodd");
    assert.equal(jsFill(4, 4, [], "nz", [5, 5, 5]).painted, 0, "no rings paints nothing");
    // THE STROKE twins: every printed outline recomputed by the ported
    // construction. The algebra-only vectors (offsets, miter tips, bevels,
    // the caps' butt/square corners — no trig anywhere) must land
    // bit-identical; the round forms carry std/math's 1-ulp trig (plus one
    // propagation step), so they compare within 2 ulps per coordinate and
    // bit-exactly on their algebra vertices (the offset points and the
    // arc's two endpoints).
    const strokeCases = [
      ["sB", [1, 1, 4, 1], false, 2, "butt", "miter", 4, 0.25],
      ["sS", [1, 1, 4, 1], false, 2, "square", "miter", 4, 0.25],
      ["sR", [1, 1, 4, 1], false, 2, "round", "miter", 4, 0.25],
      ["sM", [1, 1, 4, 1, 4, 4], false, 2, "butt", "miter", 4, 0.25],
      ["sV", [1, 1, 4, 1, 4, 4], false, 2, "butt", "bevel", 4, 0.25],
      ["sJ", [1, 1, 4, 1, 4, 4], false, 2, "butt", "round", 4, 0.25],
      ["sKeep", [1, 1, 4, 1, 2.5, 1 + 3 * (Math.sqrt(3) / 2)], false, 2, "butt", "miter", 2, 0.25],
      ["sFlip", [1, 1, 4, 1, 2.5, 1 + 3 * (Math.sqrt(3) / 2)], false, 2, "butt", "miter", 1.75, 0.25],
      ["sLow", [1, 1, 4, 1, 4, 4], false, 2, "butt", "miter", 0.5, 0.25],
      ["sRing", [1, 1, 3, 1, 3, 3, 1, 3], true, 1, "butt", "miter", 4, 0.25],
      ["sDotB", [2, 2], false, 2, "butt", "miter", 4, 0.25],
      ["sDotR", [2, 2], false, 2, "round", "miter", 4, 0.25],
      ["sDotS", [2, 2], false, 2, "square", "miter", 4, 0.25],
      ["sZero", [1, 1, 1, 1, 4, 1], false, 2, "butt", "miter", 4, 0.25],
      ["sEmpty", [], false, 2, "round", "miter", 4, 0.25],
      ["sEmptyS", [], false, 2, "square", "miter", 4, 0.25],
    ];
    for (const [tag, xy, closed, width, cap, join, miterLimit, tol] of strokeCases) {
      const line = lines2.find((l) => l.startsWith(`${tag} rings=`));
      const gotRings = Number(/rings=(\d+)/.exec(line)[1]);
      const got = jsRunPoints(line);
      const twin = jsStrokeOutline(xy, closed, width, cap, join, miterLimit, tol);
      assert.equal(gotRings, twin.length, `${tag}: ring count`);
      const flatTwin = twin.flat();
      assert.equal(got.length, flatTwin.length, `${tag}: point count`);
      const hasTrig = cap === "round" || join === "round";
      for (let i = 0; i < flatTwin.length; i++) {
        if (!hasTrig) {
          assert.equal(got[i], flatTwin[i], `${tag}: vertex ${i} bit-exact (no trig)`);
        } else {
          const d = ulpDiff(got[i], flatTwin[i]);
          assert.ok(d <= 2, `${tag}: vertex ${i} within 2 ulps (got ${d})`);
        }
      }
    }
    // The straight segment under every cap is the exact rectangle or its
    // extension, stated by hand (the twin agrees above; this is the law in
    // words): butt spans x 1..4 at y 0..2, square extends to x 0..5.
    assert.deepEqual(jsRunPoints(lines2.find((l) => l.startsWith("sB"))), [1, 2, 4, 2, 4, 0, 1, 0]);
    // The miter tips sit at h*sqrt(2) on the corner bisectors: (3,2) on the
    // left of the (1,0)->(0,1) turn and (5,0) on its right — the 90-degree
    // corner's ratio2 = 2/(1+0) = 2, td = h*sqrt(2), bit-exact above.
    // The miter-limit boundary: at the 120-degree corner dot = -0.5, so
    // ratio2 = 2/(1-0.5) = 4 exactly — limit 2 keeps it (4 <= 4), limit
    // 1.75 bevels (4 > 3.0625); both twins agree bit-exactly, and the kept
    // tip sits h*2 from the corner on the bisector (4 - sqrt(3), the twin
    // already bit-exact; the hand pin allows 1 ulp because the segment
    // normalization computes sqrt(3)/2 as 2.598.../3, a different rounding
    // path than the direct sqrt(3)/2 this pin computes).
    const keepTip = jsRunPoints(lines2.find((l) => l.startsWith("sKeep")))[4];
    assert.ok(ulpDiff(keepTip, 4 - Math.sqrt(3)) <= 1, "the kept miter tip at 4 - sqrt(3)");
    // A closed ring strokes into TWO opposite-winding rings (13 points
    // each here): the band paints, the middle does not.
    const sqOutline = jsStrokeOutline([1, 1, 5, 1, 5, 5, 1, 5], true, 2, "butt", "miter", 4, 0.25);
    assert.equal(sqOutline.length, 2, "closed stroke is two rings");
    const paintedStroke = jsStrokeFill(6, 6, [1, 1, 5, 1, 5, 5, 1, 5], true, 2, "butt", "miter", 4, 0.25, [9, 9, 9]);
    assert.equal(paintedStroke.painted, 32, "stroke band coverage (sPaint)");
    assert.equal(jsSum(paintedStroke.pixels), 32 * 27, "stroke band byte sum");
    assert.deepEqual(
      [paintedStroke.pixels[(1 * 6 + 1) * 3], paintedStroke.pixels[(3 * 6 + 3) * 3]],
      [9, 0],
      "band painted, hole untouched",
    );
    // THE COVERAGE laws in words, against the driver's own lines (the twin
    // already agreed byte for byte above): the quarter-grid law — the
    // seam-law rect's corners a quarter, edges half, center full; the
    // triangle's area is 8, so its byte sum lands at 8*255 + the
    // round-half-up surplus of the hypotenuse quarters; the hole stays 0
    // where the reversed ring cancels; and the axis-aligned whole-pixel
    // rect answers the hard fill's bytes exactly.
    const covRectLine = lines2.find((l) => l.startsWith("cRect "));
    assert.deepEqual(covRectLine.split(" ").slice(3).join(" ").split(","), [
      "64", "128", "64", "0",
      "128", "255", "128", "0",
      "64", "128", "64", "0",
      "0", "0", "0", "0",
    ], "the seam-law rect's exact quarter/half/full bytes");
    const covTriLine = lines2.find((l) => l.startsWith("cTri "));
    assert.equal(Number(/sum=(\d+)/.exec(covTriLine)[1]), 2042, "triangle bytes at area*255 + rounding");
    const covHoleBytes = lines2.find((l) => l.startsWith("cHole ")).split(" ")[3].split(",");
    assert.equal(covHoleBytes[4 * 2 + 2], "0", "the hole's center pixel stays 0");
    const covTwinLine = lines2.find((l) => l.startsWith("cTwin "));
    assert.equal(covTwinLine, "cTwin same=true", "the whole-pixel rect twins the hard fill");
  });
});

gatedDescribe("std/svg", () => {
  it("pins the subset walk, the grammar, the reflections, the refusals, and the round trip through Node's zlib", async () => {
    const out = await driverLines("svg_api.rho");
    const lines = out.split("\n");
    const idatLine = lines.find((l) => l.startsWith("pngidat="));
    assert.ok(idatLine, "driver printed the pngidat line");
    assert.deepEqual(lines, [
      "triM 6 sum=1680",
      "triRel 6 sum=1680",
      "triImp 6 sum=1680",
      "squareHV 9 sum=2520",
      "grammar rings=1 first=1.0,-2.0 last=4.0,4.0 pts=3",
      // pathStrokes: the open-ring twin — the same walk answers the same
      // three points, with the subpath's Z recorded in closed; the
      // argument-level tol refusal rides at pos 0.
      "strokeZ rings=1 pts=3 last=4.0,4.0 closed=true",
      "strokeOpen rings=1 pts=3 last=4.0,4.0 closed=false",
      "strokeTol err tolerance must be positive and finite@0",
      "grammarFill 3 sum=840",
      "sWalk rings=1 first=0.0,5.0 last=20.0,5.0 pts=17",
      "sFill 102 sum=28560",
      "tWalk rings=1 first=0.0,4.0 last=20.0,4.0 pts=17",
      "tFill 65 sum=18200",
      "scaled 21 sum=5880",
      "holeNz 25 sum=7000",
      "holeNzRev 21 sum=5880",
      "holeEo 21 sum=5880",
      "emptyD 0 sum=0",
      "bridge non-finite coordinate@0",
      "eX err unsupported command X@0",
      "eSemi err unexpected character ;@0",
      "eShort err missing number@9",
      "eAfterZ err unexpected character 5@8",
      "eExp err bad number exponent@3",
      "eDot err bad number@2",
      "eDotEnd err bad number@3",
      "ePlus err bad number@8",
      "eHuge err non-finite number@8",
      "eTail err missing number@13",
      "eCshort err missing number@11",
      "eTol err tolerance must be positive and finite@0",
      "eImg fill needs a non-empty image@0",
      "untouched before=0 after=0",
      `rt 6 same=true png=81 sum32=4093700691 rastersum=1680`,
      idatLine, // pngidat=<base64> (asserted against the twin below)
      "commaSep rings=1 first=1.0,1.0 last=4.0,4.0 pts=3",
      "commaRun rings=1 first=1.0,2.0 last=3.0,4.0 pts=2",
      "expPlus rings=1 first=1.0,1.0 last=2.0,2.0 pts=3",
      "expNeg rings=1 first=0.1,1.0 last=2.0,2.0 pts=3",
      "expCapE rings=1 first=10.0,1.0 last=2.0,2.0 pts=3",
      "wspForms rings=1 first=1.0,1.0 last=2.0,2.0 pts=3",
      "plusLead rings=1 first=1.0,1.0 last=2.0,2.0 pts=3",
      "dotLead rings=1 first=-0.5,-0.5 last=2.0,2.0 pts=3",
      "underflow rings=1 first=0.0,1.0 last=2.0,2.0 pts=3",
      "arcQ rings=1: 1.0,0.0 0.9796835541922786,0.2015348793459504 0.9214150429449552,0.3892451288348659 0.8292157055217912,0.5591095092029853 0.7071067811865475,0.7071067811865475 0.5591095092029853,0.8292157055217912 0.3892451288348659,0.9214150429449552 0.2015348793459504,0.9796835541922786 0.0,1.0",
      "arcF11 rings=1: 0.0,0.0 -0.5789316346492224,-0.7030764409047509 -0.9153618557217539,-1.5284909497476091 -0.9947404181554452,-2.4162935454214276 -0.8025170768881469,-3.3065342468190595 -0.35229809526833217,-4.098229382551324 0.29873558903352837,-4.707039325771335 1.0997722095965878,-5.097980162185392 1.9999999999999996,-5.23606797749979 2.9002277904034113,-5.097980162185393 3.7012644109664707,-4.707039325771337 4.352298095268331,-4.098229382551325 4.802517076888146,-3.3065342468190604 4.994740418155445,-2.4162935454214285 4.915361855721754,-1.5284909497476096 4.578931634649222,-0.7030764409047512 4.0,0.0",
      "arcF10 rings=1: 0.0,0.0 -0.5789316346492224,0.7030764409047509 -0.9153618557217539,1.5284909497476091 -0.9947404181554452,2.4162935454214276 -0.8025170768881469,3.3065342468190595 -0.35229809526833217,4.098229382551324 0.29873558903352837,4.707039325771335 1.0997722095965878,5.097980162185392 1.9999999999999996,5.23606797749979 2.9002277904034113,5.097980162185393 3.7012644109664707,4.707039325771337 4.352298095268331,4.098229382551325 4.802517076888146,3.3065342468190604 4.994740418155445,2.4162935454214285 4.915361855721754,1.5284909497476096 4.578931634649222,0.7030764409047512 4.0,0.0",
      "arcF01 rings=1: 0.0,0.0 0.4521272076756777,-0.334220259843842 0.9452882373436315,-0.5729490168751578 1.4658051483397698,-0.7161862710939472 2.0,-0.7639320225002102 2.5341948516602306,-0.7161862710939471 3.0547117626563685,-0.5729490168751576 3.5478727923243225,-0.3342202598438419 4.0,0.0",
      "arcF00 rings=1: 0.0,0.0 0.4521272076756777,0.334220259843842 0.9452882373436315,0.5729490168751578 1.4658051483397698,0.7161862710939472 2.0,0.7639320225002102 2.5341948516602306,0.7161862710939471 3.0547117626563685,0.5729490168751576 3.5478727923243225,0.3342202598438419 4.0,0.0",
      "arcCorr rings=1: 0.0,0.0 0.04063289161544267,-0.4030697586919008 0.15716991411008924,-0.7784902576697318 0.5857864376269047,-1.414213562373095 1.2215097423302677,-1.8428300858899105 1.5969302413080988,-1.9593671083845572 1.9999999999999996,-2.0 2.4030697586919008,-1.9593671083845572 2.778490257669732,-1.8428300858899105 3.414213562373095,-1.414213562373095 3.8428300858899105,-0.7784902576697318 3.959367108384557,-0.4030697586919008 4.0,0.0",
      "arcEll rings=1: 0.0,0.0 0.7979378997855077,-0.3329823163221167 1.7633877785058965,-0.44397642176282226 2.8471437679733373,-0.3329823163221167 4.0,0.0",
      "arcZr rings=1 first=1.0,1.0 last=3.0,3.0 pts=2",
      "arcOmit rings=1 first=2.0,2.0 last=2.0,2.0 pts=1",
      "arcNeg rings=1: 1.0,0.0 0.9796835541922786,0.2015348793459504 0.9214150429449552,0.3892451288348659 0.8292157055217912,0.5591095092029853 0.7071067811865475,0.7071067811865475 0.5591095092029853,0.8292157055217912 0.3892451288348659,0.9214150429449552 0.2015348793459504,0.9796835541922786 0.0,1.0",
      "eFlag err arc flag must be 0 or 1@14",
      "eFlag2 err arc flag must be 0 or 1@16",
      "eFlagTight err missing number@21",
      "eArcInf err arc out of representable range@6",
      "arcFill 12 sum=3360",
      "strokeQ 6 band=10,20,30 out=0",
      "strokeArc 627",
      "strokeRing 48",
      "subs rings=2 first=1.0,0.0 last=6.0,6.0 pts=5",
      "strokeSub 12",
      "hp stroke outline not representable@0 painted=0",
      "sw width must be positive and finite@0",
      "sm miter limit must be non-negative and finite@0",
      "",
    ]);
    const col = [200, 20, 60];
    // The triangle three ways: one twin covers all three spellings.
    const triTwin = jsFill(6, 6, [[1, 1, 4, 1, 4, 4]], "nz", col);
    assert.equal(triTwin.painted, 6);
    assert.equal(jsSum(triTwin.pixels), 1680);
    // The implicit-separator path: M(1,-2), L(3.5,0.5), L(4,4) — the
    // grammar reads exactly these three points.
    const gramTwin = jsFill(8, 8, [[1, -2, 3.5, 0.5, 4, 4]], "nz", col);
    assert.equal(gramTwin.painted, 3);
    assert.equal(jsSum(gramTwin.pixels), 840);
    // The S walk: the smooth segment's first control is the previous
    // cubic's second control reflected through the joint (2*(10,0) -
    // (10,10)), then transformed by translate(0,5); the twin flattens both
    // segments at the same tolerance and demands rho's 17 points.
    const s1 = jsFlattenCubic([0, 0], [0, 10], [10, 10], [10, 0], 0.25).map((v, i) => (i % 2 === 1 ? v + 5 : v));
    const s2 = jsFlattenCubic([10, 0], [10, -10], [20, -10], [20, 0], 0.25).map((v, i) => (i % 2 === 1 ? v + 5 : v));
    const sRing = [...s1, ...s2.slice(2)];
    assert.equal(sRing.length / 2, 17, "S walk point count");
    assert.equal(sRing[0], 0, "S walk start x");
    assert.equal(sRing[1], 5, "S walk start y");
    const sLast = sRing.slice(-2);
    assert.deepEqual(sLast, [20, 5], "S walk end");
    const sTwin = jsFill(24, 12, [sRing], "nz", col);
    assert.equal(sTwin.painted, 102, "S fill coverage");
    assert.equal(jsSum(sTwin.pixels), 28560);
    // The T walk: the reflected quad control is 2*(10,4) - (5,-6).
    const t1 = jsFlattenQuad([0, 4], [5, -6], [10, 4], 0.25);
    const t2 = jsFlattenQuad([10, 4], [15, 14], [20, 4], 0.25);
    const tRing = [...t1, ...t2.slice(2)];
    assert.equal(tRing.length / 2, 17, "T walk point count");
    const tTwin = jsFill(24, 12, [tRing], "nz", col);
    assert.equal(tTwin.painted, 65, "T fill coverage");
    assert.equal(jsSum(tTwin.pixels), 18200);
    // The scale(2,2) transform: the triangle's points double, the flatten
    // is a device-space pass (a straight-edged triangle flattens to
    // itself).
    const xTwin = jsFill(10, 10, [[2, 2, 8, 2, 8, 8]], "nz", col);
    assert.equal(xTwin.painted, 21, "scaled coverage");
    assert.equal(jsSum(xTwin.pixels), 5880);
    // The hole law through the parser: same winding keeps the fill,
    // reversed cuts it, even-odd cuts it.
    const outer = [0, 0, 5, 0, 5, 5, 0, 5];
    const inner = [2, 2, 4, 2, 4, 4, 2, 4];
    const innerRev = [2, 2, 2, 4, 4, 4, 4, 2];
    assert.equal(jsFill(5, 5, [outer, inner], "nz", col).painted, 25);
    assert.equal(jsSum(jsFill(5, 5, [outer, inner], "nz", col).pixels), 7000);
    assert.equal(jsFill(5, 5, [outer, innerRev], "nz", col).painted, 21);
    assert.equal(jsFill(5, 5, [outer, inner], "eo", col).painted, 21);
    // THE ROUND TRIP: Node's zlib inflates rho's IDAT to exactly the twin
    // raster of the triangle fill (the filtered raster, one None filter
    // byte per row), the length and FNV pin the PNG's own bytes.
    const idat = Buffer.from(idatLine.slice(8), "base64");
    const raw = zlib.inflateSync(idat);
    const expected = Buffer.alloc(6 * (6 * 3 + 1));
    // The twin raster, row by row from jsFill.
    let at2 = 0;
    for (let y = 0; y < 6; y++) {
      expected[at2++] = 0;
      for (let x = 0; x < 6; x++) {
        const p = (y * 6 + x) * 3;
        expected[at2++] = triTwin.pixels[p];
        expected[at2++] = triTwin.pixels[p + 1];
        expected[at2++] = triTwin.pixels[p + 2];
      }
    }
    assert.ok(raw.equals(expected), "rho's IDAT inflates to the twin raster");
    // THE ARC twins: every printed arc run recomputed through SVG 1.1
    // appendix F.6's endpoint-to-center conversion and the exact
    // cubic-slice split (a slice of the elliptical parameterization is
    // exactly a cubic — k = 4/3 tan(span/4)) fed to the flatten twin.
    // std/math's sin/cos/tan sit within 1 ulp of the host libm and the
    // flattener's de Casteljau tree compounds a few rounding steps on the
    // interior points, so interior vertices compare within 8 ulps while
    // the declared endpoints — pinned as slice anchors at t = 0 and
    // t = 1 — must be bit-exact.
    const arcCases = [
      ["arcQ", [1, 0], 1, 1, 0, false, true, [0, 1], 0.01],
      ["arcF11", [0, 0], 3, 3, 0, true, true, [4, 0], 0.05],
      ["arcF10", [0, 0], 3, 3, 0, true, false, [4, 0], 0.05],
      ["arcF01", [0, 0], 3, 3, 0, false, true, [4, 0], 0.05],
      ["arcF00", [0, 0], 3, 3, 0, false, false, [4, 0], 0.05],
      ["arcCorr", [0, 0], 1, 1, 0, false, true, [4, 0], 0.05],
      ["arcEll", [0, 0], 5, 3, 30, false, true, [4, 0], 0.05],
      ["arcNeg", [1, 0], -1, 1, 0, false, true, [0, 1], 0.01],
    ];
    for (const [tag, from, rx, ry, rot, largeArc, sweep, to, tol] of arcCases) {
      const line = lines.find((l) => l.startsWith(`${tag} rings=`));
      const got = jsRunPoints(line);
      const twin = jsArcRun(from[0], from[1], rx, ry, rot, largeArc, sweep, to[0], to[1], tol);
      assert.equal(got.length, twin.length, `${tag}: flattened point count`);
      assert.equal(got[0], from[0], `${tag}: start endpoint bit-exact`);
      assert.equal(got[1], from[1], `${tag}: start endpoint bit-exact`);
      assert.equal(got[got.length - 2], to[0], `${tag}: end endpoint bit-exact`);
      assert.equal(got[got.length - 1], to[1], `${tag}: end endpoint bit-exact`);
      for (let i = 2; i < twin.length - 2; i++) {
        const d = ulpDiff(got[i], twin[i]);
        assert.ok(d <= 8, `${tag}: vertex ${i >> 1}.${i & 1} within 8 ulps (got ${d}: ${got[i]} vs ${twin[i]})`);
      }
    }
    // The flag matrix's shape law, stated on top of the twin runs:
    // large-arc takes the long way (17 flattened points against the small
    // arcs' 9 at tol 0.05) and sweep picks the side (the F1x pair mirrors
    // across the chord: same x vertices, negated y).
    const f11 = jsRunPoints(lines.find((l) => l.startsWith("arcF11")));
    const f10 = jsRunPoints(lines.find((l) => l.startsWith("arcF10")));
    assert.equal(f11.length, f10.length, "the two large arcs flatten alike");
    for (let i = 0; i < f11.length; i += 2) {
      assert.equal(f11[i], f10[i], "mirror x");
      // The y mirror across the chord: negated, with the chord's own
      // zeros (whose signs the two conversions may disagree on) counted
      // as the same zero.
      const y1v = f11[i + 1], y0v = -f10[i + 1];
      assert.ok(y1v === y0v || (y1v === 0 && y0v === 0), "mirror y");
    }
    // THE RADII CORRECTION — SVG 1.1 appendix F.6.6's own steps computed
    // on the driver's arcCorr numbers (the spec states formulas, not
    // worked numbers, so the twin pins each step's exact f64 value): with
    // x1' = cos0*(0-4)/2 + sin0*(0-0)/2 = -2 and y1' = 0, Lambda
    // (F.6.6.1) = (-2/1)^2 + 0 = 4 > 1, so step 3 replaces rx and ry by
    // sqrt(Lambda) * 1 = 2 exactly; after the correction the center's
    // radicand is exactly zero — one unique ellipse — and its center is
    // the chord's midpoint (2, 0). The flattened apex sits one corrected
    // radius below the center at (2, -2).
    const corr = jsArcCenter(0, 0, 1, 1, 0, false, true, 4, 0);
    assert.equal(corr.lam, 4, "F.6.6.1 Lambda = 4");
    assert.equal(corr.rx, 2, "F.6.6.3 rx scaled by sqrt(Lambda)");
    assert.equal(corr.ry, 2, "F.6.6.3 ry scaled by sqrt(Lambda)");
    assert.equal(corr.coeff, 0, "the corrected radicand is exactly zero (unique solution)");
    assert.deepEqual([corr.cX, corr.cY], [2, 0], "the unique center is the chord's midpoint");
    const corrPts = jsRunPoints(lines.find((l) => l.startsWith("arcCorr")));
    // The apex is a slice JOINT (both slices' trig re-derive it), so its x
    // is 2 to 1 ulp (1.9999999999999996) while y is exactly -2; the twin's
    // own joint lands on the same vertex (checked bit-level above).
    const apexAt = corrPts.findIndex((v, i) => i % 2 === 0 && corrPts[i + 1] === -2 && ulpDiff(v, 2) <= 2);
    assert.ok(apexAt >= 0, "the corrected semicircle's apex (2,-2) is on the run");
    // The half-disc the arc fills: M 0 0 A 1 1 0 0 1 4 0 L 4 3 L 0 3 Z
    // over 8x6 — the corrected radii make it a true semicircular top on a
    // 4x3 box, and the fill twin recounts the parser's ring exactly.
    const halfDiscRing = [...jsArcRun(0, 0, 1, 1, 0, false, true, 4, 0, 0.25), 4, 3, 0, 3];
    const hd = jsFill(8, 6, [halfDiscRing], "nz", [200, 20, 60]);
    assert.equal(hd.painted, 12, "arcFill coverage (the arcFill line)");
    assert.equal(jsSum(hd.pixels), 3360, "arcFill byte sum");
    // THE STROKE through svg: the outline twin feeds on the flattened
    // subpaths, the fill twin recounts with the nonzero rule.
    const strokeQTwin = jsStrokeFill(8, 6, [2, 2, 5, 2], false, 2, "butt", "miter", 4, 0.25, [10, 20, 30]);
    assert.equal(strokeQTwin.painted, 6, "the straight band's coverage");
    assert.deepEqual(
      [strokeQTwin.pixels[(2 * 8 + 3) * 3], strokeQTwin.pixels[(4 * 8 + 3) * 3]],
      [10, 0],
      "band pixel colored, outside untouched (strokeQ)",
    );
    const ringTwin = jsStrokeFill(10, 10, [2, 2, 8, 2, 8, 8, 2, 8], true, 2, "butt", "miter", 4, 0.25, [10, 20, 30]);
    assert.equal(ringTwin.painted, 48, "closed square band: 64 centers minus the 16-center middle");
    const arcStrokeTwin = jsStrokeFill(120, 120, jsArcRun(110, 10, 100, 100, 0, false, true, 10, 110, 0.25), false, 4, "butt", "miter", 4, 0.25, [10, 20, 30]);
    assert.equal(arcStrokeTwin.painted, 627, "the stroked arc band's coverage");
    // Two disjoint open subpaths sum (strokeSub): 6 + 6, the writes law.
    assert.equal(
      jsStrokeFill(8, 6, [2, 2, 5, 2], false, 2, "butt", "miter", 4, 0.25, [10, 20, 30]).painted +
        jsStrokeFill(8, 6, [2, 4, 5, 4], false, 2, "butt", "miter", 4, 0.25, [10, 20, 30]).painted,
      12,
      "two disjoint bands sum",
    );
    // The no-half-paint law's mechanism (hp): the second subpath's miter
    // sits exactly at the limit-4 boundary (dot = -0.875, ratio2 = 16) and
    // its tip — h*4 with h = 5e307 — overflows f64; rho refuses the whole
    // path before the first subpath paints (the driver's painted=0 line).
    const hpOutline = jsStrokeOutline(
      [0, 0, 100, 0, 99.125, 0.4841229182759271],
      false,
      1e308,
      "butt",
      "miter",
      4,
      0.25,
    );
    assert.equal(hpOutline.flat().some((v) => !Number.isFinite(v)), true, "the overflowing miter tip reaches the outline");
    // The subpath recording: the arc ring + the open tail answer two
    // subpaths, 3 (flattened at 0.25) + 2 points.
    assert.equal(jsArcRun(1, 0, 1, 1, 0, false, true, 0, 1, 0.25).length / 2, 3, "the quarter arc at tol 0.25 flattens to 3 points");
  });
});

// ---------------------------------------------------------- std/color --

// The color laws' JS twins — the exact integer model the unit runs, one
// per law, so every pinned line is recomputed here rather than asserted
// from a hand-copied number:
//   - the hex round: toHex spell and parse back (the parse is the
//     documented voices; the corpus walks it through the real pipeline),
//   - the HSL pair: the round-half-up sextant walk both directions, the
//     h 360 wrap included,
//   - mix: the (a*(255-t) + b*t + 127)/255 lerp over the clamped t,
//   - contrast: the 256-entry linearization table (the same numbers the
//     unit carries), the x10000 weight accumulator and the round-half-up
//     ratio, cross-checked against the floating-point specification,
//   - the terminal palettes: the canonical xterm entries and the
//     nearest-by-squared-distance scan with ties to the lower index.
const jsLcg = (seed) => (Math.imul(seed, 1103515245) + 12345) | 0;

function jsNextColor(seed) {
  let s = jsLcg(seed);
  const r = (s >> 16) & 255;
  s = jsLcg(s);
  const g = (s >> 16) & 255;
  s = jsLcg(s);
  const b = (s >> 16) & 255;
  return { color: { r, g, b }, seed: s };
}

// std/hex's digitChar, lower case (the one hex-digit law's twin).
const jsByteHex = (v) =>
  "0123456789abcdef"[(v >> 4) & 0xf] + "0123456789abcdef"[v & 0xf];
const jsToHex = (c) => "#" + jsByteHex(c.r) + jsByteHex(c.g) + jsByteHex(c.b);
const jsToHexRgba = (p) => "#" + jsByteHex(p.r) + jsByteHex(p.g) + jsByteHex(p.b) + jsByteHex(p.a);

const jsClampCh = (v) => Math.max(0, Math.min(255, v));

function jsToHsl(c) {
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  const d = max - min;
  const sum = max + min;
  const l = Math.trunc((sum + 1) / 2);
  if (d === 0) return { h: 0, s: 0, l };
  const denom = 255 - Math.abs(sum - 255);
  const s = Math.trunc((d * 255 * 2 + denom) / (2 * denom));
  let hn;
  if (max === c.r) {
    hn = (c.g - c.b) * 60;
    if (hn < 0) hn += 360 * d;
  } else if (max === c.g) {
    hn = (c.b - c.r) * 60 + 120 * d;
  } else {
    hn = (c.r - c.g) * 60 + 240 * d;
  }
  let h = Math.trunc((hn * 2 + d) / (2 * d));
  if (h === 360) h = 0;
  return { h, s, l };
}

function jsFromHsl(h, s0, l0) {
  const hh = ((h % 360) + 360) % 360;
  const s = jsClampCh(s0);
  const l = jsClampCh(l0);
  const c = Math.trunc(((255 - Math.abs(2 * l - 255)) * s + 127) / 255);
  const sector = Math.trunc(hh / 60);
  const rem = hh - sector * 60;
  const x =
    sector % 2 === 0
      ? Math.trunc((c * rem + 30) / 60)
      : Math.trunc((c * (60 - rem) + 30) / 60);
  const m = Math.trunc((2 * l - c + 1) / 2);
  const parts = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ][sector];
  return { r: parts[0] + m, g: parts[1] + m, b: parts[2] + m };
}

const jsMix = (a, b, t0) => {
  const t = jsClampCh(t0);
  const ch = (x, y) => Math.trunc((x * (255 - t) + y * t + 127) / 255);
  return { r: ch(a.r, b.r), g: ch(a.g, b.g), b: ch(a.b, b.b) };
};

// The unit's linearization table, recomputed from the specification's
// curve (the threshold branch below, the 2.4-power gamma above), entry
// = round-half-up(curve(c/255) * 255).
const JS_LIN = (() => {
  const out = [];
  for (let c = 0; c < 256; c += 1) {
    const c8 = c / 255;
    const lin = c8 <= 0.04045 ? c8 / 12.92 : ((c8 + 0.055) / 1.055) ** 2.4;
    out.push(Math.trunc(lin * 255 + 0.5));
  }
  return out;
})();
const jsLum4 = (c) => 2126 * JS_LIN[c.r] + 7152 * JS_LIN[c.g] + 722 * JS_LIN[c.b];
function jsContrast100(a, b) {
  const la = jsLum4(a);
  const lb = jsLum4(b);
  const hi = Math.max(la, lb) + 127500;
  const lo = Math.min(la, lb) + 127500;
  return Math.trunc((hi * 200 + lo) / (2 * lo));
}

// The canonical xterm palettes: 0..15 the CSS base 16 in index order,
// 16..231 the 6x6x6 cube on 0/95/135/175/215/255, 232..255 the grays.
function jsAnsiRgb(i) {
  if (i < 16) {
    const base = [
      [0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0],
      [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
      [128, 128, 128], [255, 0, 0], [0, 255, 0], [255, 255, 0],
      [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
    ];
    return base[i];
  }
  if (i < 232) {
    const k = i - 16;
    const level = (q) => (q === 0 ? 0 : 55 + 40 * q);
    return [level(Math.trunc(k / 36)), level(Math.trunc((k % 36) / 6)), level(k % 6)];
  }
  const g = 8 + 10 * (i - 232);
  return [g, g, g];
}

function jsNearest(c, n) {
  let best = -1;
  let bestD = 0;
  for (let i = 0; i < n; i += 1) {
    const p = jsAnsiRgb(i);
    const d = (p[0] - c.r) ** 2 + (p[1] - c.g) ** 2 + (p[2] - c.b) ** 2;
    if (best === -1 || d < bestD) {
      best = i;
      bestD = d;
    }
  }
  return best;
}

gatedDescribe("std/color", () => {
  // The corpus walkers' twins: the exact numbers the driver prints.
  const CORPUS = 200;
  function hexRoundTrip(seed) {
    let s = seed;
    let mismatches = 0;
    let sum = 0;
    for (let i = 0; i < CORPUS; i += 1) {
      const c = jsNextColor(s);
      s = c.seed;
      const text = jsToHex(c.color);
      // The parse twin: the documented law (either case, #RGB doubled,
      // 3/6/8 digits), the same one the real pipeline runs.
      const back = jsParseHex(text);
      if (back === null || back.r !== c.color.r || back.g !== c.color.g || back.b !== c.color.b) {
        mismatches += 1;
      } else {
        sum += back.r + back.g + back.b;
      }
    }
    return { mismatches, sum };
  }
  function jsParseHex(text) {
    if (text.length !== 7) return null;
    const digits = [];
    for (let i = 1; i < 7; i += 1) {
      const v = parseInt(text[i], 16);
      if (Number.isNaN(v)) return null;
      digits.push(v);
    }
    return {
      r: (digits[0] << 4) | digits[1],
      g: (digits[2] << 4) | digits[3],
      b: (digits[4] << 4) | digits[5],
      a: 255,
    };
  }
  function hslRoundTrip(seed) {
    let s = seed;
    let drift = 0;
    let sum = 0;
    for (let i = 0; i < CORPUS; i += 1) {
      const c = jsNextColor(s);
      s = c.seed;
      const h = jsToHsl(c.color);
      const back = jsFromHsl(h.h, h.s, h.l);
      const d = Math.max(Math.abs(back.r - c.color.r), Math.abs(back.g - c.color.g), Math.abs(back.b - c.color.b));
      if (d > drift) drift = d;
      sum += back.r + back.g + back.b;
    }
    return { drift, sum };
  }
  function contrastCorpus(seed) {
    let s = seed;
    let sum = 0;
    for (let i = 0; i < 100; i += 1) {
      let a = jsNextColor(s);
      s = a.seed;
      let b = jsNextColor(s);
      s = b.seed;
      sum += jsContrast100(a.color, b.color);
    }
    return sum;
  }
  function ansiCorpus(seed) {
    let s = seed;
    let sum256 = 0;
    let sum16 = 0;
    for (let i = 0; i < CORPUS; i += 1) {
      const c = jsNextColor(s);
      s = c.seed;
      sum256 += jsNearest(c.color, 256);
      sum16 += jsNearest(c.color, 16);
    }
    return { sum256, sum16 };
  }

  it("pins the constructor refusals, the named set, the hex faces, the HSL pair, mix, contrast, the terminal palettes and the Rgba faces", async () => {
    const out = await driverLines("color_api.rho");
    const lines = Object.fromEntries(
      out.split("\n").filter((l) => l !== "").map((l) => {
        const eq = l.indexOf(" ");
        return [l.slice(0, eq), l.slice(eq + 1)];
      }),
    );
    const line = (tag) => {
      assert.ok(tag in lines, `the driver printed no ${tag} line`);
      return lines[tag];
    };

    // The constructor: each channel refused at both ends, named and
    // indexed; the bounds themselves construct.
    assert.equal(line("rgb-lo-r"), "red outside 0..255@0");
    assert.equal(line("rgb-hi-r"), "red outside 0..255@0");
    assert.equal(line("rgb-lo-g"), "green outside 0..255@1");
    assert.equal(line("rgb-hi-g"), "green outside 0..255@1");
    assert.equal(line("rgb-lo-b"), "blue outside 0..255@2");
    assert.equal(line("rgb-hi-b"), "blue outside 0..255@2");
    assert.equal(line("rgb-bounds"), "#000000 #ffffff");

    // The named set: the CSS base 16 and the compact set, byte for byte.
    const NAMED = {
      aqua: "#00ffff", black: "#000000", blue: "#0000ff", fuchsia: "#ff00ff",
      gray: "#808080", green: "#008000", lime: "#00ff00", maroon: "#800000",
      navy: "#000080", olive: "#808000", purple: "#800080", red: "#ff0000",
      silver: "#c0c0c0", teal: "#008080", white: "#ffffff", yellow: "#ffff00",
      orange: "#ffa500", pink: "#ffc0cb", brown: "#a52a2a", gold: "#ffd700",
      indigo: "#4b0082", violet: "#ee82ee", salmon: "#fa8072", sky: "#87ceeb",
    };
    for (const [name, hex] of Object.entries(NAMED)) {
      assert.equal(line(`const-${name}`), hex, `the ${name} constant`);
    }

    // The hex faces: every accepted form, mixed case, the canonical
    // spelling, the alpha byte dropped by fromHex and kept by the pair.
    assert.equal(line("hex-3"), "#ff0000");
    assert.equal(line("hex-3-case"), "#ff00aa");
    assert.equal(line("hex-6"), "#ff00ff");
    assert.equal(line("hex-6-quiet"), "#123456");
    assert.equal(line("hex-8-drops"), "#123456");
    assert.equal(line("hex-8-keeps"), "#12345678");
    assert.equal(line("hex-6-rgba"), "#abcdefff");
    assert.equal(line("hex-rgba-drop"), "#123456 == #123456");
    assert.equal(line("hex-format"), "#ff000001");

    // The hex round trip: zero mismatches over the seeded corpus, the
    // checksum the twin recomputes, determinism pinned by the second walk.
    const rt = hexRoundTrip(424242);
    assert.equal(line("hex-rt"), `mismatch=${rt.mismatches} sum=${rt.sum} det=true`);
    assert.equal(rt.mismatches, 0, "every corpus color round-trips hex");

    // The HSL vectors, recomputed by the twin.
    const hslOf = (r, g, b) => `${jsToHsl({ r, g, b }).h}/${jsToHsl({ r, g, b }).s}/${jsToHsl({ r, g, b }).l}`;
    assert.equal(line("hsl-red"), hslOf(255, 0, 0));
    assert.equal(line("hsl-navy"), hslOf(0, 0, 128));
    assert.equal(line("hsl-olive"), hslOf(128, 128, 0));
    assert.equal(line("hsl-aqua"), hslOf(0, 255, 255));
    assert.equal(line("hsl-fuchsia"), hslOf(255, 0, 255));
    assert.equal(line("hsl-white"), hslOf(255, 255, 255));
    assert.equal(line("hsl-gray"), hslOf(128, 128, 128));
    assert.equal(line("hsl-mid"), hslOf(64, 224, 208));
    assert.equal(line("hsl-wrap"), hslOf(173, 14, 15));
    // The wrap law: the turquoise-red corpus case rounds through 360 to 0.
    assert.equal(jsToHsl({ r: 173, g: 14, b: 15 }).h, 0, "the h wrap");
    // The back direction: the twin's own answers, the documented corners.
    const rgbOf = (c) => `${c.r}/${c.g}/${c.b}`;
    assert.equal(line("hsl-back-red"), rgbOf(jsFromHsl(0, 255, 128)));
    assert.equal(line("hsl-back-navy"), "0/0/128", "navy's own HSL spelling round-trips exactly");
    assert.equal(line("hsl-back-magenta"), rgbOf(jsFromHsl(300, 128, 128)));
    assert.equal(line("hsl-back-wrap"), rgbOf(jsFromHsl(-60, 255, 128)));
    assert.equal(line("hsl-back-clamp"), rgbOf(jsFromHsl(0, 999, -5)));
    assert.equal(line("hsl-back-wrap360"), rgbOf(jsFromHsl(480, 255, 128)));
    assert.equal(line("hsl-back-gray"), rgbOf(jsFromHsl(217, 0, 128)));

    // The HSL round trip: the twin walks the same corpus to the same
    // drift and checksum; the drift stays inside the header's few-bytes
    // claim.
    const hs = hslRoundTrip(90210);
    assert.equal(line("hsl-rt"), `drift=${hs.drift} sum=${hs.sum}`);
    assert.ok(hs.drift <= 3, `the HSL drift bound the header documents (${hs.drift})`);

    // mix: the exact ends, the clamp, the pinned half blend.
    const a10 = { r: 10, g: 20, b: 30 };
    const b200 = { r: 200, g: 100, b: 5 };
    assert.equal(line("mix-0"), rgbOf(jsMix(a10, b200, 0)));
    assert.equal(line("mix-0"), "10/20/30", "t 0 is a bit for bit");
    assert.equal(line("mix-255"), rgbOf(jsMix(a10, b200, 255)));
    assert.equal(line("mix-255"), "200/100/5", "t 255 is b bit for bit");
    assert.equal(line("mix-neg"), rgbOf(jsMix(a10, b200, -7)));
    assert.equal(line("mix-over"), rgbOf(jsMix(a10, b200, 999)));
    assert.equal(line("mix-half"), rgbOf(jsMix({ r: 255, g: 0, b: 0 }, { r: 0, g: 0, b: 128 }, 128)));

    // contrast: the law corners (symmetric, self, the specification's
    // own 21.0) and the corpus checksum, with the twin's f64 agreement
    // inside the documented half point.
    assert.equal(line("con-bw"), "2100");
    assert.equal(line("con-wb"), "2100");
    assert.equal(line("con-self"), "100");
    assert.equal(line("con-red-white"), String(jsContrast100({ r: 255, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })));
    assert.equal(line("con-navy-white"), String(jsContrast100({ r: 0, g: 0, b: 128 }, { r: 255, g: 255, b: 255 })));
    assert.equal(line("con-corpus"), String(contrastCorpus(777)));
    {
      // The f64 specification twin over the same seeded pairs.
      let s = 777;
      let worst = 0;
      for (let i = 0; i < 100; i += 1) {
        const a = jsNextColor(s);
        s = a.seed;
        const b = jsNextColor(s);
        s = b.seed;
        const lum = (c) => (0.2126 * JS_LIN[c.r] + 0.7152 * JS_LIN[c.g] + 0.0722 * JS_LIN[c.b]) / 255;
        const la = lum(a.color);
        const lb = lum(b.color);
        const ratio = ((Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)) * 100;
        worst = Math.max(worst, Math.abs(jsContrast100(a.color, b.color) - ratio));
      }
      assert.ok(worst <= 0.5, `contrast agrees with the f64 specification to half a point (worst ${worst})`);
    }

    // The terminal palettes: the exact nearest matches and the corpus
    // checksums.
    assert.equal(line("ansi256-red"), "9");
    assert.equal(line("ansi256-lime"), String(jsNearest({ r: 0, g: 255, b: 0 }, 256)));
    assert.equal(line("ansi256-blue"), String(jsNearest({ r: 0, g: 0, b: 255 }, 256)));
    assert.equal(line("ansi256-white"), String(jsNearest({ r: 255, g: 255, b: 255 }, 256)));
    assert.equal(line("ansi256-black"), String(jsNearest({ r: 0, g: 0, b: 0 }, 256)));
    assert.equal(line("ansi256-gray"), String(jsNearest({ r: 128, g: 128, b: 128 }, 256)));
    assert.equal(line("ansi256-silver"), String(jsNearest({ r: 192, g: 192, b: 192 }, 256)));
    assert.equal(line("ansi256-turquoise"), String(jsNearest({ r: 64, g: 224, b: 208 }, 256)));
    assert.equal(line("ansi16-red"), String(jsNearest({ r: 255, g: 0, b: 0 }, 16)));
    assert.equal(line("ansi16-navy"), String(jsNearest({ r: 0, g: 0, b: 128 }, 16)));
    assert.equal(line("ansi16-gray"), String(jsNearest({ r: 128, g: 128, b: 128 }, 16)));
    assert.equal(line("ansi16-aqua"), String(jsNearest({ r: 0, g: 255, b: 255 }, 16)));
    assert.equal(line("ansi16-gold"), String(jsNearest({ r: 255, g: 215, b: 0 }, 16)));
    const an = ansiCorpus(31337);
    assert.equal(line("ansi-corpus"), `256=${an.sum256} 16=${an.sum16}`);

    // The alpha pair's Rgba faces: the clamp and the pixel over's
    // identity laws (the alpha laws' own vectors run in the image_api
    // driver — one home per law, std/image).
    assert.equal(line("with-alpha"), "#ff000080 #ff0000ff #ff000000");
    assert.equal(line("over-opaque"), "#00ff00ff", "an opaque paint writes bit for bit");
    assert.equal(line("over-clear"), "#000080c8", "a clear paint leaves the destination");
    assert.equal(line("over-half"), "#ff7f7fff");
  });

  it("is formatter-clean and leaks nothing (runDriver's own laws)", async () => {
    // The formatter-clean law is file-wide (the std sources suite walks
    // every .rho); this leg pins the driver's leak-free run explicitly
    // so a future driver edit cannot silently drop the guarantee.
    const out = await driverLines("color_api.rho");
    assert.ok(out.includes("ansi-corpus"), "the driver ran to its last case");
  });
});

gatedDescribe("std/design", () => {
  const jsBlendChannel = (s, d, ea) => Math.floor((s * ea + d * (255 - ea) + 127) / 255);
  const jsCombineAlpha = (a, b) => Math.floor((a * b + 127) / 255);
  const jsModeStep = (mode, s, d) => {
    if (mode === "multiply") return Math.floor((s * d) / 255);
    if (mode === "screen") return s + d - Math.floor((s * d) / 255);
    if (mode === "overlay") {
      if (d <= 128) return Math.min(255, Math.floor((2 * s * d) / 255));
      const x = 2 * d - 255;
      return Math.min(255, s + x - Math.floor((x * s) / 255));
    }
    if (mode === "difference") return Math.abs(s - d);
    return s;
  };
  const jsPx = (mode, src, dst) => {
    const ea = jsCombineAlpha(src[3], 255);
    return [
      jsBlendChannel(jsModeStep(mode, src[0], dst[0]), dst[0], ea),
      jsBlendChannel(jsModeStep(mode, src[1], dst[1]), dst[1], ea),
      jsBlendChannel(jsModeStep(mode, src[2], dst[2]), dst[2], ea),
      jsBlendChannel(255, dst[3], ea),
    ].join(",");
  };

  it("pins the blend law, the layers, the transform, the gradients, the shapes, the strokes and the text", async () => {
    const out = await driverLines("design_api.rho");
    // The JS oracle states the blend vectors first; the pinned lines
    // below must agree with it.
    const dst = [10, 50, 60, 255];
    const src = [200, 10, 10, 128];
    const opaque = [200, 10, 10, 255];
    const light = [100, 0, 255, 255];
    const bright = [200, 200, 200, 255];
    assert.equal(jsPx("normal", src, dst), "105,30,35,255");
    assert.equal(jsPx("multiply", opaque, dst), "7,1,2,255");
    assert.equal(jsPx("screen", opaque, dst), "203,59,68,255");
    assert.equal(jsPx("overlay", opaque, dst), "15,3,4,255");
    assert.equal(jsPx("difference", opaque, dst), "190,40,50,255");
    assert.equal(jsPx("overlay", light, bright), "189,145,255,255");
    // The half-opaque layer over the transparent base (L.op): ea =
    // combineAlpha(255, alphaOf(0.5) = 128) = 128.
    const eaHalf = jsCombineAlpha(255, 128);
    assert.equal(
      [
        jsBlendChannel(200, 0, eaHalf),
        jsBlendChannel(10, 0, eaHalf),
        jsBlendChannel(10, 0, eaHalf),
        jsBlendChannel(255, 0, eaHalf),
      ].join(" "),
      "100 5 5 128",
    );
    assert.deepEqual(out.split("\n"), [
      "B.normal 105,30,35,255",
      "B.multiply 7,1,2,255",
      "B.screen 203,59,68,255",
      "B.overlay-dark 15,3,4,255",
      "B.difference 190,40,50,255",
      "B.overlay-light 189,145,255,255",
      "B.identity true",
      "B.step true",
      "L.op 100 5 5 128",
      "L.hidden 40 255",
      "L.mismatch layer 1 is 2x2, the stack composites 1x1",
      "T.id 4 true",
      "T.rot90 true",
      "T.singular drawImage needs an invertible transform",
      "T.place true",
      "G.ends 2 0 255 255 255",
      "G.clamp 255 255",
      "G.ramp 0 170 255 255",
      "G.rampG 0 0 85 255",
      "G.alpha 1 255 0",
      "G.radial 17 255",
      "G.err a gradient needs at least one stop",
      "G.err stop 1's t descends below stop 0's",
      "G.err stop 0's t sits outside 0..1",
      "G.err the gradient axis is degenerate (p0 == p1)",
      "G.err the gradient radius must be positive",
      "S.rect 9",
      "S.bytes 64 64 255 255",
      "S.ellipse 88 17",
      "S.stroke 39 37",
      "S.err width must be positive and finite",
      "S.err odd-length point run",
      "S.err the rectangle's sides must be positive",
      "S.err-bridge non-finite coordinate",
      "X.count 204",
      "X.width 45.6",
      "X.kern 31.2",
      "X.unmapped 0 0.0",
      "X.err the text size must be positive and finite",
      "F.clip 4 0",
      "F.alpha0 0",
      "F.mask true",
      // fillPolyShader: the triangle's quarter-row coverage (the
      // geometry unit's own integral, mirrored through jsCoverageFill)
      // composites through THE PAINT LAW at the shader's opaque alpha;
      // the count is the written pixels.
      (() => {
        const cov = jsCoverageFill(2, 1, [[0.0, 0.0, 2.0, 0.0, 0.0, 1.0]], "nz").cov;
        const px = (i) => {
          const ea = jsCombineAlpha(cov[i], 255);
          return [
            jsBlendChannel(255, 0, ea),
            jsBlendChannel(0, 0, ea),
            jsBlendChannel(0, 0, ea),
            jsBlendChannel(255, 0, ea),
          ].join(",");
        };
        const written = [0, 1].filter((i) => jsCombineAlpha(cov[i], 255) > 0).length;
        return `F.poly ${written} ${px(0)} ${px(1)}`;
      })(),
      "E.err a b c",
      "E.err composite needs a non-empty canvas size",
      "",
    ]);
  });

  it("is formatter-clean and leaks nothing (runDriver's own laws)", async () => {
    const out = await driverLines("design_api.rho");
    assert.ok(out.includes("E.err"), "the driver ran to its last case");
  });
});




// ------------------------------------------------- platform libraries --
//
// The item-107 CPU-side additions' std/test driver: the half-float bulk
// storage, the frustum extraction and its containment tests, and the
// procedural mesh generators (gfx_cpu_api.rho — rc 0, leak-free), with
// the JS oracles the exact answers name: the half bit patterns and the
// frustum extraction's shape on the same perspective.

gatedDescribe("std/graphics CPU side (std/tests drivers)", () => {
  it("gfx_cpu_api.rho: every check passes, leaks nothing", async () => {
    const { rc, live } = await suiteDriver("gfx_cpu_api.rho");
    assert.equal(rc, 0, "gfx_cpu_api.rho: test.exitCode must be 0 — a check failed");
    assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
  });

  it("the JS oracle answers the half bit patterns the driver pins", () => {
    // The f16 bit patterns of 1.0 and -2.0 (0x3C00 and 0xC000), the
    // half max 65504 (0x7BFF), zero — the same bytes the driver pins.
    const f16 = (v) => {
      const f32 = Math.fround(v);
      const sign = f32 < 0 || Object.is(f32, -0) ? 0x8000 : 0;
      const a = Math.abs(f32);
      if (a !== a) return sign | 0x7E00;
      if (a === 0) return sign;
      if (a >= 65520) return sign | 0x7C00; // inf
      if (a >= 65504) return sign | 0x7BFF; // max finite
      if (a >= 6.103515625e-05) {
        // Normal: reassemble the exponent and mantissa by scaling.
        const exp = Math.floor(Math.log2(a));
        const frac = a / 2 ** exp - 1;
        return sign | ((exp + 15) << 10) | Math.round(frac * 1024);
      }
      return sign | Math.round(a / 5.960464477539063e-08);
    };
    assert.equal(f16(1.0), 15360);
    assert.equal(f16(-2.0), 49152);
    assert.equal(f16(65504.0), 31743);
    assert.equal(f16(0.0), 0);
  });

  it("the JS oracle answers the frustum extraction's shape", () => {
    // The GL perspective at the origin (fov 1, aspect 1, near 0.5, far
    // 10): the Gribb-Hartmann left plane's normal leans +x, the right's
    // -x, both offsets zero — the same shape the driver pins.
    const fovY = 1.0, aspect = 1.0, near = 0.5, far = 10.0;
    const f = 1.0 / Math.tan(fovY / 2.0);
    // Left plane: row 3 + row 0 = (f/aspect, 0, 0, 0); normalized -> n.x 1.
    const leftNx = (f / aspect) / Math.hypot(f / aspect);
    assert.equal(leftNx, 1);
    // The depth column the near/far distances spell (m22, m23).
    assert.equal((far + near) / (near - far), -1.105263157894737);
    assert.equal((2.0 * far * near) / (near - far), -1.0526315789473684);
  });
});
