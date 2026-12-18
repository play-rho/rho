// pdf-oracle — the ground truth for std/pdf, the same role std/font/tools/fontoracle.mjs
// plays for std/font. Three halves:
//
//   1. THE TWIN. `fixed3`, `num3`, `chan3`, `flattenQuad`, `glyphOps`,
//      `drawTextOps` and `writePdfTwin` recompute, in plain JS, exactly what
//      the rho unit's writers emit — the three-decimal number spelling
//      (std/fmt's fixed law with the -0 snap), the content-stream operator
//      lines, the glyph flattening (std/geom's flattenQuad, chord law and
//      stack order identical) and the whole document layout. Every pinned
//      line in the std/pdf suite is computed here first and asserted against
//      the wasm run's stdout, so the expectations are never hand-copied.
//
//   2. THE PARSER. `parsePdf` reads a generated PDF the way a strict viewer
//      would: the header, the object table, the xref (every offset must
//      point EXACTLY at its "N 0 obj" line, byte-exact), the trailer's
//      /Size and /Root, startxref, %%EOF, each stream's /Length against the
//      real byte distance, the page tree (catalog -> pages -> kids -> each
//      page's MediaBox, resources, contents), and the content streams —
//      tokenized with operands checked against the operator table this file
//      owns (arity, BT/ET balance, Tj inside BT, finite numbers, well-formed
//      literal strings). Any violation throws with the byte offset named.
//      This is the write-only unit's ground truth: rho wrote it, JS reads it
//      back and holds it to the spec.
//
//   3. THE EXTERNAL VALIDATORS. When the machine carries qpdf and/or
//      pdftotext (probed by `externalValidators`), `qpdfCheck` runs qpdf's
//      own structural check (`--check`: the cross-reference table, every
//      stream's decoding, the page tree) over the bytes rho wrote, and
//      `pdftotextExtract` runs the viewer-side text extraction, whose
//      output the suite pins: the quick text must come back, the glyph
//      outlines (paths, not text) must not. mutool is not installed on the
//      machines this suite has run on; when one appears, it slots in beside
//      these two the same way (clean -gg for the structural pass, draw -F
//      text for extraction) and the suite wires it then.

// The twin's number-domain note: `fixed3` uses Number.prototype.toFixed,
// which matches std/fmt's fixed law bit for bit (one rounding, ties away
// from zero, the -0 snap applied after) for every value below 1e21 — the
// suite pins no coordinate at or beyond that line.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";


// ------------------------------------------------------------- numbers --

/** std/fmt::fixed(v, 3): three decimals, ties away from zero (toFixed's
 * own law), the -0 snap dropping a minus whose rounded magnitude is zero. */
export function fixed3(v) {
  let s = v.toFixed(3);
  if (s.startsWith("-") && Number(s) === 0) s = s.slice(1);
  return s;
}

/** One coordinate as document text (the unit's `num`). */
export const num3 = fixed3;

/** One 0..255 channel as its 0..1 text, clamped first (the unit's `chan`). */
export function chan3(c) {
  const v = Math.max(0, Math.min(255, c));
  return fixed3(v / 255);
}

/** A rho byte buffer (Uint8Array) as its ASCII text, byte k = char k. */
export function bytesText(bytes) {
  let out = "";
  for (const b of bytes) out += String.fromCharCode(b);
  return out;
}

/** CRC-32 (IEEE, reflected, the zlib poly) — the twin of std/hash's
 * crc32Bytes, so a checksum the driver prints can be recomputed here. */
export function crc32(bytes) {
  let table = crc32.table;
  if (table === undefined) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
    crc32.table = table;
  }
  let c = 0xffffffff;
  for (const b of bytes) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) | 0;
}

// ------------------------------------------------------------- flattening --

/** std/geom's chordDist: the control point's distance to the chord line
 * (the degenerate chord's distance-to-point when the ends coincide). */
function chordDist(px, py, x0, y0, x1, y1) {
  const vx = x1 - x0;
  const vy = y1 - y0;
  const len2 = vx * vx + vy * vy;
  if (len2 === 0) {
    const dx = px - x0;
    const dy = py - y0;
    return Math.sqrt(dx * dx + dy * dy);
  }
  const cross = vx * (py - y0) - vy * (px - x0);
  return Math.abs(cross) / Math.sqrt(len2);
}

/** std/geom::flattenQuad: the de Casteljau stack walk, right half pushed
 * first so the points come out in curve order; a segment whose control
 * sits within `tol` of its chord emits its endpoint. The identical
 * algorithm, order for order — the twin's flattening is bit-for-bit the
 * wasm run's for the fixture's coordinates. */
export function flattenQuad(p0x, p0y, c1x, c1y, p2x, p2y, tol) {
  const out = [p0x, p0y];
  const stack = [p0x, p0y, c1x, c1y, p2x, p2y];
  while (stack.length >= 6) {
    const y2 = stack.pop();
    const x2 = stack.pop();
    const y1 = stack.pop();
    const x1 = stack.pop();
    const y0 = stack.pop();
    const x0 = stack.pop();
    if (chordDist(x1, y1, x0, y0, x2, y2) <= tol) {
      out.push(x2, y2);
    } else {
      const x01 = (x0 + x1) / 2;
      const y01 = (y0 + y1) / 2;
      const x12 = (x1 + x2) / 2;
      const y12 = (y1 + y2) / 2;
      const xm = (x01 + x12) / 2;
      const ym = (y01 + y12) / 2;
      stack.push(xm, ym, x12, y12, x2, y2, x0, y0, x01, y01, xm, ym);
    }
  }
  return out;
}

// ------------------------------------------------------------ op twins --

/** One drawing call's operator text (the twin of the unit's emit spells).
 * `n(v)` is the coordinate spelling; the ops cover the full vector set. */
export function opText(kind, ...args) {
  const n = num3;
  switch (kind) {
    case "m":
      return `${n(args[0])} ${n(args[1])} m\n`;
    case "l":
      return `${n(args[0])} ${n(args[1])} l\n`;
    case "c":
      return `${n(args[0])} ${n(args[1])} ${n(args[2])} ${n(args[3])} ${n(args[4])} ${n(args[5])} c\n`;
    case "h":
      return "h\n";
    case "re":
      return `${n(args[0])} ${n(args[1])} ${n(args[2])} ${n(args[3])} re\n`;
    case "S":
      return "S\n";
    case "f":
      return "f\n";
    case "RG":
      return `${chan3(args[0])} ${chan3(args[1])} ${chan3(args[2])} RG\n`;
    case "rg":
      return `${chan3(args[0])} ${chan3(args[1])} ${chan3(args[2])} rg\n`;
    case "w":
      return `${n(args[0])} w\n`;
    default:
      throw new Error(`no twin for operator ${kind}`);
  }
}

/** std/pdf::drawText's block: BT /F1 size Tf x y Td (text) Tj ET. */
export function drawTextOps(x, y, size, text) {
  return (
    `BT\n/F1 ${num3(size)} Tf\n${num3(x)} ${num3(y)} Td\n(${escapeText(text)}) Tj\nET\n`
  );
}

/** The base-14 literal-string escape: Latin-1 bytes (a codepoint above
 * U+00FF is the unit's BadText refusal, not an escape), printable ASCII
 * stands except \\ ( and ), everything else three-digit octal. */
export function escapeText(text) {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp > 0xff) throw new Error(`codepoint above U+00FF at char ${[...text].indexOf(ch)}`);
    const b = cp;
    if (b === 0x5c) out += "\\\\";
    else if (b === 0x28 || b === 0x29) out += `\\${String.fromCharCode(b)}`;
    else if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else out += `\\${b.toString(8).padStart(3, "0")}`;
  }
  return out;
}

/**
 * std/pdf::drawTextGlyphs' content twin: per codepoint, the glyph's
 * segments (six numbers each: p0, control, p1 — font units), flattened at
 * `tol` through flattenQuad, transformed by translate(x, y) then scale(s, s)
 * (s = size / unitsPerEm), spelled as m/l per point, h per ring, f per
 * glyph; the pen advances by advance + pair kern, scaled. `rings` carries
 * each contour's cumulative END segment index (std/font::Path's law). This
 * is the exact walk font::pathPolyT runs, so the emitted lines match the
 * wasm run's bit for bit.
 */
export function glyphOps({ x, y, size, tol, unitsPerEm, text, glyphs }) {
  const scale = size / unitsPerEm;
  let pen = x;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i);
    if (cp > 0xffff) i++; // (astral text never reaches here — the fixture is BMP)
    const g = glyphs.get(cp);
    if (g === undefined) throw new Error(`codepoint ${cp} maps to no glyph (the unit refuses)`);
    if (g.rings.length > 0) {
      let ring = 0;
      let start = 0;
      while (ring < g.rings.length) {
        const end = g.rings[ring];
        let first = true;
        for (let seg = start; seg < end; seg++) {
          const [p0x, p0y, cx, cy, p1x, p1y] = g.segments[seg];
          const pts = flattenQuad(p0x, p0y, cx, cy, p1x, p1y, tol);
          for (let k = first ? 0 : 2; k < pts.length; k += 2) {
            const px = pen + pts[k] * scale;
            const py = y + pts[k + 1] * scale;
            out += first && k === 0 ? `${num3(px)} ${num3(py)} m\n` : `${num3(px)} ${num3(py)} l\n`;
          }
          first = false;
        }
        out += "h\n";
        ring++;
        start = end;
      }
      out += "f\n";
    }
    const step = g.advance + (i + 1 < text.length && g.kern ? g.kern(text[i + 1].codePointAt(0)) : 0);
    pen += step * scale;
  }
  return out;
}

// ------------------------------------------------------------ writer twin --

/**
 * std/pdf::writePdf's byte-exact twin: `pages` is
 * [{ w, h, ops }] in page order; the layout is the unit's fixed one
 * (catalog 1, page tree 2, the /F1 Helvetica resource 3, each page as the
 * page object 4+2k and its content stream 5+2k), the xref with 10-digit
 * offsets, trailer, startxref, %%EOF. Returns the ASCII bytes.
 */
export function writePdfTwin(pages) {
  const n = pages.length;
  const total = 3 + 2 * n;
  const offs = new Array(total + 1).fill(0);
  let out = "%PDF-1.4\n";
  offs[1] = out.length;
  out += "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  const kids = pages.map((_, k) => `${4 + 2 * k} 0 R`).join(" ");
  offs[2] = out.length;
  out += `2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${n} >>\nendobj\n`;
  offs[3] = out.length;
  out += "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n";
  pages.forEach(({ w, h, ops }, k) => {
    const po = 4 + 2 * k;
    const co = 5 + 2 * k;
    offs[po] = out.length;
    out += `${po} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num3(w)} ${num3(h)}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${co} 0 R >>\nendobj\n`;
    offs[co] = out.length;
    out += `${co} 0 obj\n<< /Length ${ops.length} >>\nstream\n${ops}\nendstream\nendobj\n`;
  });
  const xrefAt = out.length;
  out += `xref\n0 ${total + 1}\n0000000000 65535 f \n`;
  for (let o = 1; o <= total; o++) out += `${String(offs[o]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Uint8Array.from(out, (ch) => ch.charCodeAt(0));
}

// ---------------------------------------------------------------- parser --

/** The content-stream operator table the validator holds streams to:
 * operand counts (numbers unless noted), the text-state pair BT/ET, and
 * the string-taking Tj. */
const OPERATORS = new Map([
  ["m", 2], ["l", 2], ["c", 6], ["h", 0], ["re", 4],
  ["S", 0], ["f", 0], ["RG", 3], ["rg", 3], ["w", 1],
  ["BT", 0], ["ET", 0], ["Tf", "name+num"], ["Td", 2], ["Tj", "string"],
]);

function fail(msg, at) {
  throw new Error(`pdf-oracle: ${msg} (at byte ${at})`);
}

/** A strict little tokenizer for one content stream: numbers (finite),
 * names, literal strings with the escape law, and the operator letters. */
function* tokenizeContent(text, base) {
  const isWs = (ch) => ch === " " || ch === "\n" || ch === "\r" || ch === "\t" || ch === "\0" ||
    ch === "\f" || ch === "\b";
  let i = 0;
  while (i < text.length) {
    if (isWs(text[i])) {
      i++;
      continue;
    }
    const start = i;
    if (text[i] === "/") {
      i++;
      while (i < text.length && !isWs(text[i]) && !"[]()<>{}//%".includes(text[i])) i++;
      yield { kind: "name", text: text.slice(start, i), at: base + start };
      continue;
    }
    if (text[i] === "(") {
      let depth = 0;
      let outStr = "";
      while (i < text.length) {
        const ch = text[i];
        if (ch === "\\") {
          const esc = text[i + 1];
          if (esc === undefined) fail("string escape at end of stream", base + i);
          if (esc >= "0" && esc <= "7") {
            const o = text.slice(i + 1, i + 4);
            if (!/^[0-7]{3}$/.test(o)) fail("bad octal escape", base + i);
            outStr += String.fromCharCode(parseInt(o, 8));
            i += 4;
            continue;
          }
          const mapped = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[esc] ?? esc;
          outStr += mapped;
          i += 2;
          continue;
        }
        if (ch === "(") depth++;
        if (ch === ")") {
          depth--;
          i++;
          if (depth === 0) break;
          outStr += ch;
          continue;
        }
        outStr += ch;
        i++;
      }
      if (depth !== 0) fail("unterminated string", base + start);
      yield { kind: "string", text: outStr, at: base + start };
      continue;
    }
    if (/[+\-.0-9]/.test(text[i])) {
      while (i < text.length && !isWs(text[i]) && !"[]()<>{}%/".includes(text[i])) i++;
      const tok = text.slice(start, i);
      if (!/^[+\-]?(\d+\.?\d*|\.\d+)$/.test(tok)) fail(`bad number token '${tok}'`, base + start);
      const v = Number(tok);
      if (!Number.isFinite(v)) fail(`non-finite number '${tok}'`, base + start);
      yield { kind: "num", value: v, at: base + start };
      continue;
    }
    while (i < text.length && !isWs(text[i])) i++;
    yield { kind: "op", text: text.slice(start, i), at: base + start };
  }
}

/** The content-stream law: every operator from the table with exactly its
 * operand count, BT/ET balanced, Tj only inside BT, Tf inside BT too. */
export function checkContentStream(text, label) {
  const base = 0;
  const pending = [];
  let inText = false;
  for (const tok of tokenizeContent(text, base)) {
    if (tok.kind !== "op") {
      pending.push(tok);
      continue;
    }
    const arity = OPERATORS.get(tok.text);
    if (arity === undefined) fail(`unknown operator '${tok.text}' in ${label}`, tok.at);
    if (arity === "name+num") {
      if (pending.length !== 2 || pending[0].kind !== "name" || pending[1].kind !== "num") {
        fail(`'${tok.text}' wants a name and a size, got ${pending.map((p) => p.kind)}`, tok.at);
      }
      if (!inText) fail(`'${tok.text}' outside a BT block in ${label}`, tok.at);
      pending.length = 0;
      continue;
    }
    if (arity === "string") {
      if (pending.length !== 1 || pending[0].kind !== "string") {
        fail(`'${tok.text}' wants one string, got ${pending.map((p) => p.kind)}`, tok.at);
      }
      if (!inText) fail(`'${tok.text}' outside a BT block in ${label}`, tok.at);
      pending.length = 0;
      continue;
    }
    if (pending.length !== arity) {
      fail(`'${tok.text}' wants ${arity} operands, got ${pending.length}`, tok.at);
    }
    for (const p of pending) {
      if (p.kind !== "num") fail(`'${tok.text}' operand is a ${p.kind}, want a number`, tok.at);
    }
    pending.length = 0;
    if (tok.text === "BT") {
      if (inText) fail("nested BT in " + label, tok.at);
      inText = true;
    }
    if (tok.text === "ET") {
      if (!inText) fail("ET without BT in " + label, tok.at);
      inText = false;
    }
  }
  if (pending.length > 0) fail(`dangling operands before end of ${label}`, base + text.length);
  if (inText) fail(`BT never closed in ${label}`, base + text.length);
}

/**
 * THE PARSER. Read the bytes of a std/pdf document the way a strict viewer
 * would and throw on any structural violation (each with its byte offset).
 * `spec`, when given, pins more: `pages` ([{ w, h, ops }]) asserts the page
 * count, each MediaBox and each content stream's exact text (which also
 * runs the operator validator over it).
 */
export function parsePdf(buf, spec = {}) {
  const text = bytesText(buf);
  const at = (needle, from = 0) => {
    const hit = text.indexOf(needle, from);
    if (hit < 0) fail(`'${needle}' not found`, from);
    return hit;
  };
  // The header.
  if (!text.startsWith("%PDF-1.4\n")) fail("the file must open %PDF-1.4\\n", 0);
  // The tail: startxref's number must point at the xref keyword, %%EOF ends
  // the file.
  const sx = at("startxref\n");
  const sxEnd = at("\n", sx + 10);
  const sxNum = text.slice(sx + 10, sxEnd);
  if (!/^\d+$/.test(sxNum)) fail("startxref's offset is not digits", sx + 10);
  const xrefAt = Number(sxNum);
  if (text.slice(xrefAt, xrefAt + 5) !== "xref\n") fail("startxref does not point at 'xref'", xrefAt);
  if (!text.endsWith("%%EOF\n")) fail("the file must end %%EOF\\n", buf.length - 6);
  if (text.indexOf("%%EOF", xrefAt) !== text.length - 6) fail("bytes after %%EOF", xrefAt);
  // The xref: subsection 0 N, the free entry, then N-1 in-use entries of
  // exactly 20 bytes each.
  let p = xrefAt + 5;
  const subRe = /^0 (\d+)\n/;
  const sub = subRe.exec(text.slice(p));
  if (sub === null) fail("xref subsection must be '0 N'", p);
  const count = Number(sub[1]);
  p += sub[0].length;
  const free = text.slice(p, p + 20);
  if (free !== "0000000000 65535 f \n") fail(`entry 0 must be the free one, got '${free}'`, p);
  p += 20;
  const offs = [0];
  for (let o = 1; o < count; o++) {
    const entry = text.slice(p, p + 20);
    const m = /^(\d{10}) 00000 n \n$/.exec(entry);
    if (m === null) fail(`entry ${o} is not a 20-byte in-use record: '${entry}'`, p);
    offs[o] = Number(m[1]);
    p += 20;
  }
  if (text.slice(p, p + 8) !== "trailer\n") fail("trailer keyword after the entries", p);
  // Every offset points EXACTLY at its object header — the byte law that
  // makes a PDF openable.
  const bodies = new Map();
  for (let o = 1; o < count; o++) {
    const want = `${o} 0 obj\n`;
    if (text.slice(offs[o], offs[o] + want.length) !== want) {
      fail(`xref says object ${o} sits at ${offs[o]}, the bytes there are '${text.slice(offs[o], offs[o] + 16)}'`, offs[o]);
    }
    const end = at("endobj\n", offs[o]);
    // The body runs to the newline that closes its last line before
    // 'endobj' — strip it, so a body is exactly what the writer spelled
    // between the keywords (a stream object's body carries the stream
    // too; the /Length probe below reads only its prefix).
    bodies.set(o, text.slice(offs[o] + want.length, end - 1));
  }
  // The trailer dictionary.
  const trailerDict = text.slice(p + 8, at("startxref", p));
  const size = /\/Size (\d+)/.exec(trailerDict);
  const root = /\/Root 1 0 R/.test(trailerDict);
  if (!size) fail("trailer carries no /Size", p);
  if (Number(size[1]) !== count) fail(`/Size ${size[1]} but the xref lists ${count} entries`, p);
  if (!root) fail("trailer carries no /Root 1 0 R", p);
  // Objects 1..3 and the page pairs.
  const dict = (o) => {
    const body = bodies.get(o);
    const m = /^<< (.*) >>$/.exec(body);
    if (m === null) fail(`object ${o} is not one dictionary line`, offs[o]);
    return m[1];
  };
  if (dict(1) !== "/Type /Catalog /Pages 2 0 R") fail("object 1 is not the catalog", offs[1]);
  const pagesDict = dict(2);
  const kids = /\/Kids \[([^\]]*)\] \/Count (\d+)/.exec(pagesDict);
  if (kids === null) fail("object 2 carries no /Kids /Count", offs[2]);
  if (dict(3) !== "/Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding") {
    fail("object 3 is not the /F1 Helvetica resource", offs[3]);
  }
  // Each kid is the three-token reference `N 0 R`; the refs' join must
  // rebuild the bracketed list exactly, so no junk hides between them.
  const pageObjs = kids[1] === "" ? [] : [...kids[1].matchAll(/(\d+) 0 R/g)].map((m) => Number(m[1]));
  const n = Number(kids[2]);
  if (pageObjs.length !== n) fail(`/Count ${n} but ${pageObjs.length} kids`, offs[2]);
  if (pageObjs.map((o) => `${o} 0 R`).join(" ") !== kids[1]) {
    fail(`the kids list '${kids[1]}' is not clean references`, offs[2]);
  }
  const specPages = spec.pages;
  if (specPages !== undefined && specPages.length !== n) {
    fail(`the document has ${n} pages, the spec pins ${specPages.length}`, offs[2]);
  }
  for (let k = 0; k < n; k++) {
    const po = 4 + 2 * k;
    const co = 5 + 2 * k;
    if (pageObjs[k] !== po) fail(`kid ${k} is object ${pageObjs[k]}, layout says ${po}`, offs[2]);
    const body = dict(po);
    if (!body.startsWith("/Type /Page /Parent 2 0 R /MediaBox [0 0 ")) {
      fail(`page object ${po} opens wrong`, offs[po]);
    }
    const box = /^<< \/Type \/Page \/Parent 2 0 R \/MediaBox \[0 0 ([\d.]+) ([\d.]+)\] \/Resources << \/Font << \/F1 3 0 R >> >> \/Contents (\d+) 0 R >>$/.exec(
      bodies.get(po),
    );
    if (box === null) fail(`page object ${po} is not the fixed layout`, offs[po]);
    if (Number(box[3]) !== co) fail(`page ${k}'s contents is ${box[3]}, layout says ${co}`, offs[po]);
    if (specPages !== undefined) {
      const wantBox = `0 0 ${num3(specPages[k].w)} ${num3(specPages[k].h)}`;
      if (`0 0 ${box[1]} ${box[2]}` !== wantBox) {
        fail(`page ${k}'s MediaBox is '${box[1]} ${box[2]}', want '${wantBox.slice(4)}'`, offs[po]);
      }
    }
    // The stream: /Length must equal the exact byte distance from after
    // 'stream\n' to the '\nendstream' that closes it.
    const objHeader = `${co} 0 obj\n`;
    if (text.slice(offs[co], offs[co] + objHeader.length) !== objHeader) {
      fail(`object ${co} is not the stream pair of page ${k}`, offs[co]);
    }
    const lenM = /^<< \/Length (\d+) >>\nstream\n/.exec(bodies.get(co));
    if (lenM === null) fail(`stream ${co} has no /Length header`, offs[co]);
    const declared = Number(lenM[1]);
    // The content starts after the object header plus the /Length prefix
    // lenM[0] (which begins with '<<', not with the object header — no
    // double count).
    const contentStart = offs[co] + objHeader.length + lenM[0].length;
    const closeAt = at("\nendstream\n", contentStart);
    const actual = closeAt - contentStart;
    if (declared !== actual) {
      fail(`stream ${co} declares /Length ${declared}, the bytes say ${actual}`, offs[co]);
    }
    const content = text.slice(contentStart, closeAt);
    if (specPages !== undefined) {
      if (content !== specPages[k].ops) {
        fail(
          `page ${k}'s content stream differs from the spec's twin:\n--got--\n${content}\n--want--\n${specPages[k].ops}`,
          contentStart,
        );
      }
    }
    checkContentStream(content, `stream ${co}`);
  }
  return { pages: n, objects: count - 1, xrefAt };
}

// ------------------------------------------------- external validators --

/** The external validators this machine carries: an entry is true when the
 * binary answers on PATH (spawnSync only sets `error` when it could not
 * even launch — any exit code means the tool exists). */
export function externalValidators() {
  const has = (cmd, args) => {
    try {
      return spawnSync(cmd, args, { encoding: "latin1" }).error === undefined;
    } catch {
      return false;
    }
  };
  return {
    qpdf: has("qpdf", ["--version"]),
    pdftotext: has("pdftotext", ["-v"]),
  };
}

/** Run `cmd args... <file> tail...` over `buf` in a fresh temp directory,
 * returning { status, stdout, stderr }; the directory goes away afterwards.
 * (`tail` carries arguments that must follow the file — pdftotext's `-`
 * stdout marker.) */
function runExternal(cmd, args, buf, tail = []) {
  const dir = mkdtempSync(join(tmpdir(), "rho-pdf-oracle-"));
  const file = join(dir, "doc.pdf");
  try {
    writeFileSync(file, buf);
    const r = spawnSync(cmd, [...args, file, ...tail], { encoding: "latin1", maxBuffer: 16 * 1024 * 1024 });
    if (r.error !== undefined) throw new Error(`pdf-oracle: ${cmd} failed to run: ${r.error}`);
    return r;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** qpdf's own structural check over the bytes rho wrote: `--check` walks
 * the xref, every object's parsing and each stream's decoding — the
 * independent viewer-grade gate beside this file's parser. Throws with
 * qpdf's report on any nonzero exit. */
export function qpdfCheck(buf, label = "document") {
  const r = runExternal("qpdf", ["--check"], buf);
  if (r.status !== 0) {
    throw new Error(`pdf-oracle: qpdf rejected the ${label} (exit ${r.status}):\n${r.stdout}${r.stderr}`);
  }
  return r.stdout;
}

/** The viewer-side extraction: pdftotext reads the document the way a
 * reader's copy-paste would. The suite pins what comes back — the quick
 * text present, the glyph outlines (paths, not text) absent. */
export function pdftotextExtract(buf, label = "document") {
  const r = runExternal("pdftotext", ["-enc", "UTF-8"], buf, ["-"]);
  if (r.status !== 0) {
    throw new Error(`pdf-oracle: pdftotext failed on the ${label} (exit ${r.status}):\n${r.stderr}`);
  }
  return r.stdout;
}
