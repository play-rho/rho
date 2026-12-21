// fontoracle — the graphics/font tests' JS twin: an independent mini sfnt
// parser written straight from the OpenType spec, deliberately separate
// code from graphics/font.rho, so agreement between the two is real evidence.
// The real-font leg of tools/std-tests-tex.test.mjs recomputes every pinned line
// through this oracle (parseFace, glyphIndex, advance, the outline walk,
// kern) and compares against the rho driver's stdout bit-exactly, using
// the same rho-compatible float text (shortest digits, never an
// exponent — the compiler's fmt_float law; the expansion below only
// fires far outside font-unit ranges).
//
// The outline walk follows the same laws graphics/font.rho states: rotate to
// the first on-curve point (or the seam midpoint when a contour has
// none), implied on-curve midpoints between adjacent off-curve points,
// lines spelled as the chord-midpoint quad, rings closed through the
// anchor (including the wrap-through-anchor case, which the tests found
// independently of the rho implementation), composites transformed
// p' = M*p + offset with F2Dot14 scales.

// fontoracle.mjs — an independent mini sfnt parser (the JS oracle the
// graphics/font tests recompute their expectations with). It mirrors the same
// OpenType laws as graphics/font.rho but is deliberately separate code, so
// agreement between the two is real evidence. The segment walk follows
// the same rotation law (start at the first on-curve point), the same
// line spelling (the chord-midpoint quad), and the same composite
// transform order, so the outputs compare bit-exactly.

const u8 = (b, p) => b[p];
const u16 = (b, p) => (b[p] << 8) | b[p + 1];
const i16 = (b, p) => {
  const v = u16(b, p);
  return v >= 0x8000 ? v - 0x10000 : v;
};
const u32 = (b, p) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) | 0;
const tag = (b, p) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);

export function parseFace(bytes) {
  const b = new Uint8Array(bytes);
  if (u32(b, 0) !== 0x00010000) throw new Error(`magic ${u32(b, 0).toString(16)}`);
  const numTables = u16(b, 4);
  const t = {};
  for (let i = 0; i < numTables; i++) {
    const at = 12 + i * 16;
    t[tag(b, at)] = { off: u32(b, at + 8), len: u32(b, at + 12) };
  }
  const face = { b, t };
  face.unitsPerEm = u16(b, t.head.off + 18);
  face.longLoca = i16(b, t.head.off + 50) === 1;
  face.ascender = i16(b, t.hhea.off + 4);
  face.descender = i16(b, t.hhea.off + 6);
  face.lineGap = i16(b, t.hhea.off + 8);
  face.numHMetrics = u16(b, t.hhea.off + 34);
  face.numGlyphs = u16(b, t.maxp.off + 4);
  return face;
}

// The glyph index a codepoint maps to (format 12 preferred, then 4).
export function glyphIndex(face, cp) {
  const { b, t } = face;
  const c = t.cmap;
  const n = u16(b, c.off + 2);
  let best = -1;
  let bestFmt = 0;
  for (let i = 0; i < n; i++) {
    const off = u32(b, c.off + 8 + i * 8);
    const fmt = u16(b, c.off + off);
    if (fmt === 12 && bestFmt < 12) {
      best = c.off + off;
      bestFmt = 12;
    } else if (fmt === 4 && bestFmt === 0) {
      best = c.off + off;
      bestFmt = 4;
    }
  }
  if (best < 0) return -1;
  if (bestFmt === 12) {
    const nGroups = u32(b, best + 12);
    let lo = 0;
    let hi = nGroups - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const rec = best + 16 + 12 * mid;
      const start = u32(b, rec);
      const end = u32(b, rec + 4);
      if (cp < start) hi = mid - 1;
      else if (cp > end) lo = mid + 1;
      else return (u32(b, rec + 8) + (cp - start)) | 0;
    }
    return -1;
  }
  const segX2 = u16(b, best + 6);
  const seg = segX2 / 2;
  const endBase = best + 14;
  const startBase = endBase + segX2 + 2;
  const deltaBase = startBase + segX2;
  const rangeBase = deltaBase + segX2;
  for (let i = 0; i < seg; i++) {
    const end = u16(b, endBase + 2 * i);
    if (cp <= end) {
      const start = u16(b, startBase + 2 * i);
      if (cp < start) return -1;
      const rangeOff = u16(b, rangeBase + 2 * i);
      if (rangeOff === 0) {
        return (cp + i16(b, deltaBase + 2 * i)) & 0xffff;
      }
      return u16(b, rangeBase + 2 * i + rangeOff + 2 * (cp - start));
    }
  }
  return -1;
}

export function advance(face, cp) {
  const gid = glyphIndex(face, cp);
  return advanceById(face, gid);
}

export function advanceById(face, gid) {
  if (gid < 0 || gid >= face.numGlyphs) return 0;
  const { b, t } = face;
  const i = gid < face.numHMetrics ? gid : face.numHMetrics - 1;
  return u16(b, t.hmtx.off + 4 * i);
}

export function kernValue(face, leftGid, rightGid) {
  const { b, t } = face;
  if (t.kern === undefined) return 0;
  const k = t.kern;
  const nTables = u16(b, k.off + 2);
  let walk = k.off + 4;
  for (let i = 0; i < nTables; i++) {
    const ver = u16(b, walk);
    const subLen = u16(b, walk + 2);
    const cov = u16(b, walk + 4);
    if (ver === 0 && (cov & 1) !== 0) {
      const nPairs = u16(b, walk + 6);
      for (let p = 0; p < nPairs; p++) {
        const row = walk + 14 + p * 6;
        if (u16(b, row) === leftGid && u16(b, row + 2) === rightGid) {
          return i16(b, row + 4);
        }
      }
    }
    walk += subLen;
  }
  return 0;
}

// The first horizontal kern pair of the font (for the test's kerned-pair
// pin), as [leftGid, rightGid, value] or null.
export function firstKernPair(face) {
  const { b, t } = face;
  if (t.kern === undefined) return null;
  const k = t.kern;
  const nTables = u16(b, k.off + 2);
  let walk = k.off + 4;
  for (let i = 0; i < nTables; i++) {
    const ver = u16(b, walk);
    const subLen = u16(b, walk + 2);
    const cov = u16(b, walk + 4);
    if (ver === 0 && (cov & 1) !== 0) {
      const nPairs = u16(b, walk + 6);
      if (nPairs > 0) {
        const row = walk + 14;
        return [u16(b, row), u16(b, row + 2), i16(b, row + 4)];
      }
    }
    walk += subLen;
  }
  return null;
}

// The loca span of one glyph: [offset, length] inside glyf.
function span(face, gid) {
  const { b, t } = face;
  const form = face.longLoca ? 4 : 2;
  const a = face.longLoca ? u32(b, t.loca.off + form * gid) : u16(b, t.loca.off + form * gid) * 2;
  const nx = face.longLoca
    ? u32(b, t.loca.off + form * (gid + 1))
    : u16(b, t.loca.off + form * (gid + 1)) * 2;
  return [a, nx - a];
}

// The outline of one glyph id: the same segment spelling graphics/font.rho
// answers (6 f64s per quad, lines as chord-midpoint quads, rings closed
// through the anchor, composites transformed p' = M*p + offset).
export function glyphPathById(face, gid, depth = 1) {
  const { b, t } = face;
  const [off, len] = span(face, gid);
  if (len === 0) return { segs: [], ringEnds: [] };
  const base = t.glyf.off + off;
  const nc = i16(b, base);
  if (nc >= 0) return simple(face, base, len, nc);
  if (nc === -1) return composite(face, base, len, depth);
  throw new Error(`glyph ${gid} contours ${nc}`);
}

function simple(face, base, len, nc) {
  const { b } = face;
  const ends = [];
  for (let i = 0; i < nc; i++) ends.push(u16(b, base + 10 + 2 * i));
  const nPts = ends[nc - 1] + 1;
  const instrLen = u16(b, base + 10 + 2 * nc);
  const flagsAt = base + 10 + 2 * nc + 2 + instrLen;
  const flags = [];
  let at = flagsAt;
  while (flags.length < nPts) {
    const f = u8(b, at);
    at += 1;
    if ((f & 0x08) !== 0) {
      const count = u8(b, at);
      at += 1;
      for (let k = 0; k < count + 1; k++) flags.push(f);
    } else {
      flags.push(f);
    }
  }
  const xs = [];
  let cur = 0;
  for (let i = 0; i < nPts; i++) {
    const f = flags[i];
    if ((f & 0x02) !== 0) {
      const d = u8(b, at);
      at += 1;
      cur += (f & 0x10) !== 0 ? d : -d;
    } else if ((f & 0x10) === 0) {
      cur += i16(b, at);
      at += 2;
    }
    xs.push(cur);
  }
  const ys = [];
  cur = 0;
  for (let i = 0; i < nPts; i++) {
    const f = flags[i];
    if ((f & 0x04) !== 0) {
      const d = u8(b, at);
      at += 1;
      cur += (f & 0x20) !== 0 ? d : -d;
    } else if ((f & 0x20) === 0) {
      cur += i16(b, at);
      at += 2;
    }
    ys.push(cur);
  }
  const on = flags.map((f) => (f & 0x01) !== 0);
  const segs = [];
  const ringEnds = [];
  let start = 0;
  for (const end of ends) {
    walkContour(xs, ys, on, start, end, segs);
    ringEnds.push(segs.length / 6);
    start = end + 1;
  }
  return { segs, ringEnds };
}

function walkContour(xs, ys, on, s, e, segs) {
  let anchor = -1;
  for (let i = s; i <= e; i++) {
    if (on[i] && anchor < 0) anchor = i;
  }
  const next = (i) => (i === e ? s : i + 1);
  const push = (x0, y0, cx, cy, x1, y1) => segs.push(x0, y0, cx, cy, x1, y1);
  if (anchor < 0) {
    const sx = (xs[e] + xs[s]) / 2;
    const sy = (ys[e] + ys[s]) / 2;
    let curx = sx;
    let cury = sy;
    for (let j = s; j <= e; j++) {
      const ex = j === e ? sx : (xs[j] + xs[j + 1]) / 2;
      const ey = j === e ? sy : (ys[j] + ys[j + 1]) / 2;
      push(curx, cury, xs[j], ys[j], ex, ey);
      curx = ex;
      cury = ey;
    }
    return;
  }
  let curx = xs[anchor];
  let cury = ys[anchor];
  let j = next(anchor);
  let done = false;
  while (!done) {
    if (on[j]) {
      // Landing on the anchor again is the ring's close (the closing
      // segment is emitted after the loop).
      if (j === anchor) {
        done = true;
      } else {
        push(curx, cury, (curx + xs[j]) / 2, (cury + ys[j]) / 2, xs[j], ys[j]);
        curx = xs[j];
        cury = ys[j];
        j = next(j);
      }
    } else {
      let ctrlx = xs[j];
      let ctrly = ys[j];
      j = next(j);
      while (!on[j]) {
        const mx = (ctrlx + xs[j]) / 2;
        const my = (ctrly + ys[j]) / 2;
        push(curx, cury, ctrlx, ctrly, mx, my);
        curx = mx;
        cury = my;
        ctrlx = xs[j];
        ctrly = ys[j];
        j = next(j);
      }
      push(curx, cury, ctrlx, ctrly, xs[j], ys[j]);
      curx = xs[j];
      cury = ys[j];
      // A chain ending at the anchor closed the ring here.
      if (j !== anchor) j = next(j);
      else done = true;
    }
  }
  if (curx !== xs[anchor] || cury !== ys[anchor]) {
    push(curx, cury, (curx + xs[anchor]) / 2, (cury + ys[anchor]) / 2, xs[anchor], ys[anchor]);
  }
}

function composite(face, base, len, depth) {
  const { b, t } = face;
  const segs = [];
  const ringEnds = [];
  let at = base + 10;
  for (;;) {
    const flags = u16(b, at);
    const comp = u16(b, at + 2);
    let dx, dy;
    if ((flags & 0x0001) !== 0) {
      dx = i16(b, at + 4);
      dy = i16(b, at + 6);
      at += 8;
    } else {
      dx = u8(b, at + 4) >= 0x80 ? u8(b, at + 4) - 0x100 : u8(b, at + 4);
      dy = u8(b, at + 5) >= 0x80 ? u8(b, at + 5) - 0x100 : u8(b, at + 5);
      at += 6;
    }
    let a = 1,
      b2 = 0,
      c = 0,
      d = 1;
    if ((flags & 0x0008) !== 0) {
      a = d = i16(b, at) / 16384;
      at += 2;
    }
    if ((flags & 0x0040) !== 0) {
      a = i16(b, at) / 16384;
      d = i16(b, at + 2) / 16384;
      at += 4;
    }
    if ((flags & 0x0080) !== 0) {
      a = i16(b, at) / 16384;
      b2 = i16(b, at + 2) / 16384;
      c = i16(b, at + 4) / 16384;
      d = i16(b, at + 6) / 16384;
      at += 8;
    }
    const sub = glyphPathById(face, comp, depth + 1);
    const done = segs.length / 6;
    for (let i = 0; i < sub.segs.length; i += 6) {
      const [x0, y0, cx, cy, x1, y1] = sub.segs.slice(i, i + 6);
      segs.push(
        a * x0 + c * y0 + dx,
        b2 * x0 + d * y0 + dy,
        a * cx + c * cy + dx,
        b2 * cx + d * cy + dy,
        a * x1 + c * y1 + dx,
        b2 * x1 + d * y1 + dy,
      );
    }
    for (const r of sub.ringEnds) ringEnds.push(r + done);
    if ((flags & 0x0020) === 0) break;
  }
  return { segs, ringEnds };
}

// The codepoint a glyph id maps from (a reverse cmap walk — the test
// needs a kerned PAIR's codepoints; the first mapping wins).
export function codepointForGlyph(face, gid) {
  const { b, t } = face;
  const c = t.cmap;
  const n = u16(b, c.off + 2);
  let best = -1;
  let bestFmt = 0;
  for (let i = 0; i < n; i++) {
    const off = u32(b, c.off + 8 + i * 8);
    const fmt = u16(b, c.off + off);
    if (fmt === 12 && bestFmt < 12) {
      best = c.off + off;
      bestFmt = 12;
    } else if (fmt === 4 && bestFmt === 0) {
      best = c.off + off;
      bestFmt = 4;
    }
  }
  if (best < 0) return undefined;
  if (bestFmt === 12) {
    const nGroups = u32(b, best + 12);
    for (let g = 0; g < nGroups; g++) {
      const rec = best + 16 + 12 * g;
      const start = u32(b, rec);
      const end = u32(b, rec + 4);
      const base = u32(b, rec + 8);
      if (gid >= base && gid < base + (end - start + 1)) return start + (gid - base);
    }
    return undefined;
  }
  const segX2 = u16(b, best + 6);
  const seg = segX2 / 2;
  const endBase = best + 14;
  const startBase = endBase + segX2 + 2;
  const deltaBase = startBase + segX2;
  const rangeBase = deltaBase + segX2;
  for (let i = 0; i < seg; i++) {
    const rangeOff = u16(b, rangeBase + 2 * i);
    const start = u16(b, startBase + 2 * i);
    const end = u16(b, endBase + 2 * i);
    if (start === 0xffff) continue;
    if (rangeOff === 0) {
      const delta = i16(b, deltaBase + 2 * i);
      if ((end + delta) & 0xffff === gid || (start + delta) & 0xffff === gid) {
        // solve: gid = (cp + delta) & 0xffff
        const cp = ((gid - delta) & 0xffff) | 0;
        if (cp >= start && cp <= end) return cp;
      }
    } else {
      for (let cpt = start; cpt <= Math.min(end, start + 200); cpt++) {
        if (u16(b, rangeBase + 2 * i + rangeOff + 2 * (cpt - start)) === gid) return cpt;
      }
    }
  }
  return undefined;
}
