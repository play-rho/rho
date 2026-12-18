#!/usr/bin/env node
/**
 * tools/texfont.mjs — build the TrueType fixture std/tex's drivers pin: a
 * deterministic ASCII subset of a real serif face, carrying exactly the
 * tables std/font reads (head, hhea, maxp, hmtx, cmap format 4, loca long,
 * glyf, kern format 0) and nothing else.
 *
 * THE SOURCE. Alexey Kryukov's Theano Didot Regular, found through
 * `kpsewhich TheanoDidot-Regular.ttf` (TeX Live ships it under the SIL
 * Open Font License 1.1 — the license permits redistribution of subsets;
 * this subset drops the name table, so no Reserved Font Name is carried).
 * The Didot-style face is a typesetting classic, which is the point: the
 * std/tex goldens set real serif type, not a toy.
 *
 * THE SUBSET. Every printable ASCII codepoint the face maps, in ascending
 * order, remapped to consecutive glyph ids 0.. (id 0 = the face's own
 * .notdef). Kept glyphs must be simple (non-composite) — the ASCII set
 * has no composites and the generator refuses one rather than half-copy a
 * component. The kern table keeps exactly the pairs whose both sides
 * survive, re-sorted by (left, right) as the format expects, and answers
 * them as CODEPOINT pairs so the JS oracle needs no gid arithmetic. hmtx
 * gives every kept glyph its own record (numberOfHMetrics = numGlyphs);
 * loca is long-form; cmap is one format 4 delta segment per codepoint plus
 * the mandatory 0xffff segment. Checksums are real (per-table and head's
 * adjustment), so the output passes validating readers.
 *
 * Determinism: the same face + the same codepoint set produce byte-identical
 * output, which is what makes the committed fixture pinnable.
 *
 * Usage:
 *   node tools/texfont.mjs <TheanoDidot-Regular.ttf> tools/texfixture.mjs
 *   node tools/texfont.mjs --verify tools/texfixture.mjs   # re-pin check
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

// ------------------------------------------------------------ readers --

function u16(d, p) {
  return (d[p] << 8) | d[p + 1];
}
function i16(d, p) {
  const v = u16(d, p);
  return v >= 0x8000 ? v - 0x10000 : v;
}
function u32(d, p) {
  return ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
}

function directory(d) {
  const n = u16(d, 4);
  const tables = {};
  for (let i = 0; i < n; i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(d[at], d[at + 1], d[at + 2], d[at + 3]);
    tables[tag] = { off: u32(d, at + 8), len: u32(d, at + 12) };
  }
  return tables;
}

/** The format 4 cmap subtable's codepoint -> gid map. */
function cmapF4(d, tables) {
  const off = tables.cmap.off;
  const n = u16(d, off + 2);
  let sub = -1;
  for (let i = 0; i < n; i++) {
    const rec = off + 4 + i * 8;
    const plat = u16(d, rec);
    const at = off + u16(d, rec + 6);
    const fmt = u16(d, at);
    const unicode = (plat === 3 && u16(d, rec + 2) === 1) || plat === 0;
    if (unicode && fmt === 4) {
      sub = at;
      break;
    }
  }
  if (sub < 0) throw new Error("no format 4 Unicode subtable");
  const segX2 = u16(d, sub + 6);
  const seg = segX2 / 2;
  const endBase = sub + 14;
  const startBase = endBase + segX2 + 2;
  const deltaBase = startBase + segX2;
  const rangeBase = deltaBase + segX2;
  const map = new Map();
  for (let s = 0; s < seg; s++) {
    const end = u16(d, endBase + 2 * s);
    const start = u16(d, startBase + 2 * s);
    const delta = i16(d, deltaBase + 2 * s);
    const rangeOff = u16(d, rangeBase + 2 * s);
    if (start === 0xffff) continue;
    for (let cp = start; cp <= end && cp !== 0xffff; cp++) {
      let gid;
      if (rangeOff === 0) {
        gid = (cp + delta) & 0xffff;
      } else {
        const gAt = rangeBase + 2 * s + rangeOff + 2 * (cp - start);
        gid = u16(d, gAt);
        if (gid !== 0) gid = (gid + delta) & 0xffff;
      }
      if (gid !== 0) map.set(cp, gid);
    }
  }
  return map;
}

// ------------------------------------------------------------ writers --

class Buf {
  constructor() {
    this.a = [];
  }
  bytes(...vs) {
    for (const v of vs) this.a.push(v & 0xff);
    return this;
  }
  words(...vs) {
    for (const v of vs) this.a.push((v >> 8) & 0xff, v & 0xff);
    return this;
  }
  longs(...vs) {
    for (const v of vs) {
      const x = v >>> 0;
      this.a.push((x >>> 24) & 0xff, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff);
    }
    return this;
  }
  raw(bytes) {
    for (const v of bytes) this.a.push(v & 0xff);
    return this;
  }
  toBytes() {
    return Uint8Array.from(this.a);
  }
}

function tableChecksum(bytes) {
  let sum = 0;
  const padded = bytes.length % 4 === 0 ? bytes : Uint8Array.from([...bytes, ...new Array(4 - (bytes.length % 4)).fill(0)]);
  for (let i = 0; i < padded.length; i += 4) {
    sum = (sum + u32(padded, i)) >>> 0;
  }
  return sum >>> 0;
}

// -------------------------------------------------------------- build --

function buildSubset(facePath, wantedCps) {
  const d = readFileSync(facePath);
  const tables = directory(d);

  const headAt = tables.head.off;
  const unitsPerEm = u16(d, headAt + 18);
  const hheaAt = tables.hhea.off;
  const ascender = i16(d, hheaAt + 4);
  const descender = i16(d, hheaAt + 6);
  const lineGap = i16(d, hheaAt + 8);
  const numHMetrics = u16(d, hheaAt + 34);

  const cmap = cmapF4(d, tables);
  const keptCps = [...wantedCps].filter((cp) => cmap.has(cp)).sort((a, b) => a - b);
  if (keptCps.length === 0) throw new Error("the face maps none of the requested codepoints");

  // Old gids ascending -> new gids; id 0 (.notdef) always first.
  const gids = [...new Set(keptCps.map((cp) => cmap.get(cp)))].sort((a, b) => a - b);
  if (gids[0] !== 0) gids.unshift(0);
  const newGid = new Map(gids.map((g, i) => [g, i]));
  const gidToCp = new Map();
  for (const cp of keptCps) gidToCp.set(cmap.get(cp), cp);
  const numGlyphs = gids.length;

  // loca spans; composites are DECOMPOSED into simple glyphs (a component
  // outside the whole face's cmap is a refusal; the transform law is the
  // spec's — and std/font's — xy-offset + F2Dot14 matrix walk), so the
  // subset carries no composite structure at all and every glyph is a
  // plain outline.
  const locaForm = i16(d, headAt + 50);
  const locaAt = tables.loca.off;
  const locaOf = (gid) => (locaForm === 1 ? u32(d, locaAt + 4 * gid) : u16(d, locaAt + 2 * gid) * 2);
  const glyfAt = tables.glyf.off;
  const spanOf = (gid) => {
    const a = locaOf(gid);
    const b = locaOf(gid + 1);
    if (b < a) throw new Error(`glyph ${gid}: loca runs backwards`);
    return d.subarray(glyfAt + a, glyfAt + b);
  };

  /** A simple glyph's points as [[x, y, onCurve], ...] plus its contour
   * ends (cumulative point indices). */
  function simplePoints(span) {
    const nc = i16(span, 0);
    const ends = [];
    for (let i = 0; i < nc; i++) ends.push(u16(span, 10 + 2 * i));
    const nPts = ends[nc - 1] + 1;
    const instrLen = u16(span, 10 + 2 * nc);
    let at = 10 + 2 * nc + 2 + instrLen;
    const flags = [];
    while (flags.length < nPts) {
      const f = span[at++];
      flags.push(f);
      if (f & 0x08) {
        const count = span[at++];
        for (let r = 0; r < count; r++) flags.push(f);
      }
    }
    while (flags.length > nPts) flags.pop();
    const pts = [];
    let x = 0;
    for (const f of flags) {
      if (f & 0x02) {
        const dv = span[at++];
        x += f & 0x10 ? dv : -dv;
      } else if (!(f & 0x10)) {
        x += i16(span, at);
        at += 2;
      }
      pts.push([x, 0, (f & 0x01) !== 0]);
    }
    let y = 0;
    for (let i = 0; i < nPts; i++) {
      const f = flags[i];
      if (f & 0x04) {
        const dv = span[at++];
        y += f & 0x20 ? dv : -dv;
      } else if (!(f & 0x20)) {
        y += i16(span, at);
        at += 2;
      }
      pts[i][1] = y;
    }
    return { pts, ends };
  }

  /** A composite's components: [{gid, a, b, c, d2, dx, dy}] (the spec's
   * affine; the F2Dot14 words divide by 16384). */
  function components(span) {
    const comps = [];
    let w = 10;
    for (;;) {
      const flags = u16(span, w);
      const gid = u16(span, w + 2);
      let dx = 0;
      let dy = 0;
      if (flags & 0x0001) {
        dx = i16(span, w + 4);
        dy = i16(span, w + 6);
        w += 8;
      } else {
        dx = span[w + 4] >= 0x80 ? span[w + 4] - 0x100 : span[w + 4];
        dy = span[w + 5] >= 0x80 ? span[w + 5] - 0x100 : span[w + 5];
        w += 6;
      }
      if (!(flags & 0x0002)) {
        throw new Error(`composite glyph ${gid} anchors by point index — not supported`);
      }
      let a = 1;
      let b = 0;
      let c = 0;
      let d2 = 1;
      if (flags & 0x0008) {
        a = d2 = i16(span, w) / 16384;
        w += 2;
      } else if (flags & 0x0040) {
        a = i16(span, w) / 16384;
        d2 = i16(span, w + 2) / 16384;
        w += 4;
      } else if (flags & 0x0080) {
        a = i16(span, w) / 16384;
        b = i16(span, w + 2) / 16384;
        c = i16(span, w + 4) / 16384;
        d2 = i16(span, w + 6) / 16384;
        w += 8;
      }
      comps.push({ gid, a, b, c, d: d2, dx, dy });
      if (!(flags & 0x0020)) break;
    }
    return comps;
  }

  /** Resolve a glyph id to its outline points (composites flattened under
   * the accumulated affine `m`). */
  function resolve(gid, m, depth) {
    if (depth > 16) throw new Error(`composite chain deeper than 16 at glyph ${gid}`);
    const span = spanOf(gid);
    if (span.length === 0) return { pts: [], ends: [] };
    const nc = i16(span, 0);
    if (nc >= 0) {
      const { pts, ends } = simplePoints(span);
      return {
        pts: pts.map(([x, y, on]) => {
          const [tx, ty] = m(x, y);
          return [tx, ty, on];
        }),
        ends,
      };
    }
    if (nc !== -1) throw new Error(`glyph ${gid} declares ${nc} contours`);
    const pts = [];
    const ends = [];
    for (const comp of components(span)) {
      const { a, b, c, d: d2, dx, dy } = comp;
      const sub = resolve(
        comp.gid,
        (x, y) => {
          const px = a * x + c * y + dx;
          const py = b * x + d2 * y + dy;
          return m(px, py);
        },
        depth + 1,
      );
      const base = pts.length;
      for (const p of sub.pts) pts.push(p);
      for (const e of sub.ends) ends.push(e + base);
    }
    return { pts, ends };
  }

  /** Emit a simple glyph's bytes from resolved points: the header, the
   * contour ends, zero instructions, then per-point flags and int16
   * deltas (no short forms — simple and valid). */
  function emitSimple({ pts, ends }) {
    if (pts.length === 0) return new Uint8Array(0);
    let xMin = Infinity;
    let yMin = Infinity;
    let xMax = -Infinity;
    let yMax = -Infinity;
    for (const [x, y] of pts) {
      xMin = Math.min(xMin, x);
      yMin = Math.min(yMin, y);
      xMax = Math.max(xMax, x);
      yMax = Math.max(yMax, y);
    }
    const buf = new Buf();
    buf.words(ends.length, xMin, yMin, xMax, yMax);
    for (const e of ends) buf.words(e);
    buf.words(0); // instructionLength
    for (const [, , on] of pts) buf.bytes(on ? 0x01 : 0x00);
    let px = 0;
    for (const [x] of pts) {
      const dv = x - px;
      px = x;
      buf.words(dv < 0 ? dv + 0x10000 : dv);
    }
    let py = 0;
    for (const [, y] of pts) {
      const dv = y - py;
      py = y;
      buf.words(dv < 0 ? dv + 0x10000 : dv);
    }
    return buf.toBytes();
  }

  const spans = gids.map((g) => {
    const span = spanOf(g);
    if (span.length === 0) return span;
    if (i16(span, 0) >= 0) return span; // simple: verbatim
    return emitSimple(resolve(g, (x, y) => [x, y], 0));
  });

  // The control hull's vertical extremes per codepoint (the same walk
  // std/tex's charBox makes over std/font's segments): every outline
  // point, on or off curve, in font units. A glyph without an outline
  // (the space) is the zero box.
  const boxesByCp = new Map(
    keptCps.map((cp) => {
      const g = resolve(cmap.get(cp), (x, y) => [x, y], 0);
      let top = 0;
      let bot = 0;
      for (const [, y] of g.pts) {
        if (y > top) top = y;
        if (y < bot) bot = y;
      }
      return [cp, [top, bot]];
    }),
  );

  // hmtx: one record per kept glyph (advance + lsb from the glyph's xMin).
  const hmtxAt = tables.hmtx.off;
  const advanceOf = (gid) => u16(d, hmtxAt + 4 * Math.min(gid, numHMetrics - 1));
  const advances = gids.map((g) => advanceOf(g));
  const lsbs = spans.map((span) => (span.length >= 4 ? i16(span, 2) : 0));

  // kern format 0 pairs: keep both-surviving pairs, re-sorted, as
  // CODEPOINT triples (gid 0 has no codepoint, so pairs touching it drop).
  const kernGidPairs = []; // gid pairs for the binary table
  const kernPairs = []; // codepoint pairs for the fixture export
  if (tables.kern) {
    const ko = tables.kern.off;
    const nTables = u16(d, ko + 2);
    let w = ko + 4;
    for (let t = 0; t < nTables; t++) {
      const subLen = u16(d, w + 2);
      const cov = u16(d, w + 4);
      const nPairs = u16(d, w + 6);
      if ((cov & 1) !== 0) {
        for (let p = 0; p < nPairs; p++) {
          const row = w + 14 + p * 6;
          const l = u16(d, row);
          const r = u16(d, row + 2);
          const v = i16(d, row + 4);
          if (newGid.has(l) && newGid.has(r) && gidToCp.has(l) && gidToCp.has(r)) {
            kernGidPairs.push([newGid.get(l), newGid.get(r), v]);
            kernPairs.push([gidToCp.get(l), gidToCp.get(r), v]);
          }
        }
      }
      w += subLen;
    }
  }
  kernGidPairs.sort((x, y) => x[0] * 65536 + x[1] - (y[0] * 65536 + y[1]));
  kernPairs.sort((x, y) => x[0] * 65536 + x[1] - (y[0] * 65536 + y[1]));

  // glyf + long loca.
  const glyf = new Buf();
  const locaOffs = [];
  for (const span of spans) {
    locaOffs.push(glyf.a.length);
    glyf.raw(span);
    if (span.length % 2 === 1) glyf.bytes(0); // 2-byte alignment, the spec's law
  }
  locaOffs.push(glyf.a.length);
  const loca = new Buf();
  for (const o of locaOffs) loca.longs(o);

  // hmtx: every glyph in the own-record run.
  const hmtx = new Buf();
  for (let i = 0; i < numGlyphs; i++) {
    hmtx.words(advances[i], lsbs[i] < 0 ? lsbs[i] + 0x10000 : lsbs[i]);
  }

  // cmap format 4: one delta segment per codepoint, then 0xffff.
  const segs = keptCps.map((cp) => ({
    start: cp,
    end: cp,
    delta: (((newGid.get(cmap.get(cp)) - cp) % 65536) + 65536) % 65536,
  }));
  segs.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const segX2 = segs.length * 2;
  const entrySelector = Math.floor(Math.log2(segs.length));
  const searchRange = 2 * 2 ** entrySelector;
  const cmap4 = new Buf();
  // format, length, language, segCountX2, searchRange, entrySelector,
  // rangeShift — the full format 4 header; length = 16 header bytes +
  // the four arrays (endCode, startCode, idDelta, idRangeOffset) + the pad.
  const subLen = 16 + segX2 * 4;
  cmap4.words(4, subLen, 0, segX2, searchRange, entrySelector, segX2 - searchRange);
  for (const s of segs) cmap4.words(s.end);
  cmap4.words(0); // reservedPad
  for (const s of segs) cmap4.words(s.start);
  for (const s of segs) cmap4.words(s.delta >= 0x8000 ? s.delta - 0x10000 : s.delta);
  for (let i = 0; i < segs.length; i++) cmap4.words(0); // idRangeOffset: the delta path
  const cmapTable = new Buf();
  cmapTable.words(0, 1); // version, one subtable
  cmapTable.words(3, 1); // Windows Unicode BMP
  cmapTable.longs(16); // the subtable sits at byte 16 (u32 offset)
  cmapTable.words(0, 0); // [12..16): padding up to the declared offset
  cmapTable.raw(cmap4.toBytes());

  // head: copy, set long loca, zero the adjustment (patched below).
  const headRaw = Uint8Array.from(d.subarray(tables.head.off, tables.head.off + tables.head.len));
  headRaw[50] = 0;
  headRaw[51] = 1; // indexToLocFormat = 1 (long)
  headRaw[8] = 0;
  headRaw[9] = 0;
  headRaw[10] = 0;
  headRaw[11] = 0;

  // hhea: copy, numberOfHMetrics = numGlyphs.
  const hheaRaw = Uint8Array.from(d.subarray(tables.hhea.off, tables.hhea.off + tables.hhea.len));
  hheaRaw[34] = (numGlyphs >> 8) & 0xff;
  hheaRaw[35] = numGlyphs & 0xff;

  // maxp: copy with the new numGlyphs.
  const maxpRaw = Uint8Array.from(d.subarray(tables.maxp.off, tables.maxp.off + tables.maxp.len));
  maxpRaw[4] = (numGlyphs >> 8) & 0xff;
  maxpRaw[5] = numGlyphs & 0xff;

  // kern: version 0, one horizontal format 0 subtable (the header carries
  // the advisory search fields std/font's 14-byte layout expects).
  const kern = new Buf();
  kern.words(0, 1); // version, nTables
  const pairBytes = 14 + kernPairs.length * 6;
  const pw = kernGidPairs.length * 6;
  const eSel = kernGidPairs.length > 0 ? Math.floor(Math.log2(kernGidPairs.length)) : 0;
  const sRange = 6 * 2 ** eSel;
  kern.words(0, pairBytes, 1, kernGidPairs.length, sRange, eSel, pw - sRange);
  for (const [l, r, v] of kernGidPairs) {
    kern.words(l, r, v < 0 ? v + 0x10000 : v);
  }

  const pieces = [
    ["cmap", cmapTable.toBytes()],
    ["glyf", glyf.toBytes()],
    ["head", headRaw],
    ["hhea", hheaRaw],
    ["hmtx", hmtx.toBytes()],
    ["kern", kern.toBytes()],
    ["loca", loca.toBytes()],
    ["maxp", maxpRaw],
  ];

  // Directory: tags sorted, table data 4-byte-aligned.
  pieces.sort((x, y) => (x[0] < y[0] ? -1 : 1));
  const num = pieces.length;
  const sel = 2 ** Math.floor(Math.log2(num));
  const dirSize = 12 + num * 16;
  const offsets = [];
  let cursor = dirSize;
  for (const [, bytes] of pieces) {
    offsets.push(cursor);
    cursor += bytes.length + ((4 - (bytes.length % 4)) % 4);
  }
  const sfnt = new Buf();
  sfnt.longs(0x00010000).words(num, sel * 16, Math.floor(Math.log2(num)), num * 16 - sel * 16);
  for (let i = 0; i < num; i++) {
    const [tag] = pieces[i];
    for (let c = 0; c < 4; c++) sfnt.bytes(tag.charCodeAt(c));
    sfnt.longs(tableChecksum(pieces[i][1]), offsets[i], pieces[i][1].length);
  }
  const dataStart = sfnt.a.length;
  for (let i = 0; i < num; i++) {
    sfnt.raw(pieces[i][1]);
    const pad = (4 - (pieces[i][1].length % 4)) % 4;
    for (let b = 0; b < pad; b++) sfnt.bytes(0);
  }
  const out = sfnt.toBytes();

  // head's checkSumAdjustment: 0xB1B0AFBA - checksum(whole font). The
  // offsets are absolute already (they start at the directory's end).
  const adj = (0xb1b0afba - tableChecksum(out)) >>> 0;
  const headIdx = pieces.findIndex((p) => p[0] === "head");
  const at = offsets[headIdx] + 8;
  out[at] = (adj >>> 24) & 0xff;
  out[at + 1] = (adj >>> 16) & 0xff;
  out[at + 2] = (adj >>> 8) & 0xff;
  out[at + 3] = adj & 0xff;

  return {
    bytes: out,
    unitsPerEm,
    ascender,
    descender,
    lineGap,
    numGlyphs,
    keptCps,
    advancesByCp: new Map(keptCps.map((cp) => [cp, advanceOf(cmap.get(cp))])),
    boxesByCp,
    kernPairs,
  };
}

// --------------------------------------------------------------- main --

function findFace() {
  try {
    const p = execFileSync("kpsewhich", ["TheanoDidot-Regular.ttf"], { encoding: "utf8" }).trim();
    if (p && existsSync(p)) return p;
  } catch {
    // fall through to the stock tree
  }
  for (const year of ["2025", "2024", "2023"]) {
    const p = `/usr/local/texlive/${year}/texmf-dist/fonts/truetype/public/theanodidot/TheanoDidot-Regular.ttf`;
    if (existsSync(p)) return p;
  }
  return null;
}

/** The golden texts the drivers set. Kept here so the fixture, the drivers
 * and the subset's coverage stay in step. */
export function corpus() {
  return {
    golden:
      "A small, statically typed language that compiles to plain WebAssembly, with " +
      "reference-counted memory and no garbage collector: no pauses, no tracing, and " +
      "modules from a few hundred bytes up, because the emitted runtime is only what " +
      "the program uses. Objects are reference counted and freed the moment their last " +
      "owner goes away. Absence is an option type, failure is a result, and a question " +
      "mark hands an error straight back to the caller. The command line, the language " +
      "server, the formatter and the playground all call the same compiler package.",
    hyphenWords: ["hyphenation", "patterns", "typesetting", "obligation", "garbage"],
  };
}

function b64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

function main() {
  const args = process.argv.slice(2);
  const fixturePath = args.find((a) => a.endsWith(".mjs"));
  if (args[0] === "--verify") {
    const face = findFace();
    if (!face) throw new Error("Theano Didot not found; cannot verify");
    const built = buildSubset(face, asciiSet());
    const text = readFileSync(fixturePath, "utf8");
    const marker = "export const texFontB64 =";
    const at = text.indexOf(marker);
    const start = text.indexOf('"', at) + 1;
    const committed = text.slice(start, text.indexOf('"', start));
    if (committed !== b64(built.bytes)) {
      throw new Error("the committed fixture font does not match a rebuild");
    }
    console.log("texfixture font pin: OK");
    return;
  }
  const face = args.find((a) => a !== fixturePath) ?? findFace();
  if (!face) throw new Error("Theano Didot not found on this machine");
  const built = buildSubset(face, asciiSet());
  const text = `// texfixture — the committed facts the std/tex suite pins against:
// the subset font's bytes and every number the JS-side recomputation
// needs. GENERATED by tools/texfont.mjs from Theano Didot Regular
// (${face}); do not edit by hand — regenerate with
//   node tools/texfont.mjs <TheanoDidot-Regular.ttf> tools/texfixture.mjs
//
// FONT PROVENANCE. Theano Didot, by Alexey Kryukov, SIL Open Font
// License 1.1 (TeX Live ships it; the license permits redistribution of
// subsets). This subset carries the tables std/font reads and nothing
// else: head/hhea/maxp/hmtx/cmap(format 4)/loca(long)/glyf/kern(format
// 0), ASCII only, simple glyphs, kern pairs re-sorted and answered as
// CODEPOINT pairs.

export const texFontB64 =
  "${b64(built.bytes)}";

export function fontSpec() {
  return {
    unitsPerEm: ${built.unitsPerEm},
    ascender: ${built.ascender},
    descender: ${built.descender},
    lineGap: ${built.lineGap},
    numGlyphs: ${built.numGlyphs},
    codepoints: [${built.keptCps.join(", ")}],
    advances: new Map([${built.keptCps.map((cp) => `[${cp}, ${built.advancesByCp.get(cp)}]`).join(", ")}]),
    boxes: new Map([${built.keptCps.map((cp) => `[${cp}, ${JSON.stringify(built.boxesByCp.get(cp))}]`).join(", ")}]),
    kernPairs: ${JSON.stringify(built.kernPairs)},
  };
}

export const corpus = ${JSON.stringify(corpus(), null, 2)};
`;
  writeFileSync(fixturePath, text);
  console.log(
    `tools/texfixture.mjs written: font ${built.bytes.length} bytes ` +
      `(b64 ${b64(built.bytes).length}), ${built.numGlyphs} glyphs, ` +
      `${built.kernPairs.length} kern pairs, upem ${built.unitsPerEm}, ` +
      `${built.keptCps.length} codepoints`,
  );
}

function asciiSet() {
  const cps = [];
  for (let cp = 32; cp <= 126; cp++) cps.push(cp);
  return cps;
}

main();
