// std malformed-input tests: the failure modes of std/json, std/csv,
// std/ini and std/wav (truncated documents, BOM handling, raw CRLF,
// duplicate keys, huge fields, hand-corrupted binary) driven through the
// REAL compiler and wasm, with every stdout line pinned exactly from the
// Node side. Complements the std tests' happy-path drivers (tools/std-tests-*.test.mjs); the
// contracts pinned here are the module headers' laws:
//   - every unit reports a positioned Result.Err instead of trapping,
//   - csv/ini skip a UTF-8 BOM (json does NOT — the BOM byte is a syntax
//     error there), and raw CRLF in csv keeps the \r as field data
//     (normalization is the caller's job),
//   - ini duplicate keys keep the last value, json's keep the first
//     position with the last value.
import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import { resolverTarget, diskResolver, stdScopes } from "./import-resolver.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";
import { buildFont, toBase64 } from "../tools/fonttools/mkfont.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

async function runDriver(source, entryPath) {
  const project = compileProject(source, {
    path: entryPath,
    scopes: [{ dir: root, dependencies: repoDependencyTable() }],
    resolve: (p, importingFile) => {
      try {
        return readFileSync(resolverTarget(p, importingFile), "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  const stdout = { text: "" };
  const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
  return stdout.text;
}

describe("std malformed inputs (json/csv/ini/wav failure modes)", () => {
  let lines;
  it("the driver compiles, runs and leaks nothing", async () => {
    const driverPath = join(root, "std", "tests", "malformed_api.rho");
    const out = await runDriver(readFileSync(driverPath, "utf8"), driverPath);
    lines = Object.fromEntries(
      out.split("\n").filter((l) => l !== "").map((l) => {
        const eq = l.indexOf("=");
        return [l.slice(0, eq), l.slice(eq + 1)];
      }),
    );
  });

  // --- json: truncation, BOM, escapes, number overflow, depth ----------
  it("json reports positioned errors on truncated documents", () => {
    assert.equal(lines.j1, "ERR unexpected character@5");
    assert.equal(lines.j2, "ERR unterminated array@4");
    assert.equal(lines.j3, "ERR unexpected character@3");
  });

  it("json rejects a UTF-8 BOM (no BOM law in the grammar)", () => {
    assert.equal(lines.j5, "ERR unexpected character@0");
  });

  it("json rejects unterminated strings, bad escapes, lone surrogates", () => {
    assert.equal(lines.j6, "ERR unterminated string@3");
    assert.equal(lines.j7, "ERR invalid escape sequence@1");
    assert.equal(lines.j8, "ERR high surrogate not followed by low surrogate@1");
  });

  it("json keeps the first position with the last value for duplicate keys", () => {
    assert.equal(lines.j4, 'ok {"a":3,"b":1}');
  });

  it("json rounds a non-finite exponent through the 1e999 spelling", () => {
    assert.equal(lines.j9, "ok 1e999");
  });

  it("json rejects a misspelled literal and empty input", () => {
    assert.equal(lines.j10, "ERR invalid literal@0");
    assert.equal(lines.j12, "ERR unexpected end of input@0");
  });

  it("json parses 600-deep nesting on the explicit stack", () => {
    assert.ok(lines.j11.startsWith("ok [[[["));
    assert.ok(lines.j11.endsWith("]]]]"));
  });

  it("json reports every number-grammar refusal at its own offset", () => {
    assert.equal(lines.j13, "ERR expected a digit in number@1");
    assert.equal(lines.j14, "ERR leading zero in number@1");
    assert.equal(lines.j15, "ERR expected a digit after '.'@2");
    assert.equal(lines.j16, "ERR expected a digit in exponent@3");
  });

  it("json rejects a non-low second escape, a lone low surrogate, and a raw control byte", () => {
    // `\ud800` followed by `\u0041` (a normal escape, not a low surrogate)
    // points at the SECOND escape (i+6), unlike the not-an-escape case at i.
    assert.equal(lines.j17, "ERR high surrogate not followed by low surrogate@7");
    assert.equal(lines.j18, "ERR lone low surrogate escape@1");
    assert.equal(lines.j19, "ERR unescaped control character in string@2");
  });

  it("json rejects trailing characters, a non-string key, and a key missing its colon", () => {
    assert.equal(lines.j20, "ERR trailing characters after value@2");
    assert.equal(lines.j21, "ERR expected object key string@1");
    assert.equal(lines.j22, "ERR expected ':' after object key@5");
  });

  it("json rejects a missing comma between object members (the object twin of the array comma)", () => {
    // `{"a":1 "b":2}`: the whitespace before the second key is skipped,
    // so the refusal lands on the key's opening quote.
    assert.equal(lines.j23, "ERR expected ',' or '}' in object@7");
  });

  it("json takes huge inputs through their documented laws: 3000 digits, 3000-char string", () => {
    // The 3000-digit integer overflows i64, falls to the exact-float
    // path, and 10^3000 is beyond f64's range — the same 1e999 spelling
    // the 1e400 exponent (j9) carries. The 3000-character string is the
    // csv/ini 3000-byte pins' json twin: full round-trip, no truncation.
    assert.equal(lines.j24, "ok 1e999");
    assert.match(lines.j25, /^ok "z{3000}"$/);
  });

  it("json refuses a raw NUL inside a string and inside a key, each at its own offset", () => {
    // 0x00 is the control band's lowest byte: the j19 \x01 law's twin.
    // The string refusal names the NUL's own offset; in the key it names
    // the NUL inside `{"a\x00b"` (offset 3, past the opening quote).
    assert.equal(lines.j26, "ERR unescaped control character in string@2");
    assert.equal(lines.j27, "ERR unescaped control character in string@3");
  });

  it("json round-trips the ESCAPED null and passes DEL through raw", () => {
    // `\u0000` is legal JSON; the serializer's other-control-bytes law
    // spells it back as \u0000, so the value round-trips. 0x7F sits
    // ABOVE the < 0x20 refusal band, so DEL is ordinary data.
    assert.equal(lines.j28, 'ok "\\u0000"');
    assert.equal(lines.j29, "ok \"a\\x7fb\"");
  });

  it("json keeps the -0 negative-zero fixed point", () => {
    // "-0" parses to Float(-0.0) and serializes as "-0" again — the
    // parseNumber comment's own fixed-point law.
    assert.equal(lines.j30, "ok -0");
  });

  // --- csv: BOM skipped, raw CRLF keeps \r as data, strictness ----------
  it("csv skips a UTF-8 BOM", () => {
    assert.equal(lines.c1, "ok r=2 [a,b] [1,2]");
  });

  it("csv keeps a raw CR as field data (CRLF is the caller's job)", () => {
    assert.equal(lines.c2, "ok r=2 [a,b\\x0d] [1,2\\x0d]");
  });

  it("csv rejects a quote inside an unquoted field", () => {
    assert.equal(lines.c3, 'ERR 1:2: unexpected \'"\' in unquoted field');
  });

  it("csv names the row of a record that deviates from the header count", () => {
    assert.equal(lines.c4, "ERR 2:1: row 2 has 1 fields, header has 2");
  });

  it("csv points an unterminated quoted field at its opening quote", () => {
    assert.equal(lines.c5, "ERR 1:3: unterminated quoted field");
  });

  it("csv parses empty input to zero records and trailing comma to an empty field", () => {
    assert.equal(lines.c6, "ok r=0");
    assert.equal(lines.c7, "ok r=1 [a,]");
  });

  it("csv treats a blank line as a record with one empty field when it matches the count", () => {
    assert.equal(lines.c8, "ok r=3 [a] [] [1]");
  });

  it("csv handles a 3000-byte field", () => {
    assert.match(lines.c9, /^ok r=1 \[x,y{3000}\]$/);
  });

  it("csv rejects text after a quoted field's closing quote", () => {
    // `a,"b"x`: the x after `"b"` closed is the error, at its own column.
    assert.equal(lines.c10, "ERR 1:6: unexpected text after closing quote");
  });

  it("csv treats a BOM before a later record as data (only the file head carries the BOM law)", () => {
    // bomSkip runs once at offset 0; the same three bytes after the first
    // newline are three ordinary (unprintable) bytes of the field.
    assert.equal(lines.c11, "ok r=2 [a,b] [\\xef\\xbb\\xbf1,2]");
  });

  it("csv keeps a quoted multi-line record one record, and a later refusal counts physical lines", () => {
    // `a,b\n"line1\nline2\nline3",z\n1\n`: the quoted field spans two
    // embedded newlines, so the short row `1` sits on PHYSICAL line 5
    // while the record count names it row 3 — both numbers must be
    // right, or a multi-line record hides (or mispoints) a later row's
    // refusal.
    assert.equal(lines.c12, "ERR 5:1: row 3 has 1 fields, header has 2");
  });

  it("csv keeps a NUL byte and a lone CR inside a quoted field as data", () => {
    // 0x00 is an ordinary byte to the field scanner (the c2 \r-as-data
    // law's lowest-byte twin); a CR inside QUOTES is field data too —
    // quoting is what makes a raw CR stay.
    assert.equal(lines.c13, "ok r=1 [a\\x00b,2]");
    assert.equal(lines.c14, "ok r=2 [a,x\\x0dy] [1,2]");
  });

  // --- ini: CRLF accepted, duplicate keys last-wins, quote discipline ---
  it("ini accepts raw CRLF lines", () => {
    assert.equal(lines.i1, 'ok {"s":{"k":"v"}}\\n');
  });

  it("ini duplicate keys keep the last value", () => {
    assert.equal(lines.i2, 'ok {"s":{"k":"2"}}\\n');
  });

  it("ini rejects a line with no '=' and text after a closing quote", () => {
    assert.equal(lines.i3, "ERR 2:2: expected '='");
    assert.equal(lines.i4, "ERR 1:7: unexpected text after value");
  });

  it("ini puts keys before any section under the empty section", () => {
    assert.equal(lines.i5, 'ok {"":{"k":"v"},"s":{"a":"b"}}\\n');
  });

  it("ini skips a UTF-8 BOM and merges a reopened section with the last value", () => {
    assert.equal(lines.i6, 'ok {"s":{"k":"v"}}\\n');
    assert.equal(lines.i7, 'ok {"s":{"k":"3"},"t":{"x":"1"}}\\n');
  });

  it("ini handles a 3000-byte value", () => {
    assert.ok(lines.i8.startsWith("ok {"));
    assert.ok(lines.i8.endsWith('"}}\\n'));
  });

  it("ini refuses the malformed section headers and key lines, each at its own column", () => {
    // `[s`: the header must end with ']' — the column is the line's end.
    assert.equal(lines.i9, "ERR 1:3: section header must end with ']'");
    // `[]`: the name between the brackets is all whitespace — refused at
    // the name's own column.
    assert.equal(lines.i10, "ERR 1:2: empty section name");
    // `[s] x`: text after the closing bracket, at its column.
    assert.equal(lines.i11, "ERR 1:5: unexpected text after section header");
    // `=v`: the key side of the '=' is empty.
    assert.equal(lines.i12, "ERR 1:1: empty key");
  });

  it("ini refuses an unterminated quoted value, both quote spellings, at the opening quote", () => {
    // The value's opening quote never closes on its line — the error is
    // the opening quote's column, for "..." and for '...'.
    assert.equal(lines.i13, "ERR 1:3: unterminated quoted value");
    assert.equal(lines.i14, "ERR 1:3: unterminated quoted value");
  });

  it("ini parses a final line with no trailing newline and keeps a NUL value as data", () => {
    // The last line closes at the module's end; the \n in the written
    // JSON is writeJson's own record separator. A NUL byte in a value is
    // data, and the writer's control-byte law escapes it \u0000 in the
    // JSON (json.serialize's law, reached through ini's writer).
    assert.equal(lines.i15, 'ok {"s":{"k":"v"}}\\n');
    assert.equal(lines.i16, 'ok {"s":{"k":"a\\u0000b"}}\\n');
  });

  // --- wav: every documented refusal on a canonical file ---------------
  it("wav reads the canonical file and reports every truncation/magic refusal", () => {
    assert.match(lines.wlen, /^[0-9]+$/);
    assert.equal(lines.w1, "ok ch=1 rate=8000 bits=8 frames=2");
    assert.equal(lines.w2, "ERR not a riff file@0");
    assert.equal(lines.w3, "ERR not a riff file@0");
    assert.equal(lines.w4, "ERR not a riff file@0");
    assert.equal(lines.w5, "ERR not a wave file@8");
    assert.equal(lines.w6, "ERR riff size overruns the file@4");
    assert.equal(lines.w7, "ERR riff size too small@4");
  });

  it("wav refuses chunk overruns and every bad fmt field, each at its own offset", () => {
    assert.equal(lines.w8, "ERR chunk overruns the file@40");
    assert.equal(lines.w9, "ERR short format chunk@12");
    assert.equal(lines.w10, "ERR unsupported format code@20");
    assert.equal(lines.w11, "ERR bad channel count@22");
    assert.equal(lines.w12, "ERR bad channel count@22");
    assert.equal(lines.w13, "ERR bad sample rate@24");
    assert.equal(lines.w14, "ERR bad block align@32");
    assert.equal(lines.w15, "ERR bad byte rate@28");
    assert.equal(lines.w16, "ERR unsupported bit width@34");
    assert.equal(lines.w17, "ERR trailing data after the riff file@" + lines.wlen);
  });

  it("wav refuses truncated sample data and a missing data chunk", () => {
    assert.equal(lines.w18, "ERR truncated sample data@40");
    assert.equal(lines.w19, "ERR missing data chunk@36");
  });

  it("wav refuses duplicate and out-of-order chunks, each at its own offset", () => {
    // Hand-built files: two fmt chunks (the second at 36), two data
    // chunks (the second at 46), data before fmt (the data chunk at 12),
    // and a file carrying only a LIST chunk — no fmt ever arrives, so
    // the walk ends at 24 with the missing-format refusal.
    assert.equal(lines.w20, "ERR duplicate format chunk@36");
    assert.equal(lines.w21, "ERR duplicate data chunk@46");
    assert.equal(lines.w22, "ERR bad chunk order@12");
    assert.equal(lines.w23, "ERR missing format chunk@24");
  });

  it("wav refuses trailing material inside the riff container, at its own offset", () => {
    // Four junk bytes the riff size now covers but no chunk header fits
    // into: the walk ends at 46 (just past the two sample bytes) with
    // two bytes left over (w24). A LIST chunk AFTER the data chunk is
    // the strictness law's own refusal — unknown chunks ride only
    // before the format chunk (w25).
    assert.equal(lines.w24, "ERR trailing chunk@46");
    assert.equal(lines.w25, "ERR trailing chunk@46");
  });

  it("wav takes the sample rate to 2^31-1 and refuses 2^31 (the documented 1..2^31-1 law)", () => {
    // The top rate needs the byte rate patched to match, or the
    // byte-rate refusal fires first.
    assert.equal(lines.w26, "ok ch=1 rate=2147483647 bits=8 frames=2");
    // 0x80000000 read through u32At is negative — the < 1 refusal, at
    // the rate field's own offset.
    assert.equal(lines.w27, "ERR bad sample rate@24");
  });

  it("wav refuses bit width 0 (the datum-size law's lower edge)", () => {
    // w16 refuses 7, the odd value below 8; 0 is the other side of the
    // accepted 8/16/24/32 set.
    assert.equal(lines.w28, "ERR unsupported bit width@34");
  });
});

// --- font: the sfnt parser's hostile-input law --------------------------
// Every corruption is byte surgery on tools/fonttools/mkfont.mjs's valid fixture
// (the builder is ground truth, the surgery is the hostile input), each
// refused with its pointed FontErr through the REAL compiler and wasm,
// leaks zero. The driver prints "face=<...>" then "glyph=<...>" so a
// parse-time refusal and a lookup-time refusal pin separately.

// The sfnt directory helpers: find a table's entry, patch its length or
// its tag, and the fixture's known offsets (the builder's layout is
// deterministic and pinned by the fixture-sync test in tools/std-tests-tex.test.mjs).
function fontTableEntry(bytes, tag) {
  const num = (bytes[4] << 8) | bytes[5];
  for (let i = 0; i < num; i++) {
    const at = 12 + i * 16;
    const name = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    if (name === tag) return at;
  }
  throw new Error(`no ${tag} entry`);
}

function patchDirLen(bytes, tag, newLen) {
  const at = fontTableEntry(bytes, tag);
  const out = Uint8Array.from(bytes);
  out[at + 12] = (newLen >>> 24) & 0xff;
  out[at + 13] = (newLen >>> 16) & 0xff;
  out[at + 14] = (newLen >>> 8) & 0xff;
  out[at + 15] = newLen & 0xff;
  return out;
}

function patchTag(bytes, tag, newTag) {
  const at = fontTableEntry(bytes, tag);
  const out = Uint8Array.from(bytes);
  for (let i = 0; i < 4; i++) out[at + i] = newTag.charCodeAt(i);
  return out;
}

function patchBytes(bytes, at, replacement) {
  const out = Uint8Array.from(bytes);
  for (let i = 0; i < replacement.length; i++) out[at + i] = replacement.charCodeAt(i);
  return out;
}

function tableOff(bytes, tag) {
  const at = fontTableEntry(bytes, tag);
  return (
    ((bytes[at + 8] << 24) | (bytes[at + 9] << 16) | (bytes[at + 10] << 8) | bytes[at + 11]) >>> 0
  );
}

// The hostile driver: faceNew, then lookups of 'B' (the composite) and
// 'C' (the last glyph), each line spelling its own refusal.
function fontHostileDriver(b64) {
  return (
    'import "graphics/font";\nimport "../base64";\n\nfn main() -> i32 {\n' +
    '  match base64.decode("' + b64 + '") {\n' +
    "    Result.Err(_) => {\n      return 1;\n    },\n" +
    "    Result.Ok(data) => {\n" +
    "      match font.faceNew(data) {\n" +
    "        Result.Err(e) => {\n" +
    '          println("face=${font.errMsg(e)}");\n          println("glyphB=unreached");\n          println("glyphC=unreached");\n' +
    "        },\n" +
    "        Result.Ok(face) => {\n" +
    '          println("face=ok");\n' +
    "          match font.glyphPath(face, 66) {\n" +
    "            Result.Err(e) => {\n" +
    '              println("glyphB=${font.errMsg(e)}");\n' +
    "            },\n" +
    "            Result.Ok(_) => {\n" +
    '              println("glyphB=ok");\n' +
    "            },\n          }\n" +
    "          match font.glyphPath(face, 67) {\n" +
    "            Result.Err(e) => {\n" +
    '              println("glyphC=${font.errMsg(e)}");\n' +
    "            },\n" +
    "            Result.Ok(_) => {\n" +
    '              println("glyphC=ok");\n' +
    "            },\n          }\n" +
    "        },\n      }\n    },\n  }\n  0\n}\n"
  );
}

describe("std/font hostile input (the sfnt hostile-input law)", () => {
  let fixture;
  it("the fixture builds and every corruption compiles, runs and leaks nothing", async () => {
    fixture = buildFont();
  });

  const CASES = [
    {
      name: "truncated file: the last table's span runs past the bytes",
      make: () => buildFont({ truncate: 16 }),
      // The refused span is computed from the same bytes (the builder is
      // ground truth; the message's numbers must match its directory).
      face: (bytes) => {
        const at = fontTableEntry(bytes, "maxp");
        const off =
          ((bytes[at + 8] << 24) | (bytes[at + 9] << 16) | (bytes[at + 10] << 8) | bytes[at + 11]) >>>
          0;
        const len =
          ((bytes[at + 12] << 24) | (bytes[at + 13] << 16) | (bytes[at + 14] << 8) | bytes[at + 15]) >>>
          0;
        return `the 'maxp' table at ${off}+${len} runs past the ${bytes.length} byte file`;
      },
      glyphB: "unreached",
      glyphC: "unreached",
    },
    {
      name: "bad magic: 'zzzz' names itself",
      make: () => patchBytes(buildFont(), 0, "zzzz"),
      face: "unknown sfnt version 'zzzz' — 0x00010000 expected",
      glyphB: "unreached",
      glyphC: "unreached",
    },
    {
      name: "'OTTO' refuses with the CFF boundary named",
      make: () => patchBytes(buildFont(), 0, "OTTO"),
      face: "the 'OTTO' sfnt version carries CFF outlines — CFF is outside v1",
      glyphB: "unreached",
      glyphC: "unreached",
    },
    {
      name: "Apple's 'true' tag refuses",
      make: () => patchBytes(buildFont(), 0, "true"),
      face: "the 'true' sfnt version tag (Apple) is refused — 0x00010000 expected",
      glyphB: "unreached",
      glyphC: "unreached",
    },
    {
      name: "'ttcf' collections refuse: not one face",
      make: () => patchBytes(buildFont(), 0, "ttcf"),
      face: "a 'ttcf' font collection is not one face — hand one member's bytes over",
      glyphB: "unreached",
      glyphC: "unreached",
    },
    {
      name: "a missing table names itself",
      make: () => patchTag(buildFont(), "glyf", "glyX"),
      face: "the 'glyf' table is missing",
      glyphB: "unreached",
      glyphC: "unreached",
    },
    {
      name: "a shortened hmtx refuses at faceNew",
      make: () => patchDirLen(buildFont(), "hmtx", 8),
      face: "the 'hmtx' table holds 8 bytes, its metrics need 16",
      glyphB: "unreached",
      glyphC: "unreached",
    },
    {
      name: "loca running backwards refuses the glyph",
      make: () => {
        const loca = tableOff(buildFont(), "loca");
        const out = Uint8Array.from(buildFont());
        // Entry 3 (glyph B's end) drops below entry 2 (its start): the
        // pair runs backwards.
        out[loca + 6] = 0;
        out[loca + 7] = 8;
        return out;
      },
      face: "ok",
      glyphB: "glyph 2: the loca offsets run backwards",
      // Glyph C's span rides the same broken entry 3, so its data sits
      // at a shifted offset and the contour walk refuses inside.
      glyphC: "glyph 3's contour ends run past its data",
    },
    {
      name: "a glyph past a shortened glyf refuses at the lookup",
      make: () => patchDirLen(buildFont(), "glyf", 60),
      face: "ok",
      // The composite's span ends exactly at the cut; 'C's runs past it.
      glyphB: "ok",
      glyphC: "glyph 3's data runs past the glyf table",
    },
    {
      name: "a kern subtable of format 1 refuses the face",
      make: () => buildFont({ kernFormat: 1 }),
      face: "kern subtable 0 has format 1 — v1 reads format 0 pairs only",
      glyphB: "unreached",
      glyphC: "unreached",
    },
    {
      name: "a self-referencing composite refuses the lookup",
      make: () => buildFont({ compositeLoop: true }),
      face: "ok",
      glyphB: "glyph 2's component chain returns to glyph 2 — a composite cycle",
      glyphC: "ok",
    },
  ];

  for (const c of CASES) {
    it(c.name, async () => {
      const bytes = c.make();
      const faceLine = typeof c.face === "function" ? c.face(bytes) : c.face;
      const out = await runDriver(
        fontHostileDriver(toBase64(bytes)),
        join(root, "std", "tests", "font_hostile_gen.rho"),
      );
      assert.deepEqual(out.split("\n"), [
        `face=${faceLine}`,
        `glyphB=${c.glyphB}`,
        `glyphC=${c.glyphC}`,
        "",
      ]);
    });
  }

  it("a cmap mapping beyond numGlyphs refuses at the lookup", async () => {
    // Surgery through the spec's own format 4 layout: the subtable sits
    // at its directory record's offset; idDelta starts at +32 (seven
    // header words, four endCodes, the pad, four startCodes).
    const bytes = buildFont();
    const cmap = tableOff(bytes, "cmap");
    const subOff = (bytes[cmap + 8 + 12] << 0) | 0; // record 0's offset byte 0
    // Record 0's 32-bit offset lives at cmap + 8 .. +12.
    const off =
      ((bytes[cmap + 8] << 24) | (bytes[cmap + 9] << 16) | (bytes[cmap + 10] << 8) | bytes[cmap + 11]) >>>
      0;
    const sub = cmap + off;
    const out = Uint8Array.from(bytes);
    // Segment 2 is 'C' (67): (9 - 67) & 0xffff = 0xFFC6 flips its
    // idDelta so 'C' maps to gid 9, past numGlyphs 4. The driver's
    // lookup is of 'C', so this is the mapping that refuses.
    out[sub + 36] = 0xff;
    out[sub + 37] = 0xc6;
    const text = await runDriver(
      fontHostileDriver(toBase64(out)),
      join(root, "std", "tests", "font_hostile_gen.rho"),
    );
    assert.deepEqual(text.split("\n"), [
      "face=ok",
      "glyphB=ok",
      "glyphC=the cmap maps U+67 to glyph 9 beyond numGlyphs 4",
      "",
    ]);
  });
});

it("a seeded mutation sweep of the fixture never traps and leaks nothing", async () => {
  // The hostile-input law under fuzzing: deterministic mutations of the
  // valid fixture (byte flips, directory hits, truncations), every one
  // driven through faceNew and the full lookup surface (both composite
  // and simple glyphs, advance, kern, the flatten-fill chain). A trap
  // fails the run; every mutation must answer a Result.
  let seed = 424242;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x80000000;
  };
  const base = buildFont();
  const variants = [];
  for (let i = 0; i < 24; i += 1) {
    const v = Uint8Array.from(base);
    const kind = Math.floor(rnd() * 3);
    if (kind === 0) {
      const flips = 1 + Math.floor(rnd() * 4);
      for (let k = 0; k < flips; k += 1) {
        v[Math.floor(rnd() * v.length)] ^= 1 << Math.floor(rnd() * 8);
      }
      variants.push(v);
    } else if (kind === 1) {
      variants.push(v.subarray(0, Math.max(12, Math.floor(rnd() * v.length))));
    } else {
      const at = 12 + Math.floor(rnd() * (v.length - 12));
      v[at] = Math.floor(rnd() * 256);
      variants.push(v);
    }
  }
  let src =
    'import "graphics/font";\nimport "../base64";\nimport "graphics/geom";\nimport "graphics/image";\n\nfn main() -> i32 {\n';
  variants.forEach((v, i) => {
    src += `  sweep(base64.decode("${toBase64(v)}"), ${i});\n`;
  });
  src +=
    "  0\n}\n\n" +
    "fn sweep(r: Result[Bytes, base64.Base64Err], i: i32) {\n" +
    "  match r {\n" +
    "    Result.Err(_) => {\n" +
    '      println("mut${i}=refused");\n' +
    "    },\n" +
    "    Result.Ok(data) => {\n" +
    "      match font.faceNew(data) {\n" +
    "        Result.Err(_) => {\n" +
    '          println("mut${i}=refused");\n' +
    "        },\n" +
    "        Result.Ok(face) => {\n" +
    "          if deepOk(face) {\n" +
    '            println("mut${i}=clean");\n' +
    "          } else {\n" +
    '            println("mut${i}=partial");\n' +
    "          }\n" +
    "        },\n      }\n    },\n  }\n}\n\n" +
    "fn deepOk(face: font.Face) -> bool {\n" +
    "  match font.glyphPath(face, 65) {\n" +
    "    Result.Err(_) => {\n" +
    "      return false;\n    },\n" +
    "    Result.Ok(_) => {},\n  }\n" +
    "  match font.glyphPath(face, 66) {\n" +
    "    Result.Err(_) => {\n" +
    "      return false;\n    },\n" +
    "    Result.Ok(_) => {},\n  }\n" +
    "  match font.glyphPath(face, 67) {\n" +
    "    Result.Err(_) => {\n" +
    "      return false;\n    },\n" +
    "    Result.Ok(p) => {\n" +
    "      match font.pathPolyT(p, geom.matScale(0.1, -0.1), 0.25) {\n" +
    "        Result.Err(_) => {\n" +
    "          return false;\n        },\n" +
    "        Result.Ok(poly) => {\n" +
    "          let canvas = image.newImage(60, 56);\n" +
    "          match geom.fillRings(canvas, poly, geom.FillRule.Nonzero, 255, 10, 10) {\n" +
    "            Result.Err(_) => {\n" +
    "              return false;\n            },\n" +
    "            Result.Ok(_) => {},\n          }\n" +
    "        },\n      }\n    },\n  }\n" +
    "  let _ = font.advance(face, 65);\n" +
    "  let _ = font.kern(face, 65, 66);\n" +
    "  true\n}\n";
  const out = await runDriver(src, join(root, "std", "tests", "font_fuzz_gen.rho"));
  const lines = out.split("\n").filter((l) => l !== "");
  assert.equal(lines.length, variants.length, "one line per variant");
  const kinds = new Set(lines.map((l) => l.replace(/^mut\d+=/, "")));
  for (const kind of kinds) {
    assert.ok(
      kind === "clean" || kind === "partial" || kind === "refused",
      `a sweep line answered neither clean, partial nor refused: ${kind}`,
    );
  }
  assert.ok(kinds.has("refused") || kinds.has("partial"), "the sweep never actually hit anything");
});

// --- std/color: the hex parser's hostile spellings ----------------------
// Every refusal rides the documented ColorErr voices at their documented
// positions (module header's THE HEX), driven through the REAL compiler
// and wasm, leaks zero. The hostile set: prefix-less, wrong lengths,
// non-hex digits, whitespace and controls, a fullwidth `#` and fullwidth
// digits, a non-ASCII letter, an emoji, and a 3000-digit run — every
// character index counts CHARACTERS (the '#'-bearing input's code
// points), never bytes, never a trap.

describe("std/color hostile input (the hex parser's hostile-spelling law)", () => {
  let lines;
  it("the driver compiles, runs and leaks nothing", async () => {
    const driverPath = join(root, "std", "tests", "color_hostile.rho");
    const out = await runDriver(readFileSync(driverPath, "utf8"), driverPath);
    lines = Object.fromEntries(
      out.split("\n").filter((l) => l !== "").map((l) => {
        const eq = l.indexOf("=");
        return [l.slice(0, eq), l.slice(eq + 1)];
      }),
    );
  });

  it("the empty, prefix-less and wrong-length spellings refuse at their lengths", () => {
    assert.equal(lines.f0, "missing '#'@0");
    assert.equal(lines.f1, "bad hex length@1");
    assert.equal(lines.f2, "missing '#'@0");
    assert.equal(lines.f3, "bad hex length@5");
    assert.equal(lines.f4, "bad hex length@8");
    assert.equal(lines.f5, "bad hex length@10");
    assert.equal(lines.f10, "bad hex length@8", "trailing space");
    assert.equal(lines.f11, "bad hex length@8", "doubled '#'");
    assert.equal(lines.f12, "bad hex length@8", "trailing '#'");
    assert.equal(lines.f13, "bad hex length@12", "text after the digits");
    assert.equal(lines.f15, "bad hex length@8", "a fullwidth '#' is not the prefix");
    assert.equal(lines.f19, "invalid hex digit@2", "a non-ASCII letter at a digit position");
    assert.equal(lines.f20, "invalid hex digit@1", "an emoji at a digit position");
    assert.equal(lines.f21, "bad hex length@3001", "the 3000-digit run");
  });

  it("every non-hex digit refuses at its own character index", () => {
    assert.equal(lines.f6, "invalid hex digit@1", "'z' opens the digits");
    assert.equal(lines.f7, "invalid hex digit@5", "'g' at the last pair");
    assert.equal(lines.f8, "bad hex length@8", "a space after the '#' makes the wrong length");
    assert.equal(lines.f9, "invalid hex digit@3", "a space inside the digits");
    assert.equal(lines.f14, "invalid hex digit@1", "tab and newline are not hex");
    assert.equal(lines.f16, "bad hex length@2", "an emoji alone makes the wrong length");
    assert.equal(lines.f17, "invalid hex digit@1", "fullwidth digits are not hex");
    assert.equal(lines.f18, "bad hex length@5", "a non-ASCII letter, five characters");
  });

  it("the constructor refuses the i32 extremes by name, never wrapped into range", () => {
    assert.equal(lines["r-min"], "red outside 0..255@0");
    assert.equal(lines["r-max"], "red outside 0..255@0");
  });

  it("the total functions answer their clamped laws at the extremes, no traps", () => {
    // mix clamps t: i32.MIN reads as 0 (the color bit for bit), i32.MAX
    // as 255.
    assert.equal(lines["t-min"], "#ff0000");
    assert.equal(lines["t-max"], "#0000ff");
    // fromHsl wraps h modulo 360 and clamps s/l: the extremes spell black
    // (s, l clamped to 0) and white (h 127, s and l clamped to 255).
    assert.equal(lines["h-min"], "#000000");
    assert.equal(lines["h-max"], "#ffffff");
    // The transparent struct: contrast clamps the out-of-range channels
    // into its table's domain (Color(0, 255, 128) vs white) — the one
    // place out-of-range bytes could trap a lookup.
    assert.equal(lines["c-hostile"], "134");
  });
});
