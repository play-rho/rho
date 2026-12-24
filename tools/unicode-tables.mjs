#!/usr/bin/env node
/**
 * tools/unicode-tables.mjs — generate the data tables of std/unicode.rho
 * (std/unicode's NFC/NFD, grapheme-cluster and East-Asian-width match
 * tables) from the committed UCD extracts in tools/unicode-data.mjs.
 *
 * THE SOURCE. The Unicode Character Database, snapshot 18.0.0 — the files
 * UnicodeData.txt, CompositionExclusions.txt, GraphemeBreakProperty.txt,
 * DerivedCoreProperties.txt and emoji-data.txt plus EastAsianWidth.txt from
 * unicode.org/Public/UCD, compacted into tools/unicode-data.mjs by
 * `--refresh` (which re-downloads the files and rewrites that module). The
 * committed extract is the public source; a machine without network can
 * always regenerate the unit from it.
 *
 * THE DERIVATION, per table:
 *   - decompBlob: every canonical decomposition expanded recursively into
 *     the FULL sequence (the runtime never recurses), the algorithmic Hangul
 *     syllables dropped (the runtime derives them by the UAX #15 formula).
 *   - pairBlob: the composition pair table, UAX #15's construction — for
 *     each precomposed character whose canonical decomposition has two or
 *     more characters, minus the composition exclusions, minus the raw
 *     singletons, minus the non-starter decompositions (a decomposition
 *     beginning with a nonzero-ccc character), the pair is (left, last)
 *     where left is the MAXIMAL composition of the decomposition's prefix
 *     (so E-macron-acute composes (Ē, ́) -> 1E14 even though its NFD has
 *     three characters). Built shortest-first; verified pair by pair against
 *     the host's NFC.
 *   - cccBlob: the nonzero combining classes, merged into ranges of
 *     CONSTANT class (the sorted runs where consecutive code points share
 *     a class).
 *   - gcbBlob: GraphemeBreakProperty's classes the rules read (L, V, T,
 *     Prepend, Extend, SpacingMark, Regional_Indicator, ZWJ, CR, LF,
 *     Control); LV/LVT stay algorithmic.
 *   - pictBlob: Extended_Pictographic. incbBlob: the InCB= sets (1
 *     Consonant, 2 Extend, 3 Linker) the GB9c rule reads — verified disjoint.
 *   - wideBlob: EastAsianWidth's W and F merged with the file's own
 *     default-W statement (the unassigned CJK blocks and the undesignated
 *     plane 2/3 ranges).
 *
 * THE SELF-CHECK. Before writing anything, the derived tables are exercised
 * through the SAME algorithms std/unicode.rho runs (this file carries their
 * JS twins, one per function) against the host's Unicode implementation:
 *   - NFD of every code point 0..0x10FFFF equals String.normalize("NFD")
 *     (surrogates skipped);
 *   - NFC of every starter-and-mark pair over a wide starter band equals
 *     String.normalize("NFC") (~11 million pairs);
 *   - NFC and NFD of a randomized 200k-string corpus equal the host's;
 *   - the grapheme cluster starts of curated fixtures and 60k randomized
 *     strings equal Intl.Segmenter's;
 *   - the wide table's spot answers match the UCD's published values.
 * A single mismatch aborts the generation with the failing input printed —
 * a wrong table never lands in the unit.
 *
 * Usage:
 *   node tools/unicode-tables.mjs                 # regenerate std/unicode.rho
 *   node tools/unicode-tables.mjs --refresh       # re-download the UCD files
 *                                                 # (unicode.org), rewrite
 *                                                 # tools/unicode-data.mjs, then
 *                                                 # regenerate as above
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { format } from "../packages/compiler/dist/src/index.js";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const unitPath = join(root, "packages", "std", "src", "unicode.rho");
const dataPath = join(root, "tools", "unicode-data.mjs");
const BEGIN = "// ---- generated data tables (node tools/unicode-tables.mjs) — begin ----";
const END = "// ---- generated data tables — end ----";

// --------------------------------------------------------- refresh mode --

/** The UCD files --refresh downloads, with the derived extract names. */
const UCD_FILES = [
  ["UnicodeData.txt", "https://www.unicode.org/Public/UCD/latest/ucd/UnicodeData.txt"],
  [
    "CompositionExclusions.txt",
    "https://www.unicode.org/Public/UCD/latest/ucd/CompositionExclusions.txt",
  ],
  [
    "GraphemeBreakProperty.txt",
    "https://www.unicode.org/Public/UCD/latest/ucd/auxiliary/GraphemeBreakProperty.txt",
  ],
  [
    "DerivedCoreProperties.txt",
    "https://www.unicode.org/Public/UCD/latest/ucd/DerivedCoreProperties.txt",
  ],
  ["emoji-data.txt", "https://www.unicode.org/Public/UCD/latest/ucd/emoji/emoji-data.txt"],
  ["EastAsianWidth.txt", "https://www.unicode.org/Public/UCD/latest/ucd/EastAsianWidth.txt"],
];

/** The default-W blocks EastAsianWidth.txt's header names (its own wording). */
const DEFAULT_W_BLOCKS = [
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xf900, 0xfaff],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];

const hex6 = (n) => n.toString(16).toUpperCase().padStart(6, "0");
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, "0");
/** Split "A..B" or "A" into [lo, hi]. */
function parseRange(text) {
  const parts = text.split("..");
  const lo = parseInt(parts[0], 16);
  const hi = parts.length === 2 ? parseInt(parts[1], 16) : lo;
  return [lo, hi];
}

function linesOf(text) {
  return text
    .split("\n")
    .map((l) => l.split("#")[0].trim())
    .filter((l) => l.length > 0);
}

function versionOf(eawText) {
  const m = /^# EastAsianWidth-(\d+\.\d+\.\d+)\.txt/m.exec(eawText);
  if (m === null) throw new Error("the EastAsianWidth.txt header names no version");
  return m[1];
}

/** Rebuilds tools/unicode-data.mjs from the downloaded UCD files. */
function refreshData(dir) {
  const read = (name) => readFileSync(join(dir, name), "utf8");
  const unicodeData = read("UnicodeData.txt");
  const compExcl = read("CompositionExclusions.txt");
  const gbp = read("GraphemeBreakProperty.txt");
  const dcp = read("DerivedCoreProperties.txt");
  const emoji = read("emoji-data.txt");
  const eaw = read("EastAsianWidth.txt");
  const version = versionOf(eaw);

  const decompRaw = [];
  const cccRaw = [];
  for (const line of unicodeData.split("\n").filter((l) => l.includes(";"))) {
    const f = line.split(";");
    const cp = parseInt(f[0], 16);
    const d = f[5].trim();
    if (d.length > 0 && !d.startsWith("<")) {
      decompRaw.push([cp, d.split(" ").map((h) => parseInt(h, 16))]);
    }
    const c = parseInt(f[3], 10);
    if (c > 0) cccRaw.push([cp, c]);
  }
  const DECOMP = decompRaw.map(([cp, seq]) => `${hex6(cp)}:${seq.map(hex6).join("+")}`).join(";");
  const CCC = cccRaw.map(([cp, c]) => `${hex6(cp)}:${hex2(c)}`).join(";");

  const GCB_NAMES = {
    CR: "9",
    LF: "A",
    Extend: "5",
    ZWJ: "8",
    Regional_Indicator: "7",
    Prepend: "4",
    SpacingMark: "6",
    L: "1",
    V: "2",
    T: "3",
    Control: "D",
  };
  const gcb = [];
  for (const line of linesOf(gbp)) {
    const [range, name] = line.split(";").map((s) => s.trim());
    // hasOwn: `name` comes from the downloaded Unicode data file, and a
    // bare member lookup would answer an inherited Object.prototype member
    // instead of the intended undefined.
    const cls = Object.hasOwn(GCB_NAMES, name) ? GCB_NAMES[name] : undefined;
    if (cls === undefined) continue;
    const [lo, hi] = parseRange(range);
    gcb.push(`${hex6(lo)}-${hex6(hi)}:${cls}`);
  }
  const pict = [];
  for (const line of linesOf(emoji)) {
    const parts = line.split(";").map((s) => s.trim());
    if (parts[1] === "Extended_Pictographic") {
      const [lo, hi] = parseRange(parts[0]);
      pict.push(`${hex6(lo)}-${hex6(hi)}`);
    }
  }
  const incb = [];
  for (const line of linesOf(dcp)) {
    const parts = line.split(";").map((s) => s.trim());
    if (parts[1] !== "InCB") continue;
    const kind = parts[2] === "Consonant" ? "1" : parts[2] === "Extend" ? "2" : "3";
    const [lo, hi] = parseRange(parts[0]);
    incb.push(`${hex6(lo)}-${hex6(hi)}:${kind}`);
  }

  // The East Asian width merge: explicit W/F, then the default-W blocks'
  // entries that carry no explicit value of their own.
  const eawEntries = new Map();
  for (const line of linesOf(eaw)) {
    const [range, names] = line.split(";").map((s) => s.trim());
    const [lo, hi] = parseRange(range);
    for (let cp = lo; cp <= hi; cp++) eawEntries.set(cp, names);
  }
  const inDefault = (cp) => DEFAULT_W_BLOCKS.some(([lo, hi]) => cp >= lo && cp <= hi);
  const wideCps = [];
  for (const [lo, hi] of DEFAULT_W_BLOCKS) {
    for (let cp = lo; cp <= hi; cp++) {
      const v = eawEntries.get(cp);
      if (v === undefined || v === "W" || v === "F") wideCps.push(cp);
    }
  }
  for (const [cp, v] of eawEntries) {
    if ((v === "W" || v === "F") && !inDefault(cp)) wideCps.push(cp);
  }
  wideCps.sort((a, b) => a - b);
  const wideRanges = [];
  for (const cp of wideCps) {
    if (wideRanges.length > 0 && wideRanges[wideRanges.length - 1][1] === cp - 1) {
      wideRanges[wideRanges.length - 1][1] = cp;
    } else {
      wideRanges.push([cp, cp]);
    }
  }
  const EAW = wideRanges.map(([lo, hi]) => `${hex6(lo)}-${hex6(hi)}`).join(";");
  const EXCL = compExcl
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"))
    .map((l) => hex6(parseInt(l.split(" ")[0], 16)))
    .join(";");

  const out = `/**
 * The committed UCD extracts tools/unicode-tables.mjs builds the std/unicode
 * data tables from — the public Unicode Character Database, snapshot
 * Unicode ${version}, compacted into one token string per table.
 * tools/unicode-tables.mjs --refresh re-downloads the UCD files from
 * unicode.org and rewrites this module; the formats, one constant per table:
 *
 *   DECOMP  "cp:len,dst,dst;..."   every canonical decomposition entry of
 *                                  UnicodeData.txt (field 6, non-'<'), the
 *                                  sequence as written (the generator expands
 *                                  recursion and drops the algorithmic Hangul
 *                                  syllables); 6-hex cp, 1-hex length, 6-hex
 *                                  destinations.
 *   CCC     "cp:cc;..."            every nonzero Canonical Combining Class
 *                                  (UnicodeData.txt field 4); 6-hex cp, 2-hex ccc.
 *   GCB     "lo-hi:cls;..."        GraphemeBreakProperty.txt, the classes the
 *                                  segmentation rules read; 6-hex inclusive
 *                                  range, 1-hex class (1 L, 2 V, 3 T, 4 Prepend,
 *                                  5 Extend, 6 SpacingMark, 7 Regional_Indicator,
 *                                  8 ZWJ, 9 CR, A LF, D Control); the LV/LVT
 *                                  classes stay algorithmic and are not listed.
 *   PICT    "lo-hi;..."            emoji-data.txt's Extended_Pictographic ranges.
 *   INCB    "lo-hi:kind;..."       DerivedCoreProperties.txt's InCB= sets
 *                                  (1 Consonant, 2 Extend, 3 Linker), the
 *                                  inputs of the GB9c rule.
 *   EAW     "lo-hi;..."            EastAsianWidth.txt's W and F ranges (the
 *                                  generator merges the file's default-W block
 *                                  statement in).
 *   EXCL    "cp;..."               CompositionExclusions.txt, the characters
 *                                  the composition pair table refuses by name.
 *
 * All hex is uppercase. Regenerate std/unicode.rho from these with:
 *   node tools/unicode-tables.mjs
 */

export const UNICODE_VERSION = "${version}";

export const DECOMP =
  "${DECOMP}";

export const CCC =
  "${CCC}";

export const GCB =
  "${gcb.join(";")}";

export const PICT =
  "${pict.join(";")}";

export const INCB =
  "${incb.join(";")}";

export const EAW =
  "${EAW}";

export const EXCL =
  "${EXCL}";
`;
  writeFileSync(dataPath, out);
  console.log(`rewrote ${dataPath} (Unicode ${version})`);
}

// ------------------------------------------------------------- derivation --

// ESM import of the data module.
async function importData() {
  return import(dataPath);
}

function deriveTables(D) {
  // --- canonical decomposition: expand recursion, drop Hangul syllables ---
  const rawMap = new Map();
  for (const entry of D.DECOMP.split(";").filter((t) => t.length > 0)) {
    const [cpHex, seqHex] = entry.split(":");
    rawMap.set(parseInt(cpHex, 16), seqHex.split("+").map((h) => parseInt(h, 16)));
  }
  const full = new Map();
  function expand(cp, stack) {
    const memo = full.get(cp);
    if (memo !== undefined) return memo;
    const raw = rawMap.get(cp);
    if (raw === undefined) return [cp];
    if (stack.has(cp)) throw new Error(`canonical decomposition cycle at U+${cp.toString(16)}`);
    stack.add(cp);
    const out = [];
    for (const s of raw) out.push(...expand(s, stack));
    stack.delete(cp);
    full.set(cp, out);
    return out;
  }
  for (const cp of rawMap.keys()) expand(cp, new Set());
  const decomp = [...full.entries()].filter(([cp]) => !(cp >= 0xac00 && cp <= 0xd7a3));
  decomp.sort((a, b) => a[0] - b[0]);
  const DECOMP = decomp
    .map(([cp, seq]) => `${hex6(cp)}:${seq.length.toString(16).toUpperCase()},${seq.map(hex6).join(",")}`)
    .join(";");

  // --- combining classes, merged into constant-class ranges ---
  const cccPairs = D.CCC.split(";").filter((t) => t.length > 0).map((t) => {
    const [cpHex, ccHex] = t.split(":");
    return [parseInt(cpHex, 16), parseInt(ccHex, 16)];
  });
  cccPairs.sort((a, b) => a[0] - b[0]);
  const cccRanges = [];
  for (const [cp, cc] of cccPairs) {
    const last = cccRanges[cccRanges.length - 1];
    if (last !== undefined && last[1] === cp - 1 && last[2] === cc) {
      last[1] = cp;
    } else {
      cccRanges.push([cp, cp, cc]);
    }
  }
  const CCC = cccRanges.map(([lo, hi, cc]) => `${hex6(lo)},${hex6(hi)},${hex2(cc)}`).join(";");

  // --- the composition pair table (see the header's derivation) ---
  const exclusions = new Set(
    D.EXCL.split(";").filter((t) => t.length > 0).map((h) => parseInt(h, 16)),
  );
  const cccOf = new Map(cccPairs);
  const candidates = decomp
    .filter(([cp, seq]) => seq.length >= 2 && !exclusions.has(cp) && rawMap.get(cp).length !== 1 && !cccOf.has(seq[0]))
    .map(([cp, seq]) => ({ cp, seq, len: seq.length }))
    .sort((a, b) => a.len - b.len);
  const pairMap = new Map();
  const keyOf = (a, b) => a * 0x110000 + b;
  const composeRaw = (a, b) => pairMap.get(keyOf(a, b));
  for (const { cp, seq } of candidates) {
    let left = seq[0];
    let ok = true;
    for (let k = 1; k < seq.length - 1; k++) {
      const c = composeRaw(left, seq[k]);
      if (c === undefined) {
        ok = false;
        break;
      }
      left = c;
    }
    if (!ok) throw new Error(`U+${cp.toString(16)}: the decomposition prefix does not compose`);
    pairMap.set(keyOf(left, seq[seq.length - 1]), cp);
  }
  const pairEntries = [...pairMap.entries()].sort((x, y) => x[0] - y[0]);
  const PAIR = pairEntries
    .map(([k, v]) => {
      const a = Math.floor(k / 0x110000);
      const b = k % 0x110000;
      return `${hex6(a)},${hex6(b)},${hex6(v)}`;
    })
    .join(";");
  return { DECOMP, PAIR, CCC, decomp, pairs: pairEntries, cccRanges };
}

/** GCB / PICT / INCB / EAW pass through as sorted "lo,hi,v" token lists. */
function deriveRanges(D) {
  const toTokens = (text, hasKind) => {
    const rows = text
      .split(";")
      .filter((t) => t.length > 0)
      .map((t) => {
        const [range, kind] = t.split(":");
        // The committed extracts spell ranges "lo-hi" (the UCD files'
        // "lo..hi" spelling is compacted away by --refresh).
        const [loHex, hiHex = loHex] = range.split("-");
        const lo = parseInt(loHex, 16);
        const hi = parseInt(hiHex, 16);
        return [lo, hi, hasKind ? parseInt(kind, 16) : 1];
      });
    rows.sort((a, b) => a[0] - b[0]);
    // disjointness is a table law; an overlap would break the binary search
    for (let i = 1; i < rows.length; i++) {
      if (rows[i - 1][1] >= rows[i][0]) {
        throw new Error(`overlapping ranges ${rows[i - 1]} and ${rows[i]}`);
      }
    }
    return rows.map(([lo, hi, v]) => `${hex6(lo)},${hex6(hi)},${hex2(v)}`).join(";");
  };
  return {
    GCB: toTokens(D.GCB, true),
    PICT: toTokens(D.PICT, false),
    INCB: toTokens(D.INCB, true),
    WIDE: toTokens(D.EAW, false),
  };
}

// ------------------------------------------------------------ JS twins --
//
// The JS twins of std/unicode.rho's algorithms — one function per unit
// function, over the derived tables, so the self-check exercises exactly the
// runtime's laws.

function twins(D, pairEntries) {
  const rawMap = new Map();
  for (const entry of D.DECOMP.split(";").filter((t) => t.length > 0)) {
    const [cpHex, seqHex] = entry.split(":");
    rawMap.set(parseInt(cpHex, 16), seqHex.split("+").map((h) => parseInt(h, 16)));
  }
  const fullMap = new Map();
  function expand(cp, stack) {
    const memo = fullMap.get(cp);
    if (memo !== undefined) return memo;
    const raw = rawMap.get(cp);
    if (raw === undefined) return [cp];
    if (stack.has(cp)) throw new Error("cycle");
    stack.add(cp);
    const out = [];
    for (const s of raw) out.push(...expand(s, stack));
    stack.delete(cp);
    fullMap.set(cp, out);
    return out;
  }
  for (const cp of rawMap.keys()) expand(cp, new Set());
  const decompTable = new Map([...fullMap].filter(([cp]) => !(cp >= 0xac00 && cp <= 0xd7a3)));
  const cccMap = new Map(
    D.CCC.split(";").filter((t) => t.length > 0).map((t) => {
      const [cpHex, ccHex] = t.split(":");
      return [parseInt(cpHex, 16), parseInt(ccHex, 16)];
    }),
  );
  const pairMap = new Map();
  const keyOf = (a, b) => a * 0x110000 + b;
  for (const [k, v] of pairEntries) pairMap.set(k, v);
  const cccOf = (cp) => cccMap.get(cp) ?? 0;
  function decomposeCp(cp, out) {
    if (cp >= 0xac00 && cp <= 0xd7a3) {
      const si = cp - 0xac00;
      out.push(0x1100 + Math.floor(si / 588));
      out.push(0x1161 + Math.floor((si % 588) / 28));
      const t = si % 28;
      if (t !== 0) out.push(0x11a7 + t);
      return;
    }
    const seq = decompTable.get(cp);
    if (seq === undefined) {
      out.push(cp);
      return;
    }
    for (const s of seq) out.push(s);
  }
  function canonicalOrder(cps) {
    for (let i = 1; i < cps.length; i++) {
      const cc = cccOf(cps[i]);
      if (cc === 0) continue;
      let j = i;
      while (j > 0) {
        const prev = cccOf(cps[j - 1]);
        if (prev === 0 || prev <= cc) break;
        const t = cps[j];
        cps[j] = cps[j - 1];
        cps[j - 1] = t;
        j -= 1;
      }
    }
  }
  function composePair(a, b) {
    if (a >= 0x1100 && a <= 0x1112 && b >= 0x1161 && b <= 0x1175) {
      return 0xac00 + (a - 0x1100) * 588 + (b - 0x1161) * 28;
    }
    if (a >= 0xac00 && a <= 0xd7a3 && (a - 0xac00) % 28 === 0 && b >= 0x11a8 && b <= 0x11c2) {
      return a + (b - 0x11a8) + 1;
    }
    return pairMap.get(keyOf(a, b)) ?? -1;
  }
  function compose(cps) {
    const out = [];
    let starter = -1;
    let lastCC = 0;
    for (let i = 0; i < cps.length; i++) {
      const cc = cccOf(cps[i]);
      if (starter >= 0 && (lastCC === 0 || lastCC < cc)) {
        const c = composePair(out[starter], cps[i]);
        if (c >= 0) {
          out[starter] = c;
          continue;
        }
      }
      if (cc === 0) {
        starter = out.length;
        lastCC = 0;
      } else {
        lastCC = cc;
      }
      out.push(cps[i]);
    }
    return out;
  }
  const nfd = (s) => {
    const out = [];
    for (const ch of s) decomposeCp(ch.codePointAt(0), out);
    canonicalOrder(out);
    return out;
  };
  const nfc = (s) => compose(nfd(s));
  const toStr = (cps) => cps.map((c) => String.fromCodePoint(c)).join("");
  return { nfd, nfc, toStr, cccOf };
}

// -------------------------------------------------------------- emitter --

// The derived blob strings parse back into the arrays the runtime reads.
// The blob spelling stays the generator's intermediate representation (the
// self-check twins exercise it); the unit's constants carry the PARSED
// arrays, so the runtime never parses anything per call.

function rangesFrom(blob) {
  const lo = [];
  const hi = [];
  const v = [];
  for (const token of blob.split(";").filter((t) => t.length > 0)) {
    const [a, b, c] = token.split(",");
    lo.push(parseInt(a, 16));
    hi.push(parseInt(b, 16));
    v.push(parseInt(c, 16));
  }
  return { lo, hi, v };
}

function decompFrom(blob) {
  const keys = [];
  const vals = [];
  const offs = [0];
  for (const token of blob.split(";").filter((t) => t.length > 0)) {
    const [keyHex, rest] = token.split(":");
    // The blob's per-entry spelling is "key:len,d,d" — the length rides its
    // own field; the destinations follow.
    const fields = rest.split(",");
    const seq = fields.slice(1);
    if (parseInt(fields[0], 16) !== seq.length) {
      throw new Error(`decomp blob length field disagrees at ${keyHex}`);
    }
    keys.push(parseInt(keyHex, 16));
    for (const d of seq) vals.push(parseInt(d, 16));
    offs.push(vals.length);
  }
  return { keys, vals, offs };
}

function pairsFrom(blob) {
  const keys = [];
  const vals = [];
  for (const token of blob.split(";").filter((t) => t.length > 0)) {
    const [aHex, bHex, vHex] = token.split(",");
    keys.push(BigInt(parseInt(aHex, 16)) * 0x110000n + BigInt(parseInt(bHex, 16)));
    vals.push(parseInt(vHex, 16));
  }
  return { keys, vals };
}

const i32List = (xs) => `[${xs.join(", ")}]`;
const i64List = (xs) => `[${xs.map((k) => `${k}i64`).join(", ")}]`;

/**
 * The rho data block the generator writes between the markers: the tables
 * as AGGREGATE CONSTANTS (one static object per table below the heap
 * start; every function reads its table, nothing parses per call). The
 * caller canonicalizes the whole unit with the formatter, so the emitted
 * spelling only has to parse.
 */
function renderBlock(derived) {
  const constant = (doc, decl) =>
    [
      `/// ${doc}`,
      `/// Generated by tools/unicode-tables.mjs from the committed UCD`,
      `/// extracts (Unicode 18.0.0); do not edit by hand.`,
      decl,
      ``,
    ].join("\n");
  const decomp = decompFrom(derived.DECOMP);
  const pairs = pairsFrom(derived.PAIR);
  const ccc = rangesFrom(derived.CCC);
  const gcb = rangesFrom(derived.GCB);
  const pict = rangesFrom(derived.PICT);
  const incb = rangesFrom(derived.INCB);
  const wide = rangesFrom(derived.WIDE);
  const parts = [
    BEGIN,
    ``,
    constant(
      "The canonical-decomposition table: sorted keys, the concatenated destination sequences, and one offset per key (plus a trailing end).",
      `pub const DECOMP: DecompTable = DecompTable { keys: ${i32List(decomp.keys)}, vals: ${i32List(decomp.vals)}, offs: ${i32List(decomp.offs)} };`,
    ),
    constant(
      "The composition pair table: packed (a * 1114112 + b) keys sorted ascending with the composed character each answers.",
      `pub const PAIRS: PairTable = PairTable { keys: ${i64List(pairs.keys)}, vals: ${i32List(pairs.vals)} };`,
    ),
    constant(
      "The nonzero canonical combining classes as constant-class ranges",
      `pub const CCC: Ranges = Ranges { lo: ${i32List(ccc.lo)}, hi: ${i32List(ccc.hi)}, v: ${i32List(ccc.v)} };`,
    ),
    constant(
      "The grapheme classes the UAX #29 rules read, as value ranges.",
      `pub const GCB: Ranges = Ranges { lo: ${i32List(gcb.lo)}, hi: ${i32List(gcb.hi)}, v: ${i32List(gcb.v)} };`,
    ),
    constant(
      "The Extended_Pictographic ranges (value 01).",
      `pub const PICT: Ranges = Ranges { lo: ${i32List(pict.lo)}, hi: ${i32List(pict.hi)}, v: ${i32List(pict.v)} };`,
    ),
    constant(
      "The InCB sets (1 Consonant, 2 Extend, 3 Linker) of the GB9c rule.",
      `pub const INCB: Ranges = Ranges { lo: ${i32List(incb.lo)}, hi: ${i32List(incb.hi)}, v: ${i32List(incb.v)} };`,
    ),
    constant(
      "The East Asian W and F ranges (value 01), the file's default-W statement merged in.",
      `pub const WIDE: Ranges = Ranges { lo: ${i32List(wide.lo)}, hi: ${i32List(wide.hi)}, v: ${i32List(wide.v)} };`,
    ),
    `// ---- generated data tables — end ----`,
  ].join("\n");
  return parts;
}

function rewriteUnit(block) {
  const src = readFileSync(unitPath, "utf8");
  const at = src.indexOf(BEGIN);
  const end = src.indexOf(END);
  if (at < 0 || end < 0 || end < at) {
    throw new Error(`${unitPath} carries no generated-data markers`);
  }
  const assembled = src.slice(0, at) + block + src.slice(end + END.length);
  // The std corpus is held formatter-clean; the generated block lands in
  // canonical shape here, so `rho fmt` never moves it afterwards.
  const canonical = format(assembled);
  if (format(canonical) !== canonical) {
    throw new Error("the assembled unit is not formatter-stable");
  }
  writeFileSync(unitPath, canonical);
}

// ------------------------------------------------------------ self-check --

function fail(message) {
  throw new Error(`SELF-CHECK FAILED: ${message}`);
}

function runChecks(tw, ranges, markList) {
  const { nfd, nfc, toStr } = tw;
  // 1. NFD of every code point.
  let checked = 0;
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const s = String.fromCodePoint(cp);
    if (toStr(nfd(s)) !== s.normalize("NFD")) {
      fail(`NFD(U+${cp.toString(16)}) != host NFD`);
    }
    checked++;
  }
  console.log(`  nfd single-cp sweep: ${checked} code points, 0 mismatches`);

  // 2. NFC over the starter-and-mark grid (a wide starter band x every mark).
  let bad2 = 0;
  let checked2 = 0;
  for (let a = 0x20; a <= 0x2fff; a++) {
    if (a >= 0xd800 && a <= 0xdfff) continue;
    for (const b of markList) {
      const s = String.fromCodePoint(a) + String.fromCodePoint(b);
      checked2++;
      if (toStr(nfc(s)) !== s.normalize("NFC")) {
        bad2++;
        if (bad2 < 6) fail(`NFC(U+${a.toString(16)} U+${b.toString(16)}) != host NFC`);
      }
    }
  }
  console.log(`  nfc starter+mark grid: ${checked2} pairs, ${bad2} mismatches`);

  // 3. Randomized NFC/NFD corpus.
  let seed = 99001;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x80000000;
  };
  const pool = [
    0x41, 0xe9, 0x300, 0x301, 0x316, 0x1100, 0x1161, 0x11a8, 0xac00, 0xac01, 0x2126, 0x1e14,
    0x1e15, 0x3b1, 0x3ac, 0x1f71, 0x344, 0x308, 0xf71, 0xf72, 0xf73, 0x5d0, 0x5b0, 0x645, 0x654,
    0x3400, 0x4e00, 0x2000, 0x10ffff, 0x2460, 0x1f600, 0x200d,
  ];
  let bad3 = 0;
  for (let t = 0; t < 200000; t++) {
    const n = 1 + Math.floor(rnd() * 10);
    let s = "";
    for (let i = 0; i < n; i++) s += String.fromCodePoint(pool[Math.floor(rnd() * pool.length)]);
    if (toStr(nfc(s)) !== s.normalize("NFC")) {
      bad3++;
      if (bad3 < 6) fail(`NFC(${JSON.stringify(s)}) != host NFC`);
    }
    if (toStr(nfd(s)) !== s.normalize("NFD")) {
      bad3++;
      if (bad3 < 6) fail(`NFD(${JSON.stringify(s)}) != host NFD`);
    }
  }
  console.log(`  nfc/nfd random corpus: 200000 strings, ${bad3} mismatches`);

  // 4. Grapheme cluster starts against Intl.Segmenter.
  const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
  const NAME2CLS = {
    CR: 9,
    LF: 10,
    Extend: 5,
    ZWJ: 8,
    Regional_Indicator: 7,
    Prepend: 4,
    SpacingMark: 6,
    L: 1,
    V: 2,
    T: 3,
    Control: 13,
  };
  const gcbList = [...ranges.GCB.split(";").filter((t) => t.length > 0)].map((t) => {
    const [lo, hi, v] = t.split(",").map((h) => parseInt(h, 16));
    return [lo, hi, v];
  });
  const pictList = [...ranges.PICT.split(";").filter((t) => t.length > 0)].map((t) => {
    const [lo, hi, v] = t.split(",").map((h) => parseInt(h, 16));
    return [lo, hi];
  });
  const incbList = [...ranges.INCB.split(";").filter((t) => t.length > 0)].map((t) => {
    const [lo, hi, v] = t.split(",").map((h) => parseInt(h, 16));
    return [lo, hi, v];
  });
  const inRanges = (list, cp) => list.some(([lo, hi]) => cp >= lo && cp <= hi);
  const rangesAt = (list, cp) => {
    for (const [lo, hi, v] of list) if (cp >= lo && cp <= hi) return v;
    return 0;
  };
  const classOf = (cp) => {
    const v = rangesAt(gcbList, cp);
    if (v !== 0) return v;
    if (cp >= 0xac00 && cp <= 0xd7a3) return (cp - 0xac00) % 28 === 0 ? 11 : 12;
    return 0;
  };
  const isPict = (cp) => inRanges(pictList, cp);
  function breakBetween(cs, i, clsCache, riRun) {
    const p = clsCache[i - 1];
    const c = clsCache[i];
    const cp = cs[i];
    if (p === 9 && c === 10) return false;
    if (p === 9 || p === 10 || p === 13) return true;
    if (c === 9 || c === 10 || c === 13) return true;
    if (p === 1 && (c === 1 || c === 2 || c === 11 || c === 12)) return false;
    if ((p === 11 || p === 2) && (c === 2 || c === 3)) return false;
    if ((p === 12 || p === 3) && c === 3) return false;
    if (c === 5 || c === 8) return false;
    if (c === 6) return false;
    if (p === 4) return false;
    if (c === 0 && rangesAt(incbList, cp) === 1) {
      let j = i - 1;
      while (j >= 0 && rangesAt(incbList, cs[j]) === 2) j -= 1;
      if (j >= 0 && rangesAt(incbList, cs[j]) === 3) return false;
    }
    if (p === 8 && isPict(cp)) {
      let j = i - 1;
      while (j >= 1 && clsCache[j - 1] === 5) j -= 1;
      if (j >= 1 && isPict(cs[j - 1])) return false;
    }
    if (p === 7 && c === 7) return riRun % 2 !== 1;
    return true;
  }
  function starts(s) {
    const cs = [...s].map((ch) => ch.codePointAt(0));
    const clsCache = cs.map(classOf);
    const out = [];
    if (cs.length > 0) out.push(0);
    let riRun = clsCache.length > 0 && clsCache[0] === 7 ? 1 : 0;
    for (let i = 1; i < cs.length; i++) {
      const b = breakBetween(cs, i, clsCache, riRun);
      if (b) out.push(i);
      if (clsCache[i] === 7) riRun = b ? 1 : riRun + 1;
      else riRun = 0;
    }
    return out;
  }
  function icuStarts(s) {
    const cps = [...s];
    const map = [];
    let u = 0;
    for (let k = 0; k < cps.length; k++) {
      map.push(u);
      u += cps[k].length;
    }
    const out = [];
    for (const s0 of seg.segment(s)) {
      const at = map.indexOf(s0.index);
      if (at < 0) return null;
      out.push(at);
    }
    return out;
  }
  const fixtures = [
    "a", "", "abc", "a\u0301b", "e\u0301", "a\u0300\u0301", "\u00e9", "a\u0903", "a\u0591\u0300",
    "\ud801\udc2a", "a\u0600b", "\u0600b", "a\u200db",
    "\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67",
    "\ud83d\udc68\u200d\u0301\u200d\ud83d\udc69", "\ud83d\udc41\ufe0f\u200d\ud83d\udd65",
    "\ud83d\udc4d\ud83c\udffd",
    "\ud83c\uddeb\ud83c\uddf7\ud83c\uddeb\ud83c\uddf7", "\ud83c\uddeb",
    "a\ud83c\uddeb\ud83c\uddf7b", "\r\n", "a\r\nb", "\r", "\n\r", "a\u0000b", "\u0000",
    "a\u200c\u0301", "\u1100\u1161", "\u1100\u1161\u11a8", "\uac01", "\uac00\u11a8",
    "\u1161\u11a8", "\u1100\u1100", "\u1100\u1161a", "\uac00\u0020", "가나다",
    "\u1100\u1161\u11a8\u11a8", "\u11a8\u11a8", "a\u00adb", "\u0301", "\u0301\u0301",
    "\ud83d\ude00\u0301", "x\u0301\u0903y",
    "\ud83d\udc68\u200d\ud83d\udc68\u200d\ud83d\udc66\u200d\ud83d\udc66",
    "\u0f40\u0f71\u0f72", "\u0f40\u0f73", "\u0061\u0308\u0301", "\u0344", "\u0344a", "\u212b",
    "\u2126", "a\u2126", "\ud83d\ude00\ud83d\ude00",
    "\ud83d\ude00\u200d\ud83d\ude00", "\u200d", "a\u200d", "\u200da",
    "\ud83d\ude00\u200d", "\ud83d\ude00\u200db", "\u0645\u0654", "\u0627\u0654",
    "\ud804\udd00\u0301", "\u0915\u094d\u0915", "\u0915\u094d\u094d\u0915", "\u0915\u0915",
    "\u0915\u093e", "\u0915\u094d\u0925", "\u0915\u093e\u0915", "\u0915\u094d\u200d\u0915",
    "\u0915\u0301\u094d\u0915", "\u0915\u094d\u093e\u0915", "a\u0301\u0903\u200d\u0903",
    "\u0f40\u0f71\u0f72\u0f40", "\ud83d\ude00\u200d\u200d\ud83d\ude00",
    "\ud83d\ude00\u0301\u200d\ud83d\ude00", "\ud83d\ude00\u200d\u0301\ud83d\ude00",
    "\ud83d\ude00\u0301\u0301\u200d\ud83d\ude00",
  ];
  let checked4 = 0;
  let bad4 = 0;
  for (const s of fixtures) {
    const a = starts(s).join(",");
    const b = icuStarts(s);
    checked4++;
    if (b === null || a !== b.join(",")) {
      bad4++;
      if (bad4 < 6) fail(`graphemes(${JSON.stringify(s)}) starts ${a} != host ${b?.join(",")}`);
    }
  }
  let seed4 = 777;
  const rnd4 = () => {
    seed4 = (seed4 * 1103515245 + 12345) & 0x7fffffff;
    return seed4 / 0x80000000;
  };
  const gpool = [
    0x61, 0x62, 0x300, 0x301, 0x316, 0x200d, 0x1f600, 0x1f1eb, 0x1f1f7, 0x1100, 0x1161, 0x11a8,
    0xac00, 0xac01, 0x0903, 0x0600, 0x0308, 0x1f3fb, 0x20e3, 0xfe0f, 0xa, 0xd, 0xad, 0x344,
    0x1f441, 0xfe0e, 0x915, 0x94d, 0x93e, 0x591, 0xf71, 0xf72, 0x2e3a, 0x1f9d1,
  ];
  for (let t = 0; t < 60000; t++) {
    const n = 1 + Math.floor(rnd4() * 14);
    let s = "";
    for (let i = 0; i < n; i++) s += String.fromCodePoint(gpool[Math.floor(rnd4() * gpool.length)]);
    const a = starts(s).join(",");
    const b = icuStarts(s);
    checked4++;
    if (b === null || a !== b.join(",")) {
      bad4++;
      if (bad4 < 6) fail(`graphemes(${JSON.stringify(s)}) starts ${a} != host ${b?.join(",")}`);
    }
  }
  console.log(`  graphemes vs Intl.Segmenter: ${checked4} strings, ${bad4} mismatches`);

  // 5. Wide-table spot checks (the UCD's published answers).
  const wideHas = (cp) => inRanges(
    ranges.WIDE.split(";").filter((t) => t.length > 0).map((t) => {
      const [lo, hi] = t.split(",").map((h) => parseInt(h, 16));
      return [lo, hi];
    }),
    cp,
  );
  const spots = [
    [0x4e2a, true], [0xff21, true], [0x41, false], [0xe9, false], [0x1f600, true],
    [0xac00, true], [0x3001, true], [0x30fc, true], [0x2014, false], [0x201c, false],
    [0x4db8, true], [0x378, false], [0x1f3fb, true], [0x1f98e, true],
  ];
  for (const [cp, want] of spots) {
    if (wideHas(cp) !== want) fail(`wide(U+${cp.toString(16)}) = ${wideHas(cp)}, want ${want}`);
  }
  console.log(`  wide spot checks: ${spots.length} answers match the UCD`);
}

// ------------------------------------------------------------------- main --

const refresh = process.argv.includes("--refresh");
if (refresh) {
  const { mkdtempSync, readdirSync, cpSync, rmSync } = await import("node:fs");
  const os = await import("node:os");
  const tmp = mkdtempSync(join(os.tmpdir(), "rho-ucd-"));
  const { execFileSync } = await import("node:child_process");
  for (const [name, url] of UCD_FILES) {
    execFileSync("curl", ["-sL", "--max-time", "60", "-o", join(tmp, name), url], { stdio: "inherit" });
  }
  refreshData(tmp);
  rmSync(tmp, { recursive: true, force: true });
}

const D = await importData();
console.log(`deriving std/unicode's tables from the committed extracts (Unicode ${D.UNICODE_VERSION})`);
const derived = deriveTables(D);
const ranges = deriveRanges(D);
const tw = twins(D, derived.pairs);
const markList = D.CCC.split(";")
  .filter((t) => t.length > 0)
  .map((t) => parseInt(t.split(":")[0], 16));
console.log("self-checking the derived tables against the host Unicode implementation");
runChecks(tw, ranges, markList);
rewriteUnit(renderBlock({ ...derived, ...ranges }));
console.log(`wrote the data block of ${unitPath}`);
console.log(
  `  decomp ${derived.DECOMP.length}B, pairs ${derived.PAIR.length}B, ccc ${derived.CCC.length}B, ` +
    `gcb ${ranges.GCB.length}B, pict ${ranges.PICT.length}B, incb ${ranges.INCB.length}B, wide ${ranges.WIDE.length}B`,
);
