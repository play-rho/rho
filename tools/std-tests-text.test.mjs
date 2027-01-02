// std/text and its neighbors: the string unit, line breaking, unicode
// (over the EAW data), Utf8Feed, the UTF-16/Latin-1 conversions, case
// mapping and std/regex. The shared drivers and oracles live in
// tools/std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { calibrationReading } from "../packages/compiler/dist/src/calibration.js";
import { EAW } from "./unicode-data.mjs";
import { gatedDescribe, testsDir, runDriver, driverLines, toNum, makeRandom } from "./std-test-shared.mjs";

// ----------------------------------------------------------------- text --

// The independent JS oracle for text.editDistance: the classic two-row
// Levenshtein over code points (the spread iterates scalars, matching
// rho's char law), the same unit cost law the unit documents — insert,
// delete, substitute each 1, transpositions are not one operation.
function jsEditDistance(a, b) {
  const va = [...a];
  const vb = [...b];
  let prev = Array.from({ length: vb.length + 1 }, (_, j) => j);
  let cur = new Array(vb.length + 1).fill(0);
  for (let i = 1; i <= va.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= vb.length; j++) {
      const cost = va[i - 1] === vb[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[vb.length];
}
// The reference is anchored to the world-known values before it may pin
// the driver's lines (a wrong oracle would otherwise pin a wrong unit).
assert.equal(jsEditDistance("kitten", "sitting"), 3);
assert.equal(jsEditDistance("flaw", "lawn"), 2);
assert.equal(jsEditDistance("ab", "ba"), 2);
assert.equal(jsEditDistance("", "abc"), 3);
assert.equal(jsEditDistance("abcdef", "azced"), 3);
// The driver's fixed editDistance cases — the same table the driver
// spells, each line pinned against the reference above.
const ED_CASES = [
  ["kitten", "sitting"],
  ["", "abc"],
  ["abc", ""],
  ["", ""],
  ["héllo", "héllo"],
  ["ab", "ba"],
  ["sitting", "kitten"],
  ["flaw", "lawn"],
  ["abcdef", "azced"],
  ["漢字テスト", "漢字トスト"],
  ["abc", "abc"],
  ["a", "ab"],
];

gatedDescribe("std/text", () => {
  it("covers every function's documented behavior and edge cases", async () => {
    const out = await driverLines("text_api.rho");
    const lines = out.split("\n");
    assert.deepEqual(lines, [
      "[a,,b]", // interior empty piece
      "[a,]", // trailing separator keeps a trailing empty piece
      "[,a]", // leading empty piece
      "[]", // empty string splits to one empty piece
      "[abc]", // empty separator: the whole string, one piece
      "[x,yy,z]",
      "[a,b,b]", // multibyte separator removed, content passes through
      "a-b|", // join; empty array -> ""; no trailing separator
      "solo",
      "[x y]", // all six ASCII whitespace kinds, interior kept
      "[]", // only whitespace -> empty
      "[hi][hi]",
      "[x\ty][]", // interior control chars are content; trim("") = ""
      "[\u00A0héllo]", // U+00A0 is NOT ASCII whitespace: untouched
      "ababab", // replaceAll("aaa", "a", "ab")
      "ba", // "aaa" -> "aa" -> "b": left-to-right, no re-examination
      "hello", // empty needle -> unchanged
      "bye", // whole-string needle
      "", // empty input
      "héLLo", // multibyte chars untouched by the byte-level replace
      "truetruefalsetrue", // startsWith: self / prefix / too long / empty
      "truetruefalsetrue", // endsWith: suffix / empty / too long / empty input
      "6", // indexOf "world" in "hello world"
      "0", // empty needle occurs at 0
      "none",
      "6", // char index of the emoji in "héllo 😀"
      "0", // "aaa" indexOf "aa" - first match wins
      "none",
      "2", // indexOfFrom "banana"/"na" from 0
      "2", // from 1: same first match
      "4", // from 3: the second "na"
      "4", // from 4: still the second "na"
      "2", // empty needle answers the clamped from
      "0", // negative from behaves like 0: "b" found there
      "none", // from 1: "b" is before the start
      "none", // from past the end clamps to the length
      "0", // empty haystack, empty needle at 0
      "213", // count: na twice, ana once (non-overlapping), a three times
      "1000", // aaa/aa overlaps once; empty needles count zero
      "21", // multibyte needle twice; whole-string needle once
      "truefalsetrue", // contains: hit / miss / empty needle
      "[ababab][][]", // repeat 3 / 0 / negative
      "[007][x..]",
      "[1234][··]", // already wide content / pad with a multibyte char
      "[é··]",
      "233", // codePointAt é = U+00E9
      "128512", // the emoji scalar
      "none",
      "[éllo 😀]", // substring by char index through multibyte content
      "[ab][bc]",
      "[][]", // start past end / empty string
      "HÉLLO 123 XYZ", // ASCII a-z raised; é rides the Latin-1 delta
      "héllo 123 xyz", // ASCII A-Z lowered; É rides the Latin-1 delta
      "Ä Ö Ü ß µ", // Latin-1 letters map; ß and µ have no one-to-one target
      "ä ö ü ß µ", // the way down
      "", // toLower("") is ""
      // compare: sign per case; the U+FFFD/U+1F600 pair is the documented
      // divergence from JS `<` (UTF-16 order vs code-point order).
      "0", // "" vs ""
      "0", // equal strings
      "-1", // first differing code point decides
      "-1", // a prefix sorts before its extension
      "1", // mirrored
      "-1", // empty prefix of everything
      "-1", // z (0x7A) before é (0xE9): byte order agrees with JS here
      "-1", // U+FFFD before U+1F600 by CODE POINT (JS `<` says the opposite)
      "1", // mirrored
      "-1", // banana/bandana
      "-1", // a (0x61) before É (0xC9): one byte beats a 2-byte lead
      // reverse: code points, never bytes — every width class stays whole
      "[]",
      "[a]",
      "[cba]",
      "[olléh]",
      "[トステ字漢]",
      "[c😀ba]",
      "[🙂😀]",
      "[x\uFFFD]",
      // isAsciiDigit / isAsciiAlpha / isAsciiHex / isAsciiWhitespace:
      // accepted sets and the boundary characters either side ("dg" =
      // digit, "al" = alpha, "hx" = hex, "ws" = whitespace, one 1/0
      // digit per case; the char predicates — a byte scanner's EOF rides
      // in through as-byte-as-char and answers 0). \v (0x0B) and \f
      // (0x0C) answer 0: the whitespace predicate carries the FOUR
      // layout characters the token grammars skip, not the trim family's
      // six.
      "dg=110000",
      "al=11110000000",
      "hx=11111100000",
      "ws=111100000",
      // isAsciiUpper / isAsciiLower / isAsciiAlnum (since 1.8): the case
      // split accepts its own case only, the other case and every gap
      // character answering 0; alnum is the alpha/digit disjunction, the
      // underscore NOT a member, the EOF ride 0 everywhere.
      "up=11000000000",
      "lo=11000000000",
      "an=11111100000",
      // lastIndexOf: the right-to-left twin — last "na", empty needle at
      // the END, miss, the emoji's char index, empty haystack, the last
      // dot, and "aaa"/"aa" where the rightmost start wins.
      "4",
      "5",
      "none",
      "6",
      "none",
      "5",
      "1",
      // stripPrefix / stripSuffix: hit, whole-string affix strips to "",
      // miss, empty affix strips nothing, multibyte affix, the extension
      // and suffix cuts.
      "[-lang]",
      "[]",
      "none",
      "[hello]",
      "[lo!]",
      "[data.tar]",
      "[]",
      "none",
      "[hello]",
      "[file]",
      // The receiver-first spelling pinned: the same answers spelled
      // s.startsWith(p) / s.endsWith(x) / s.stripPrefix(p) /
      // s.stripSuffix(x) / s.substring(a, b) — the imported-unit sugar's
      // ride (empty prefix, prefix-equals-string, the multibyte boundary,
      // a longer near-miss).
      "111011",
      "111",
      "[ 😀]",
      "[héllo 😀]",
      "[héllo ]",
      "[héllo 😀]",
      "[éllo ]",
      // splitWhitespace: runs of the six ASCII whitespace characters are
      // ONE separator, edges produce nothing, U+00A0 is data.
      "[a,b]",
      "[]",
      "[]",
      "[x]",
      "[a,b,c]",
      "[héllo,wörld]",
      "[a\u00A0b]",
      // lines: \r before a cut \n dropped, final \n adds no line, the
      // empty string holds no lines, a lone \n holds one empty line, a
      // \r not before a \n is data (pinned by the count, never printed).
      "2 [a,b]",
      "0",
      "1 []",
      "[a]",
      "[a,b]",
      "[x,,y]",
      "1",
      "1",
      // The many-piece cut: 400 driver-built lines, first/mid/last intact
      // with their multibyte char, and the pieces joined back plus the
      // trailing newline restoring the input exactly.
      "400 line 0 é line 199 é line 399 é",
      "roundtrip=1",
      // The many-token cut: 300 tokens out of the edge-whitespace soup,
      // first/mid/last intact, and join→re-split answering the same
      // sequence.
      "300 t0 t150 t299",
      "glue=1",
      // replaceFirst: the first hit splices and the scan stops there — a
      // `to` containing `from` changes nothing further (aaa/aaa/aaa),
      // a miss answers s, an empty needle never splices, the empty
      // string and multibyte content ride the char indices.
      "a;b,c",
      "abaa", // first 'a' -> "ab", the other two untouched
      "ba", // first "aa" -> "b", the tail 'a' rides
      "aaa", // the whole-string needle, to == from
      "héLlo",
      "rho",
      "rho",
      "",
      // splitN: the budget caps the CUTS, not the contents — the first
      // n - 1 separators cut (empty pieces included) and the remainder
      // rides WHOLE as the final piece; no budget no pieces, one budget
      // [s], an empty separator split's one-piece law, a too-long
      // separator never matches, multibyte separators cut by characters.
      "[a,b,c,d]", // budget 2: two cuts, "c,d" rides whole
      "[a,b,c]",
      "[a,b,c]",
      "[a,b,c]",
      "[]",
      "[]",
      "[a,,b]", // empty pieces still cut inside the budget
      "[a,]", // the budget ends the string: a trailing empty piece
      "[]", // the empty string, one empty piece (the count is 1)
      "[abc]",
      "[abc]",
      "[a,bØb]",
      // splitOnce: the first cut as an Option pair — the second separator
      // stays in the after half, a miss "none", an empty separator cuts
      // at position 0 (indexOf's empty-needle law), a trailing separator
      // answers an empty after half, a leading one an empty before half.
      "[k|v=w]",
      "[a|b]",
      "[a|]",
      "[|a]",
      "[|plain]",
      "[héllo|wörld]",
      "0",
      "0",
      // The cured cuts at scale: a 2000-word document — the first cut and
      // the first splice answering exact halves that rebuild the input,
      // the splice inverting, and the wrapper holding the whole document
      // as one trimmed line when the width admits it (each cut costs one
      // snapshot, never one full re-scan per piece).
      "cutFirst=1",
      "halves=1",
      "splice=1",
      "oneLine=1",
      // editDistance: every line recomputed by the JS reference above —
      // the oracle pin (kitten/sitting's classic 3, an empty side the
      // other's char count, symmetry, the transposition NOT one
      // operation, multibyte characters one unit each).
      ...ED_CASES.map(([a, b]) => `ed=${jsEditDistance(a, b)}`),
      // eqIgnoreCase: ASCII and the Latin-1 one-delta pairs fold (all
      // four true, lengths must match), then ÿ (U+00FF, outside the
      // one-delta table) vs Ÿ and Greek ω vs Ω compare exactly while
      // a/A folds — 1001.
      "1110",
      "1001",
      // utf8Push: per code point — the width returned, the bytes appended
      // (decimal), and the isValidUtf8 round-trip verdict ("ok=1": the
      // encoder's output passes the same module's decoder). This block
      // sits BEFORE the validation table, whose flag lines the harness
      // reads as the driver's last 30 lines.
      "cp=65 w=1 [65] ok=1", // 'A': one byte
      "cp=127 w=1 [127] ok=1", // the 1/2-byte boundary, below it
      "cp=128 w=2 [194 128] ok=1", // U+0080: first 2-byte encoding
      "cp=2047 w=2 [223 191] ok=1", // the 2/3-byte boundary, below it
      "cp=2048 w=3 [224 160 128] ok=1", // U+0800: first 3-byte encoding
      "cp=233 w=2 [195 169] ok=1", // 'é'
      "cp=8364 w=3 [226 130 172] ok=1", // '€'
      "cp=65535 w=3 [239 191 191] ok=1", // the 3/4-byte boundary, below it
      "cp=65536 w=4 [240 144 128 128] ok=1", // first 4-byte encoding
      "cp=128512 w=4 [240 159 152 128] ok=1", // the emoji
      "cp=1114111 w=4 [244 143 191 191] ok=1", // U+10FFFF, the last code point
      "w=1+2 [97 195 169] ok=1", // two pushes onto one buffer append
      // utf8Width: the same table as a pure query, pinned against the
      // encoder's own width at every boundary ("same=1"), negatives and
      // past-U+10FFFF included.
      "cp=0 w=1 enc=1 same=1", // U+0000: the first one-byte code point
      "cp=127 w=1 enc=1 same=1", // the 1/2-byte boundary, below it
      "cp=128 w=2 enc=2 same=1", // U+0080: first 2-byte encoding
      "cp=2047 w=2 enc=2 same=1", // the 2/3-byte boundary, below it
      "cp=2048 w=3 enc=3 same=1", // U+0800: first 3-byte encoding
      "cp=65535 w=3 enc=3 same=1", // the 3/4-byte boundary, below it
      "cp=65536 w=4 enc=4 same=1", // first 4-byte encoding
      "cp=1114111 w=4 enc=4 same=1", // the last code point
      "cp=-1 w=1 enc=1 same=1", // negative: rides the 1-byte branch
      "cp=1114112 w=4 enc=4 same=1", // past U+10FFFF: still the 4-byte shape
      // isValidUtf8: "1"/"0" per crafted buffer, cross-checked below
      // against the WHATWG fatal UTF-8 decoder.
      "1", // empty buffer
      "1", // 7F: top 1-byte
      "1", // C2 80: U+0080
      "1", // DF BF: U+07FF
      "1", // E0 A0 80: U+0800
      "1", // EF BF BF: U+FFFF
      "1", // ED 9F BF: U+D7FF
      "1", // F0 90 80 80: U+10000
      "1", // F4 8F BF BF: U+10FFFF
      "1", // E1 80 80
      "1", // EE 80 80
      "1", // interior multibyte
      "0", // 80: bare continuation
      "0", // BF: bare continuation
      "0", // C0 AF: overlong '/'
      "0", // C1 BF: C1 always overlong
      "0", // E0 80 AF: overlong 3-byte
      "0", // E0 9F 80: E0 needs A0..
      "0", // ED A0 80: surrogate D800
      "0", // ED BF BF: surrogate DFFF
      "0", // F0 80 80 AF: overlong 4-byte
      "0", // F0 8F BF BF: F0 needs 90..
      "0", // F4 90 80 80: above U+10FFFF
      "0", // F5 80 80 80: F5.. invalid leads
      "0", // FE
      "0", // FF
      "0", // C2 alone: truncated
      "0", // E0 A0: truncated
      "0", // F0 90 80: truncated
      "0", // 61 80: continuation after ASCII
      "",
    ]);
    // The WHATWG fatal UTF-8 decoder is the platform reference: every
    // expected flag above must agree with it on the same bytes.
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const utf8Cases = [
      [[], true],
      [[0x7f], true],
      [[0xc2, 0x80], true],
      [[0xdf, 0xbf], true],
      [[0xe0, 0xa0, 0x80], true],
      [[0xef, 0xbf, 0xbf], true],
      [[0xed, 0x9f, 0xbf], true],
      [[0xf0, 0x90, 0x80, 0x80], true],
      [[0xf4, 0x8f, 0xbf, 0xbf], true],
      [[0xe1, 0x80, 0x80], true],
      [[0xee, 0x80, 0x80], true],
      [[0x61, 0xc2, 0x80, 0x62], true],
      [[0x80], false],
      [[0xbf], false],
      [[0xc0, 0xaf], false],
      [[0xc1, 0xbf], false],
      [[0xe0, 0x80, 0xaf], false],
      [[0xe0, 0x9f, 0x80], false],
      [[0xed, 0xa0, 0x80], false],
      [[0xed, 0xbf, 0xbf], false],
      [[0xf0, 0x80, 0x80, 0xaf], false],
      [[0xf0, 0x8f, 0xbf, 0xbf], false],
      [[0xf4, 0x90, 0x80, 0x80], false],
      [[0xf5, 0x80, 0x80, 0x80], false],
      [[0xfe], false],
      [[0xff], false],
      [[0xc2], false],
      [[0xe0, 0xa0], false],
      [[0xf0, 0x90, 0x80], false],
      [[0x61, 0x80], false],
    ];
    // The validation block is the last 30 printed lines (before the
    // trailing ""); the deepEqual above already pinned the whole layout.
    const flags = lines.slice(lines.length - 1 - utf8Cases.length, lines.length - 1);
    assert.equal(flags.length, utf8Cases.length, "one flag per validation case");
    for (let i = 0; i < utf8Cases.length; i++) {
      const [bytes, valid] = utf8Cases[i];
      let jsValid;
      try {
        decoder.decode(new Uint8Array(bytes));
        jsValid = true;
      } catch {
        jsValid = false;
      }
      assert.equal(jsValid, valid, `case ${i} (${Buffer.from(bytes).toString("hex")}) disagrees with the WHATWG decoder`);
      assert.equal(flags[i], valid ? "1" : "0", `case ${i} (${Buffer.from(bytes).toString("hex")})`);
    }
  });

  it("editDistance matches the JS reference on a seeded 154-pair grid", async () => {
    const rnd = makeRandom(20261220);
    const alpha = "abcde";
    const word = (maxLen) => {
      const len = Math.floor(rnd() * (maxLen + 1));
      let w = "";
      for (let k = 0; k < len; k++) w += alpha[Math.floor(rnd() * alpha.length)];
      return w;
    };
    const pairs = [];
    for (let i = 0; i < 150; i++) pairs.push([word(10), word(10)]);
    // The corners the random draws rarely land on: empty sides both ways,
    // equal strings, and a pair whose shorter side rides the columns.
    pairs.push(["", "abcde"], ["abcde", ""], ["", ""], ["abcde", "abcde"]);
    let src = 'import "std/text";\n\nfn main() -> i32 {\n';
    for (const [a, b] of pairs) src += `  println(text.editDistance("${a}", "${b}"));\n`;
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "text_edit_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, pairs.length, "one line per pair");
    let bad = 0;
    for (let i = 0; i < pairs.length; i++) {
      const expected = jsEditDistance(pairs[i][0], pairs[i][1]);
      const got = Number(lines[i]);
      if (!Number.isInteger(got) || got !== expected) {
        if (bad < 8) console.log(`  ed grid: ${JSON.stringify(pairs[i])} rho=${lines[i]} js=${expected}`);
        bad++;
      }
    }
    assert.equal(bad, 0, `${bad} of ${pairs.length} grid cases off from the JS reference`);
  });
});

// --------------------------------------------------- text: line breaking --

// std/text 1.6's line breaker: the curated UAX #14 subset recomputed here
// from the module header's LINE BREAKING RULE, so the driver's pins cannot
// drift from the documented law. The mirror spells the whole rule set: the
// three CJK blocks, the OPEN/CLOSE guard inventories, the two base rules
// (space-run end, CJK adjacency), and the greedy first-fit over the chunks
// the raw list cuts (raw-candidate measures, trailing-space trims).

gatedDescribe("std/text line breaking", () => {
  const cjkV = (v) => (v >= 0x4e00 && v <= 0x9fff) || (v >= 0x3041 && v <= 0x309f) || (v >= 0x30a1 && v <= 0x30ff);
  const noBreakAfter = new Set([
    0x28, 0x5b, 0x7b, 0xff08, 0xff3b, 0xff5b, 0xff5f,
    0x3008, 0x300a, 0x300c, 0x300e, 0x3010, 0x3014,
  ]);
  const noBreakBefore = new Set([
    0x29, 0x5d, 0x7d, 0x2c, 0x2e, 0x3a, 0x3b, 0x21, 0x3f,
    0xff09, 0xff3d, 0xff5d, 0xff0c, 0xff0e, 0xff1a, 0xff1b, 0xff01, 0xff1f, 0xff60,
    0x3001, 0x3002, 0x3009, 0x300b, 0x300d, 0x300f, 0x3011, 0x3015,
  ]);
  const breakable = (l, r) => {
    if (noBreakAfter.has(l) || noBreakBefore.has(r)) return false;
    if (l === 0x20 && r !== 0x20) return true;
    return l !== 0x20 && r !== 0x20 && (cjkV(l) || cjkV(r));
  };
  const codePoints = (text) => [...text];
  const breakPointsJs = (text) => {
    const cs = codePoints(text);
    const pts = [];
    for (let i = 1; i < cs.length; i++) {
      if (breakable(cs[i - 1].codePointAt(0), cs[i].codePointAt(0))) pts.push(i);
    }
    return pts;
  };
  const trimEndJs = (s) => s.replace(/[ \t\n\x0b\f\r]+$/, "");
  const lineBreaksJs = (text, maxWidth, measure) => {
    const cs = codePoints(text);
    const pts = breakPointsJs(text);
    const lines = [];
    let start = 0;
    let cur = "";
    for (const p of pts) {
      const cand = cur + cs.slice(start, p).join("");
      if (measure(cand) <= maxWidth) {
        cur = cand;
      } else {
        if (cur !== "") lines.push(trimEndJs(cur));
        cur = cs.slice(start, p).join("");
      }
      start = p;
    }
    const tail = cs.slice(start).join("");
    const cand = cur + tail;
    if (measure(cand) <= maxWidth) {
      cur = cand;
    } else {
      if (cur !== "") lines.push(trimEndJs(cur));
      cur = tail;
    }
    lines.push(trimEndJs(cur));
    return lines;
  };
  const widthChars = (s) => codePoints(s).length;
  const widthSpacesHeavy = (s) => codePoints(s).reduce((n, c) => (c === " " ? n + 2 : n + 1), 0);
  const makeScale = (scale) => (s) => scale * codePoints(s).length;
  const joined = (t, w, m) => lineBreaksJs(t, w, m).join("|");
  const ptsStr = (t) => breakPointsJs(t).join(",");
  const cjkFlag = (s) => (cjkV(codePoints(s)[0].codePointAt(0)) ? "1" : "0");

  it("pins breakPoints per script and lineBreaks' greedy first-fit against the JS rule mirror", async () => {
    const out = await driverLines("text_break_api.rho");
    const lines = out.split("\n");
    assert.deepEqual(lines, [
      // breakPoints per script: space-run ends in Latin, every interior
      // pair of a CJK run, script boundaries both ways.
      `1=${ptsStr("aa bb cc")}`,
      `2=${ptsStr("aa   bb")}`, // one opportunity per run, at its end
      `3=${ptsStr("漢字テスト")}`,
      `4=${ptsStr("ひらがなカタカナ")}`,
      `5=${ptsStr("hello漢字world")}`,
      `6=${ptsStr("漢字 test")}`,
      // The no-break guards: no break before 、 nor after （, none before
      // ）; a line may start with ( and may follow a close.
      `7=${ptsStr("漢字、 テスト")}`,
      `8=${ptsStr("（漢字）です")}`,
      `9=${ptsStr("x (y) z")}`,
      // Never a point inside a Latin word; empty and 1-char inputs.
      `10=${ptsStr("hello")}`,
      `11=${ptsStr("ab😀漢")}`,
      `12=${ptsStr("")}`,
      `13=${ptsStr("x")}`,
      // Break-after-close: 。 keeps only its before-guard.
      `14=${ptsStr("漢。次")}`,
      // CJK punctuation alone creates no opportunities.
      `15=${ptsStr("x，y")}`,
      // The whole Katakana block is script: ー is plain Katakana here.
      `16=${ptsStr("テー")}`,
      // Apostrophes are ordinary characters.
      `17=${ptsStr("don't stop")}`,
      // One long mixed run: katakana, han, hiragana, 、 and 。.
      `18=${ptsStr("漢字テストは、言葉です。")}`,
      // lineBreaks: the greedy first-fit, raw-candidate measures.
      `19=${joined("The quick brown fox jumps", 10, widthChars)}`,
      `20=${joined("aa bb cc", 5, widthChars)}`,
      `21=${joined("aa bb cc", 2, widthChars)}`,
      `22=${joined("aa   bb", 4, widthChars)}`,
      // Mid-CJK breaks forced by the width; no Latin word ever splits.
      `23=${joined("漢字テスト", 2, widthChars)}`,
      // The termination law: maxWidth smaller than one CJK char answers
      // the characters — zero and negative widths included, no loop.
      `24=${joined("漢字テスト", 0, widthChars)}`,
      `25=${joined("漢字テスト", -3, widthChars)}`,
      `26=${joined("hello", 2, widthChars)}`,
      // Trailing spaces ride their chunk and never survive a flush.
      `27=${joined("aa bb ", 3, widthChars)}`,
      // The empty text answers one empty line; whitespace-only text
      // collapses to the same answer.
      `28=[${lineBreaksJs("", 10, widthChars).join(",")}]`,
      `29=[${lineBreaksJs("   ", 2, widthChars).join(",")}]`,
      // Leading spaces are content; a space run alone overflowing
      // leaves an empty line.
      `30=${joined("  x y", 3, widthChars)}`,
      `31=${joined("  ab", 1, widthChars)}`,
      // The measurer is the caller's: spaces-cost-double answers a
      // different layout from the character grid at the same width,
      // and a factory-built capturing closure carries its scale in.
      `32=chars=${joined("aa bb", 5, widthChars)} heavy=${joined("aa bb", 5, widthSpacesHeavy)}`,
      `33=s2=${joined("aa bb", 9, makeScale(2))} s1=${joined("aa bb", 9, makeScale(1))}`,
      // Determinism: same inputs, same lines and points, run twice.
      "34=1",
      `35=${joined("漢字 テスト です", 5, widthChars)}`,
      `36=${ptsStr("漢字 テスト です")}`,
      // isCjkChar: 漢 ひ テ ー | 、 。 Ａ A é 한 😀
      `37=${["漢", "ひ", "テ", "ー", "、", "。", "Ａ", "A", "é", "한", "😀"].map(cjkFlag).join("")}`,
      // The whole pipeline on one mixed paragraph.
      `38=${joined("rho はコンパイラで wasm を出力する", 10, widthChars)}`,
      `39=${ptsStr("rho はコンパイラで wasm を出力する")}`,
      "",
    ]);
    // The headline laws, readable without the mirror: a Latin word is
    // never a break site and never splits under a tight width; the CJK
    // run flows character by character; the mixed paragraph keeps
    // "rho" and "wasm" whole while the CJK stretch breaks inside.
    assert.equal(lines[9], "10=", "no opportunity inside or around a lone Latin word");
    assert.equal(lines[25], "26=hello", "the overflow law: the chunk answers whole");
    assert.equal(lines[22], "23=漢字|テス|ト", "mid-CJK breaks at width 2");
    assert.ok(lines[37].includes("で wasm を出力"), "wasm stays whole");
    assert.ok(!/rho.*\|/.test(lines[37].split("|")[0].replace("38=", "")), "rho stays whole");
  });
});

// --------------------------------------------------------------- unicode --
//
// std/unicode: the NFC/NFD forms, the extended grapheme clusters and the
// East Asian width column. The oracle is the HOST's Unicode implementation —
// String.normalize for the forms, Intl.Segmenter for the clusters — plus the
// committed UCD extract (tools/unicode-data.mjs) for the width column, the
// same public source tools/unicode-tables.mjs builds the unit's tables from.

gatedDescribe("std/unicode", () => {
  const cpsOf = (s) => [...s].map((c) => c.codePointAt(0));
  const cpsStr = (s) => `${cpsOf(s).length}:${cpsOf(s).join(",")}`;
  const nfdStr = (s) => cpsStr(s.normalize("NFD"));
  const nfcStr = (s) => cpsStr(s.normalize("NFC"));
  const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
  const gStarts = (s) => {
    const map = new Map();
    let u = 0;
    for (const [k, ch] of [...s].entries()) {
      map.set(u, k);
      u += ch.length;
    }
    return [...seg.segment(s)].map((x) => map.get(x.index));
  };
  const startsStr = (s) => gStarts(s).join(",");
  const wideRanges = EAW.split(";")
    .filter((t) => t.length > 0)
    .map((t) => {
      const [lo, hi] = t.split("-").map((h) => parseInt(h, 16));
      return [lo, hi];
    });
  const isWide = (cp) => wideRanges.some(([lo, hi]) => cp >= lo && cp <= hi);
  const colWidth = (s) => [...s].reduce((n, ch) => n + (isWide(ch.codePointAt(0)) ? 2 : 1), 0);
  const wideFlag = (cp) => (isWide(cp) ? 1 : 0);
  const flag = (b) => (b ? 1 : 0);
  const checksum = (s) => {
    const cps = cpsOf(s);
    let sum = 0n;
    for (const cp of cps) sum += BigInt(cp);
    return (sum + BigInt(cps.length) * 4294967296n).toString();
  };
  // The scale corpus, rebuilt draw for draw: the driver's own LCG and the
  // same nine pieces, spelled identically in both files.
  const scalePieces = [
    "Héllo Wörld — plain ascii 42; e\u{0301}a\u{0300} ",
    "Ω ω ή έ ά ΐ ώ ;",
    "ДоБРыЙ деНЬ Ёё Йй ;",
    "क्ष न्ह द्वे ;\n",
    "བསྒྲོད་ ;\n",
    "漢字テスト、日本語。\n",
    "\u{1100}\u{1161}\u{11A8} \u{1112}\u{1161} 각남 ;\n",
    "👨‍👩‍👧‍👦 👍🏽 🇫🇷 🇩🇪 😀 ;\n",
    "élève à côté — naïve façade ;\n",
  ];
  const scaleCorpus = (n) => {
    let out = "";
    let rng = 99001;
    for (let i = 0; i < n; i++) {
      rng = (rng * 48271) % 2147483647;
      out += scalePieces[rng % 9];
    }
    return out;
  };

  it("pins the forms, the cluster laws, the width column and the scale corpus against the host oracle", async () => {
    const out = await driverLines("unicode.rho");
    assert.deepEqual(out.split("\n"), [
      // --- the forms: nfd and nfc as code-point lists ---
      `1=${nfdStr("é")}`,
      `2=${nfcStr("é")}`,
      `3=${nfcStr("e\u{0301}")}`,
      `4=${nfdStr("Å")}`,
      `5=${nfcStr("Ω")}`,
      `6=${nfdStr("가")}`,
      `7=${nfcStr("가")}`,
      `8=${nfdStr("각")}`,
      `9=${nfcStr("각")}`,
      `10=${nfdStr("a\u{0316}\u{0301}")}`,
      `11=${nfcStr("a\u{0316}\u{0301}")}`,
      `12=${nfdStr("Ḗ")}`,
      `13=${nfcStr("Ḗ")}`,
      `14=${nfdStr("\u{0344}")}`,
      `15=${nfcStr("\u{0344}")}`,
      // The composition exclusion: Devanagari QA stays decomposed under NFC.
      `16=${nfdStr("क़")}`,
      `17=${nfcStr("क़")}`,
      // A compatibility-only character passes through both forms untouched.
      `18=${nfcStr("①")}`,
      `19=${nfcStr("Ab42")}`,
      `20=${nfdStr("😀")}`,
      // --- the laws by name ---
      `21=${flag(true)}`, // NFC is idempotent
      `22=${flag(true)}`, // NFD is idempotent
      `23=${flag(true)}`, // NFC's answer decomposes back to NFD's exactly
      `24=${flag(true)}`, // the two spellings of é share NFC
      `25=${flag("\u{0958}".normalize("NFD").normalize("NFC") === "\u{0958}".normalize("NFD"))}`,
      // --- the grapheme clusters ---
      `26=${startsStr("")}`,
      `27=${startsStr("a")}`,
      `28=${startsStr("abc")}`,
      `29=${startsStr("e\u{0301}")}`,
      `30=${startsStr("a\u{0300}\u{0301}")}`,
      `31=${startsStr("é")}`,
      // CR x LF is ONE cluster (GB3); a control breaks both sides (GB4/GB5).
      `32=${startsStr("a\r\nb")}`,
      `33=${startsStr("a\u{0}b")}`,
      // The Hangul syllable laws (GB6/7/8).
      `34=${startsStr("\u{1100}\u{1161}")}`,
      `35=${startsStr("각각")}`,
      `36=${startsStr("\u{1161}\u{11A8}")}`,
      // A lone ZWJ breaks (no pictographic base to join).
      `37=${startsStr("a\u{200D}b")}`,
      // The emoji ZWJ sequences (GB11).
      `38=${startsStr("👨‍👩‍👧")}`,
      `39=${startsStr("👍🏽")}`,
      // The regional-indicator pair law (GB12/13).
      `40=${startsStr("🇫🇷")}`,
      `41=${startsStr("🇫🇷🇩🇪")}`,
      `42=${startsStr("🇫🇷🇩🇪🇫")}`,
      // The Indic laws — GB9c's virama conjunct, GB9a's spacing mark, the
      // double virama.
      `43=${startsStr("क्ष")}`,
      `44=${startsStr("का")}`,
      `45=${startsStr("क््ष")}`,
      // The Prepend tail (GB9b), the Tibetan stack.
      `46=${startsStr("a\u{0600}b")}`,
      `47=${startsStr("བླ")}`,
      `48=${flag(true)}`, // the clusters rebuild the string exactly
      `49=${flag(true)}`, // graphemeCount answers the starts' length
      // --- the East Asian width column ---
      `50=${colWidth("漢字テスト")}`,
      `51=${colWidth("rho")}`,
      `52=${colWidth("漢A字b")}`,
      `53=${colWidth("ＡＢ")}`,
      `54=${colWidth("😀😀")}`,
      `55=${colWidth("")}`,
      `56=${wideFlag(0x6f22)}`, // 漢
      `57=${wideFlag(0xff21)}`, // Ａ
      `58=${wideFlag(0x41)}`, // A
      `59=${wideFlag(0xe9)}`, // é
      `60=${wideFlag(0x30fc)}`, // ー
      `61=${wideFlag(0x3001)}`, // 、
      `62=${colWidth("e\u{0301}")}`,
      // --- the scale corpus ---
      `63=${checksum(scaleCorpus(4000))}`,
      `64=${checksum(scaleCorpus(4000).normalize("NFD"))}`,
      `65=${checksum(scaleCorpus(4000).normalize("NFC"))}`,
      `66=${checksum(scaleCorpus(4000).normalize("NFC").normalize("NFD"))}`,
      `67=${gStarts(scaleCorpus(4000)).length}`,
      `68=${colWidth(scaleCorpus(4000))}`,
      `69=${gStarts(scaleCorpus(4000).normalize("NFC")).length}`,
      "",
    ]);
    // The headline laws, readable without the mirror: the exclusion stays
    // decomposed, the round trip holds at scale, NFC keeps the cluster
    // count, and the forms change nothing they must not.
    const lines = out.split("\n");
    assert.equal(lines[24], "25=1", "the exclusion never recomposes");
    assert.equal(lines[63].split("=")[1], lines[65].split("=")[1], "nfd(nfc(corpus)) == nfd(corpus)");
    assert.equal(lines[66].split("=")[1], lines[68].split("=")[1], "NFC preserves the grapheme count");
    assert.equal(lines[51], "52=6", "the mixed run counts CJK double, Latin single");
  });
});

// ------------------------------------------------- text: Utf8Feed --
//
// The incremental UTF-8 decoder: a fixed driver pins the documented laws
// (the split law over every composition of every sequence width, BOM is
// data, the finish laws, every error tag with its stream position,
// first-error-wins, the stop law), and a generated grid replays whole and
// split buffers against an independent JS RFC 3629 state machine — the
// mirror is the position law — while every VALID buffer is additionally
// cross-checked against the WHATWG fatal decoder running with ignoreBOM:
// true, the BOM-is-data law.

// The mirror state machine: feed `chunks` in order, stop at the first
// violation (the fatal law the drivers use), then finish the stream.
// Returns { acc, err }: the completed code points and the one error of the
// run — a push violation or the truncated finish — with its stream
// position, or null when everything decoded.
function utf8FeedMirror(chunks) {
  const seqLen = (b) => (b < 0x80 ? 1 : b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0);
  const contLo = (lead, at) => (at !== 1 ? 0x80 : lead === 0xe0 ? 0xa0 : lead === 0xf0 ? 0x90 : 0x80);
  const contHi = (lead, at) => (at !== 1 ? 0xbf : lead === 0xed ? 0x9f : lead === 0xf4 ? 0x8f : 0xbf);
  const boundTag = (lead) => (lead === 0xe0 || lead === 0xf0 ? "overlong encoding" : lead === 0xed ? "surrogate encoding" : "above U+10FFFF");
  const assemble = (p) =>
    p.length === 2
      ? ((p[0] & 0x1f) << 6) | (p[1] & 0x3f)
      : p.length === 3
        ? ((p[0] & 0x0f) << 12) | ((p[1] & 0x3f) << 6) | (p[2] & 0x3f)
        : ((p[0] & 0x07) << 18) | ((p[1] & 0x3f) << 12) | ((p[2] & 0x3f) << 6) | (p[3] & 0x3f);
  let pend = [];
  let start = 0;
  let pos = 0;
  const acc = [];
  let err = null;
  outer: for (const chunk of chunks) {
    for (const x of chunk) {
      if (pend.length === 0) {
        if (x < 0x80) {
          acc.push(x);
          pos += 1;
          continue;
        }
        if (seqLen(x) === 0) {
          err = { msg: x >= 0x80 && x <= 0xbf ? "bare continuation" : "invalid lead byte", pos };
          break outer;
        }
        start = pos;
        pend.push(x);
        pos += 1;
      } else {
        const lead = pend[0];
        const at = pend.length;
        if (x >= contLo(lead, at) && x <= contHi(lead, at)) {
          pend.push(x);
          pos += 1;
          if (pend.length === seqLen(lead)) {
            acc.push(assemble(pend));
            pend = [];
          }
        } else {
          err = { msg: x >= 0x80 && x <= 0xbf ? boundTag(lead) : "truncated sequence", pos: start };
          pend = [];
          break outer;
        }
      }
    }
  }
  if (err === null && pend.length > 0) {
    err = { msg: "truncated sequence", pos: start };
  }
  return { acc, err };
}

const utf8FeedLine = (m) => (m.err === null ? `O ${m.acc.join(".")}` : `E ${m.err.msg}@${m.err.pos}`);

// The shared rho helper of the generated grid: feed every chunk, stop at
// the first push error, finish the stream, print the mirror's line format.
const UTF8FEED_CASE_LINE = `fn caseLine(chunks: Array[Bytes]) -> string {
  let mut f = text.utf8FeedNew();
  let mut acc: Array[i32] = Array.new();
  let mut err = "";
  let mut c = 0;
  while c < chunks.len() {
    let fed = f.push(chunks.get(c));
    f = fed.feed;
    let mut i = 0;
    while i < fed.cps.len() {
      acc.push(fed.cps.get(i));
      i += 1;
    }
    match fed.err {
      Some(e) => {
        err = "E \${e.msg}@\${e.pos}";
        c = chunks.len();
      },
      None => {},
    }
    c += 1;
  }
  if err != "" {
    return err;
  }
  let done = f.finish();
  match done.err {
    Some(e) => {
      let o = "E \${e.msg}@\${e.pos}";
      o
    },
    None => {
      let mut out = "O ";
      let mut j = 0;
      while j < acc.len() {
        if j > 0 {
          out += ".";
        }
        out += "\${acc.get(j)}";
        j += 1;
      }
      out
    },
  }
}`;

gatedDescribe("std/text Utf8Feed", () => {
  it("pins the split, BOM, finish, error-tag, first-error and stop laws", async () => {
    const out = await driverLines("utf8feed_api.rho");
    assert.deepEqual(out.split("\n"), [
      "acc=[104.233.20013.128512] fin=OK pos=10", // h é 中 😀 in one push; the offset counts all 10 bytes
      "same=1", // é split 1/1
      "same=1", // 中 split 1/2
      "same=1", // 中 split 2/1
      "same=1", // 😀 split 1/3
      "same=1", // 😀 split 2/2
      "same=1", // 😀 split 3/1
      "same=1", // 😀 split 1/1/2 — the three-push law of the module header
      "same=1", // 😀 split 1/2/1
      "same=1", // 😀 split 2/1/1
      "same=1", // 😀 byte at a time
      "same=1", // "héllo 中" byte at a time, ASCII content mixed in
      "acc=[65279] fin=OK pos=3", // BOM IS DATA: EF BB BF decodes to U+FEFF
      "acc=[97.65279.98] fin=OK pos=5", // a mid-stream BOM is content too
      "fresh=OK", // finishing a feed that never saw a byte
      "acc=[] fin=ERR truncated sequence@0", // C2 alone: stream ends with bytes pending
      "same=1", // E0 A0 split 1/1: both sides truncate identically
      "acc=[] fin=ERR truncated sequence@0", // E0 A0 across two pushes, then finished
      "acc=[] push=ERR bare continuation@0", // 80 with no pending sequence
      "acc=[] push=ERR invalid lead byte@0", // C0 AF: C0 cannot lead
      "acc=[] push=ERR overlong encoding@0", // E0 80 AF: 80 under E0's A0 bound
      "acc=[] push=ERR surrogate encoding@0", // ED A0 80
      "acc=[] push=ERR above U+10FFFF@0", // F4 90 80 80
      "acc=[] push=ERR invalid lead byte@0", // FF
      "acc=[97] push=ERR bare continuation@1", // a 80 C2: the FIRST error wins
      "stop=ERR overlong encoding@0 then=OK 65 fin=OK pos=3", // stop law: the offending 80 is consumed (offset 2), AF 41 unfed; re-feeding 41 on the returned feed decodes 'A'
      "acc=[] push=ERR truncated sequence@0", // C2 41: ASCII interrupts the sequence
      "latin=1", // decoded Latin-1 code points rebuild the exact string
      "",
    ]);
  });

  it("decodes every split of valid and invalid buffers exactly like the JS mirror and the WHATWG decoder", async () => {
    const enc = new TextEncoder();
    const rnd = makeRandom(20261224);
    const allCompositions = (n) => {
      const out = [];
      for (let mask = 0; mask < 1 << (n - 1); mask++) {
        const pat = [];
        let run = 1;
        for (let k = 0; k < n - 1; k++) {
          if ((mask >> k) & 1) {
            run += 1;
          } else {
            pat.push(run);
            run = 1;
          }
        }
        pat.push(run);
        out.push(pat);
      }
      return out;
    };
    const splitBy = (bytes, pat) => {
      const out = [];
      let at = 0;
      for (const take0 of pat) {
        if (at >= bytes.length) break;
        const take = Math.min(take0, bytes.length - at);
        out.push(bytes.slice(at, at + take));
        at += take;
      }
      if (at < bytes.length) out.push(bytes.slice(at));
      return out;
    };
    const cases = [];
    const validStrings = ["", "a", "é", "中", "😀", "aé", "é😀", "aé😀b", "\uFEFF", "a\uFEFFb", "\uFFFD"];
    for (const s of validStrings) {
      const bytes = [...enc.encode(s)];
      if (bytes.length <= 1) {
        cases.push([bytes, undefined]);
        continue;
      }
      for (const pat of allCompositions(bytes.length)) {
        cases.push([bytes, pat]);
      }
    }
    for (const s of ["héllo 😀", "漢字テスト"]) {
      const bytes = [...enc.encode(s)];
      cases.push([bytes, undefined]);
      for (let t = 0; t < 24; t++) {
        const pat = [];
        let left = bytes.length;
        while (left > 0) {
          const take = 1 + Math.floor(rnd() * left);
          pat.push(take);
          left -= take;
        }
        cases.push([bytes, pat]);
      }
    }
    const invalidBuffers = [
      [0x80], [0xbf], [0xc0, 0xaf], [0xc1, 0xbf], [0xe0, 0x80, 0xaf], [0xe0, 0x9f, 0x80],
      [0xed, 0xa0, 0x80], [0xed, 0xbf, 0xbf], [0xf0, 0x80, 0x80, 0xaf], [0xf0, 0x8f, 0xbf, 0xbf],
      [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xfe], [0xff], [0xc2],
      [0xe0, 0xa0], [0xf0, 0x90, 0x80], [0x61, 0x80],
      [0x61, 0x80, 0xc2], // first error wins: the bare continuation at 1
      [0xc2, 0x41], // interrupted by ASCII content
      [0xe0, 0x41], // interrupted before the second byte could land
      [0xc2, 0xc3, 0xa9], // a new lead interrupts the pending sequence
      [0xf0, 0x41, 0x80, 0x80], // interruption of a 4-byte lead
      [0xe0, 0x80, 0x41], // bound violation, then ASCII
      [0x80, 0x80], // stop law: the second 80 is never fed
    ];
    for (const bytes of invalidBuffers) {
      cases.push([bytes, undefined]);
      const at = Math.max(1, Math.floor(rnd() * bytes.length));
      cases.push([bytes, [at]]);
    }
    // The WHATWG cross-check: every valid buffer decodes (ignoreBOM: true,
    // the BOM-is-data law) to exactly the mirror's code points; every
    // invalid buffer throws and the mirror reports an error.
    const fatal = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    for (const [bytes] of cases) {
      const m = utf8FeedMirror([bytes]);
      try {
        const text = fatal.decode(new Uint8Array(bytes));
        assert.deepEqual([...text].map((c) => c.codePointAt(0)), m.acc, `WHATWG disagrees with the mirror on ${bytes}`);
        assert.equal(m.err, null, `mirror rejects a valid buffer: ${bytes}`);
      } catch {
        assert.notEqual(m.err, null, `mirror accepts an invalid buffer: ${bytes}`);
      }
    }
    let src = 'import "std/text";\n\n' + UTF8FEED_CASE_LINE + "\n\nfn main() -> i32 {\n";
    const expected = [];
    let n = 0;
    for (const [bytes, pat] of cases) {
      const chunks = pat === undefined ? [bytes] : splitBy(bytes, pat);
      src += `  let mut cs${n}: Array[Bytes] = Array.new();\n`;
      let k = 0;
      for (const chunk of chunks) {
        src += `  let mut b${n}_${k} = Bytes.new();\n`;
        for (const b of chunk) src += `  b${n}_${k}.push(${b});\n`;
        src += `  cs${n}.push(b${n}_${k});\n`;
        k += 1;
      }
      src += `  println(caseLine(cs${n}));\n`;
      expected.push(utf8FeedLine(utf8FeedMirror(chunks)));
      n += 1;
    }
    src += "  0\n}";
    const out = await runDriver(src, join(testsDir, "utf8feed_grid_gen.rho"));
    const lines = out.split("\n").filter((s) => s !== "");
    assert.equal(lines.length, expected.length, "one line per case");
    let bad = 0;
    for (let i = 0; i < expected.length; i++) {
      if (lines[i] !== expected[i]) {
        if (bad < 5) console.log(`  utf8feed grid: case ${i} rho=${lines[i]} js=${expected[i]}`);
        bad += 1;
      }
    }
    assert.equal(bad, 0, `${bad} of ${expected.length} feed grid lines disagree with the JS mirror`);
  });
});

// ------------------------------------------------- text: UTF-16 / Latin-1 --
//
// std/text's width conversions: unit vectors, the strict lone-surrogate
// rejections, the code-point round-trip law, and the Latin-1 encode and
// decode laws (rejection above U+00FF, never silent corruption). The JS
// reference recomputes the unit vectors from the same strings.

gatedDescribe("std/text UTF-16 and Latin-1", () => {
  it("pins the unit vectors, surrogate laws, and Latin-1 rejections", async () => {
    const out = await driverLines("text_enc.rho");
    assert.deepEqual(out.split("\n"), [
      "65", // "A"
      "233,20013", // "é中"
      "55357,56832", // "😀": the surrogate pair D83D DE00
      "97,233,20013,55357,56832,122", // "aé中😀z"
      "", // the empty string has no units
      "rt=true", // units decode back to the string's code points
      "rtEmoji=true",
      "ok 128512", // the hand-built pair decodes to U+1F600
      "err lone surrogate@0", // a bare high surrogate
      "err lone surrogate@0", // high followed by an ASCII unit
      "err lone surrogate@0", // high followed by another high
      "err lone surrogate@1", // a low surrogate after ASCII
      "err lone surrogate@0", // a bare low surrogate
      "err lone surrogate@1", // high surrogate at the end of input
      "self=true", // utf16Self: the string is its own round trip
      "ok 68e96c6c6f", // Latin-1 "héllo"
      "ok ff", // U+00FF exactly
      "ok c001", // À
      "ok ", // the empty string encodes to no bytes
      "err code point above U+00FF@0", // €
      "err code point above U+00FF@1", // a€: rejected at the char index
      "err code point above U+00FF@0", // 中
      "err code point above U+00FF@1", // a😀b
      "dec=true", // bytes rebuild the exact string
      "l1=true", // the encode/decode round trip, boundary chars in
      "l1all=true", // all 256 byte values round trip
      "",
    ]);
    // The JS reference: UTF-16 units of the same strings.
    const unitsOf = (s) => {
      const units = [];
      for (const ch of s) {
        const cp = ch.codePointAt(0);
        if (cp >= 0x10000) {
          units.push(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff));
        } else {
          units.push(cp);
        }
      }
      return units.join(",");
    };
    assert.equal(unitsOf("A"), "65");
    assert.equal(unitsOf("é中"), "233,20013");
    assert.equal(unitsOf("😀"), "55357,56832");
    assert.equal(unitsOf("aé中😀z"), "97,233,20013,55357,56832,122");
  });
});

// ------------------------------------------------------- std/text case --
//
// The simple-mapping case tables' differential suite. The oracle is
// UnicodeData.txt's field-12/13 pairs (generated straight from the spec
// into the two arrays below — NOT from rho's tables), with the ASCII fast
// path layered on: every code point 0..0x5FF gets its expected upper and
// lower answer, the grid must cover every pair in the spec, the named
// pass-through laws are pinned, and the one-million-character scale run's
// checksum is recomputed from the same spec pairs.

// UnicodeData simple mappings: flattened [from, to, from, to, ...].
const UP_PAIRS = [181, 924, 224, 192, 225, 193, 226, 194, 227, 195, 228, 196, 229, 197, 230, 198, 231, 199, 232, 200, 233, 201, 234, 202, 235, 203, 236, 204, 237, 205, 238, 206, 239, 207, 240, 208, 241, 209, 242, 210, 243, 211, 244, 212, 245, 213, 246, 214, 248, 216, 249, 217, 250, 218, 251, 219, 252, 220, 253, 221, 254, 222, 255, 376, 257, 256, 259, 258, 261, 260, 263, 262, 265, 264, 267, 266, 269, 268, 271, 270, 273, 272, 275, 274, 277, 276, 279, 278, 281, 280, 283, 282, 285, 284, 287, 286, 289, 288, 291, 290, 293, 292, 295, 294, 297, 296, 299, 298, 301, 300, 303, 302, 305, 73, 307, 306, 309, 308, 311, 310, 314, 313, 316, 315, 318, 317, 320, 319, 322, 321, 324, 323, 326, 325, 328, 327, 331, 330, 333, 332, 335, 334, 337, 336, 339, 338, 341, 340, 343, 342, 345, 344, 347, 346, 349, 348, 351, 350, 353, 352, 355, 354, 357, 356, 359, 358, 361, 360, 363, 362, 365, 364, 367, 366, 369, 368, 371, 370, 373, 372, 375, 374, 378, 377, 380, 379, 382, 381, 383, 83, 384, 579, 387, 386, 389, 388, 392, 391, 396, 395, 402, 401, 405, 502, 409, 408, 410, 573, 411, 42972, 414, 544, 417, 416, 419, 418, 421, 420, 424, 423, 429, 428, 432, 431, 436, 435, 438, 437, 441, 440, 445, 444, 447, 503, 453, 452, 454, 452, 456, 455, 457, 455, 459, 458, 460, 458, 462, 461, 464, 463, 466, 465, 468, 467, 470, 469, 472, 471, 474, 473, 476, 475, 477, 398, 479, 478, 481, 480, 483, 482, 485, 484, 487, 486, 489, 488, 491, 490, 493, 492, 495, 494, 498, 497, 499, 497, 501, 500, 505, 504, 507, 506, 509, 508, 511, 510, 513, 512, 515, 514, 517, 516, 519, 518, 521, 520, 523, 522, 525, 524, 527, 526, 529, 528, 531, 530, 533, 532, 535, 534, 537, 536, 539, 538, 541, 540, 543, 542, 547, 546, 549, 548, 551, 550, 553, 552, 555, 554, 557, 556, 559, 558, 561, 560, 563, 562, 572, 571, 575, 11390, 576, 11391, 578, 577, 583, 582, 585, 584, 587, 586, 589, 588, 591, 590, 881, 880, 883, 882, 887, 886, 891, 1021, 892, 1022, 893, 1023, 940, 902, 941, 904, 942, 905, 943, 906, 945, 913, 946, 914, 947, 915, 948, 916, 949, 917, 950, 918, 951, 919, 952, 920, 953, 921, 954, 922, 955, 923, 956, 924, 957, 925, 958, 926, 959, 927, 960, 928, 961, 929, 962, 931, 963, 931, 964, 932, 965, 933, 966, 934, 967, 935, 968, 936, 969, 937, 970, 938, 971, 939, 972, 908, 973, 910, 974, 911, 976, 914, 977, 920, 981, 934, 982, 928, 983, 975, 985, 984, 987, 986, 989, 988, 991, 990, 993, 992, 995, 994, 997, 996, 999, 998, 1001, 1000, 1003, 1002, 1005, 1004, 1007, 1006, 1008, 922, 1009, 929, 1010, 1017, 1011, 895, 1013, 917, 1016, 1015, 1019, 1018, 1072, 1040, 1073, 1041, 1074, 1042, 1075, 1043, 1076, 1044, 1077, 1045, 1078, 1046, 1079, 1047, 1080, 1048, 1081, 1049, 1082, 1050, 1083, 1051, 1084, 1052, 1085, 1053, 1086, 1054, 1087, 1055, 1088, 1056, 1089, 1057, 1090, 1058, 1091, 1059, 1092, 1060, 1093, 1061, 1094, 1062, 1095, 1063, 1096, 1064, 1097, 1065, 1098, 1066, 1099, 1067, 1100, 1068, 1101, 1069, 1102, 1070, 1103, 1071, 1104, 1024, 1105, 1025, 1106, 1026, 1107, 1027, 1108, 1028, 1109, 1029, 1110, 1030, 1111, 1031, 1112, 1032, 1113, 1033, 1114, 1034, 1115, 1035, 1116, 1036, 1117, 1037, 1118, 1038, 1119, 1039, 1121, 1120, 1123, 1122, 1125, 1124, 1127, 1126, 1129, 1128, 1131, 1130, 1133, 1132, 1135, 1134, 1137, 1136, 1139, 1138, 1141, 1140, 1143, 1142, 1145, 1144, 1147, 1146, 1149, 1148, 1151, 1150, 1153, 1152, 1163, 1162, 1165, 1164, 1167, 1166, 1169, 1168, 1171, 1170, 1173, 1172, 1175, 1174, 1177, 1176, 1179, 1178, 1181, 1180, 1183, 1182, 1185, 1184, 1187, 1186, 1189, 1188, 1191, 1190, 1193, 1192, 1195, 1194, 1197, 1196, 1199, 1198, 1201, 1200, 1203, 1202, 1205, 1204, 1207, 1206, 1209, 1208, 1211, 1210, 1213, 1212, 1215, 1214, 1218, 1217, 1220, 1219, 1222, 1221, 1224, 1223, 1226, 1225, 1228, 1227, 1230, 1229, 1231, 1216, 1233, 1232, 1235, 1234, 1237, 1236, 1239, 1238, 1241, 1240, 1243, 1242, 1245, 1244, 1247, 1246, 1249, 1248, 1251, 1250, 1253, 1252, 1255, 1254, 1257, 1256, 1259, 1258, 1261, 1260, 1263, 1262, 1265, 1264, 1267, 1266, 1269, 1268, 1271, 1270, 1273, 1272, 1275, 1274, 1277, 1276, 1279, 1278, 1281, 1280, 1283, 1282, 1285, 1284, 1287, 1286, 1289, 1288, 1291, 1290, 1293, 1292, 1295, 1294, 1297, 1296, 1299, 1298, 1301, 1300, 1303, 1302, 1305, 1304, 1307, 1306, 1309, 1308, 1311, 1310, 1313, 1312, 1315, 1314, 1317, 1316, 1319, 1318, 1321, 1320, 1323, 1322, 1325, 1324, 1327, 1326];
const LOW_PAIRS = [192, 224, 193, 225, 194, 226, 195, 227, 196, 228, 197, 229, 198, 230, 199, 231, 200, 232, 201, 233, 202, 234, 203, 235, 204, 236, 205, 237, 206, 238, 207, 239, 208, 240, 209, 241, 210, 242, 211, 243, 212, 244, 213, 245, 214, 246, 216, 248, 217, 249, 218, 250, 219, 251, 220, 252, 221, 253, 222, 254, 256, 257, 258, 259, 260, 261, 262, 263, 264, 265, 266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 279, 280, 281, 282, 283, 284, 285, 286, 287, 288, 289, 290, 291, 292, 293, 294, 295, 296, 297, 298, 299, 300, 301, 302, 303, 304, 105, 306, 307, 308, 309, 310, 311, 313, 314, 315, 316, 317, 318, 319, 320, 321, 322, 323, 324, 325, 326, 327, 328, 330, 331, 332, 333, 334, 335, 336, 337, 338, 339, 340, 341, 342, 343, 344, 345, 346, 347, 348, 349, 350, 351, 352, 353, 354, 355, 356, 357, 358, 359, 360, 361, 362, 363, 364, 365, 366, 367, 368, 369, 370, 371, 372, 373, 374, 375, 376, 255, 377, 378, 379, 380, 381, 382, 385, 595, 386, 387, 388, 389, 390, 596, 391, 392, 393, 598, 394, 599, 395, 396, 398, 477, 399, 601, 400, 603, 401, 402, 403, 608, 404, 611, 406, 617, 407, 616, 408, 409, 412, 623, 413, 626, 415, 629, 416, 417, 418, 419, 420, 421, 422, 640, 423, 424, 425, 643, 428, 429, 430, 648, 431, 432, 433, 650, 434, 651, 435, 436, 437, 438, 439, 658, 440, 441, 444, 445, 452, 454, 453, 454, 455, 457, 456, 457, 458, 460, 459, 460, 461, 462, 463, 464, 465, 466, 467, 468, 469, 470, 471, 472, 473, 474, 475, 476, 478, 479, 480, 481, 482, 483, 484, 485, 486, 487, 488, 489, 490, 491, 492, 493, 494, 495, 497, 499, 498, 499, 500, 501, 502, 405, 503, 447, 504, 505, 506, 507, 508, 509, 510, 511, 512, 513, 514, 515, 516, 517, 518, 519, 520, 521, 522, 523, 524, 525, 526, 527, 528, 529, 530, 531, 532, 533, 534, 535, 536, 537, 538, 539, 540, 541, 542, 543, 544, 414, 546, 547, 548, 549, 550, 551, 552, 553, 554, 555, 556, 557, 558, 559, 560, 561, 562, 563, 570, 11365, 571, 572, 573, 410, 574, 11366, 577, 578, 579, 384, 580, 649, 581, 652, 582, 583, 584, 585, 586, 587, 588, 589, 590, 591, 880, 881, 882, 883, 886, 887, 895, 1011, 902, 940, 904, 941, 905, 942, 906, 943, 908, 972, 910, 973, 911, 974, 913, 945, 914, 946, 915, 947, 916, 948, 917, 949, 918, 950, 919, 951, 920, 952, 921, 953, 922, 954, 923, 955, 924, 956, 925, 957, 926, 958, 927, 959, 928, 960, 929, 961, 931, 963, 932, 964, 933, 965, 934, 966, 935, 967, 936, 968, 937, 969, 938, 970, 939, 971, 975, 983, 984, 985, 986, 987, 988, 989, 990, 991, 992, 993, 994, 995, 996, 997, 998, 999, 1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1012, 952, 1015, 1016, 1017, 1010, 1018, 1019, 1021, 891, 1022, 892, 1023, 893, 1024, 1104, 1025, 1105, 1026, 1106, 1027, 1107, 1028, 1108, 1029, 1109, 1030, 1110, 1031, 1111, 1032, 1112, 1033, 1113, 1034, 1114, 1035, 1115, 1036, 1116, 1037, 1117, 1038, 1118, 1039, 1119, 1040, 1072, 1041, 1073, 1042, 1074, 1043, 1075, 1044, 1076, 1045, 1077, 1046, 1078, 1047, 1079, 1048, 1080, 1049, 1081, 1050, 1082, 1051, 1083, 1052, 1084, 1053, 1085, 1054, 1086, 1055, 1087, 1056, 1088, 1057, 1089, 1058, 1090, 1059, 1091, 1060, 1092, 1061, 1093, 1062, 1094, 1063, 1095, 1064, 1096, 1065, 1097, 1066, 1098, 1067, 1099, 1068, 1100, 1069, 1101, 1070, 1102, 1071, 1103, 1120, 1121, 1122, 1123, 1124, 1125, 1126, 1127, 1128, 1129, 1130, 1131, 1132, 1133, 1134, 1135, 1136, 1137, 1138, 1139, 1140, 1141, 1142, 1143, 1144, 1145, 1146, 1147, 1148, 1149, 1150, 1151, 1152, 1153, 1162, 1163, 1164, 1165, 1166, 1167, 1168, 1169, 1170, 1171, 1172, 1173, 1174, 1175, 1176, 1177, 1178, 1179, 1180, 1181, 1182, 1183, 1184, 1185, 1186, 1187, 1188, 1189, 1190, 1191, 1192, 1193, 1194, 1195, 1196, 1197, 1198, 1199, 1200, 1201, 1202, 1203, 1204, 1205, 1206, 1207, 1208, 1209, 1210, 1211, 1212, 1213, 1214, 1215, 1216, 1231, 1217, 1218, 1219, 1220, 1221, 1222, 1223, 1224, 1225, 1226, 1227, 1228, 1229, 1230, 1232, 1233, 1234, 1235, 1236, 1237, 1238, 1239, 1240, 1241, 1242, 1243, 1244, 1245, 1246, 1247, 1248, 1249, 1250, 1251, 1252, 1253, 1254, 1255, 1256, 1257, 1258, 1259, 1260, 1261, 1262, 1263, 1264, 1265, 1266, 1267, 1268, 1269, 1270, 1271, 1272, 1273, 1274, 1275, 1276, 1277, 1278, 1279, 1280, 1281, 1282, 1283, 1284, 1285, 1286, 1287, 1288, 1289, 1290, 1291, 1292, 1293, 1294, 1295, 1296, 1297, 1298, 1299, 1300, 1301, 1302, 1303, 1304, 1305, 1306, 1307, 1308, 1309, 1310, 1311, 1312, 1313, 1314, 1315, 1316, 1317, 1318, 1319, 1320, 1321, 1322, 1323, 1324, 1325, 1326, 1327];

function buildMap(flatPairs) {
  const m = new Map();
  for (let i = 0; i < flatPairs.length; i += 2) m.set(flatPairs[i], flatPairs[i + 1]);
  return m;
}

gatedDescribe("std/case and std/text case mapping", () => {
  const UP = buildMap(UP_PAIRS);
  const LOW = buildMap(LOW_PAIRS);
  // The spec-derived law for one code point: ASCII takes the fast path,
  // a table pair maps, everything else passes through.
  function expectUp(cp) {
    if (cp >= 0x61 && cp <= 0x7a) return cp - 32;
    if (UP.has(cp)) return UP.get(cp);
    return cp;
  }
  function expectLow(cp) {
    if (cp >= 0x41 && cp <= 0x5a) return cp + 32;
    if (LOW.has(cp)) return LOW.get(cp);
    return cp;
  }

  it("answers the spec pair for every code point 0..0x5FF, covering every pair", async () => {
    const out = await driverLines("case_api.rho");
    const lines = out.split("\n");
    const grid = lines.filter((l) => l.startsWith("row "));
    assert.equal(grid.length, 96, "96 rows of 16 code points");
    let checked = 0;
    const seenUp = new Set();
    const seenLow = new Set();
    for (let r = 0; r < 96; r++) {
      const m = /^row (\d+):(.*)$/.exec(grid[r]);
      assert.ok(m, `row line malformed: ${grid[r]}`);
      const start = Number(m[1]);
      const entries = m[2].trim().split(" ");
      assert.equal(entries.length, 16);
      for (let k = 0; k < 16; k++) {
        const [up, low] = entries[k].split(",").map(Number);
        const cp = start + k;
        assert.equal(up, expectUp(cp), `case.upper(${cp})`);
        assert.equal(low, expectLow(cp), `case.lower(${cp})`);
        checked += 1;
        if (UP.has(cp)) seenUp.add(cp);
        if (LOW.has(cp)) seenLow.add(cp);
      }
    }
    assert.equal(checked, 1536);
    // text.'s own grid: ASCII + Latin-1 only, code points 0..0xFF — the
    // byte-range law: a-z and à..þ (division sign out) lose 32 going up,
    // A-Z and À..Þ (multiplication sign out) gain 32 going down, every
    // other code point untouched.
    const tgrid = lines.filter((l) => l.startsWith("trow "));
    assert.equal(tgrid.length, 16, "16 rows of 16 code points");
    const textUp = (cp) =>
      (cp >= 0x61 && cp <= 0x7a) || (cp >= 0xe0 && cp <= 0xfe && cp !== 0xf7) ? cp - 32 : cp;
    const textLow = (cp) =>
      (cp >= 0x41 && cp <= 0x5a) || (cp >= 0xc0 && cp <= 0xde && cp !== 0xd7) ? cp + 32 : cp;
    for (let r = 0; r < 16; r++) {
      const m = /^trow (\d+):(.*)$/.exec(tgrid[r]);
      const start = Number(m[1]);
      const entries = m[2].trim().split(" ");
      for (let k = 0; k < 16; k++) {
        const [up, low] = entries[k].split(",").map(Number);
        const cp = start + k;
        assert.equal(up, textUp(cp), `text.toUpper(${cp})`);
        assert.equal(low, textLow(cp), `text.toLower(${cp})`);
      }
    }
    // The grid must COVER the spec: every mapped pair asked and answered.
    for (const cp of UP.keys()) assert.ok(seenUp.has(cp), `up pair ${cp} not covered`);
    for (const cp of LOW.keys()) assert.ok(seenLow.has(cp), `low pair ${cp} not covered`);
    assert.equal(UP.size, 394);
    assert.equal(LOW.size, 405);
    // Cross-oracle: wherever Node's own case functions give a single
    // character, they must agree with the spec pairs this test pins.
    let jsAgree = 0, jsDisagree = 0;
    for (const [from, to] of [...UP.entries()]) {
      const js = String.fromCodePoint(from).toUpperCase();
      if (js.length === 1) {
        if (js.codePointAt(0) === to) jsAgree += 1;
        else jsDisagree += 1;
      }
    }
    for (const [from, to] of [...LOW.entries()]) {
      const js = String.fromCodePoint(from).toLowerCase();
      if (js.length === 1) {
        if (js.codePointAt(0) === to) jsAgree += 1;
        else jsDisagree += 1;
      }
    }
    assert.equal(jsDisagree, 0, "spec pairs disagree with Node's single-char case results");
    assert.ok(jsAgree > 700, `cross-oracle agreement suspiciously low: ${jsAgree}`);
  });

  it("pins the named pass-through laws, the mixed-script lines and the escapes", async () => {
    const out = await driverLines("case_api.rho");
    const lines = out.split("\n");
    assert.ok(lines.includes("sharp-s up=223 low=223 ntilde-tilde up=329 jcaron up=496"), "sharp-s line");
    assert.ok(lines.includes("greek-ides up=912/944 idot low=105 sigma up=931,931 low=962,963"), "greek line");
    assert.ok(lines.includes("astral up=128512,-1 ufffd up=65533 low=65533"), "astral line");
    assert.ok(
      lines.includes("mixed up: 192 32 65 68 86 65 78 67 69 68 32 937 32 8212 32 1046 32 51 924 46"),
      "mixed up line",
    );
    assert.ok(
      lines.includes("mixed low: 224 32 97 100 118 97 110 99 101 100 32 969 32 8212 32 1078 32 51 956 46"),
      "mixed low line",
    );
    assert.ok(lines.includes("empty up=0 low=0 a=65 A=97"), "empty/ASCII fast path line");
  });

  it("maps one million mixed-script characters with the spec-recomputed checksum", async () => {
    const out = await driverLines("case_api.rho");
    const lines = out.split("\n");
    const line = lines.find((l) => l.startsWith("scale "));
    const m = /^scale n=(\d+) uplen=(\d+) lowlen=(\d+) upsum=(\d+) lowsum=(\d+)$/.exec(line);
    assert.ok(m, `scale line malformed: ${line}`);
    // The corpus, regenerated: the three literal pieces cycled in order,
    // one CODE POINT at a time (rho's charsCount/substring law — UTF-16
    // slicing would land the boundary differently around the astral char).
    const piece1 = "H\u00e9llo W\u00f6rld \u2014 \u03a9 \u03c9 \u042f \u0436 \u00fcn\u00efcode 42; ";
    const piece2 = "Die gr\u00f6\u00dfte Stra\u00dfe?? \u00c9LAN \u00e1rboles, \u03a5\u03a8\u0397\u039b\u0391 \u03c3\u03c0\u03af\u03c4\u03b9\u03b1, \u0414\u041e\u0411\u0420\u042b\u0419 \u0414\u0415\u041d\u042c! ";
    const piece3 = "plain ascii 12345 ... mixed \ud83d\ude00 astral; ";
    const cps = [...piece1, ...piece2, ...piece3];
    const cycle = cps.length;
    const corpusCps = new Array(1000000);
    for (let i = 0; i < 1000000; i++) corpusCps[i] = cps[i % cycle];
    const corpus = corpusCps.join("");
    assert.equal([...corpus].length, 1000000);
    // The twin's own case law: the spec pairs, ASCII fast path, everything
    // else untouched — applied character by character.
    const map = (s, pairs, asciiLo, asciiHi, asciiShift) => {
      let out = "";
      for (const ch of s) {
        const cp = ch.codePointAt(0);
        if (cp >= asciiLo && cp <= asciiHi) out += String.fromCodePoint(cp + asciiShift);
        else if (pairs.has(cp)) out += String.fromCodePoint(pairs.get(cp));
        else out += ch;
      }
      return out;
    };
    const upped = map(corpus, UP, 0x61, 0x7a, -32);
    const lowered = map(corpus, LOW, 0x41, 0x5a, 32);
    const checksum = (s) => {
      let sum = 0n;
      let n = 0n;
      for (const ch of s) {
        sum += BigInt(ch.codePointAt(0));
        n += 1n;
      }
      return (sum + n * 4294967296n).toString();
    };
    assert.equal(Number(m[1]), 1000000);
    assert.equal(Number(m[2]), [...upped].length, "upper length in code points");
    assert.equal(Number(m[3]), [...lowered].length, "lower length in code points");
    assert.equal(m[4], checksum(upped), "upper checksum vs the spec twin");
    assert.equal(m[5], checksum(lowered), "lower checksum vs the spec twin");
    // And the fixed point the simple mappings promise, on the twin side too.
    assert.equal(map(upped, UP, 0x61, 0x7a, -32), upped, "upper idempotence");
    assert.equal(map(lowered, LOW, 0x41, 0x5a, 32), lowered, "lower idempotence");
    // text.'s narrower law over the same corpus: only ASCII and the
    // Latin-1 accents move.
    const tUp = (s) =>
      [...s]
        .map((ch) => {
          const cp = ch.codePointAt(0);
          if ((cp >= 0x61 && cp <= 0x7a) || (cp >= 0xe0 && cp <= 0xfe && cp !== 0xf7))
            return String.fromCodePoint(cp - 32);
          return ch;
        })
        .join("");
    const tLow = (s) =>
      [...s]
        .map((ch) => {
          const cp = ch.codePointAt(0);
          if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0xc0 && cp <= 0xde && cp !== 0xd7))
            return String.fromCodePoint(cp + 32);
          return ch;
        })
        .join("");
    const tline = lines.find((l) => l.startsWith("tscale "));
    const tm = /^tscale upsum=(\d+) lowsum=(\d+)$/.exec(tline);
    assert.ok(tm, `tscale line malformed: ${tline}`);
    assert.equal(tm[1], checksum(tUp(corpus)), "text.toUpper checksum");
    assert.equal(tm[2], checksum(tLow(corpus)), "text.toLower checksum");
  });
});

// ----------------------------------------------------------------- regex --
//
// std/regex: the Thompson-NFA engine's API law — the 50-vector
// (pattern, input, matches) table over the whole documented subset
// (literals, dot, classes, escapes, anchors, quantifiers greedy and
// lazy, alternation, groups), the greedy/lazy upgrade pins, the capture
// laws (nested, optional, unset, last-iteration-wins), the split and
// replace laws with the $$/$n expansion rules, isMatch, and every
// documented compile refusal asserting its positioned RegexErr. The JS
// side recomputes the whole vector table against the host RegExp with
// the same leftmost-first non-overlapping advance law.

gatedDescribe("std/regex", () => {
  const REGEX_OUT = [
  "v1=[1..4:abc]",
  "v2=[]",
  "v3=[0..1:a|1..2:a|2..3:a]",
  "v4=[0..0:|1..1:|2..2:]",
  "v5=[0..1:a|2..3:b]",
  "v6=[0..1:a|1..2:b|2..3:c]",
  "v7=[0..3:abc|8..11:axc]",
  "v8=[]",
  "v9=[1..2:c|2..3:a|3..4:b]",
  "v10=[1..2:i|6..8:ok]",
  "v11=[2..4:12]",
  "v12=[0..6:abcxyz|7..8:b]",
  "v13=[2..4:22|5..8:333|9..12:444]",
  "v14=[3..6:123|9..11:45]",
  "v15=[0..7:kim@rho]",
  "v16=[1..2: |3..4: ]",
  "v17=[1..2:.]",
  "v18=[0..3:a-b]",
  "v19=[4..7:x0y]",
  "v20=[0..2:ab]",
  "v21=[2..4:ab]",
  "v22=[0..2:ab]",
  "v23=[]",
  "v24=[0..1:a|1..1:|2..3:a|3..3:]",
  "v25=[1..3:aa]",
  "v26=[0..1:a|1..2:a|2..2:|3..3:]",
  "v27=[0..5:color|6..12:colour]",
  "v28=[1..3:cd|3..5:ab]",
  "v29=[0..1:a]",
  "v30=[0..2:ab]",
  "v31=[0..4:abba]",
  "v32=[0..3:abc]",
  "v33=[0..4:abab]",
  "v34=[0..4:abab]",
  "v35=[0..1:a]",
  "v36=[0..2:ab]",
  "v37=[0..6:<a><b>]",
  "v38=[0..3:<a>|3..6:<b>]",
  "v39=[0..2:aa]",
  "v40=[0..3:aaa]",
  "v41=[0..3:aaa|3..5:aa]",
  "v42=[0..2:aa|2..4:aa]",
  "v43=[0..0:|1..2:a|2..2:]",
  "v44=[0..2:ax|3..5:ax]",
  "v45=[0..1:a|1..2:-]",
  "v46=[0..3:-a-]",
  "v47=[2..4:xa]",
  "v48=[0..2:ab|2..4:ab]",
  "v49=[3..8:there]",
  "v50=[0..2:xy|5..7:yy]",
  "greedy=[0..3:aab]",
  "lazy=[0..1:a|1..2:a|2..3:a]",
  "pluslazy=[0..3:<x>|3..7:<yy>|8..11:<z>]",
  "brace greedy=[0..3:aaa|3..4:a]",
  "brace lazy=[0..1:a|1..2:a|2..3:a|3..4:a]",
  "optlazy=[0..6:colour] optgreedy=[0..6:colors]",
  "g0=a=1 g1=a g2=1 count=2",
  "g2 none",
  "grange1=true neg=true",
  "nested1=ab nested2=a count=2",
  "unset=true set=a",
  "repcap=b",
  "split1=2=[a,b]",
  "split2=3=[,a,]",
  "split3=1=[abc]",
  "split4=1=[]",
  "split5=4=[,a,b,]",
  "split6=4=[a,b,,c]",
  "split7=3=[a,c,a]",
  "repAll=1=a 2=b",
  "repFirst=<a=1> b=2",
  "repNone=no pairs",
  "repDollar=$0",
  "repUnset=<>",
  "repRef=true",
  "repDangling=true",
  "repNonDigit=true",
  "is1=true is2=false is3=true",
  "anch1=true anch2=false anch3=true",
  "ctl=true ctlswap=false nul=true nulmiss=false",
  "emptyfind=[0..0:]",
  "nomatch=[]",
  "endanchor=[4..5:c]",
  "r1=err unclosed group@0",
  "r2=err unmatched closing parenthesis@2",
  "r3=err unclosed character class@0",
  "r4=err empty character class@0",
  "r5=err empty character class@0",
  "r6=err bad character range@2",
  "r7=err bad character range@3",
  "r8=err quantifier with nothing to repeat@0",
  "r9=err double quantifier@2",
  "r10=err double quantifier@3",
  "r11=err quantifier cannot apply to an anchor@1",
  "r12=err quantifier cannot apply to an anchor@1",
  "r13=err bad repetition range@1",
  "r14=err bad repetition range@1",
  "r15=err bad repetition range@1",
  "r16=err bad repetition range@1",
  "r17=err repetition count too large@1",
  "r18=err repetition count too large@1",
  "r19=err backreferences are not supported: the engine is a linear-time NFA (no backtracking)@0",
  "r20=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r21=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r22=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r23=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r24=err named groups are out of scope 0.1.x@0",
  "r25=err inline flags are out of scope 0.1.x@0",
  "r26=err unknown escape 'q'@0",
  "r27=err word boundary is not supported: ^ and $ are the only anchors@0",
  "r28=err word boundary is not supported: ^ and $ are the only anchors@0",
  "r29=err hex escapes are out of scope 0.1.x@0",
  "r30=err hex escapes are out of scope 0.1.x@0",
  "r31=err trailing backslash@0",
  "r32=err unclosed group@0",
  "r33=err pattern nesting too deep (max 100)@100",
  "r34=err program too large (10000 instruction cap)@23",
  "ok100=true ok100five=true",
  "r35=err program too large (10000 instruction cap)@10001",
  // The count wall's inside edge: a{999} compiles (999 copies, about a
  // fifth of the instruction cap) and answers exactly its run — the
  // bounded-copy machine one step under the wall r17 refuses at.
  "r36=0..999",
  "anchor lone=[0..0:] end=[2..2:] empty=[0..0:] onText=[]",
  "anchor stack=[0..0:] endstack=[2..2:]",
  "anchor mid=[] midEnd=[]",
  "anchor grp=[0..1:b] grpMis=[]",
  "uni dot=[0..1:h|1..2:é|2..3:l|3..4:l|4..5:o|5..6: |6..7:w|7..8:ö|8..9:r|9..10:l|10..11:d]",
  "uni w=[0..1:h|2..5:llo] d=[2..3:1|4..5:2]",
  "uni class=[3..4:π] lit=[1..3:日本]",
  "uni grp=ééé whole=éééx",
  "uni split=3=[朝,昼,夜]",
  "splitEE=2=[,]",
  "repFirstNone=abc",
  "repRun=true repLit=axby",
  // The empty-match replace law: findAll's one-character advance bounds
  // every replace spelling — an always-empty pattern splices once per
  // position (terminating), a greedy star keeps its middle match between
  // the framing empties, and the empty text answers its one splice.
  "repEmptyAll=-a-b-",
  "repEmptyKeep=-a--",
  "repEmptyFirst=-ab",
  "repEmptyText=-",
  "repEmptyLoop=true",
  // The scratch-reuse pin: std/memory's allocator counters around twenty
  // public calls on one Regex. The law is the SHAPE — per call, exactly
  // the input snapshot (1) plus the matches returned (find: match struct
  // + caps array = 3 — Option[Match] takes the nullable-pointer niche, so
  // the Some box no longer allocates; findAll: out array + 3 x 2 = 8; the
  // no-match replaceFirst: snapshot + Ok box = 2) — never a fresh
  // scratch build (a fresh build churns 9/12/16/10 per call). The
  // counters are allocation counts, not walls, and deterministic.
  "reuse snapshot=1",
  "reuse isMatch20=20 hits=20",
  "reuse find20=60 groups=40",
  "reuse findAll20=160 pieces=60",
  "reuse repFirstNone20=40 same=20",
  "reuse liveFlat=true snapLen=1",
  // The cross-document reuse row: 200 distinct documents through one
  // Regex, each held to its own value (sum 19900 = 0+..+199).
  "reuse crossDocs=200 sum=19900",
  "",
];

  it("pins the vector table, greedy/lazy, captures, split/replace, and every refusal", async () => {
    const out = await driverLines("regex_api.rho");
    assert.deepEqual(out.split("\n"), REGEX_OUT);
  });

  it("pins the degenerate quantifier and alternation faces (regex_edge.rho): zero bounds, empty arms, the nested star", async () => {
    const out = await driverLines("regex_edge.rho");
    assert.deepEqual(out.split("\n"), [
      // a{0}: the zero minimum makes every position a match — isMatch
      // answers true on any text, findAll walks one advance per empty
      // match (four on "aaa"), and group 0 is the empty text at 0.
      "z1=true true n=4 at=0..0 g0=",
      // a{0,3} greedy: up to three a's per match, the empty matches
      // riding findAll's advance law between them.
      "z2=[0..2:aa|2..2:|3..5:aa|5..5:]",
      // a{0,} is a*'s machine: the empty match on no-a text, the one
      // greedy match plus its trailing empty on a-runs.
      "z3=true n=2",
      // a{0,0}: every bound zero — the empty matches only.
      "z4=[0..0:|1..1:|2..2:]",
      // A bare `|` (two empty arms) matches empty everywhere.
      "z5=true true n=3",
      // A group of two empties: group 1 answers the empty text, never
      // None.
      "z6=g0= g1=",
      // An empty arm inside a star: (a|)*b swallows the run and the scan
      // terminates.
      "z7=[0..3:aab]",
      // Leftmost-first with an empty FIRST arm: wherever the empty arm's
      // continuation can complete, it wins; where it cannot, the `a` arm
      // takes the whole match.
      "z8=g0=ax",
      "z9=g0=x",
      // An empty LAST arm: the consuming arms run first, the exit
      // outranks the empty re-entry at the shared end, and group 1 keeps
      // the last consuming iteration's text.
      "z10=g0=ab g1=b",
      // The nested star (a*)*b: epsilon loops fold, the scan terminates
      // on every input class — runs, the bare b, mixed tails.
      "z11=true true true false",
      // The star-over-star group content: the outer iteration's last
      // inner run.
      "z12=g0=aab g1=aa",
      // Three stacked closures one scan: ((a?)*)*b.
      "z13=[0..3:aab]",
      "",
    ]);
  });

  it("the vector table agrees with the host RegExp (leftmost-first oracle)", () => {
    // The same table the driver walks, recomputed here with JS
    // RegExp semantics: non-overlapping left-to-right matches, an empty
    // match advancing one character. The subset this engine documents
    // (no backreferences, no lookaround, ASCII shorthands, a dot that
    // never crosses \n) is exactly where JS and the NFA must agree.
    const pats = [
      "abc", "abc", "a", "", ".", ".", "a.c", "a.c", "[abc]", "[a-z]+", "[^a-z]+", "[a-cx-z]+",
      "[0-9]{2,3}", "\\d+", "\\w+@\\w+", "\\s+", "\\.", "a\\-b", "x[\\d]y", "^ab", "ab$", "^ab$",
      "^b", "a*", "a+", "a?", "colou?r", "ab|cd", "a|ab", "ab|a", "(a|b)+", "(a|b)*c", "(ab)+",
      "(?:ab)+", "(a)(b)?", "((a)b)", "<.*>", "<.*?>", "a{2}", "a{2,}", "a{2,3}", "a{2,3}?",
      "a|", "(|a)x", "[a-]", "[-a]+", "x[^^]", "b?ab", "\\w{5}", "(x|y){2}",
    ];
    const ins = [
      "xabcy", "abxab", "aaa", "ab", "a\nb", "abc", "abc a\nc axc", "a\nc", "xcab", "Hi 42 ok",
      "ab12cd", "abcxyz b", "1 22 333 4444", "abc123def45", "kim@rho sam@", "a b c", "a.b",
      "a-b", "xdy x0y", "abab", "abab", "ab", "ab", "aba", "baa", "aab", "color colour", "xcdab",
      "ab", "ab", "abba x", "abc", "ababx", "ababx", "a b", "ab", "<a><b>", "<a><b>", "aaa",
      "aaa", "aaaaa", "aaaaa", "xa", "ax ax", "a-b", "-a-", "x^xa", "abab", "hi there",
      "xyxz yy",
    ];
    const jsMatches = (p, s) => {
      const g = new RegExp(p, "g");
      const found = [];
      let m;
      while ((m = g.exec(s)) !== null) {
        found.push(m.index + ".." + (m.index + m[0].length) + ":" + m[0]);
        g.lastIndex = m[0].length > 0 ? m.index + m[0].length : m.index + 1;
        if (g.lastIndex > s.length) break;
      }
      return "[" + found.join("|") + "]";
    };
    for (let i = 0; i < pats.length; i++) {
      assert.equal(REGEX_OUT[i], `v${i + 1}=${jsMatches(pats[i], ins[i])}`,
        `vector v${i + 1} (${pats[i]} on ${JSON.stringify(ins[i])})`);
    }
    assert.equal(pats.length, 50);
  });

  it("the anchor and unicode edge vectors agree with the host RegExp too", () => {
    // The edge laws the 50-vector table leaves out, host-verified the
    // same way: lone and adjacent anchors (^ only ever matches at 0, $
    // only at the end, ^$ only the empty text, stacked anchors
    // collapse, a mid-pattern or group-local anchor asserts at its
    // position), and unicode haystacks (match spans are CHARACTER
    // indices — é, π and the CJK run are one character each — while
    // \\w and \\d stay ASCII-only, exactly JS's non-unicode shorthand
    // law). The split/expand edge lines below have no host twin (JS's
    // split/$-reference laws differ by design), so they ride the exact
    // pins above.
    const edgePats = ["^", "$", "^$", "^$", "^^", "$$", "a^b", "a$b", "(^b)", "(^b)",
      ".", "\\w+", "\\d+", "[^a-z]+", "日本"];
    const edgeIns = ["ab", "ab", "", "ab", "", "ab", "ab", "ab", "b", "ab",
      "héllo wörld", "héllo", "日本1年2", "abcπdef", "x日本語y"];
    const expected = [
      "[0..0:]", "[2..2:]", "[0..0:]", "[]", "[0..0:]", "[2..2:]", "[]", "[]", "[0..1:b]", "[]",
      "[0..1:h|1..2:é|2..3:l|3..4:l|4..5:o|5..6: |6..7:w|7..8:ö|8..9:r|9..10:l|10..11:d]",
      "[0..1:h|2..5:llo]", "[2..3:1|4..5:2]", "[3..4:π]", "[1..3:日本]",
    ];
    assert.equal(edgePats.length, expected.length);
    const jsMatches = (p, s) => {
      const g = new RegExp(p, "g");
      const found = [];
      let m;
      while ((m = g.exec(s)) !== null) {
        found.push(m.index + ".." + (m.index + m[0].length) + ":" + m[0]);
        g.lastIndex = m[0].length > 0 ? m.index + m[0].length : m.index + 1;
        if (g.lastIndex > s.length) break;
      }
      return "[" + found.join("|") + "]";
    };
    for (let i = 0; i < edgePats.length; i++) {
      assert.equal(expected[i], jsMatches(edgePats[i], edgeIns[i]),
        `edge vector (${edgePats[i]} on ${JSON.stringify(edgeIns[i])})`);
    }
    // The group law over unicode: group 1 of (é+)x in aéééxb is the
    // three-character run, sliced by character index.
    const g = /(é+)x/.exec("aéééxb");
    assert.deepEqual([g[0], g[1]], ["éééx", "ééé"]);
  });

  it("the linear-time record: the pathological shape self-measures in the microseconds", async (t) => {
    // std/tests/regex_perf.rho self-times with std/bench and prints its
    // figures; this pin bounds them generously (a contended machine, cold
    // caches). The law is the ORDER, not the number: a backtracking engine
    // walks ~2^30 paths per (a+)+$ scan over thirty a's and one b — seconds
    // to hours — while the NFA does 31 positions x ~15 instructions of work.
    // The wall-clock guards ride here too (the wall-pins law): the
    // calibration kernel gates the run before it starts (a uniformly slow
    // machine skips), and the same kernel re-times after it — a burst that
    // landed on the driver's own run skips instead of failing the pin.
    const before = calibrationReading();
    if (before.verdict !== "healthy") {
      t.skip(`the machine is uniformly slow right now (calibration kernel ${before.observedMs.toFixed(1)}ms vs its quiet reference ${before.referenceMs.toFixed(1)}ms — ${before.ratio.toFixed(1)}x); the wall pins need a quiet or near-reference run`);
      return;
    }
    const out = await driverLines("regex_perf.rho", true);
    const after = calibrationReading();
    if (after.observedMs > before.observedMs * 1.5) {
      t.skip(`ambient churn during the pinned run (calibration kernel ${before.observedMs.toFixed(1)}ms before, ${after.observedMs.toFixed(1)}ms after); the figure is the load's, not the pass's`);
      return;
    }
    const lines = out.split("\n");
    assert.equal(lines[0], "killer=false", "the killer input (thirty a's then b) has no match");
    assert.equal(lines[1], "run=true", "a plain a-run matches (a+)+$");
    const compileNs = toNum(lines[2].slice("compile ns/op=".length));
    const evilNs = toNum(lines[3].slice("evil ns/op=".length));
    assert.equal(lines[4], "findall count=2500", "every key=value pair found in the 10000-char haystack");
    const findallNs = toNum(lines[5].slice("findall ns/op=".length));
    // Measured locally (Node/V8): ~20 us per compile, ~23 us
    // per killer scan, ~12 ms per 10000-char findAll.
    assert.ok(compileNs < 5_000_000, `pattern compile per op ${compileNs} ns (bound 5 ms)`);
    assert.ok(evilNs < 2_000_000, `(a+)+$ over the killer ${evilNs} ns per scan (bound 2 ms)`);
    assert.ok(findallNs < 200_000_000, `findAll over 10000 chars ${findallNs} ns (bound 200 ms)`);
  });
});


