#!/usr/bin/env node
/**
 * tools/tex-patterns.mjs — generate std/hyphen.rho, the English
 * hyphenation patterns std/tex builds its discretionary breaks from.
 *
 * THE SOURCE. TeX's American-English pattern set: the file hyphen.us
 * (equivalently hyph-en-us.tex, the "ushyphmax" set Kuiken published in
 * TUGboat 10 (1989) 337-341), found through `kpsewhich hyphen.us`, then
 * `kpsewhich hyph-en-us.tex`, then the stock TeX Live tree. The set's own
 * license permits redistribution with the notice preserved, and the
 * generated unit carries that notice plus DEK's exception list the file
 * ships.
 *
 * THE FALLBACK. A machine without TeX regenerates from the compact subset
 * embedded below: the most productive 600 patterns of the full set,
 * selected by counting how many words of /usr/share/dict/words (web2)
 * contain each pattern's letters as a substring (leading-dot patterns
 * counted as word prefixes, trailing-dot as suffixes). Coverage is
 * necessarily partial; the generated unit's doc states which build it
 * carries. Refresh with: node tools/tex-patterns.mjs --refresh-fallback
 *
 * THE ENCODING. Patterns are lowercase a-z plus digit values 1..9 and the
 * dot boundary marker. Digit 0 never occurs in this set and would be a
 * no-op under the matching law (it cannot raise a max-odd or lower a
 * min-even), so it is dropped. The blob is the patterns joined by single
 * spaces, bucketed by each pattern's first non-digit character ('.' first,
 * then 'a'..'z'); bucketEnds carries exclusive CHAR offsets per bucket, so
 * the rho matcher scans only the bucket that can match at a position. One
 * string literal compiles fast; there is no runtime trie build — the blob
 * IS the match table.
 *
 * THE MATCHING LAW (implemented identically by the generated rho matcher
 * and by jsHyphenate here, whose output pins the doc example, and verified
 * against \showhyphens itself): pad the word with a dot at each end; at
 * every alignment scan the bucket of the padded character; a pattern's
 * chars (dots included) must match; the digit after the pattern's l-th
 * character lands at word gap (anchor + l - 1); gaps keep the MAXIMUM
 * value; a break is legal where the winning value is odd, inside the
 * hyphen mins (left 2, right 3). Exception words pin their printed break
 * points verbatim.
 *
 * Usage:
 *   node tools/tex-patterns.mjs                    # regenerate the unit
 *   node tools/tex-patterns.mjs --fallback         # force the embedded set
 *   node tools/tex-patterns.mjs --refresh-fallback # re-pick the 600
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outPath = join(root, "packages", "rho-libs", "graphics", "hyphen.rho");

// ------------------------------------------------------------- sources --

function findPatternFile() {
  // The plain-TeX set (Knuth's hyphen.tex; the classic Unix distributions
  // ship the same patterns as hyphen.us) first: it is the set the
  // self-check's \\showhyphens answers come from. Kuiken's extended
  // ushyphmax set is the fallback source.
  for (const name of ["hyphen.us", "hyphen.tex", "hyph-en-us.tex"]) {
    try {
      const p = execFileSync("kpsewhich", [name], { encoding: "utf8" }).trim();
      if (p && existsSync(p)) return p;
    } catch {
      // no TeX on PATH; keep looking
    }
  }
  for (const year of ["2025", "2024", "2023"]) {
    const p = `/usr/local/texlive/${year}/texmf-dist/tex/generic/hyphen/hyphen.tex`;
    if (existsSync(p)) return p;
    const u = `/usr/local/texlive/${year}/texmf-dist/tex/generic/hyph-utf8/patterns/tex/hyph-en-us.tex`;
    if (existsSync(u)) return u;
  }
  return null;
}

function parseTeXPatterns(text) {
  const at = text.indexOf("\\patterns{");
  if (at < 0) throw new Error("no \\patterns{ block in the source file");
  const end = text.indexOf("\n}", at);
  const tokens = text
    .slice(at + "\\patterns{".length, end)
    .split("\n")
    .map((l) => l.split("%")[0])
    .join(" ")
    .split(/\s+/)
    .filter((t) => t.length > 0);
  let exceptions = [];
  const hat = text.indexOf("\\hyphenation{");
  if (hat >= 0) {
    const hend = text.indexOf("\n}", hat);
    exceptions = text
      .slice(hat + "\\hyphenation{".length, hend)
      .split(/\s+/)
      .filter((t) => t.length > 0);
  }
  return { patterns: tokens, exceptions };
}

// The pattern grammar: an optional dot on either side, then letters with
// single digit values between them (a leading or trailing digit values
// the edge gap). The set never dots both sides at once.
const PATTERN_RE = /^\.?[0-9]?[a-z](?:[0-9]?[a-z])*[0-9]?\.?$/;

function validate(patterns) {
  const seen = new Set();
  for (const p of patterns) {
    if (!PATTERN_RE.test(p)) throw new Error(`pattern ${JSON.stringify(p)} fails the grammar`);
    if (/[0-9][0-9]/.test(p)) throw new Error(`pattern ${JSON.stringify(p)} has adjacent digits`);
    if (seen.has(p)) throw new Error(`pattern ${JSON.stringify(p)} repeated`);
    seen.add(p);
  }
}

// ----------------------------------------------------------- fallback --

// The committed fallback subset: the selection the last --refresh-fallback
// run produced (see the header for the selection law).
let FALLBACK_PATTERNS = [
    ".ant4",
    ".ca4t",
    ".ch4",
    ".ci2",
    ".co4r",
    ".ga2",
    ".ge2",
    ".he2",
    ".in1",
    ".in3s",
    ".le2",
    ".me2",
    ".mis1",
    ".out3",
    ".res2",
    ".semi5",
    ".sh2",
    ".si2",
    ".st4",
    ".sy2",
    ".ta4",
    ".te4",
    ".th2",
    ".ti2",
    ".un1a",
    ".un1e",
    ".under5",
    ".up3",
    "1bat",
    "1bel",
    "1bil",
    "1c4l4",
    "1ca",
    "1cen",
    "1ci",
    "1co",
    "1cy",
    "1d2a",
    "1d4i3a",
    "1den",
    "1dio",
    "1do",
    "1dr",
    "1du",
    "1exp",
    "1fa",
    "1fi",
    "1fo",
    "1fy",
    "1ga",
    "1gen",
    "1geo",
    "1gi4a",
    "1gle",
    "1go",
    "1gr",
    "1gy",
    "1head",
    "1hous",
    "1je",
    "1l4ine",
    "1lut",
    "1ly",
    "1ma",
    "1men",
    "1mo",
    "1mu",
    "1na",
    "1nen",
    "1nes",
    "1nou",
    "1o1gis",
    "1ogy",
    "1p2l2",
    "1p4or",
    "1pa",
    "1phy",
    "1pos",
    "1sio",
    "1sis",
    "1siv",
    "1so",
    "1su",
    "1ta",
    "1tee",
    "1tent",
    "1teri",
    "1tia",
    "1tim",
    "1tio",
    "1tiv",
    "1tiz",
    "1to",
    "1tra",
    "1tu",
    "1ty",
    "1va",
    "1wo2",
    "1zo",
    "2a2r",
    "2adi",
    "2ale",
    "2ang",
    "2b1b",
    "2b5s2",
    "2c1it",
    "2c1t",
    "2ce.",
    "2ch",
    "2cin",
    "2d1ed",
    "2d1s2",
    "2de.",
    "2dly",
    "2e1b",
    "2erb",
    "2ero",
    "2ess",
    "2fin",
    "2ft",
    "2gam",
    "2ge.",
    "2h1n",
    "2i1a",
    "2i1no",
    "2ici",
    "2id",
    "2ie4",
    "2ig",
    "2ilit",
    "2in.",
    "2ine",
    "2ini",
    "2inn",
    "2ins",
    "2io",
    "2ip",
    "2is.",
    "2is1c",
    "2ite",
    "2ith",
    "2itio",
    "2iv",
    "2l1b",
    "2l1n2",
    "2l1s2",
    "2ld",
    "2lf",
    "2lm",
    "2lp",
    "2lys4",
    "2med",
    "2mes",
    "2n1a2b",
    "2n1s2",
    "2ne.",
    "2ned",
    "2ok",
    "2ond",
    "2oph",
    "2p1s2",
    "2p1t",
    "2p2ed",
    "2r2ed",
    "2rab",
    "2re.",
    "2s1ab",
    "2s1in",
    "2s1m",
    "2sh.",
    "2spa",
    "2sper",
    "2ss",
    "2st.",
    "2t1ed",
    "2t1f",
    "2t1in",
    "2t1n2",
    "2tab",
    "2th.",
    "2ti2b",
    "2tl",
    "2tyl",
    "2ui2",
    "2us",
    "2z1i",
    "2ze",
    "3c4ut",
    "3cent",
    "3cep",
    "3cho2",
    "3cia",
    "3dat",
    "3fu",
    "3glo",
    "3hear",
    "3land",
    "3less",
    "3lik",
    "3logic",
    "3ment",
    "3mous",
    "3n4ia",
    "3neo",
    "3plan",
    "3pseu2d",
    "3raphy",
    "3ship",
    "3som",
    "3ta.",
    "3ture",
    "3vat",
    "3wise",
    "4a2ci",
    "4alm",
    "4ama",
    "4and",
    "4aphi",
    "4ath",
    "4c3s2",
    "4ch.",
    "4ch1in",
    "4d1n4",
    "4edi",
    "4ella",
    "4enn",
    "4eno",
    "4erit",
    "4eu",
    "4f1f",
    "4g1g2",
    "4graphy",
    "4h1l4",
    "4h1m",
    "4hr4",
    "4i1cr",
    "4i2tic",
    "4ich",
    "4ik",
    "4ind",
    "4ink",
    "4ir",
    "4is1s",
    "4ise",
    "4itis",
    "4itt",
    "4k1s2",
    "4l1c2",
    "4l1g4",
    "4lt",
    "4m1b",
    "4m1n",
    "4m1p",
    "4me.",
    "4n1b4",
    "4n1h4",
    "4n1l",
    "4n1n2",
    "4nk2",
    "4nog",
    "4nop",
    "4o5ria",
    "4oa",
    "4oth",
    "4p1p",
    "4pe.",
    "4ph.",
    "4rs2",
    "4s4ed",
    "4se.",
    "4t1m",
    "4t1s2",
    "4t3t2",
    "4tc",
    "4te.",
    "4u1t2i",
    "4ve.",
    "5colo",
    "5derm",
    "5elec",
    "5graph.",
    "5graphic",
    "5ja",
    "5less.",
    "5metric",
    "5sion",
    "6rk.",
    "a1tr",
    "a2d",
    "a2f",
    "a2go",
    "a2mo",
    "a2n",
    "a2ta",
    "a2tu",
    "a4i4n",
    "a5ceou",
    "aff4",
    "ag1i",
    "ai2",
    "al1i",
    "am1in",
    "ano4",
    "ar1i",
    "ar2p",
    "ar3ian",
    "as1tr",
    "at1ic",
    "au3r",
    "av1i",
    "b2l2",
    "b4le.",
    "bi2t",
    "blen4",
    "c2te",
    "c3c",
    "cet4",
    "che2",
    "ck1",
    "con5t",
    "cri2",
    "d1d4",
    "d1in",
    "d2y",
    "d4em",
    "d4is3t",
    "de1p",
    "des2",
    "dis1",
    "du2c",
    "e1a4b",
    "e1ce",
    "e1cu",
    "e1f",
    "e1h4",
    "e1la",
    "e1les",
    "e1me",
    "e1q",
    "e1rio",
    "e1s2e",
    "e1si",
    "e1sp",
    "e1vi",
    "e2pa",
    "e3br",
    "e3ol",
    "e3tra",
    "ea2t",
    "ea4l",
    "ead1",
    "ear2t",
    "ec2i",
    "ei2",
    "el2i",
    "em5b",
    "er1a",
    "er1i",
    "er1ou",
    "er1s",
    "er3m4",
    "es2c",
    "et1ic",
    "et3ric",
    "f4l2",
    "fer1",
    "fo2r",
    "g1ic",
    "g1m",
    "g2ge",
    "g4ro",
    "gl2",
    "gn4a",
    "gon2",
    "h1es",
    "h2lo",
    "h4ed",
    "h4il2",
    "he2n",
    "he4t",
    "hi4p",
    "hy2s",
    "hy3pe",
    "i1bl",
    "i1la",
    "i1ol",
    "i1ra",
    "i1ti",
    "i1u",
    "i2al",
    "i2an",
    "i2di",
    "i2so",
    "i3tat",
    "i4os",
    "i5ness",
    "ic3ula",
    "if5ero",
    "il1i",
    "im1i",
    "ion3i",
    "ipe4",
    "ir1i",
    "is1p",
    "is1te",
    "is1ti",
    "k1er",
    "k1i",
    "k1l",
    "kin4g",
    "l1it",
    "l1iz",
    "l1l",
    "l2le",
    "lar3i",
    "le2a",
    "les2",
    "ll2i",
    "ll4o",
    "m1m",
    "m2an.",
    "m2is",
    "m4etr",
    "me1te",
    "me4ta",
    "mi3a",
    "min4a",
    "mo2r",
    "mos2",
    "n1de",
    "n1er",
    "n1gu",
    "n1im",
    "n1in",
    "n1p4",
    "n1r",
    "n1t",
    "n1v2",
    "n1w4",
    "n2an",
    "n2at",
    "n2it",
    "n2se",
    "n3f",
    "n4as",
    "n5m",
    "na4li",
    "ne2c",
    "ni4o",
    "nin4g",
    "nne4",
    "no4n",
    "nt2i",
    "o1bi",
    "o1ce",
    "o1ge",
    "o1h2",
    "o1la",
    "o1ra",
    "o1ry",
    "o2do4",
    "o2ly",
    "o2me",
    "o2n",
    "o2pa",
    "o2so",
    "o3scop",
    "o4met",
    "och4",
    "oi2",
    "ol2d",
    "ol2i",
    "on1a",
    "on1c",
    "on1ic",
    "on1is",
    "on3s",
    "oo2",
    "os2c",
    "ou2",
    "oun2d",
    "p2pe",
    "p2se",
    "p2te",
    "p4al",
    "p4eri",
    "p4ot",
    "pe2c",
    "pe2t",
    "ph1ic",
    "ph4er",
    "pho4r",
    "pi2n",
    "po4p",
    "pr2",
    "pro1t",
    "qu2",
    "r1b",
    "r1c",
    "r1er4",
    "r1f",
    "r1l",
    "r1m",
    "r1p",
    "r1r4",
    "r1sh",
    "r1si",
    "r1ti",
    "r1w",
    "r2ai",
    "r2as",
    "r2ce",
    "r2is",
    "r2me",
    "r2oc",
    "r2se",
    "r3ial.",
    "r4ib",
    "ration4",
    "rb4o",
    "rbi2",
    "rd2i",
    "re1o",
    "res2t",
    "rev2",
    "rg2",
    "rh4",
    "ri1o",
    "ri3a",
    "rin4e",
    "rin4g",
    "rle4",
    "rp4h4",
    "s1cu",
    "s1l2",
    "s1n4",
    "s1sa",
    "s1si",
    "s1tic",
    "s2h",
    "s2ty",
    "s3ma",
    "s4op",
    "s4ul",
    "s4y",
    "sa2",
    "sch2",
    "sho4",
    "si1b",
    "sk2",
    "spor4",
    "st2i",
    "st4r",
    "su2r",
    "su4b3",
    "sw2",
    "t4ch",
    "ta2l",
    "th2e",
    "tif2",
    "tis4m",
    "to3my",
    "tos2",
    "tw4",
    "u1at",
    "u1l4o",
    "u1la",
    "u1mi",
    "u1ni",
    "u1pe",
    "u1ra",
    "u2ne",
    "ui4n",
    "ul1ti",
    "ul2i",
    "ul4e",
    "un3s4",
    "v1in",
    "v4ely",
    "w1er",
    "whi4",
    "wi2",
    "x1a",
    "x1e",
    "x1t2",
    "x3c2",
    "x3i",
    "x3o",
    "x3p",
    "y1c",
    "y1d",
    "y1i",
    "y1o4",
    "y3ch",
    "y3lo",
    "y3po",
    "y3ro",
    "yper5",
    "ys1t",
    "za1",
  ];
let FALLBACK_EXCEPTIONS = [
    "as-so-ciate",
    "as-so-ciates",
    "dec-li-na-tion",
    "oblig-a-tory",
    "phil-an-thropic",
    "present",
    "presents",
    "project",
    "projects",
    "re-cog-ni-zance",
    "reci-procity",
    "ref-or-ma-tion",
    "ret-ri-bu-tion",
    "ta-ble",
  ];

function refreshFallback(patterns, exceptions) {
  const words = readFileSync("/usr/share/dict/words", "utf8")
    .split("\n")
    .filter((w) => /^[a-z]{4,}$/.test(w));
  if (words.length < 1000) throw new Error("/usr/share/dict/words too small for the selection pass");
  const inner = new Map();
  const prefix = new Map();
  const suffix = new Map();
  for (const w of words) {
    for (let i = 0; i < w.length; i++) {
      for (let k = i + 1; k <= Math.min(w.length, i + 12); k++) {
        const s = w.slice(i, k);
        inner.set(s, (inner.get(s) ?? 0) + 1);
      }
    }
    for (let k = 1; k <= Math.min(w.length, 12); k++) {
      const p = w.slice(0, k);
      prefix.set(p, (prefix.get(p) ?? 0) + 1);
      const s = w.slice(w.length - k);
      suffix.set(s, (suffix.get(s) ?? 0) + 1);
    }
  }
  const strip = (p) => p.replace(/[0-9]/g, "").replace(/\./g, "");
  const scored = patterns.map((p) => {
    const letters = strip(p);
    let score = 0;
    if (p.startsWith(".")) score = prefix.get(letters) ?? 0;
    else if (p.endsWith(".")) score = suffix.get(letters) ?? 0;
    else score = inner.get(letters) ?? 0;
    return { p, score };
  });
  scored.sort((a, b) => b.score - a.score || (a.p < b.p ? -1 : 1));
  const chosen = scored.slice(0, 600).map((s) => s.p).sort();
  const exc = [...exceptions].sort();
  const self = readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lit = (items) =>
    items.length === 0
      ? "[]"
      : "[\n    " + items.map((s) => JSON.stringify(s)).join(",\n    ") + ",\n  ]";
  let out = self.replace(/let FALLBACK_PATTERNS = \[[\s\S]*?\];/, `let FALLBACK_PATTERNS = ${lit(chosen)};`);
  out = out.replace(
    /let FALLBACK_EXCEPTIONS = \[[\s\S]*?\];/,
    `let FALLBACK_EXCEPTIONS = ${lit(exc)};`,
  );
  writeFileSync(fileURLToPath(import.meta.url), out);
  console.log(`fallback refreshed: ${chosen.length} patterns + ${exc.length} exceptions`);
}

// -------------------------------------------------------- the law (JS) --

function bucketOf(c) {
  return c === "." ? 0 : c.charCodeAt(0) - 96;
}

function buildBlob(patterns) {
  const kept = patterns.filter((p) => !p.includes("0")).sort();
  const buckets = Array.from({ length: 27 }, () => []);
  for (const p of kept) {
    let k = 0;
    while (p[k] >= "0" && p[k] <= "9") k++;
    buckets[bucketOf(p[k])].push(p);
  }
  const parts = buckets.map((b) => b.join(" "));
  const ends = [];
  let off = 0;
  for (let k = 0; k < 27; k++) {
    ends.push(off);
    off += parts[k].length + 1; // +1: the separator space before the next bucket
  }
  ends.push(off - 1); // the blob's exclusive end (the last bucket has no separator)
  return { blob: parts.join(" "), ends, count: kept.length };
}

/** The matcher, in JS — the same walk the generated rho matcher does, and
 * the exact tex.web law: a pattern's chars (dots included) must match the
 * padded word from the anchor; a digit sitting after the pattern's l-th
 * character lands at the word-slice gap (anchor + l - 1); every gap keeps
 * the MAXIMUM landed value (plain max, exactly TeX's runtime); a break is
 * legal at a gap whose winning value is ODD, inside the hyphen mins. The
 * odd/even discipline of the file itself is what makes max behave: an
 * even value at a gap wins over a smaller odd one and suppresses it.
 * Answers the legal break positions (character offsets). */
const jsIsAz = (c) => c >= "a" && c <= "z";

export function jsHyphenate(word, blob, ends, exceptions, leftMin = 2, rightMin = 3) {
  const lower = word.toLowerCase();
  const n = lower.length;
  const breaks = [];
  // Each maximal letter run hyphenates on its own (tex.web's
  // collection law); a non-letter just splits.
  let start = 0;
  while (start < n) {
    if (!jsIsAz(lower[start])) {
      start += 1;
      continue;
    }
    let end = start + 1;
    while (end < n && jsIsAz(lower[end])) end += 1;
    const run = lower.slice(start, end);
    const runExc = exceptions.find((e) => e.replace(/-/g, "") === run);
    if (runExc !== undefined) {
      // A hyphen's break position is the number of letters the token
      // puts before it (the display "oblig-a-tory" breaks oblig|a|tory
      // at 5 and 6) — not the hyphen's index in the token string.
      let w = 0;
      for (let i = 0; i < runExc.length; i++) {
        if (runExc[i] === "-") breaks.push(start + w);
        else w += 1;
      }
      start = end;
      continue;
    }
    const rn = run.length;
    if (rn >= leftMin + rightMin) {
      const T = ("." + run + ".").split("");
      const m = T.length;
      const hyf = new Array(m + 2).fill(0);
      for (let j = 0; j < m; j++) {
        const c = T[j];
        if (c !== "." && !jsIsAz(c)) continue;
        const b = bucketOf(c);
        const from = ends[b];
        const to = ends[b + 1];
        let p = from;
        while (p < to) {
          let k = p;
          let ti = j;
          let walk = 0;
          let ok = true;
          while (k < to && blob[k] !== " ") {
            const ch = blob[k];
            if (ch >= "0" && ch <= "9") k++;
            else if (ti >= m || T[ti] !== ch) {
              ok = false;
              break;
            } else {
              ti++;
              walk++;
              k++;
            }
          }
          if (ok) {
            k = p;
            ti = j;
            walk = 0;
            while (k < to && blob[k] !== " ") {
              const ch = blob[k];
              if (ch >= "0" && ch <= "9") {
                const v = ch.charCodeAt(0) - 48;
                const pos = j + walk - 1;
                if (pos >= 0 && pos < hyf.length && v > hyf[pos]) hyf[pos] = v;
                k++;
              } else {
                ti++;
                walk++;
                k++;
              }
            }
          }
          while (k < to && blob[k] !== " ") k++;
          p = k + 1;
        }
      }
      for (let p2 = leftMin; p2 <= rn - rightMin; p2++) {
        if (hyf[p2] % 2 === 1) breaks.push(start + p2);
      }
    }
    start = end;
  }
  return breaks;
}


// --------------------------------------------------------- generation --

/** The emitted rho unit. Placeholders /%%..%%/ are filled below; the rho
 * code deliberately avoids string interpolation so nothing here escapes a
 * template hole by accident. */
const RHO_UNIT = `// version: 1.0.0
/// hyphen — Liang's English hyphenation patterns: TeX's own en-US
/// pattern set as ONE bucketed string with the exact tex.web matcher,
/// the answer std/tex builds its discretionary breaks from.
/// discretionary breaks from what this unit answers.
///
/// THE SOURCE. %%SOURCEPARA%%
///
/// THE ENCODING. Patterns are lowercase a-z, the digit values 1..9 and
/// the dot boundary marker; the whole set is ONE space-joined string
/// (%%COUNT%% patterns), bucketed by each pattern's first non-digit
/// character ('.' first, then 'a'..'z') so the matcher scans only the
/// bucket that can match at a position — no runtime trie build, the
/// string IS the match table. A pattern like ".ach4" reads: its
/// characters (the dot included) must run against the padded word
/// ".word.", and each digit carries a value for a gap between the
/// pattern's characters — the digit after the h in ".ach4" values the
/// gap right after that h in the word.
///
/// THE MATCHING LAW (tex.web's own runtime, stated exactly). Pad the
/// word with a dot at each end. A pattern matches at an alignment when
/// its characters — dots included, so a leading dot matches only the
/// word boundary — run against the padded word; its digits are
/// placeholders that carry values. The digit after the pattern's l-th
/// character lands at the inter-letter gap (anchor + l - 1) — tex.web's
/// hyf[l - hyf_distance] store law, init_trie's encoding. Every gap
/// keeps the MAXIMUM value landed there, and a break is legal exactly
/// where the winning value is ODD (an even value suppresses a smaller
/// odd one by winning the max — the file's own odd/even discipline is
/// what makes the plain maximum behave). Breaks must leave at least
/// leftMin() letters before and rightMin() after (the source file's own
/// hyphenmins: 2 and 3). A non-letter splits the word: each maximal
/// a-z/A-Z run hyphenates on its own (tex.web's collection law, the
/// uppercased runs lowercased first) and its positions ride the run's
/// offset into the word; a run shorter than the hyphen mins answers
/// nothing. Exception words bypass the patterns entirely.
///
/// THE COVERAGE. This build carries the FULL committed set: %%COUNT%%
/// patterns from the source file (zeros dropped — a zero never wins the
/// maximum, so dropping it changes nothing) plus %%EXCCOUNT%% exception
/// words. Regeneration is tools/tex-patterns.mjs, which falls back to a
/// compact 600-pattern subset on machines without TeX (the doc then says
/// so). Deterministic: the same word always answers the same positions;
/// no input traps; every run is leak-free.
///
/// # Example
///
/// \`\`\`rho
/// import "std/arrays";
/// import "std/hyphen";
///
/// // A break position p splits the word word[0 .. p] + "-" + word[p ..].
/// // The words TeX's own manual hyphenates exactly like TeX does.
/// fn marked(word: string) -> string {
///   let cs = word.chars();
///   let parts: Array[char] = Array.new();
///   let mut prev = 0;
///   for p in hyphen.hyphenate(word) {
///     let mut i = prev;
///     while i < p {
///       parts.push(cs[i]);
///       i += 1;
///     }
///     parts.push('-');
///     prev = p;
///   }
///   let mut i = prev;
///   while i < cs.len() {
///     parts.push(cs[i]);
///     i += 1;
///   }
///   arrays.joinChars(parts, "")
/// }
///
/// fn main() -> i32 {
///   println(marked("hyphenation"));
///   println(marked("patterns"));
///   0
/// }
/// \`\`\`
///
/// Prints \`%%EX1%%\`, then \`%%EX2%%\`.

// --------------------------------------------------------------- data --

/// The bucketed pattern blob (THE ENCODING in the module header): one
/// string, tokens space-separated, buckets '.' a..z in order. Generated
/// by tools/tex-patterns.mjs; do not edit by hand.
pub fn blob() -> string {
  "%%BLOB%%"
}

/// Bucket START offsets (28 entries: bucket b's slice of the blob is
/// [bucketEnds()[b], bucketEnds()[b + 1]); the last entry is the blob's
/// exclusive end.
pub fn bucketEnds() -> Array[i32] {
  [
%%ENDS%%
  ]
}

/// DEK's exception list, tokens as printed: hyphens mark the pinned
/// break points ("ta-ble" breaks ta | ble and nothing else).
pub fn exceptions() -> string {
  "%%EXC%%"
}

/// The number of patterns in the blob (the whole set this build carries).
pub fn patternCount() -> i32 {
  %%PCOUNT%%
}

/// The number of exception words (DEK's plain-TeX list).
pub fn exceptionCount() -> i32 {
  %%EXCCOUNT%%
}

/// The minimum letters a legal break must leave before the hyphen (the
/// source file's own hyphenmins: typesetting left 2).
pub fn leftMin() -> i32 {
  2
}

/// The minimum letters a legal break must leave after the hyphen (the
/// source file's hyphenmins: typesetting right 3).
pub fn rightMin() -> i32 {
  3
}

// ------------------------------------------------------------ matcher --

// The word lowercased, every character kept: TeX's law keeps the whole
// word in the padded array, so a trailing comma or any other non-letter
// simply never matches a pattern character while every position still
// counts (THE MATCHING LAW).
fn isAz(c: char) -> bool {
  let v = c as i32;
  v >= 97 && v <= 122
}

fn lowerOf(word: string) -> Array[char] {
  let cs = word.chars();
  let out: Array[char] = Array.new(cs.len());
  for c in cs {
    let v = c as i32;
    if v >= 97 && v <= 122 {
      out.push(c);
    } else {
      if v >= 65 && v <= 90 {
        out.push((v + 32) as byte as char);
      } else {
        out.push(c);
      }
    }
  }
  out
}

// One bucket scan at alignment j of the padded word t: every token whose
// char run matches contributes its digit values (THE MATCHING LAW in the
// module header — the exact tex.web runtime: a digit after the token's
// l-th character lands at word gap (j + l - 1), gaps keep the maximum,
// and a break is legal where the winning value is odd). Digits apply only
// when the whole token matches, so each token is walked twice: once to
// test, once to apply.
fn scanBucket(
  tcs: Array[char],
  from: i32,
  to: i32,
  t: Array[char],
  j: i32,
  m: i32,
  hyf: Array[i32],
) {
  let mut p = from;
  while p < to {
    // Pass 1: does the token's char run match at j?
    let mut k = p;
    let mut ti = j;
    let mut ok = true;
    while k < to {
      let ch = tcs[k] as i32;
      if ch == 32 {
        break;
      }
      if ch >= 48 && ch <= 57 {
        k += 1;
      } else {
        if ti >= m || t[ti] as i32 != ch {
          ok = false;
          break;
        }
        ti += 1;
        k += 1;
      }
    }
    // Pass 2: on a full match, apply the digits at their gaps.
    if ok {
      k = p;
      ti = j;
      let mut walk = 0;
      while k < to {
        let ch = tcs[k] as i32;
        if ch == 32 {
          break;
        }
        if ch >= 48 && ch <= 57 {
          let v = ch - 48;
          let pos = j + walk - 1;
          if pos >= 0 && pos < hyf.len() && v > hyf[pos] {
            hyf[pos] = v;
          }
          k += 1;
        } else {
          ti += 1;
          walk += 1;
          k += 1;
        }
      }
    }
    // Past this token either way.
    while k < to {
      let ch = tcs[k] as i32;
      if ch == 32 {
        break;
      }
      k += 1;
    }
    p = k + 1;
  }
}

// The exception lookup: the token whose letters equal the word answers
// its hyphen positions verbatim; no such token answers None.
fn exceptionBreaks(lower: Array[char], exc: Array[char]) -> Option[Array[i32]] {
  let n = lower.len();
  let mut at = 0;
  while at < exc.len() {
    // Token bounds [at, end).
    let mut end = at;
    while end < exc.len() && exc[end] as i32 != 32 {
      end += 1;
    }
    // Compare letters, collecting hyphen positions as they pass.
    let pts: Array[i32] = Array.new();
    let mut i = at;
    let mut w = 0;
    let mut same = true;
    while i < end {
      let ch = exc[i] as i32;
      if ch == 45 {
        pts.push(w);
      } else {
        if w >= n || lower[w] as i32 != ch {
          same = false;
          break;
        }
        w += 1;
      }
      i += 1;
    }
    if same && w == n {
      return Option.Some(pts);
    }
    at = end + 1;
  }
  Option.None
}

/// The legal hyphenation points of one word: character offsets p meaning
/// the word splits word[0 .. p] + "-" + word[p ..] (THE MATCHING LAW in
/// the module header). Non-letters split the word into maximal letter
/// runs, each hyphenated on its own at its own offset (one shorter than
/// the hyphen mins, or with no winning odd gap, contributes nothing);
/// exception words answer their pinned points verbatim.
pub fn hyphenate(word: string) -> Array[i32] {
  hyphenateOne(word, blob().chars(), bucketEnds())
}

// One word under the law: the padded tables, the bucket scans, the min
// filter.
// One maximal letter run's hyphenation: tex.web collects the run's
// letters into hc (a non-letter both ends a run and starts the next),
// pads it with the boundary dots, consults the exceptions, then lets
// the patterns speak — the winning gap value must be odd, inside the
// hyphen mins (leftMin letters before, rightMin after, the run's own
// ends counting). Positions answer relative to the word, so the caller
// adds the run's start.
fn hyphenateRun(
  run: Array[char],
  tcs: Array[char],
  ends: Array[i32],
  exc: Array[char],
  at: i32,
  breaks: Array[i32],
) {
  let n = run.len();
  if n < leftMin() + rightMin() {
    return;
  }
  // Exceptions first: the pinned points, verbatim.
  match exceptionBreaks(run, exc) {
    Option.Some(pts) => {
      for p in pts {
        breaks.push(at + p);
      }
      return;
    },
    Option.None => {},
  }
  // The padded run ".run." and the value table (gaps keep the maximum).
  let m = n + 2;
  let t: Array[char] = Array.new(m);
  t.push('.');
  for c in run {
    t.push(c);
  }
  t.push('.');
  let hyf: Array[i32] = Array.new(m + 2);
  let mut i = 0;
  while i < m + 2 {
    hyf.push(0);
    i += 1;
  }
  // Every alignment whose bucket can match.
  let mut j = 0;
  while j < m {
    let c = t[j] as i32;
    let bk = if c == 46 {
      0
    } else {
      if c >= 97 && c <= 122 {
        c - 96
      } else {
        -1
      }
    };
    if bk >= 0 {
      scanBucket(tcs, ends[bk], ends[bk + 1], t, j, m, hyf);
    }
    j += 1;
  }
  // The legal positions: the winning gap value is odd, inside the
  // hyphen mins. Run position p splits run[0 .. p) from run[p ..); its
  // gap is hyf[p].
  let mut p = leftMin();
  while p <= n - rightMin() {
    if hyf[p] % 2 == 1 {
      breaks.push(at + p);
    }
    p += 1;
  }
}

fn hyphenateOne(word: string, tcs: Array[char], ends: Array[i32]) -> Array[i32] {
  let lower = lowerOf(word);
  let n = lower.len();
  let breaks: Array[i32] = Array.new();
  let exc = exceptions().chars();
  // Each maximal letter run hyphenates on its own (tex.web's
  // collection law); a non-letter just splits.
  let mut start = 0;
  while start < n {
    if !isAz(lower[start]) {
      start += 1;
      continue;
    }
    let mut end = start + 1;
    while end < n && isAz(lower[end]) {
      end += 1;
    }
    let run: Array[char] = Array.new(end - start);
    let mut i = start;
    while i < end {
      run.push(lower[i]);
      i += 1;
    }
    hyphenateRun(run, tcs, ends, exc, start, breaks);
    start = end;
  }
  breaks
}
`;

function emitUnit({ sourcePara, count, excCount, blob, ends, exceptions, pcount, ex1, ex2 }) {
  return RHO_UNIT.replace("%%SOURCEPARA%%", sourcePara)
    .replaceAll("%%COUNT%%", String(count))
    .replaceAll("%%EXCCOUNT%%", String(excCount))
    .replaceAll("%%BLOB%%", blob)
    .replaceAll("%%ENDS%%", ends.map((v) => "    " + v + ",").join("\n"))
    .replaceAll("%%EXC%%", exceptions)
    .replaceAll("%%PCOUNT%%", String(pcount))
    .replaceAll("%%EX1%%", ex1)
    .replaceAll("%%EX2%%", ex2);
}

function main() {
  const args = process.argv.slice(2);
  let source = null;
  let patterns = null;
  let exceptions = null;
  let note = "";
  if (!args.includes("--fallback")) source = findPatternFile();
  let sourcePara = "";
  if (source !== null) {
    const parsed = parseTeXPatterns(readFileSync(source, "utf8"));
    validate(parsed.patterns);
    patterns = parsed.patterns;
    exceptions = parsed.exceptions;
    const isDek = source.includes("hyphen.tex") || source.includes("hyphen.us");
    sourcePara = isDek
      ? "DE Knuth's plain-TeX set (the file hyphen.tex; the classic Unix\n/// distributions ship the same patterns as hyphen.us), read by\n/// tools/tex-patterns.mjs from " +
        source +
        ".\n/// Its license: \"Unlimited copying and redistribution of this file are\n/// permitted as long as this file is not named hyphen.tex.\" The\n/// exception list is DEK's plain-TeX list the file ships — %%EXC%%\n/// words (as-so-ciate, dec-li-na-tion, ...) that pin their break\n/// points verbatim. This is the set plain TeX preloads, so its breaks\n/// are checkable against \\showhyphens itself (the generator\n/// self-checks a battery of \\showhyphens answers)."
      : "the \"ushyphmax\" American set Gerard D.C. Kuiken published in\n/// TUGboat 10 (1989) 337-341, read by tools/tex-patterns.mjs from " +
        source +
        ".\n/// Its license permits redistribution with the notice preserved: \"Copyright\n/// (C) 1990, 2004, 2005 Gerard D.C. Kuiken. Copying and distribution of\n/// this file, with or without modification, are permitted in any medium\n/// without royalty provided the copyright notice and this notice are\n/// preserved.\" The exception list is DEK's plain-TeX list the file\n/// ships — %%EXC%% words that pin their break points verbatim.";
  } else {
    patterns = [...FALLBACK_PATTERNS];
    exceptions = [...FALLBACK_EXCEPTIONS];
    sourcePara =
      "the compact fallback subset (600 most productive patterns) embedded in\n/// tools/tex-patterns.mjs, selected from the full plain-TeX set by\n/// dictionary frequency — this build's coverage is PARTIAL by design;\n/// regenerate on a machine with TeX for the full set (the generator\n/// prefers Knuth's hyphen.tex and falls back to Kuiken's ushyphmax).";
  }
  if (args.includes("--refresh-fallback")) {
    refreshFallback(patterns, exceptions);
    return;
  }
  const { blob, ends, count } = buildBlob(patterns);
  // The law's self-check: these are \showhyphens's answers under the same
  // pattern set (plain TeX, TeX Live 2025), punctuation = TeX's break.
  const oracle = {
    hyphenation: "hy-phen-ation",
    patterns: "pat-terns",
    typesetting: "type-set-ting",
    compiler: "com-piler",
    reference: "ref-er-ence",
    statically: "stat-i-cally",
    obligation: "obli-ga-tion",
    table: "ta-ble",
    hyphen: "hy-phen",
    garbage: "garbage",
  };
  for (const [w, want] of Object.entries(oracle)) {
    const pos = jsHyphenate(w, blob, ends, exceptions);
    let out = "";
    let prev = 0;
    for (const p of pos) {
      out += w.slice(prev, p) + "-";
      prev = p;
    }
    out += w.slice(prev);
    if (out !== want) throw new Error(`law mismatch: ${w} -> ${out}, TeX says ${want}`);
  }
  // The doc example's pinned output, computed under the same law.
  const exampleWords = ["hyphenation", "patterns"];
  const marked = exampleWords.map((w) => {
    const pos = jsHyphenate(w, blob, ends, exceptions);
    if (pos.length === 0) throw new Error(`doc example word ${w} hyphenates to nothing`);
    let out = "";
    let prev = 0;
    for (const p of pos) {
      out += w.slice(prev, p) + "-";
      prev = p;
    }
    return out + w.slice(prev);
  });
  const text = emitUnit({
    sourcePara,
    count: patterns.length,
    excCount: exceptions.length,
    blob,
    ends,
    exceptions: exceptions.join(" "),
    pcount: count,
    ex1: marked[0],
    ex2: marked[1],
  });
  writeFileSync(outPath, text);
  console.log(
    `std/hyphen.rho written: ${patterns.length} patterns, ` +
      `${exceptions.length} exceptions, blob ${blob.length} chars, ` +
      `source ${source ?? "embedded fallback"}`,
  );
  for (let i = 0; i < exampleWords.length; i++) {
    console.log(`  ${exampleWords[i]} -> ${marked[i]}`);
  }
}

// Run only as the CLI entry, not when the test suite imports this
// module for jsHyphenate (the test must not need TeX Live on PATH).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main();
}
