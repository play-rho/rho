// the document pipeline: font (the parse/oracle/kerning laws and the
// real system fonts when present), pdf (the write/extract twins and
// the external validators), tex (the golden corpus, the layout laws)
// and the hyphen edges. The shared drivers and oracles live in
// tools/std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildFont, fontSpec, toBase64 } from "../tools/fonttools/mkfont.mjs";
import { texFontB64, fontSpec as texSpec, corpus as texCorpus } from "./texfixture.mjs";
import { jsHyphenate } from "./tex-patterns.mjs";
import {
  advance as oracleAdvance,
  codepointForGlyph,
  firstKernPair,
  glyphIndex,
  glyphPathById as oraclePath,
  kernValue,
  parseFace,
} from "../tools/fonttools/fontoracle.mjs";
import {
  bytesText,
  crc32 as oracleCrc32,
  drawTextOps,
  externalValidators,
  glyphOps,
  opText,
  parsePdf,
  pdftotextExtract,
  qpdfCheck,
  writePdfTwin,
} from "./pdf-oracle.mjs";
import { gatedDescribe, root, testsDir, runDriver, driverLines, rhoFloat } from "./std-test-shared.mjs";

// ------------------------------------------------------------ graphics/font --


// The font fixture's segment records as one text run (the driver's
// segLine spelling; every coordinate is a float under the fmt_float law).
function segsText(segs) {
  return segs.map((q) => q.map((c) => rhoFloat(c)).join(",")).join(" ");
}

// The real fonts the local machine pins graphics/font against. The files are
// Apple system fonts and are NOT committed; a machine without one skips
// its leg and CI stays green — on a stock macOS host every leg runs and
// pins against the independent oracle below.
const REAL_FONTS = [
  {
    path: "/System/Library/Fonts/Supplemental/Arial Narrow.ttf",
    note: "short loca, format 4 cmap, format 0 kern",
    cps: [65, 97, 103, 233, 8721],
    kern: true,
  },
  {
    path: "/System/Library/Fonts/Geneva.ttf",
    note: "long loca, format 12 cmap, no kern",
    cps: [65, 97, 103, 233, 8721],
    kern: false,
  },
];

// The rho driver a real-font leg runs: the font embedded as base64, the
// face header, the 16px metrics, an optional kern line (the first kern
// pair's codepoints plus a surely-unmapped pair), and one line per
// probed codepoint (advance, segment count, ring count, the coordinate
// checksum summed in the driver's order).
function realFontDriver(b64, cps, withKern) {
  const probes = cps.map((cp) => `  probe(face, ${cp});`).join("\n");
  const kernFn = withKern
    ? '\n\nfn kernLine(face: font.Face) -> string {\n  "kern ${face.kern(32, 36)} miss=${face.kern(129300, 129301)}"\n}'
    : "";
  const kernCall = withKern ? '\n  println(kernLine(face));' : "";
  return (
    'import "graphics/font";\nimport "std/base64";\n\nfn main() -> i32 {\n' +
    '  match base64.decode("' + b64 + '") {\n' +
    "    Err(e) => {\n" +
    '      println("b64 err ${e.msg}");\n      return 1;\n    },\n' +
    "    Ok(data) => {\n" +
    "      match font.faceNew(data) {\n" +
    "        Err(e) => {\n" +
    '          println("face err ${font.errMsg(e)}");\n          return 1;\n    },\n' +
    "        Ok(face) => {\n" +
    '          println("face glyphs=${face.numGlyphs} upem=${face.unitsPerEm} asc=${face.ascender} desc=${face.descender} gap=${face.lineGap}");\n' +
    "          let m = face.metrics(16.0);\n" +
    '          println("m16 asc=${m.asc} desc=${m.desc} adv=${m.adv}");' +
    kernCall + "\n" + probes + "\n" +
    "        },\n      }\n    },\n  }\n  0\n}\n\n" +
    "fn probe(face: font.Face, cp: i32) {\n" +
    "  match face.glyphPath(cp) {\n" +
    "    Err(e) => {\n" +
    '      println("cp=${cp} err ${font.errMsg(e)}");\n' +
    "    },\n" +
    "    Ok(p) => {\n" +
    "      let mut sum = 0.0;\n" +
    "      let mut i = 0;\n" +
    "      while i < p.segs.len() {\n" +
    "        sum += p.segs[i];\n" +
    "        i += 1;\n" +
    "      }\n" +
    '      println("cp=${cp} adv=${face.advance(cp)} segs=${p.segCount()} rings=${p.ringEnds.len()} sum=${sum}");\n' +
    "    },\n  }\n}" +
    kernFn + "\n"
  );
}

// The oracle's expected stdout for the same driver (the JS twin).
function realFontExpected(face, cps, withKern) {
  const lines = [];
  lines.push(
    `face glyphs=${face.numGlyphs} upem=${face.unitsPerEm} asc=${face.ascender} desc=${face.descender} gap=${face.lineGap}`,
  );
  const s16 = 16 / face.unitsPerEm;
  lines.push(
    `m16 asc=${rhoFloat(face.ascender * s16)} desc=${rhoFloat(face.descender * s16)} adv=${rhoFloat((face.ascender - face.descender + face.lineGap) * s16)}`,
  );
  if (withKern) {
    const pair = firstKernPair(face);
    const lc = pair ? codepointForGlyph(face, pair[0]) : undefined;
    const rc = pair ? codepointForGlyph(face, pair[1]) : undefined;
    const value =
      pair && lc !== undefined && rc !== undefined ? kernValue(face, pair[0], pair[1]) : 0;
    lines.push(`kern ${rhoFloat(value)} miss=0.0`);
  }
  for (const cp of cps) {
    const gid = glyphIndex(face, cp);
    if (gid < 0) {
      lines.push(`cp=${cp} err U+${cp} maps to no glyph in the cmap`);
      continue;
    }
    const p = oraclePath(face, gid);
    let sum = 0;
    for (const v of p.segs) sum += v;
    lines.push(
      `cp=${cp} adv=${rhoFloat(oracleAdvance(face, cp))} segs=${p.segs.length / 6} rings=${p.ringEnds.length} sum=${rhoFloat(sum)}`,
    );
  }
  lines.push("");
  return lines;
}

gatedDescribe("graphics/font", () => {
  it("pins the fixture's faces, metrics, advances, kern, outlines, the fill chain and the pointed errors", async () => {
    const out = await driverLines("font_api.rho");
    const spec = fontSpec();
    const scale12 = 12 / spec.unitsPerEm;
    const scale40 = 40 / spec.unitsPerEm;
    const [pair1, pair2] = spec.kernPairs;
    assert.deepEqual(out.split("\n"), [
      `face glyphs=${spec.numGlyphs} upem=${spec.unitsPerEm} asc=${spec.ascender} desc=${spec.descender} gap=${spec.lineGap} longLoca=false`,
      `m12 asc=${rhoFloat(spec.ascender * scale12)} desc=${rhoFloat(spec.descender * scale12)} adv=${rhoFloat((spec.ascender - spec.descender + spec.lineGap) * scale12)}`,
      `m40 asc=${rhoFloat(spec.ascender * scale40)} desc=${rhoFloat(spec.descender * scale40)} adv=${rhoFloat((spec.ascender - spec.descender + spec.lineGap) * scale40)}`,
      `adv A=${rhoFloat(spec.advances[1])} B=${rhoFloat(spec.advances[2])} C=${rhoFloat(spec.advances[3])} z=0.0 cp0=0.0`,
      `kern AB=${rhoFloat(pair1[2])} BA=0.0 CC=${rhoFloat(pair2[2])} ZZ=0.0`,
      `A segs=${spec.glyphASegments.length} rings=1: ${segsText(spec.glyphASegments)}`,
      `B segs=${spec.glyphB.segments.length} rings=1: ${segsText(spec.glyphB.segments)}`,
      `C segs=${spec.glyphCSegments.length} rings=2: ${segsText(spec.glyphCSegments)}`,
      // The chain's painted count is the fill's own scanline answer; the
      // recount is the driver's pixel walk, and the probes pin the hole
      // cut (nonzero rule over opposite windings) and the underside
      // painted.
      "fill painted=638 recount=638 body=255,10,10 hole=0,0,0 under=255,10,10",
      // The identity chain: pathPoly is pathPolyT
      // under the identity map — the same polygon both ways — and the
      // flattener's tolerance guard refuses a non-positive tol.
      "polyid pts=82 same=true",
      "poly0 err tolerance must be positive and finite",
      "z err U+90 maps to no glyph in the cmap",
      "notdef segs=0",
      "gid99 err glyph 99 lies outside numGlyphs 4",
      "long longLoca=true",
      `longA segs=${spec.glyphASegments.length} rings=1: ${segsText(spec.glyphASegments)}`,
      `longB segs=${spec.glyphB.segments.length} rings=1: ${segsText(spec.glyphB.segments)}`,
      "f12 adv A=600.0 z=0.0 kernAB=-100.0",
      `f12A segs=${spec.glyphASegments.length} rings=1: ${segsText(spec.glyphASegments)}`,
      "f12z err U+90 maps to no glyph in the cmap",
      "",
    ]);
  });

  it("the fixture pin: the driver's embedded base64 is the builder's exact output", () => {
    const src = readFileSync(join(testsDir, "font_api.rho"), "utf8");
    const literal = (marker) => {
      const at = src.indexOf(marker);
      const start = src.indexOf('"', at) + 1;
      return src.slice(start, src.indexOf('"', start));
    };
    assert.equal(literal("fn fontB64()"), toBase64(buildFont()));
    assert.equal(literal("fn fontLongB64()"), toBase64(buildFont({ longLoca: true })));
    assert.equal(literal("fn fontFmt12B64()"), toBase64(buildFont({ cmap: "fmt12" })));
  });

  for (const font of REAL_FONTS) {
    it(`real font (${font.note}): parses identically to the JS oracle`, async function () {
      if (!existsSync(font.path)) {
        // The system fonts are not committed; a machine without them
        // skips. On a stock macOS host every leg runs and pins. The
        // return matters: this.skip() marks the test skipped but does
        // not stop its body, and the read below would throw ENOENT on
        // a Linux runner (the CI red of run 51932678926's node 26 leg).
        return this.skip();
      }
      const bytes = readFileSync(font.path);
      const face = parseFace(bytes);
      const pair = firstKernPair(face);
      const kernOk =
        font.kern &&
        pair !== null &&
        codepointForGlyph(face, pair[0]) !== undefined &&
        codepointForGlyph(face, pair[1]) !== undefined;
      const driver = realFontDriver(bytes.toString("base64"), font.cps, kernOk);
      const out = await runDriver(driver, join(testsDir, "font_real_gen.rho"));
      assert.deepEqual(out.split("\n"), realFontExpected(face, font.cps, kernOk));
    });
  }
});

// ---------------------------------------------------------- graphics/pdf --

// The pdf fixture glyphs, as the pdf-oracle's glyphOps twin takes them:
// codepoint -> { segments (six numbers per quad), rings (each contour's
// cumulative END segment index), advance, kern } — the fontSpec's own
// numbers (tools/fonttools/mkfont.mjs, the ground truth graphics/font pins), so the
// glyph walks below are recomputed, never hand-copied.
function pdfFixtureGlyphs() {
  const spec = fontSpec();
  const pairs = new Map(spec.kernPairs.map(([l, r, v]) => [`${l},${r}`, v]));
  const glyph = (cp, segments, rings) => {
    const gid = spec.cmap[cp];
    return {
      segments,
      rings,
      advance: spec.advances[gid],
      kern: (right) => pairs.get(`${gid},${spec.cmap[right]}`) ?? 0,
    };
  };
  return {
    unitsPerEm: spec.unitsPerEm,
    map: new Map([
      [65, glyph(65, spec.glyphASegments, [spec.glyphASegments.length])],
      [66, glyph(66, spec.glyphB.segments, [spec.glyphB.segments.length])],
      [67, glyph(67, spec.glyphCSegments, [2, spec.glyphCSegments.length])],
    ]),
  };
}

gatedDescribe("graphics/pdf", () => {
  // The builder doc's page 0 vector walk, in emission order (the full
  // operator set: w, RG, m, l, c, h, rg, re with the -0 snap and the
  // rounding edges, f, S).
  const RED = [255, 0, 0];
  const NAVY = [0, 0, 128];
  const build0 = [
    opText("w", 2.5),
    opText("RG", ...RED),
    opText("m", 10.5, 20.25),
    opText("l", 30.0, 40.0),
    opText("c", 1.0, 2.0, 3.0, 4.0, 5.0, 6.0),
    opText("h"),
    opText("rg", ...NAVY),
    opText("re", -0.0004, 1234.56789, 5.0, 0.125),
    opText("f"),
    opText("S"),
  ].join("");
  // The two base-14 text blocks (the escape walk: parens, the backslash,
  // é as octal 351, the tab as octal 011 — every document byte ASCII).
  const buildTexts =
    drawTextOps(72.0, 720.0, 18.0, "Hello, PDF!") +
    drawTextOps(1.5, 2.5, 12.0, "a(b)\\cé\t");
  // The embedded-glyph page: the huge-coordinate edge (a quadrillion
  // points spells in full, 0.0005 rounds ties-away to 0.001, no exponent
  // notation anywhere), then the tol-1e9 walk (every chord already inside
  // the tolerance: each segment emits its endpoint) and the working-tol
  // walk, both over "AB" with the fixture's kern.
  const glyphs = pdfFixtureGlyphs();
  const huge = opText("m", 1e15, 0.0005);
  const hugeLine = huge.trimEnd();
  const walkBig = glyphOps({ x: 10.0, y: 50.0, size: 12.0, tol: 1e9, unitsPerEm: glyphs.unitsPerEm, text: "AB", glyphs: glyphs.map });
  const walkFine = glyphOps({ x: 10.0, y: 50.0, size: 12.0, tol: 0.25, unitsPerEm: glyphs.unitsPerEm, text: "AB", glyphs: glyphs.map });
  const page1 = huge + walkBig + walkFine;

  it("pins the builder law, the vector set's emission, the escape walk, the glyph walks and every pointed refusal", async () => {
    const out = await driverLines("pdf_api.rho");
    const lines = out.split("\n");
    // The head through the refusals, every line literal (the messages are
    // the unit's own voices; the ERROR LAW pins their pos payload).
    const head = [
      "new count=0",
      "add ok page=0 count=1",
      "w0 err page width must be finite and positive pos=0",
      "hneg err page height must be finite and positive pos=1",
      "wnan err page width must be finite and positive pos=0",
      "hinf err page height must be finite and positive pos=1",
      "count2=1",
      "idx err page 7 does not exist (0..1) pos=7",
      "idxcontent err page -1 does not exist (0..1) pos=-1",
    ];
    // The vector walk: page 0's content, one twin line per operator.
    const vectorLines = build0.split("\n").filter((l) => l.length > 0);
    // The non-finite guards, one per argument ordinal.
    const guards = [
      "nanx err x must be finite pos=0",
      "nany err y must be finite pos=1",
      "nanc err coordinate 5 must be finite pos=5",
      "nanw err coordinate 3 must be finite pos=3",
      "negw err line width must be finite and non-negative pos=0",
    ];
    // The two base-14 text blocks, then the pointed BadText/guards.
    const textLines = buildTexts.split("\n").filter((l) => l.length > 0);
    const textGuards = [
      "astral err codepoint above U+00FF at 1 — the base-14 path spells Latin-1; drawTextGlyphs renders honestly pos=1",
      "size0 err size must be finite and positive pos=2",
      "sizenan err x must be finite pos=0",
    ];
    // The glyph page: the huge m, then the tol-1e9 walk line by line.
    const glyphLines = [hugeLine, ...walkBig.split("\n").filter((l) => l.length > 0)];
    // The working-tol walk pinned by its line count and checksum (the
    // full content: huge m + both walks), recomputed through the twin.
    const walkLineCount = page1.split("\n").length - 1;
    const walkCrc = oracleCrc32(Buffer.from(page1, "latin1"));
    assert.deepEqual(
      lines.slice(0, head.length + vectorLines.length + guards.length + textLines.length + textGuards.length + 1 + glyphLines.length + 1),
      [
        ...head,
        ...vectorLines,
        ...guards,
        ...textLines,
        ...textGuards,
        "gpage ok page=1",
        ...glyphLines,
        `ab lines=${walkLineCount} crc=${walkCrc}`,
      ],
      "the builder/vector/text/glyph emission must match the oracle twin line for line",
    );
    // The glyph refusals: the unmapped codepoints at the codepoint, the
    // tol/x/size guards at their ordinals.
    const at = head.length + vectorLines.length + guards.length + textLines.length + textGuards.length + 1 + glyphLines.length + 1;
    assert.deepEqual(lines.slice(at, at + 5), [
      "gAZ err U+90: U+90 maps to no glyph in the cmap pos=90",
      "gsp err U+32: U+32 maps to no glyph in the cmap pos=32",
      "gtol err tol must be finite and positive pos=3",
      "gx err x must be finite pos=0",
      "gsize err size must be finite and positive pos=2",
    ]);
  });

  it("writes byte-exact documents: the empty doc pinned in full, the three-page layout by length and checksum", async () => {
    const out = await driverLines("pdf_api.rho");
    // The empty document: the driver prints its bytes whole, and the twin
    // must spell every one of them.
    const first = out.indexOf("%PDF-1.4\n");
    const emptyBlock = out.slice(first, out.indexOf("%%EOF\n", first) + 6);
    const emptyText = bytesText(writePdfTwin([]));
    assert.equal(emptyBlock, emptyText, "the empty document must write the twin's exact bytes");
    const emptyBytes = Uint8Array.from(emptyBlock, (ch) => ch.charCodeAt(0));
    // The oracle's parser reads it back: header, xref offsets byte-exact,
    // trailer, the zero-page tree.
    const emptyParsed = parsePdf(emptyBytes);
    assert.equal(emptyParsed.pages, 0);
    assert.equal(emptyParsed.objects, 3);
    // Determinism: the same document, the same bytes.
    assert.match(out, /\ndet=true\n/);
    // The three-page document: length + checksum against the twin, then
    // the parser holds it to the layout law and qpdf (when present)
    // structural-checks the same bytes the checksum vouches for.
    const three = writePdfTwin([
      { w: 100, h: 200, ops: "" },
      { w: 300, h: 400, ops: "" },
      { w: 500, h: 600, ops: "" },
    ]);
    assert.match(out, new RegExp(`\\nthree bytes=${three.length} crc=${oracleCrc32(three)}\\n`));
    const threeParsed = parsePdf(three, {
      pages: [
        { w: 100, h: 200, ops: "" },
        { w: 300, h: 400, ops: "" },
        { w: 500, h: 600, ops: "" },
      ],
    });
    assert.equal(threeParsed.pages, 3);
    assert.equal(threeParsed.objects, 9);
    assert.match(out, /\nlaw=true objects=9\n/, "the driver's own xref walk must hold");
    const tools = externalValidators();
    if (tools.qpdf) {
      const report = qpdfCheck(three, "three-page document");
      assert.match(report, /No syntax or stream encoding errors/, "qpdf must clear the three-page document");
    }
    // The degenerate empty document is valid here but below qpdf's own
    // bar (it refuses a file with no pages at all), so the external gate
    // does not run on it — the parser above is its gate.
  });

  it("the oracle document: two content-bearing pages, byte-exact against the twin, parsed back, qpdf-cleared, text-extracted", async () => {
    const out = await driverLines("pdf_api.rho");
    // The demo pages, recomputed through the twin (page 0: stroked frame,
    // filled curve, two quick-text lines; page 1: the fixture's glyphs as
    // honest outlines plus one quick-text line).
    const demo0 =
      opText("RG", ...RED) +
      opText("w", 1.5) +
      opText("re", 72.0, 700.0, 200.0, 40.0) +
      opText("m", 90.0, 300.0) +
      opText("c", 120.0, 340.0, 150.0, 260.0, 180.0, 300.0) +
      opText("h") +
      opText("rg", ...NAVY) +
      opText("f") +
      opText("S") +
      drawTextOps(72.0, 760.0, 18.0, "Rho writes PDFs") +
      drawTextOps(72.0, 680.0, 12.0, "paths above, text below");
    const demo1 =
      opText("rg", ...RED) +
      glyphOps({ x: 10.0, y: 50.0, size: 12.0, tol: 1e9, unitsPerEm: glyphs.unitsPerEm, text: "AC", glyphs: glyphs.map }) +
      drawTextOps(10.0, 20.0, 8.0, "tiny");
    const demoPages = [
      { w: 612, h: 792, ops: demo0 },
      { w: 200, h: 100, ops: demo1 },
    ];
    const demoText = bytesText(writePdfTwin(demoPages));
    // The stdout carries the whole document: byte-for-byte or the pin
    // fails. (The empty doc's print above also contains "%PDF-1.4", so
    // search from the demo's own MediaBox signature on.)
    const start = out.lastIndexOf(demoText);
    assert.ok(start >= 0, "the demo document's bytes must appear verbatim in the stdout");
    const demoBytes = Uint8Array.from(demoText, (ch) => ch.charCodeAt(0));
    assert.equal(demoText.length, 1347, "the demo document's length");
    // The oracle's parser: every xref offset, every /Length, every
    // MediaBox, every content stream against the spec — and the operator
    // table over both streams.
    const demoParsed = parsePdf(demoBytes, { pages: demoPages });
    assert.equal(demoParsed.pages, 2);
    assert.equal(demoParsed.objects, 7);
    // The external gates, when the machine carries them.
    const tools = externalValidators();
    if (tools.qpdf) {
      const report = qpdfCheck(demoBytes, "demo document");
      assert.match(report, /No syntax or stream encoding errors/, "qpdf must clear the demo document");
    }
    if (tools.pdftotext) {
      const text = pdftotextExtract(demoBytes, "demo document");
      // The quick text extracts; the glyph outlines — paths, not text —
      // must not. That asymmetry is TWO TEXTS made visible.
      for (const want of ["Rho writes PDFs", "paths above, text below", "tiny"]) {
        assert.ok(text.includes(want), `pdftotext must extract '${want}'`);
      }
      assert.ok(!text.includes("AC"), "the glyph-outline text must not extract");
    }
  });
});
// The graphics/design pin: the unit's whole law driver pinned line for line
// (the same stdout the claimcheck design probes pin), with the blend
// triple recomputed on the JS side — the same integer model the image
// pin's twins run. THE PAINT LAW: color = blendChannel(B(dst, src),
// dst.c, ea), alpha = blendChannel(255, dst.a, ea); the mode steps are
// the unit's THE BLENDS table (multiply floors the byte product,
// screen runs 255's complement, overlay pegs on the backdrop with the
// midpoint clamp, difference the absolute distance).
// ------------------------------------------------------------ graphics/tex --

// The typesetting kernel's JS twins. The font facts come from the
// committed fixture (tools/texfixture.mjs: the subset's advances, hull
// boxes and kern pairs), the patterns from the committed rho unit (the
// blob, bucket ends and exception tokens read back from
// graphics/hyphen.rho), and every law below is the same integer
// arithmetic graphics/tex runs:
//   - badness (tex.web's integer-exact walk, the abs law included),
//   - the assembly (space factor, pair kerns, discs at the pattern
//     points, the tail's parfill glue and eject),
//   - the Knuth-Plass dynamic program (four fitness classes, the exact
//     demerits, the deactivation law) and its fact-pass replay,
//   - the word-level greedy first-fit foil (this suite's own
//     reference, discretionary-blind exactly like the driver's),
//   - the placement walk (glue_set ratios, the interline law, page
//     flow), recomputed to the point.

const TEX_SP = 65536;
const jsSpOf = (pts) => {
  const v = pts * TEX_SP;
  const fl = Math.floor(v);
  return v - fl >= 0.5 ? fl + 1 : fl;
};
const jsScaledBy = (sizePts, upem, units) => {
  const v = (units * sizePts * TEX_SP) / upem;
  const fl = Math.floor(v);
  return v - fl >= 0.5 ? fl + 1 : fl;
};

// tex.web's badness: 0 with no excess, inf_bad when the stretch or
// shrink is gone, r = |t|*297/s (truncated) capped past 1290, else
// (r^3 + 131072) / 262144.
function jsBadness(t, s) {
  if (t === 0) return 0;
  if (s <= 0) return 10000;
  const r = Math.trunc(((t > 0 ? t : -t) * 297) / s);
  if (r > 1290) return 10000;
  return Math.trunc((r * r * r + 131072) / 262144);
}

function texFacts() {
  const spec = texSpec();
  const scale = (units) => jsScaledBy(10.0, spec.unitsPerEm, units);
  const box = new Map();
  for (const [cp, adv] of spec.advances) {
    const [top, bot] = spec.boxes.get(cp);
    box.set(cp, [
      adv > 0 ? scale(adv) : 0,
      top > 0 ? scale(top) : 0,
      bot < 0 ? scale(-bot) : 0,
    ]);
  }
  const font = {
    upem: spec.unitsPerEm,
    asc: jsSpOf((spec.ascender * 10) / spec.unitsPerEm),
    desc: jsSpOf((spec.descender * 10) / spec.unitsPerEm),
    spaceW: scale(spec.advances.get(32)),
    hyphenW: scale(spec.advances.get(45)),
    hyphenCp: 45,
    box,
    kern: new Map(spec.kernPairs.map(([a, b, v]) => [`${a},${b}`, v])),
  };
  font.spaceStretch = Math.trunc(font.spaceW / 2);
  font.spaceShrink = Math.trunc(font.spaceW / 3);
  font.extraSpace = Math.trunc(font.spaceW / 3);
  return { spec, scale, box, font };
}

const jsTypeset = (font, measurePts, pagePts) => ({
  font,
  measure: jsSpOf(measurePts),
  pageHeight: jsSpOf(pagePts),
  parindent: jsSpOf(18),
  leading: jsSpOf(12),
  topSkip: jsSpOf(10),
  parskipW: 0,
  parskipStretch: jsSpOf(1),
  tolerance: 10000,
  linePen: 10,
  hyphenPen: 50,
  exHyphenPen: 50,
  adjDem: 10000,
  dblHyphDem: 10000,
  finalHyphDem: 5000,
  emergency: 0,
});

const jsSfOf = (c) =>
  c === 46 || c === 33 || c === 63 ? 3000 : c === 58 || c === 59 ? 1500 : c === 44 ? 1250 : 1000;

// The assembly: the parindent box, kerned words with their discs, the
// space-factor glue, then the prohibitive penalty, parfill glue, eject.
function jsParaOf(t, text, hyphenate) {
  const nodes = [];
  const push = (k, a, b, c, d, e, f) => nodes.push(k, a, b, c, d, e, f);
  push(5, t.parindent, 0, 0, 0, 0, 0);
  const cps = [];
  for (const ch of text) cps.push(ch.codePointAt(0));
  const n = cps.length;
  const f = t.font;
  const pushWord = (word) => {
    const wchars = [...word].map((c) => c.codePointAt(0));
    const m = wchars.length;
    const breaks = f.hyphenW > 0 ? hyphenate(word) : [];
    let bi = 0;
    let i = 0;
    while (i < m) {
      const c = wchars[i];
      while (bi < breaks.length && breaks[bi] === i) {
        if (c !== 45) {
          push(4, f.hyphenCp, f.box.get(f.hyphenCp)[0], 0, 0, 0, 0);
        }
        bi += 1;
      }
      const [w, h, d] = f.box.get(c);
      push(0, c, w, h, d, 0, 0);
      if (c === 45 && w > 0) {
        push(3, t.exHyphenPen, 1, 0, 0, 0, 0);
      }
      i += 1;
      if (i < m) {
        const nk = wchars[i];
        const kUnits = f.kern.get(`${c},${nk}`);
        if (kUnits !== undefined && kUnits !== 0.0) {
          const amt = jsScaledBy(10.0, f.upem, kUnits);
          if (amt !== 0) push(2, amt, 0, 0, 0, 0, 0);
        }
      }
    }
  };
  let wordStart = 0;
  let prevSf = 1000;
  let haveWord = false;
  let i = 0;
  while (i <= n) {
    const atSpace = i === n || cps[i] === 32;
    if (atSpace) {
      if (haveWord) {
        pushWord(text.slice(wordStart, i));
        const sf = prevSf;
        let w = f.spaceW;
        if (sf >= 2000) w += f.extraSpace;
        const stretch = Math.trunc((f.spaceStretch * sf) / 1000);
        const shrink = Math.trunc((f.spaceShrink * 1000) / sf);
        push(1, w, stretch, 0, shrink, 0, 1);
        haveWord = false;
      }
      wordStart = i + 1;
    } else {
      if (!haveWord) {
        haveWord = true;
        wordStart = i;
      }
      prevSf = jsSfOf(cps[i]);
    }
    i += 1;
  }
  push(3, 10000, 0, 0, 0, 0, 0);
  push(1, 0, 1, 1, 0, 0, 2);
  push(3, -10000, 0, 0, 0, 0, 0);
  return nodes;
}

const fld = (nodes, i, k) => nodes[i * 7 + k];

// The unbroken-path contribution (a disc contributes its replacement).
function jsWalkAdd(wk, nodes, i) {
  const kind = fld(nodes, i, 0);
  if (kind === 1) {
    const st = fld(nodes, i, 2);
    const order = fld(nodes, i, 3);
    return {
      w: wk.w + fld(nodes, i, 1),
      s0: order === 0 ? wk.s0 + st : wk.s0,
      s1: order === 1 ? wk.s1 + st : wk.s1,
      s2: order === 2 ? wk.s2 + st : wk.s2,
      s3: order === 3 ? wk.s3 + st : wk.s3,
      k: wk.k + fld(nodes, i, 4),
    };
  }
  if (kind === 0) return { ...wk, w: wk.w + fld(nodes, i, 2) };
  if (kind === 5 || kind === 2) return { ...wk, w: wk.w + fld(nodes, i, 1) };
  if (kind === 4) return { ...wk, w: wk.w + fld(nodes, i, 3) };
  return wk;
}

const zeroWalk = () => ({ w: 0, s0: 0, s1: 0, s2: 0, s3: 0, k: 0 });

// The legality law (tex.web's precedes_break).
function jsBreakable(nodes, i, prevKind) {
  const kind = fld(nodes, i, 0);
  if (kind === 1) return prevKind === 0 || prevKind === 5 || prevKind === 4;
  if (kind === 3) return fld(nodes, i, 1) < 10000;
  if (kind === 4) return true;
  return false;
}

// One DP pass at one emergency setting; answers the champion chain
// (break node indices in order) or [] when every candidate died.
function jsDpPass(t, nodes, emergency, lastResort) {
  const n = nodes.length / 7 - 1;
  const actives = [
    { idx: -1, snap: zeroWalk(), dem: 0, fit: 2, hyph: false, prev: -1, dead: false },
  ];
  let running = zeroWalk();
  let prevKind = -1;
  let i = 0;
  while (i <= n) {
    const kind = fld(nodes, i, 0);
    if (jsBreakable(nodes, i, prevKind)) {
      const pi =
        kind === 3 ? fld(nodes, i, 1) : kind === 4 ? t.hyphenPen : 0;
      const thisHyph = kind === 4 ? true : kind === 3 && fld(nodes, i, 2) === 1;
      const preW = kind === 4 ? fld(nodes, i, 2) : 0;
      const minD = [-1, -1, -1, -1];
      const bestA = [-1, -1, -1, -1];
      let live = 0;
      for (let a = 0; a < actives.length; a++) {
        const r = actives[a];
        if (r.dead) continue;
        live += 1;
        const lineW = running.w - r.snap.w + preW;
        const lineS0 = running.s0 - r.snap.s0;
        const lineS1 = running.s1 - r.snap.s1;
        const lineS2 = running.s2 - r.snap.s2;
        const lineS3 = running.s3 - r.snap.s3;
        const short = t.measure - lineW;
        let infeasible = false;
        let b = 0;
        let fit = 2;
        if (short > 0) {
          if (lineS1 > 0 || lineS2 > 0 || lineS3 > 0) {
            b = 0;
            fit = 2;
          } else {
            b = jsBadness(short, lineS0 + emergency);
            fit = b > 99 ? 0 : b > 12 ? 1 : 2;
          }
        } else {
          const over2 = -short;
          if (over2 > running.k - r.snap.k) {
            infeasible = true;
            b = 10001;
            fit = 3;
          } else {
            b = jsBadness(over2, running.k - r.snap.k);
            fit = b > 12 ? 3 : 2;
          }
        }
        if (infeasible && lastResort) {
          if (minD[3] === -1) {
            minD[3] = r.dem;
            bestA[3] = a;
          }
        } else if (infeasible) {
          actives[a].dead = true;
          live -= 1;
        } else if (b <= t.tolerance) {
          let d = t.linePen + b;
          if (Math.abs(d) >= 10000) {
            d = 100000000;
          } else {
            d = d * d;
          }
          if (pi !== 0) {
            if (pi > 0) d += pi * pi;
            else if (pi > -10000) d -= pi * pi;
          }
          if (thisHyph && r.hyph) {
            if (i < n) d += t.dblHyphDem;
            else d += t.finalHyphDem;
          }
          if (Math.abs(fit - r.fit) > 1) d += t.adjDem;
          const total = r.dem + d;
          if (minD[fit] === -1 || total < minD[fit]) {
            minD[fit] = total;
            bestA[fit] = a;
          }
        }
      }
      // One active per improved fitness class; the snapshot joins the
      // breaking node's own numbers to the stream.
      for (let fit = 0; fit < 4; fit++) {
        if (minD[fit] >= 0) {
          let snap = running;
          if (kind === 1) {
            const st = fld(nodes, i, 2);
            const order = fld(nodes, i, 3);
            snap = {
              w: running.w + fld(nodes, i, 1),
              s0: order === 0 ? running.s0 + st : running.s0,
              s1: running.s1,
              s2: running.s2,
              s3: running.s3,
              k: running.k + fld(nodes, i, 4),
            };
          } else if (kind === 2) {
            snap = { ...running, w: running.w + fld(nodes, i, 1) };
          } else if (kind === 4) {
            snap = { ...running, w: running.w + fld(nodes, i, 3) - fld(nodes, i, 4) };
          }
          actives.push({
            idx: i,
            snap,
            dem: minD[fit],
            fit,
            hyph: thisHyph,
            prev: bestA[fit],
            dead: false,
          });
        }
      }
      if (kind === 3 && fld(nodes, i, 1) === -10000) {
        let best = -1;
        let bestDem = 0;
        for (let a2 = 0; a2 < actives.length; a2++) {
          const r = actives[a2];
          if (!r.dead && r.idx === i) {
            if (best < 0 || r.dem < bestDem) {
              best = a2;
              bestDem = r.dem;
            }
          }
        }
        if (best >= 0) {
          const chain = [];
          let cur = best;
          while (cur >= 0) {
            const r = actives[cur];
            if (r.idx >= 0) chain.push(r.idx);
            cur = r.prev;
          }
          chain.reverse();
          return chain;
        }
        return [];
      }
      if (live === 0) return [];
    }
    running = jsWalkAdd(running, nodes, i);
    prevKind = kind;
    i += 1;
  }
  return [];
}

// The per-line facts replayed along the chosen breaks (the same walk
// layout makes, so the pinned badness is the placed line's).
function jsBreakPara(t, nodes) {
  let chain = jsDpPass(t, nodes, 0, false);
  if (chain.length === 0 && t.emergency > 0) chain = jsDpPass(t, nodes, t.emergency, false);
  if (chain.length === 0) chain = jsDpPass(t, nodes, 0, true);
  const at = [];
  const bad = [];
  const dem = [];
  const over = [];
  let total = 0;
  let start = 0;
  let prevHyph = false;
  for (const step of chain) {
    const kind = fld(nodes, step, 0);
    const preW = kind === 4 ? fld(nodes, step, 2) : 0;
    let wk = { w: preW, s0: 0, s1: 0, s2: 0, s3: 0, k: 0 };
    let i = start > 0 ? start + 1 : 0;
    while (i < step) {
      if (fld(nodes, i, 0) === 4) {
        wk = { ...wk, w: wk.w + fld(nodes, i, 3) };
      } else {
        wk = jsWalkAdd(zeroWalk(), nodes, i) .w ? wk : wk;
        const c = jsWalkAdd({ w: 0, s0: 0, s1: 0, s2: 0, s3: 0, k: 0 }, nodes, i);
        wk = {
          w: wk.w + c.w,
          s0: wk.s0 + c.s0,
          s1: wk.s1 + c.s1,
          s2: wk.s2 + c.s2,
          s3: wk.s3 + c.s3,
          k: wk.k + c.k,
        };
      }
      i += 1;
    }
    const short = t.measure - wk.w;
    let b = 0;
    let isOver = 0;
    if (short > 0) {
      b = wk.s1 > 0 || wk.s2 > 0 || wk.s3 > 0 ? 0 : jsBadness(short, wk.s0);
    } else if (-short > wk.k) {
      b = 10001;
      isOver = 1;
    } else {
      b = jsBadness(-short, wk.k);
    }
    const pi = kind === 3 ? fld(nodes, step, 1) : kind === 4 ? t.hyphenPen : 0;
    let d = t.linePen + b;
    if (Math.abs(d) >= 10000) {
      d = 100000000;
    } else {
      d = d * d;
    }
    if (pi !== 0) {
      if (pi > 0) d += pi * pi;
      else if (pi > -10000) d -= pi * pi;
    }
    const thisHyph = kind === 4 ? true : kind === 3 && fld(nodes, step, 2) === 1;
    if (thisHyph && prevHyph) d += t.dblHyphDem;
    at.push(step);
    bad.push(b);
    dem.push(d);
    over.push(isOver);
    total += d;
    start = step;
    prevHyph = thisHyph;
  }
  return { at, bad, dem, over, total };
}

// The word-level greedy foil (the driver's own reference): glue and
// penalty breaks only, discs invisible.
function jsGreedy(t, nodes) {
  const n = nodes.length / 7 - 1;
  const out = { at: [], bad: [], over: [], total: 0 };
  const lineNums = (start, step) => {
    let wk = { w: fld(nodes, step, 0) === 4 ? fld(nodes, step, 2) : 0, s0: 0, s1: 0, s2: 0, s3: 0, k: 0 };
    let i = start > 0 ? start + 1 : 0;
    while (i < step) {
      if (fld(nodes, i, 0) === 4) {
        wk = { ...wk, w: wk.w + fld(nodes, i, 3) };
      } else {
        const c = jsWalkAdd({ w: 0, s0: 0, s1: 0, s2: 0, s3: 0, k: 0 }, nodes, i);
        wk = {
          w: wk.w + c.w,
          s0: wk.s0 + c.s0,
          s1: wk.s1 + c.s1,
          s2: wk.s2 + c.s2,
          s3: wk.s3 + c.s3,
          k: wk.k + c.k,
        };
      }
      i += 1;
    }
    return wk;
  };
  const lineFacts = (step, wk, prevHyph) => {
    const short = t.measure - wk.w;
    let b = 0;
    let over = 0;
    if (short > 0) {
      b = wk.s1 > 0 || wk.s2 > 0 || wk.s3 > 0 ? 0 : jsBadness(short, wk.s0);
    } else if (-short > wk.k) {
      b = 10001;
      over = 1;
    } else {
      b = jsBadness(-short, wk.k);
    }
    const kind = fld(nodes, step, 0);
    const pi = kind === 3 ? fld(nodes, step, 1) : 0;
    let d = t.linePen + b;
    if (Math.abs(d) >= 10000) d = 100000000;
    else d = d * d;
    if (pi !== 0) {
      if (pi > 0) d += pi * pi;
      else if (pi > -10000) d -= pi * pi;
    }
    const thisHyph = kind === 3 && fld(nodes, step, 2) === 1;
    if (thisHyph && prevHyph) d += t.dblHyphDem;
    return { b, over, d, thisHyph };
  };
  let start = 0;
  let prevKind = -1;
  let lastFit = -1;
  let prevHyph = false;
  let i = 0;
  const emit = (step, prevHyphFlag) => {
    const facts = lineFacts(step, lineNums(start, step), prevHyphFlag);
    out.at.push(step);
    out.bad.push(facts.b);
    out.over.push(facts.over);
    out.total += facts.d;
    return facts.thisHyph;
  };
  while (i <= n) {
    const kind = fld(nodes, i, 0);
    const breakable =
      kind === 1
        ? prevKind === 0 || prevKind === 5 || prevKind === 4
        : kind === 3 && fld(nodes, i, 1) < 10000;
    if (breakable) {
      const wk = lineNums(start, i);
      if (wk.w <= t.measure) {
        if (i > start) lastFit = i;
      } else if (lastFit >= 0) {
        prevHyph = emit(lastFit, prevHyph);
        start = lastFit;
        lastFit = -1;
        i = start;
        prevKind = fld(nodes, start, 0);
        i += 1;
        continue;
      } else {
        prevHyph = emit(i, prevHyph);
        start = i;
        lastFit = -1;
      }
    }
    prevKind = kind;
    i += 1;
  }
  if (lastFit >= 0) emit(lastFit, prevHyph);
  return out;
}

// The overfull count of a greedy run.
const jsOverfull = (g) => g.over.reduce((a, v) => a + v, 0);

// One line's measure: content after the previous break node, the disc
// boundary laws included, plus the height/depth maxima.
function jsMeasureLine(nodes, start, step, box) {
  let wk = zeroWalk();
  let hMax = 0;
  let dMax = 0;
  let i = start > 0 ? start + 1 : 0;
  while (i < step) {
    const kind = fld(nodes, i, 0);
    wk = jsWalkAdd(wk, nodes, i);
    if (kind === 0) {
      const h = fld(nodes, i, 3);
      const d = fld(nodes, i, 4);
      if (h > hMax) hMax = h;
      if (d > dMax) dMax = d;
    } else if (kind === 5) {
      const h = fld(nodes, i, 2);
      const d = fld(nodes, i, 3);
      if (h > hMax) hMax = h;
      if (d > dMax) dMax = d;
    }
    i += 1;
  }
  if (step > start && fld(nodes, step, 0) === 4) {
    const [hw, hh, hd] = box.get(45);
    if (hw > 0) {
      wk = { ...wk, w: wk.w + hw };
      if (hh > hMax) hMax = hh;
      if (hd > dMax) dMax = hd;
    }
  }
  return { wk, hMax, dMax };
}

// One line's placement: the glue_set ratios, then the pen walk.
function jsLayoutLine(t, nodes, start, step, box, lineBad, lineDem, lineOver, page, penY, out) {
  const { wk, hMax, dMax } = jsMeasureLine(nodes, start, step, box);
  let r1 = 0;
  let r2 = 0;
  let r3 = 0;
  let rk = 0;
  const short = t.measure - wk.w;
  if (short < 0 && wk.k > 0) {
    rk = -short / wk.k;
  } else if (short > 0) {
    if (wk.s3 > 0) r3 = short / wk.s3;
    else if (wk.s2 > 0) r2 = short / wk.s2;
    else if (wk.s1 > 0) r1 = short / wk.s1;
  }
  const glueDelta = (i) => {
    if (fld(nodes, i, 0) !== 1) return 0;
    const order = fld(nodes, i, 3);
    if (order === 0) return -Math.trunc(rk * fld(nodes, i, 4));
    if (order === 1) return Math.trunc(r1 * fld(nodes, i, 2));
    if (order === 2) return Math.trunc(r2 * fld(nodes, i, 2));
    if (order === 3) return Math.trunc(r3 * fld(nodes, i, 2));
    return 0;
  };
  let pen = 0;
  let i = start > 0 ? start + 1 : 0;
  while (i < step) {
    const kind = fld(nodes, i, 0);
    const delta = glueDelta(i);
    if (kind === 0) {
      out.cp.push(fld(nodes, i, 1));
      out.x.push((pen + delta) / TEX_SP);
      out.y.push(penY);
      pen += fld(nodes, i, 2) + delta;
    } else if (kind === 5 || kind === 2 || kind === 1) {
      pen += fld(nodes, i, 1) + delta;
    } else if (kind === 4) {
      pen += fld(nodes, i, 3);
    }
    i += 1;
  }
  if (step > start && fld(nodes, step, 0) === 4) {
    const [hw] = box.get(45);
    if (hw > 0) {
      out.cp.push(45);
      out.x.push(pen / TEX_SP);
      out.y.push(penY);
      pen += hw;
    }
  }
  out.lineStart.push(out.cp.length);
  out.lineBad.push(lineBad);
  out.lineDem.push(lineDem);
  out.lineOver.push(lineOver);
  out.linePage.push(page);
  out.lineY.push(penY);
  out.lineDepth.push(dMax / TEX_SP);
  return { hMax, dMax };
}

const jsInterline = (leading, prevDepth, height) =>
  leading - prevDepth - height >= 0 ? leading : height + TEX_SP;

// The paragraph's placement (the vertical law, page 0).
function jsLayout(t, nodes, b, box) {
  const out = { cp: [], x: [], y: [], lineStart: [], lineBad: [], lineDem: [], lineOver: [], linePage: [], lineY: [], lineDepth: [], totalDemerits: b.total, widthF: t.measure / TEX_SP };
  let start = 0;
  let prevDepth = 0;
  let y = 0;
  let first = true;
  let bottom = 0;
  for (let k = 0; k < b.at.length; k++) {
    const step = b.at[k];
    const nat = jsMeasureLine(nodes, start, step, box);
    const realY = first
      ? t.topSkip > nat.hMax
        ? t.topSkip
        : nat.hMax
      : y + jsInterline(t.leading, prevDepth, nat.hMax);
    const placed = jsLayoutLine(t, nodes, start, step, box, b.bad[k], b.dem[k], b.over[k], 0, realY / TEX_SP, out);
    y = realY;
    prevDepth = placed.dMax;
    const lineBottom = y + placed.dMax;
    if (lineBottom > bottom) bottom = lineBottom;
    start = step;
    first = false;
  }
  return { out, height: bottom / TEX_SP };
}

// The paginated document flow.
function jsLayoutDoc(t, text, hyphenate, box) {
  const out = { cp: [], x: [], y: [], lineStart: [], lineBad: [], lineDem: [], lineOver: [], linePage: [], lineY: [], lineDepth: [], totalDemerits: 0 };
  const paras = text.split(/\n+/).filter((p) => p.trim().length > 0);
  let top = 0;
  let page = 0;
  let prevDepth = 0;
  let firstOfPage = true;
  for (const para of paras) {
    const nodes = jsParaOf(t, para, hyphenate);
    const b = jsBreakPara(t, nodes);
    let start = 0;
    let firstOfPara = true;
    for (let k = 0; k < b.at.length; k++) {
      const step = b.at[k];
      const nat = jsMeasureLine(nodes, start, step, box);
      let yHere;
      if (firstOfPage) {
        yHere = t.topSkip > nat.hMax ? t.topSkip : nat.hMax;
      } else if (firstOfPara) {
        yHere = top + jsInterline(t.leading, prevDepth, nat.hMax) + t.parskipW;
      } else {
        yHere = top + jsInterline(t.leading, prevDepth, nat.hMax);
      }
      if (yHere + nat.dMax > t.pageHeight && !firstOfPage) {
        page += 1;
        firstOfPage = true;
        prevDepth = 0;
        const yNew = t.topSkip > nat.hMax ? t.topSkip : nat.hMax;
        const placed = jsLayoutLine(t, nodes, start, step, box, b.bad[k], b.dem[k], b.over[k], page, yNew / TEX_SP, out);
        top = yNew;
        prevDepth = placed.dMax;
      } else {
        const placed = jsLayoutLine(t, nodes, start, step, box, b.bad[k], b.dem[k], b.over[k], page, yHere / TEX_SP, out);
        top = yHere;
        prevDepth = placed.dMax;
      }
      out.totalDemerits += b.dem[k];
      firstOfPage = false;
      firstOfPara = false;
      start = step;
    }
  }
  let maxBottom = 0;
  for (let k2 = 0; k2 < out.lineY.length; k2++) {
    const bottom = out.lineY[k2] + out.lineDepth[k2];
    if (bottom > maxBottom) maxBottom = bottom;
  }
  return { out, height: maxBottom };
}

// The committed pattern unit's literals, read back: the blob, the
// bucket ends and DEK's exception tokens.
const texPatSrc = readFileSync(join(root, "packages", "rho-libs", "graphics", "src", "hyphen.rho"), "utf8");
const texPatLiteral = (fnName) => {
  const at = texPatSrc.indexOf(`pub fn ${fnName}()`);
  const start = texPatSrc.indexOf('"', at) + 1;
  return texPatSrc.slice(start, texPatSrc.indexOf('"', start));
};
const texBlob = texPatLiteral("blob");
const texExcTokens = texPatLiteral("exceptions").split(" ");
const texEnds = (() => {
  // The bucket table is an aggregate constant (the per-call rebuild is
  // gone); the wrapper fn reads it.
  const at = texPatSrc.indexOf("const BUCKET_ENDS:");
  const a = texPatSrc.indexOf("[", texPatSrc.indexOf("=", at));
  const b = texPatSrc.indexOf("]", a);
  return texPatSrc
    .slice(a + 1, b)
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((v) => !Number.isNaN(v));
})();

// fmt.fixed's two-decimal law for these values: every position is a
// multiple of 1/65536, so no exact .005 tie exists and toFixed matches.
const jsFixed2 = (v) => v.toFixed(2);
const fmtArr = (a) => "[" + a.join(", ") + "]";

// ------------------------------------------------------ graphics/hyphen edges --
//
// The word-shape laws: what the matcher answers for inputs the pattern
// battery (tex_api's hyph line) never feeds it — the empty word, runs
// below the hyphen mins, letter-less words, uppercase spellings, and
// words a non-letter splits into per-run hyphenation. Every line is
// recomputed through the generator's own JS oracle.

gatedDescribe("graphics/hyphen edges", () => {
  const hyph = (w) => jsHyphenate(w, texBlob, texEnds, texExcTokens);
  it("answers the word-shape laws: nothing below the mins, uppercase folds, non-letters split", async () => {
    const out = await driverLines("hyphen_api.rho");
    assert.deepEqual(out.split("\n"), [
      // The hyphenmins the break floor rides: a
      // legal break leaves at least these letters either side of the
      // hyphen — the floor every `none` line below sits under.
      "mins left=2 right=3",
      `none empty=${fmtArr(hyph(""))} short=${fmtArr(hyph("a"))} run4=${fmtArr(hyph("algo"))} digits=${fmtArr(hyph("123"))}`,
      `upper=${fmtArr(hyph("OBLIGATORY"))} lower=${fmtArr(hyph("obligatory"))}`,
      `hyphen=${fmtArr(hyph("hyphen"))} ation=${fmtArr(hyph("ation"))}`,
      `split=${fmtArr(hyph("hyphen-ation"))}`,
      `input-hyphens=${fmtArr(hyph("co-op"))}`,
      `mixed=${fmtArr(hyph("Web2Assembly"))}`,
      "offset=true",
      // The pattern bank's own surface: the counts, the bucket table's
      // shape, and DEK's exception word — mirrored through the same
      // generator data the matcher oracle reads.
      `bank count=${texBlob.split(" ").length} exc=${texExcTokens.length} buckets=${texEnds.length} first0=${texEnds[0] === 0} lastLen=${texEnds[texEnds.length - 1] === texBlob.length} excTable=${texExcTokens.includes("ta-ble")}`,
      "",
    ]);
    // The offset law the driver checks in rho: "pre-hyphenation" is the
    // "hyphenation" run found 4 characters later.
    assert.deepEqual(hyph("pre-hyphenation"), hyph("hyphenation").map((p) => p + 4));
  });
});

gatedDescribe("graphics/tex", () => {
  // The battery, the driver's own word list: TeX's \\showhyphens
  // answers, the punctuated word included.
  const BATTERY = [
    "hyphenation",
    "patterns",
    "statically",
    "obligation",
    "project",
    "table",
    "hyphen",
    "xyzqk",
    "present",
    "webassembly",
    "typesetting",
    "reference",
    "compiler",
    "pattern",
    "WebAssembly,",
  ];
  const hyph = (w) => jsHyphenate(w, texBlob, texEnds, texExcTokens);

  it("the patterns unit carries the whole set, and the matcher is the rho matcher's twin", () => {
    assert.equal(texBlob.split(" ").length, 4447);
    assert.equal(texExcTokens.length, 25);
    assert.equal(texEnds.length, 28);
    assert.equal(texEnds[texEnds.length - 1], texBlob.length);
    // TeX's own \\showhyphens answers (TeX Live 2025, plain format):
    // hy-phen-ation, pat-terns, stat-i-cally, oblig-a-tion, project
    // (the exception pins NONE), ta-ble, hy-phen, xyzqk (nothing),
    // present (the exception pins NONE), web-as-sembly positions 2 and
    // 8 (We-bAssem-bly on the punctuated word), type-set-ting,
    // ref-er-ence, com-piler, pat-tern.
    assert.deepEqual(hyph("hyphenation"), [2, 6]);
    assert.deepEqual(hyph("patterns"), [3]);
    assert.deepEqual(hyph("statically"), [4, 5]);
    assert.deepEqual(hyph("obligation"), [4, 6]);
    assert.deepEqual(hyph("project"), []);
    assert.deepEqual(hyph("table"), [2]);
    assert.deepEqual(hyph("hyphen"), [2]);
    assert.deepEqual(hyph("xyzqk"), []);
    assert.deepEqual(hyph("present"), []);
    assert.deepEqual(hyph("webassembly"), [2, 8]);
    assert.deepEqual(hyph("typesetting"), [4, 7]);
    assert.deepEqual(hyph("reference"), [3, 5]);
    assert.deepEqual(hyph("compiler"), [3]);
    assert.deepEqual(hyph("pattern"), [3]);
    // The letter run ends at the punctuation (tex.web collects
    // letters only: a non-letter both ends a run and starts the next),
    // so the punctuated word hyphenates exactly like its letter run.
    assert.deepEqual(hyph("WebAssembly,"), [2, 8]);
    assert.deepEqual(hyph("statically,"), [4, 5]);
    // The exception words, DEK's own points: oblig-a-tory breaks at 5
    // and 6, as-so-ciate at 2 and 4 (the display hyphen sits after
    // exactly that many letters).
    assert.deepEqual(hyph("obligatory"), [5, 6]);
    assert.deepEqual(hyph("associate"), [2, 4]);
    assert.deepEqual(hyph("reciprocity"), [4]);
  });

  it("pins the whole driver: badness, hyphenation, assembly, breaks, layout, flow, ink", async () => {
    const out = await driverLines("tex_api.rho");
    const F = texFacts();
    const t = jsTypeset(F.font, 300, 120);
    const expected = [];
    expected.push(
      `badness t0=${jsBadness(0, 1234)} inf=${jsBadness(1234, 0)} b100=${jsBadness(65536, 65536)} b800=${jsBadness(131072, 65536)} binf=${jsBadness(983040, 65536)} shrink=${jsBadness(-65536, 65536)}`,
    );
    const letters = "abcdefghijklmno".split("");
    expected.push(
      "hyph " + BATTERY.map((w, i) => `${letters[i]}=${fmtArr(hyph(w))}`).join(" "),
    );
    expected.push(
      `font upem=${F.font.upem} asc=${F.font.asc} desc=${F.font.desc} space=${F.font.spaceW} stretch=${F.font.spaceStretch} shrink=${F.font.spaceShrink} extra=${F.font.extraSpace} hyphen=${F.font.hyphenW}`,
    );
    // THE MEASURE's quantum and its round-half-up; the two half-way
    // inputs are exact dyadic doubles, so the half decision itself is
    // what up/up2 pin. The codepoint box reads the same scaled caches
    // the JS mirror keeps in F.box; the unmapped cp answers the zero box.
    expected.push(
      `measure quantum=${TEX_SP} em=${jsSpOf(1.0)} half=${jsSpOf(0.5)} up=${jsSpOf(0.5 / 65536.0)} up2=${jsSpOf(1.5 / 65536.0)}`,
    );
    const boxA = F.box.get(65);
    expected.push(`box A=${boxA[0]} ${boxA[1]} ${boxA[2]} zero=0 0 0`);
    // The assembly's kind counts and the space-factor glue tuples.
    const snodes = jsParaOf(t, "Hi ho. Well?", hyph);
    const counts = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let spaces = "";
    for (let i = 0; i * 7 < snodes.length; i++) {
      const k = fld(snodes, i, 0);
      counts[k] += 1;
      if (k === 1 && fld(snodes, i, 6) === 1) {
        spaces += `(${fld(snodes, i, 1)}, ${fld(snodes, i, 2)}, ${fld(snodes, i, 4)})`;
      }
    }
    expected.push(
      `nodes c=${counts[0]} g=${counts[1]} k=${counts[2]} p=${counts[3]} d=${counts[4]} box=${counts[5]} spaces=${spaces}`,
    );
    // The golden paragraph: the DP's breaks, line by line.
    const nodes = jsParaOf(t, texCorpus.golden, hyph);
    const b = jsBreakPara(t, nodes);
    for (let k = 0; k < b.at.length; k++) {
      expected.push(`L${k} at=${b.at[k]} bad=${b.bad[k]} dem=${b.dem[k]} over=${b.over[k]}`);
    }
    const kpOver = b.over.reduce((a, v) => a + v, 0);
    expected.push(`kp lines=${b.at.length} over=${kpOver} total=${b.total}`);
    const g = jsGreedy(t, nodes);
    expected.push(`greedy lines=${g.at.length} over=${jsOverfull(g)} total=${g.total}`);
    // The narrow measure: the foil must overflow where the DP
    // hyphenates.
    const tn = jsTypeset(F.font, 64, 120);
    const nnodes = jsParaOf(tn, texCorpus.golden, hyph);
    const nb = jsBreakPara(tn, nnodes);
    let discs = 0;
    for (let i = 0; i < nb.at.length; i++) {
      if (fld(nnodes, nb.at[i], 0) === 4) discs += 1;
    }
    const nbOver = nb.over.reduce((a, v) => a + v, 0);
    expected.push(
      `kp-narrow lines=${nb.at.length} over=${nbOver} total=${nb.total} discs=${discs}`,
    );
    const gn = jsGreedy(tn, nnodes);
    expected.push(`greedy-narrow lines=${gn.at.length} over=${jsOverfull(gn)} total=${gn.total}`);
    // The exact geometry.
    const laid = jsLayout(t, nodes, b, F.box);
    expected.push(
      `laid glyphs=${laid.out.cp.length} width=${jsFixed2(laid.out.widthF)} height=${jsFixed2(laid.height)} total=${laid.out.totalDemerits}`,
    );
    expected.push("ys " + laid.out.lineY.map(jsFixed2).join(" "));
    let xs = "";
    for (let gi = 0; gi < 8 && gi < laid.out.lineStart[0]; gi++) {
      xs += ` ${jsFixed2(laid.out.x[gi])}`;
    }
    expected.push("x0" + xs);
    expected.push(`y0=${jsFixed2(laid.out.y[0])}`);
    // Document flow and the ink.
    const doc = jsLayoutDoc(t, texCorpus.golden, hyph, F.box);
    let page = 0;
    for (const p of doc.out.linePage) if (p > page) page = p;
    expected.push(
      `doc lines=${doc.out.lineStart.length} pages=${page + 1} height=${jsFixed2(doc.height)} total=${doc.out.totalDemerits}`,
    );
    // THE INK's byte pin: the whole SVG is a pure function of the
    // layout, so its length is a golden — a changed outline, ratio or
    // emitter breaks this loudly. paths recomputes as the glyph count
    // (every drawn glyph here has an outline; the driver re-parses all
    // of them through graphics/svg), stable pins the determinism.
    expected.push("svg len=355428 stable=true paths=" + doc.out.cp.length);
    // The per-glyph ink law: the unmapped cp answers the empty path, the
    // mapped one a byte-stable M-prefixed run (the exact bytes already
    // ride the svg length pin above).
    expected.push("ink head=true stable=true unmapped=true");
    assert.equal(out, expected.join("\n") + "\n");
    // The quality goldens, as claims:
    //   (c) the DP's total is strictly under the foil's on the same
    //       paragraph (both honest, over=0),
    //   (d) on the narrow measure the DP keeps over=0 where the foil
    //       overflows,
    //   (e) it gets there by breaking AT hyphens (12 disc breaks).
    assert.ok(b.total < g.total, "KP must beat greedy on total demerits");
    assert.equal(kpOver, 0);
    assert.equal(nbOver, 0);
    assert.ok(jsOverfull(gn) >= 1, "greedy must overflow the narrow measure");
    assert.ok(discs >= 1, "the narrow DP must use hyphen breaks");
  });

  it("the fixture pins: the driver's embedded base64 and golden text are the committed facts", () => {
    const src = readFileSync(join(testsDir, "tex_api.rho"), "utf8");
    const literal = (marker) => {
      const at = src.indexOf(marker);
      const start = src.indexOf('"', at) + 1;
      return src.slice(start, src.indexOf('"', start));
    };
    assert.equal(literal("fn fixtureB64()"), texFontB64);
    assert.equal(literal("fn goldenText()"), texCorpus.golden);
  });
});


