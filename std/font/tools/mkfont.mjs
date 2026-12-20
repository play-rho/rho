// mkfont — a builder for the minimal, VALID sfnt (TrueType) test fixture
// the std/font suite pins against. The builder is ground truth: it emits a
// tiny legal font with a known glyph set (a quadratic triangle 'A' with an
// implied on-curve midpoint, a composite 'B' carrying a two-by-two
// component transform, a two-contour 'C' whose inner contour is a hole),
// plus a cmap (format 4, format 12, or both), format 0 pair kerning, and
// corruption switches the negative pins use (a self-referencing composite,
// a non-zero kern subtable format, truncation). The std/font driver embeds
// the base64 of the default build; tools/std-tests-tex.test.mjs recomputes the bytes
// and pins the two against each other, so the fixture can never drift from
// the builder that produced it.
//
// Every encoding law the builder implements is the OpenType spec's: the
// glyf flag bits (short/long coordinate deltas, the SAME_OR_POSITIVE
// zero-byte law), F2Dot14 component transforms, the format 4 idDelta walk,
// the format 12 group array, the short loca (offsets halved), and the kern
// format 0 pair records with their advisory searchRange fields. Checksums
// are real (per-table and the head adjustment), so the output passes
// validating readers, not just lenient ones.

// ----------------------------------------------------------- primitives --

const u8 = (v) => v & 0xff;
const u16 = (v) => v & 0xffff;
const i16 = (v) => u16(v < 0 ? v + 0x10000 : v);
const u32 = (v) => v >>> 0;

class Buf {
  constructor() {
    this.a = [];
  }
  bytes(...vs) {
    for (const v of vs) this.a.push(u8(v));
    return this;
  }
  words(...vs) {
    for (const v of vs) this.a.push(u16(v) >> 8, u16(v) & 0xff);
    return this;
  }
  longs(...vs) {
    for (const v of vs) {
      const x = u32(v);
      this.a.push((x >>> 24) & 0xff, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff);
    }
    return this;
  }
  ascii(text) {
    for (const ch of text) this.bytes(ch.charCodeAt(0));
    return this;
  }
  raw(bytes) {
    for (const v of bytes) this.a.push(v);
    return this;
  }
  toBytes() {
    return Uint8Array.from(this.a);
  }
}

/** The bytes padded with zeros to a 4-byte boundary (the sfnt table law). */
function pad4(bytes) {
  const r = bytes.length % 4;
  if (r === 0) return bytes;
  const out = new Uint8Array(bytes.length + 4 - r);
  out.set(bytes);
  return out;
}

/** The sfnt table checksum: the sum of the big-endian u32 words (the
 * final partial word zero-padded), modulo 2^32. */
function tableChecksum(bytes) {
  let sum = 0;
  const padded = pad4(bytes);
  for (let i = 0; i < padded.length; i += 4) {
    sum =
      (sum +
        u32(
          (padded[i] << 24) | (padded[i + 1] << 16) | (padded[i + 2] << 8) | padded[i + 3],
        )) >>>
      0;
  }
  return sum;
}

// -------------------------------------------------------------- glyphs --

// The glyphs, as the spec pins them: point lists (x, y, onCurve) per
// contour. gid 0 is the empty .notdef; gid 1 'A' is one contour mixing a
// plain quad, two adjacent off-curve points (the implied on-curve
// midpoint law) and a closing line; gid 2 'B' is a composite of gid 1
// under a two-by-two (x scaled 1.5, y kept) shifted +300; gid 3 'C' is
// two contours, the inner one wound opposite the outer (a hole under the
// nonzero rule).
const GLYPH_A = {
  contours: [
    [
      [100, 0, true],
      [300, 700, false],
      [500, 0, true],
      [400, 0, false],
      [300, 100, false],
      [200, 0, true],
    ],
  ],
  advance: 600,
};
const GLYPH_B = { componentOf: 1, dx: 300, dy: 0, a: 1.5, d: 1.0, advance: 800 };
const GLYPH_C = {
  contours: [
    [
      [100, 0, true],
      [300, 500, false],
      [500, 0, true],
    ],
    [
      [350, 100, true],
      [300, 180, false],
      [250, 100, true],
    ],
  ],
  advance: 600,
};

// The expected segment walk of gid 1 (the parser's pinned answer): quads
// through the implied midpoint, and the closing line spelled as the
// degenerate quad whose control point sits on the chord.
const GLYPH_A_SEGMENTS = [
  [100, 0, 300, 700, 500, 0],
  [500, 0, 400, 0, 350, 50],
  [350, 50, 300, 100, 200, 0],
  [200, 0, 150, 0, 100, 0],
];

// The expected segment walk of gid 3 'C' (two rings; the inner one is
// the hole the nonzero rule cuts out — it winds OPPOSITE the outer
// contour, the counter law real fonts render by).
const GLYPH_C_SEGMENTS = [
  [100, 0, 300, 500, 500, 0],
  [500, 0, 300, 0, 100, 0],
  [350, 100, 300, 180, 250, 100],
  [250, 100, 300, 100, 350, 100],
];

function glyphBbox(contours) {
  let xMin = Infinity,
    yMin = Infinity,
    xMax = -Infinity,
    yMax = -Infinity;
  for (const contour of contours) {
    for (const [x, y] of contour) {
      xMin = Math.min(xMin, x);
      yMin = Math.min(yMin, y);
      xMax = Math.max(xMax, x);
      yMax = Math.max(yMax, y);
    }
  }
  return { xMin, yMin, xMax, yMax };
}

/** One simple glyph record from its contours (OpenType glyf, "Simple
 * Glyph Description"): point flags under the short/long delta law, deltas
 * in point order, no REPEAT runs (legal without them).
 *
 * The delta law (glyf's flags table): X_SHORT set means the x-delta is
 * ONE byte whose sign comes from X_SAME_OR_POSITIVE (set = positive,
 * clear = negative); X_SHORT clear with the bit set means the delta is
 * zero / the same coordinate as before, no bytes; X_SHORT clear with the
 * bit clear means a two-byte signed delta. Y is the same with its own
 * bits. */
function encodeSimpleGlyph(contours) {
  const b = new Buf();
  const box = glyphBbox(contours);
  b.words(i16(contours.length), i16(box.xMin), i16(box.yMin), i16(box.xMax), i16(box.yMax));
  let at = 0;
  const ends = contours.map((c) => (at += c.length) - 1);
  b.words(...ends);
  b.words(0); // instructionLength: no instructions

  // Flags, then x deltas, then y deltas (the spec's three-pass layout).
  const flags = [];
  const xs = [];
  const ys = [];
  let px = 0;
  let py = 0;
  for (const contour of contours) {
    for (const [x, y, on] of contour) {
      const dx = x - px;
      const dy = y - py;
      px = x;
      py = y;
      let f = on ? 0x01 : 0x00;
      if (dx === 0) {
        f |= 0x10; // same as before: no bytes, no short bit
      } else if (dx > 0 && dx < 256) {
        f |= 0x02 | 0x10; // short, positive
        xs.push(u8(dx));
      } else if (dx < 0 && dx > -256) {
        f |= 0x02; // short, negative
        xs.push(u8(-dx));
      } else {
        xs.push(i16(dx) >> 8, i16(dx) & 0xff); // long, signed
      }
      if (dy === 0) {
        f |= 0x20;
      } else if (dy > 0 && dy < 256) {
        f |= 0x04 | 0x20; // short, positive
        ys.push(u8(dy));
      } else if (dy < 0 && dy > -256) {
        f |= 0x04; // short, negative
        ys.push(u8(-dy));
      } else {
        ys.push(i16(dy) >> 8, i16(dy) & 0xff);
      }
      flags.push(f);
    }
  }
  for (const f of flags) b.bytes(f);
  for (const v of xs) b.bytes(v);
  for (const v of ys) b.bytes(v);
  return b.toBytes();
}

const F2DOT14 = (v) => i16(Math.round(v * 16384));

/** One composite glyph record: every component of `components`
 * ({glyphIndex, dx, dy, a, b, c, d}), each carrying its two-by-two
 * transform (the WE_HAVE_A_TWO_BY_TWO form; a = d = 1 with b = c = 0
 * keeps the referenced glyph's own shape). */
function encodeCompositeGlyph(components, box) {
  const b = new Buf();
  b.words(i16(-1), i16(box.xMin), i16(box.yMin), i16(box.xMax), i16(box.yMax));
  for (let i = 0; i < components.length; i++) {
    const comp = components[i];
    const more = i + 1 < components.length ? 0x0020 : 0x0000;
    b.words(u16(0x0001 | 0x0002 | 0x0080 | more), u16(comp.glyphIndex)); // flags, index
    b.words(i16(comp.dx), i16(comp.dy)); // word-sized xy offsets
    b.words(F2DOT14(comp.a), F2DOT14(comp.b), F2DOT14(comp.c), F2DOT14(comp.d));
  }
  return b.toBytes();
}

// ---------------------------------------------------------------- cmap --

/** A format 4 subtable mapping `pairs` ({code, gid}) plus the mandatory
 * final 0xFFFF segment; every segment maps through idDelta. */
function encodeCmapFormat4(pairs) {
  const segs = [...pairs.map((p) => [p.code, p.gid]), [0xffff, 0]];
  const segCount = segs.length;
  let pow = 1;
  while (pow * 2 <= segCount) pow *= 2;
  const searchRange = pow * 2;
  const entrySelector = Math.round(Math.log2(pow));
  const rangeShift = segCount * 2 - searchRange;
  const b = new Buf();
  b.words(
    4,
    u16(16 + segCount * 8), // length: the seven header words plus four arrays
    0, // language
    u16(segCount * 2),
    u16(searchRange),
    u16(entrySelector),
    u16(rangeShift),
  );
  for (const [end] of segs) b.words(u16(end));
  b.words(0); // reservedPad
  for (const [start] of segs) b.words(u16(start));
  for (const [start, gid] of segs) b.words(i16(gid - start)); // idDelta
  for (const _ of segs) b.words(0); // idRangeOffset: the delta path everywhere
  return b.toBytes();
}

/** A format 12 (segments groups) subtable over the same pairs. */
function encodeCmapFormat12(pairs) {
  const b = new Buf();
  b.words(12, 0); // format, reserved
  b.longs(u32(16 + pairs.length * 12)); // length
  b.longs(0); // language
  b.longs(u32(pairs.length)); // nGroups
  for (const p of pairs) b.longs(u32(p.code), u32(p.code), u32(p.gid));
  return b.toBytes();
}

function encodeCmap(fmt4Pairs, fmt12Pairs) {
  const records = [];
  if (fmt4Pairs !== undefined) {
    records.push({ platform: 3, encoding: 1, bytes: encodeCmapFormat4(fmt4Pairs) });
  }
  if (fmt12Pairs !== undefined) {
    records.push({ platform: 3, encoding: 10, bytes: encodeCmapFormat12(fmt12Pairs) });
  }
  let offset = 4 + records.length * 8;
  for (const rec of records) {
    rec.offset = offset;
    offset += rec.bytes.length;
  }
  const b = new Buf();
  b.words(0, u16(records.length));
  for (const rec of records) {
    b.words(u16(rec.platform), u16(rec.encoding));
    b.longs(u32(rec.offset));
  }
  for (const rec of records) b.raw(rec.bytes);
  return b.toBytes();
}

// ---------------------------------------------------------------- kern --

/** A format 0 kern subtable (subtable version 0, coverage 0x0001
 * horizontal) over `pairs` ([left, right, value] glyph pairs). */
function encodeKernSubtable0(pairs) {
  let pow = 1;
  while (pow * 2 <= pairs.length) pow *= 2;
  const searchRange = pow * 6;
  const entrySelector = Math.round(Math.log2(pow));
  const rangeShift = pairs.length * 6 - searchRange;
  const b = new Buf();
  b.words(0, u16(14 + pairs.length * 6), 0x0001); // version 0 == format 0
  b.words(u16(pairs.length), u16(searchRange), u16(entrySelector), u16(rangeShift));
  for (const [l, r, v] of pairs) b.words(u16(l), u16(r), i16(v));
  return b.toBytes();
}

function encodeKern(pairs, subtableVersion = 0) {
  const sub = encodeKernSubtable0(pairs);
  if (subtableVersion !== 0) {
    // The subtable's own version field (bytes 0..1) IS its format.
    sub[0] = u16(subtableVersion) >> 8;
    sub[1] = u16(subtableVersion) & 0xff;
  }
  const b = new Buf();
  b.words(0, 1); // header version 0, one subtable
  b.raw(sub);
  return b.toBytes();
}

// ---------------------------------------------------------- head et al --

function encodeHead(unitsPerEm, indexToLocFormat, box) {
  const b = new Buf();
  b.longs(0x00010000, 0x00010000, 0, 0x5f0f4cf5); // version, revision, adjust, magic
  b.words(0x000b, u16(unitsPerEm)); // flags, unitsPerEm
  b.longs(0, 0, 0, 0); // created, modified (LONGDATETIME, zeroed)
  b.words(i16(box.xMin), i16(box.yMin), i16(box.xMax), i16(box.yMax));
  b.words(0, 8, 2, i16(indexToLocFormat), 0); // macStyle, PPEM, direction, loca, glyphDataFormat
  return b.toBytes();
}

function encodeHhea(asc, desc, gap, advanceWidthMax, numHMetrics) {
  const b = new Buf();
  b.longs(0x00010000); // version
  b.words(i16(asc), i16(desc), i16(gap)); // the line metric trio
  b.words(u16(advanceWidthMax));
  // min sidebearings and extent (3), the caret trio (3), four reserved
  // words, the metric data format — all legal zeros.
  b.words(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  b.words(u16(numHMetrics));
  return b.toBytes();
}

function encodeMaxp(numGlyphs) {
  const b = new Buf();
  b.longs(0x00010000); // version 1.0
  b.words(u16(numGlyphs));
  // maxPoints, maxContours, maxCompositePoints, maxCompositeContours,
  // maxZones, maxTwilightPoints, maxStorage, maxFunctionDefs,
  // maxInstructionDefs, maxStackElements, maxSizeOfInstructions,
  // maxComponentElements, maxComponentDepth — 13 words. The limits cover
  // every glyph the fixture carries (6 points, 2 contours, a composite of
  // one component): readers enforce them.
  b.words(16, 2, 16, 2, 2, 16, 0, 0, 0, 64, 0, 1, 1);
  return b.toBytes();
}

function encodeHmtx(advances) {
  const b = new Buf();
  for (const adv of advances) b.words(u16(adv), 0); // advanceWidth, lsb
  return b.toBytes();
}

function encodeLoca(offsets, longForm) {
  const b = new Buf();
  if (longForm) {
    for (const off of offsets) b.longs(u32(off));
  } else {
    for (const off of offsets) b.words(u16(off / 2));
  }
  return b.toBytes();
}

// -------------------------------------------------------------- build --

/**
 * Build the fixture font (a Uint8Array). Options:
 *   cmap          — "fmt4" (default), "fmt12", or "both".
 *   kern          — false drops the kern table.
 *   kernPairs     — replaces the default [[1,2,-100],[3,3,-25]].
 *   kernFormat    — the subtable version (format) field; anything but 0
 *                   is the hostile table the refusal pin uses.
 *   compositeLoop — glyph 2's component references glyph 2 itself.
 *   truncate      — drop the final N bytes.
 */
export function buildFont(options = {}) {
  const cmapMode = options.cmap ?? "fmt4";
  const kernPairs = options.kernPairs ?? [
    [1, 2, -100],
    [3, 3, -25],
  ];
  const pairs = Object.entries({ 65: 1, 66: 2, 67: 3 }).map(([code, gid]) => ({
    code: Number(code),
    gid,
  }));

  const glyphs = [
    null, // gid 0: the empty .notdef
    encodeSimpleGlyph(GLYPH_A.contours),
    options.compositeLoop
      ? encodeCompositeGlyph(
          [{ glyphIndex: 2, dx: 300, dy: 0, a: 1.0, b: 0, c: 0, d: 1.0 }],
          { xMin: 400, yMin: 0, xMax: 900, yMax: 700 },
        )
      : encodeCompositeGlyph(
          [
            {
              glyphIndex: GLYPH_B.componentOf,
              dx: GLYPH_B.dx,
              dy: GLYPH_B.dy,
              a: GLYPH_B.a,
              b: 0,
              c: 0,
              d: GLYPH_B.d,
            },
          ],
          glyphBbox(GLYPH_A.contours.map((c) => c.map(([x, y]) => [x * 1.5 + 300, y]))),
        ),
    encodeSimpleGlyph(GLYPH_C.contours),
  ];

  // The glyf table, each record padded to 4, and its short loca.
  const glyf = new Buf();
  const locaOffsets = [0];
  for (const g of glyphs) {
    if (g === null) {
      locaOffsets.push(locaOffsets[locaOffsets.length - 1]);
      continue;
    }
    glyf.raw(pad4(g));
    locaOffsets.push(glyf.a.length);
  }
  const glyfBytes = glyf.toBytes();
  const locaBytes = encodeLoca(locaOffsets, options.longLoca === true);

  const tables = new Map([
    ["glyf", glyfBytes],
    ["loca", locaBytes],
    ["head", encodeHead(1000, options.longLoca ? 1 : 0, { xMin: 100, yMin: 0, xMax: 1050, yMax: 700 })],
    ["hhea", encodeHhea(800, -200, 100, 800, 4)],
    ["maxp", encodeMaxp(4)],
    ["hmtx", encodeHmtx([600, GLYPH_A.advance, GLYPH_B.advance, GLYPH_C.advance])],
    [
      "cmap",
      encodeCmap(
        cmapMode === "fmt12" ? undefined : pairs,
        cmapMode === "fmt4" ? undefined : pairs,
      ),
    ],
  ]);
  if (options.kern !== false) {
    tables.set("kern", encodeKern(kernPairs, options.kernFormat ?? 0));
  }

  // The directory (tags sorted — the spec's law) and the tables behind it,
  // each 4-aligned.
  const names = [...tables.keys()].sort();
  const numTables = names.length;
  let pow = 1;
  while (pow * 2 <= numTables) pow *= 2;
  const header = new Buf();
  header.longs(0x00010000); // sfntVersion 1.0
  header.words(u16(numTables), u16(pow * 16), u16(Math.round(Math.log2(pow))), u16(numTables * 16 - pow * 16));
  const dir = new Buf();
  const offsets = new Map();
  let at = 12 + numTables * 16;
  for (const name of names) {
    offsets.set(name, at);
    at += pad4(tables.get(name)).length;
    dir.ascii(name);
    dir.longs(tableChecksum(tables.get(name)), u32(offsets.get(name)), u32(tables.get(name).length));
  }
  const body = new Buf();
  for (const name of names) body.raw(pad4(tables.get(name)));

  const out = new Uint8Array(at);
  out.set(header.toBytes(), 0);
  out.set(dir.toBytes(), 12);
  out.set(body.toBytes(), 12 + numTables * 16);

  // The head adjustment: the whole-file checksum (adjustment zeroed) must
  // equal 0xB1B0AFBA - checksum mod 2^32; the field sits at head+8.
  const headAt = offsets.get("head");
  let sum = 0;
  for (let i = 0; i < out.length; i += 4) {
    const b0 = out[i];
    const b1 = i + 1 < out.length ? out[i + 1] : 0;
    const b2 = i + 2 < out.length ? out[i + 2] : 0;
    const b3 = i + 3 < out.length ? out[i + 3] : 0;
    sum = (sum + u32((b0 << 24) | (b1 << 16) | (b2 << 8) | b3)) >>> 0;
  }
  const adjustment = u32(0xb1b0afba - sum);
  out[headAt + 8] = (adjustment >>> 24) & 0xff;
  out[headAt + 9] = (adjustment >>> 16) & 0xff;
  out[headAt + 10] = (adjustment >>> 8) & 0xff;
  out[headAt + 11] = adjustment & 0xff;

  if (options.truncate !== undefined) {
    return out.subarray(0, out.length - options.truncate);
  }
  return out;
}

/** The fixture's ground truth, the same object every test computes its
 * expectations from: metrics, advances, the cmap, the expected segment
 * walks of the 'A' and 'C' glyphs, the composite's transform, the kern
 * pairs. */
export function fontSpec() {
  return {
    unitsPerEm: 1000,
    ascender: 800,
    descender: -200,
    lineGap: 100,
    numGlyphs: 4,
    advances: [600, 600, 800, 600],
    cmap: { 65: 1, 66: 2, 67: 3 },
    glyphASegments: GLYPH_A_SEGMENTS,
    glyphCSegments: GLYPH_C_SEGMENTS,
    glyphB: { ...GLYPH_B, segments: GLYPH_A_SEGMENTS.map(seg => seg.map((v, i) => (i % 2 === 0 ? v * GLYPH_B.a + GLYPH_B.dx : v))) },
    kernPairs: [
      [1, 2, -100],
      [3, 3, -25],
    ],
  };
}

// ------------------------------------------------------------- to b64 --

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
export function toBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[b0 >> 2];
    out += B64[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? B64[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytes.length ? B64[b2 & 63] : "=";
  }
  return out;
}

// Running the file prints the default fixture's base64 (the text pasted
// into std/tests/font_api.rho) and its byte length.
if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const bytes = buildFont();
  console.log(toBase64(bytes));
  console.error(`bytes=${bytes.length}`);
}
