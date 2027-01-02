// The probe-less std units, one probe per unit: csv, ini, hex, bigint,
// bits, bitset, deque, omap, pqueue, props, sort, test, time, wav,
// clock, bench and simd — each pinning the unit header's stated laws
// through the real pipeline. The arrays/iter unit surfaces and the
// showcase/mathpaper pins ride the instance file beside the nn walks
// they neighbor.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

// std/toml: the manifest law — a rho tool reads a manifest's
// [dependencies] through the real parser: the access API walks the
// table tree (getPath over a quoted key, entryAt in key order), the
// synthesized decode carries the dependency spec into a struct, and
// encode writes one back — the whole unit surface riding the same
// driver: the four scalar types' literal forms, datetimes, arrays,
// inline tables and [[headers]], the positioned refusals (duplicate
// keys, reopened headers and dotted tables, closed inline tables,
// leading zeros, misplaced underscores, signed radix forms, bad
// dates), structural equality with the int/float cross-compare, both
// writers with formatDoc∘parse a fixed point, and the tree
// conversions' fit refusals (null out, a datetime refusing the tree).
const TOML_OUT = [
  "v1=b = true",
  "f = 3.5",
  "i = -42",
  "l = \"raw \\\\ value\"",
  "s = \"hello\"",
  "",
  "v2=bin = 13",
  "i = 3735928559",
  "neg = -9223372036854775808",
  "o = 493",
  "",
  "v3=big = 6.626e-34",
  "inf = inf",
  "nan = nan",
  "small = -1e-7",
  "",
  "v4=a = 1979-05-27T07:32:00Z",
  "b = 1979-05-27 07:32:00.999999",
  "c = 1979-05-27",
  "d = 07:32:00",
  "",
  "v5=arr = [1, \"two\", [3], { x = 4 }]",
  "",
  "v6=[table]",
  "[table.sub]",
  "k = 1",
  "\"q r\" = 2",
  "",
  "v7=[dotted]",
  "[dotted.sub]",
  "key = 1",
  "other = 2",
  "",
  "v8=[[fruit]]",
  "name = \"apple\"",
  "[[fruit]]",
  "name = \"banana\"",
  "",
  "e1=ERR unterminated string@1:18",
  "e2=ERR duplicate table@3:1",
  "e3=ERR inline table takes no trailing comma@1:14",
  "e4=ERR leading zero in number@1:5",
  "e5=ERR bad digits in number@1:5",
  "e6=ERR a signed integer takes no radix prefix@1:6",
  "e7=ERR expected a value@1:5",
  "e8=ERR month out of range@1:5",
  "e9=ERR day out of range for month@1:5",
  "e10=ERR duplicate key@1:19",
  "e11=ERR table already defined by a dotted key@3:1",
  "e12=ERR inline table cannot be reopened by a header@3:1",
  "e13=ERR unterminated array@1:10",
  "e14=ERR expected ',' or ']' in array@1:8",
  "e15=ERR integer out of range@1:5",
  "e16=ERR bad float special@1:5",
  "e17=ERR unterminated inline table@1:12",
  "e18=ERR expected ',' or '}' in inline table@1:13",
  "e19=ERR bad key in inline table@1:7",
  "e20=ERR expected '=' in inline table@1:9",
  "e21=ERR dotted key walks a non-table@2:5",
  "e22=ERR bad datetime@1:5",
  "e23=ERR bad key@1:2",
  "e24=ERR expected '=' after key@1:3",
  "e25=ERR expected end of line@1:7",
  "e26=ERR control character in document@2:1",
  "e27=ERR unterminated string@1:6",
  "e28=k = \"\\\"\\\"\"",
  "",
  "e29=ERR unterminated string@1:8",
  "e30=ERR control character in document@1:7",
  "e31=ERR bad table header@1:4",
  "e32=ERR bad key@1:3",
  "e33=ERR a dotted key cannot write through a table header@3:5",
  "e34=ERR an inline table is closed@3:5",
  "e35=ERR a dotted key cannot walk an array of tables@3:5",
  "e36=ERR array of tables duplicated or misnamed@2:1",
  "e37=ERR array of tables cannot be reopened as a table@2:1",
  "e38=ERR a scalar key cannot hold a table@2:1",
  "e39=ERR invalid UTF-8 in document@1:5",
  "m1=some",
  "m2=demo",
  "m3=some",
  "m4=some",
  "m5=none",
  "m6=1",
  "m7=true",
  "m8=none",
  "m9=1",
  "m10=@rho-libs/ini",
  "m11=1",
  "m12=2",
  "m13=20",
  "m14=true",
  "m15=true",
  "m16=some",
  "m17=1979-05-27T07:32:00Z",
  "m18=none",
  // The never-called accessors' driver: asBool answers the Bool variant
  // alone (the Int and the Null stand-in answer none), asFloat keeps the
  // author's false/float verbatim and refuses the Int, asArray hands the
  // array-of-tables rows with memberCount over the element and the scalar
  // accessors refusing it, asArray refuses the document root and the Int,
  // and findEntry answers the present key, the absent one and a non-table
  // scan with none.
  "m19=some none none",
  "m20=false 2.5 none",
  "m21=2 1 none none",
  "m22=none none",
  "m23=some none none",
  "q1=true",
  "q2=true",
  "q3=false",
  "q4=true",
  "q5=true",
  "w1={ k = { a = [1, { c = 3 }], b = 2 } }",
  "w2=true",
  "w3=true",
  "w4={ d = 1979-05-27T07:32:00Z }",
  'w5=k = "a\\u0001b"',
  "",
  "t1=true",
  "t2=true",
  "t3=a datetime does not ride the tree",
  "t4=null does not fit a TOML document",
  "t5=^0.1.0",
  "t6={ x = 3, y = 4 }",
  "t7=null does not fit a TOML document",
  "t8=78",
  "t9=field 'x': missing",
  // The hostile faces: ten thousand nested arrays round-trip
  // byte-identically and two parses compare equal (ad1, ad2), two
  // thousand nested inline literals format to 16009 bytes (ad3), ten
  // thousand open arrays refuse as unterminated array at the input's
  // end (ad4), a UTF-8 BOM refuses as the key grammar's bad key (ad5),
  // and the lone duplicate among two thousand distinct keys refuses at
  // its own line and column (ad6).
  "ad1=true",
  "ad2=true",
  "ad3=16009",
  "ad4=ERR unterminated array@1:10005",
  "ad5=ERR bad key@1:1",
  "ad6=ERR duplicate key@2001:4",
];

export const stdUnits = [
  // ---- the probe-less std units: one probe per unit, each pinning the ----
  // ---- unit header's stated laws through the real pipeline. The 557  ----
  // ---- probes above covered 29 of the 45 std units; these close the  ----
  // ---- gap for csv, ini, hex, bigint, bits, bitset, deque, omap, ----
  // ---- pqueue, props, sort, test, time, wav, clock, bench and simd.  ----

  // csv/csv's RFC 4180 grammar law: a quoted field holds commas, newlines
  // and "" escapes; a blank line is a record with one empty field; a
  // trailing comma promises an empty final field; the BOM is skipped with
  // byte offsets still counting from the document start; and the strict
  // errors — a quote inside an unquoted field, garbage after a closing
  // quote, an unterminated field, a record deviating from the header's
  // field count — come back positioned (line/col, the row named), never as
  // a trap. The writer re-emits the canonical form; the whole plan walk is
  // leak-free at 200 rounds.
  ["std-law/csv-quoted-grammar", "STDDEP " + `import "csv/csv";

fn doc(s: string) -> Bytes {
  let mut b = Bytes.new();
  for c in s {
    b.push(c as i32);
  }
  b
}

fn field(src: Bytes, p: csv.CsvPlan, r: i32, f: i32) -> string {
  match string.fromBytes(csv.fieldBytes(src, p, r, f)) {
    Some(s) => s,
    None => "?",
  }
}

fn show(b: Bytes) -> string {
  match string.fromBytes(b) {
    Some(s) => s,
    None => "?",
  }
}

fn main() -> i32 {
  // A quoted field carries a comma, an escaped quote and a newline; the
  // record after it stays aligned.
  let quoted = doc("a,\\"b,c\\"\\"x\\nl\\",d\\n1,2,3\\n");
  match csv.parse(quoted) {
    Ok(p) => {
      if p.recordCount() != 2 { return 1; }
      if p.fieldCount(0) != 3 { return 2; }
      if field(quoted, p, 0, 0) != "a" { return 3; }
      if field(quoted, p, 0, 1) != "b,c\\"x\\nl" { return 4; }
      if field(quoted, p, 0, 2) != "d" { return 5; }
      if field(quoted, p, 1, 2) != "3" { return 6; }
      // The writer re-emits the canonical quoting of the same document.
      if show(csv.writeCsv(quoted, p)) != "a,\\"b,c\\"\\"x\\nl\\",d\\n1,2,3\\n" { return 7; }
    },
    Err(_) => { return 8; },
  }
  // A blank line between records is a record with one empty field.
  let blank = doc("a\\n\\n1\\n");
  match csv.parse(blank) {
    Ok(p) => {
      if p.recordCount() != 3 || p.fieldCount(1) != 1 { return 9; }
      if field(blank, p, 1, 0) != "" { return 10; }
    },
    Err(_) => { return 11; },
  }
  // A trailing comma ends the record with an empty final field; empty
  // input parses to zero records.
  let trail = doc("a,b\\n1,\\n");
  match csv.parse(trail) {
    Ok(p) => {
      if p.recordCount() != 2 || p.fieldCount(1) != 2 { return 12; }
      if field(trail, p, 1, 1) != "" { return 13; }
    },
    Err(_) => { return 14; },
  }
  match csv.parse(doc("")) {
    Ok(p) => { if p.recordCount() != 0 { return 15; } },
    Err(_) => { return 16; },
  }
  // The BOM is skipped and the byte offsets still count from the document
  // start — fieldBytes answers through the mark (the mark itself pushed
  // as its three real bytes).
  let mut bom = Bytes.new();
  bom.push(0xEF);
  bom.push(0xBB);
  bom.push(0xBF);
  for c in "a,b\\n1,2\\n" {
    bom.push(c as i32);
  }
  match csv.parse(bom) {
    Ok(p) => {
      if p.recordCount() != 2 { return 17; }
      if field(bom, p, 0, 0) != "a" || field(bom, p, 1, 1) != "2" { return 18; }
    },
    Err(_) => { return 19; },
  }
  // STRICTNESS: a quote inside an unquoted field, garbage after a closing
  // quote, an unterminated field — each a positioned error, never a trap.
  match csv.parse(doc("a,b\\"c\\n")) {
    Ok(_) => { return 20; },
    Err(e) => {
      if e.msg != "unexpected '\\"' in unquoted field" || e.line != 1 || e.col != 4 { return 21; }
    },
  }
  match csv.parse(doc("a,\\"x\\"y\\n")) {
    Ok(_) => { return 22; },
    Err(e) => {
      if e.msg != "unexpected text after closing quote" || e.col != 6 { return 23; }
    },
  }
  match csv.parse(doc("a,\\"x\\n")) {
    Ok(_) => { return 24; },
    Err(e) => {
      if e.msg != "unterminated quoted field" || e.line != 1 || e.col != 3 { return 25; }
    },
  }
  // A record deviating from the header's field count is an error NAMING
  // ITS ROW (complete-document-or-nothing for a caller that prints on Ok).
  match csv.parse(doc("a,b\\n1\\n")) {
    Ok(_) => { return 26; },
    Err(e) => {
      if e.msg != "row 2 has 1 fields, header has 2" || e.line != 2 || e.col != 1 { return 27; }
    },
  }
  // The churn law: 200 parse/field/writer rounds end leak-free.
  let mut i = 0;
  while i < 200 {
    match csv.parse(quoted) {
      Ok(p) => {
        if field(quoted, p, 0, 1) != "b,c\\"x\\nl" { return 28; }
        if show(csv.writeCsv(quoted, p)) != "a,\\"b,c\\"\\"x\\nl\\",d\\n1,2,3\\n" { return 29; }
      },
      Err(_) => { return 30; },
    }
    i += 1;
  }
  0
}
`, "", 0],

  // ini/ini's plan law: keys before any section land under "" (first);
  // a duplicate key keeps its FIRST position and takes the LAST value;
  // a reopened section merges into its first position; a double-quoted
  // value unescapes \\n while a single-quoted one keeps the backslash as
  // literal data; and writeIni re-quotes what would not survive (a value
  // starting with ';'), so the document round-trips. Malformed lines
  // answer positioned IniErrs.
  ["std-law/ini-dup-key-quoting", "STDDEP " + `import "ini/ini";

fn cat(mut b: Bytes, s: string) {
  for c in s {
    b.push(c as i32);
  }
}

fn show(mut b: Bytes) -> string {
  match string.fromBytes(b) {
    Some(s) => s,
    None => "?",
  }
}

fn iniDoc() -> Bytes {
  let mut b = Bytes.new();
  cat(b, "top = before\\n");
  cat(b, "[one]\\n");
  cat(b, "k = first\\n");
  cat(b, "path = 'C:");
  b.push(0x5C);
  cat(b, "raw'\\n");
  cat(b, "[one]\\n");
  cat(b, "k = last\\n");
  cat(b, "cmd = \\";x\\"\\n");
  cat(b, "[two]\\n");
  cat(b, "msg = \\"a");
  b.push(0x5C);
  cat(b, "nb\\"\\n");
  b
}

fn main() -> i32 {
  let src = iniDoc();
  match ini.parse(src) {
    Ok(p) => {
      // Three sections: "" (keys before any header land there, first),
      // then one, then two.
      if p.secNameStart.len() != 3 { return 1; }
      if p.secItems[0].len() != 1 { return 2; }
      if show(ini.keyBytes(src, p, 0, 0)) != "top" { return 3; }
      if show(ini.valueBytes(src, p, 0, 0)) != "before" { return 4; }
      // The reopened section merged into its first position; the
      // duplicate key kept its FIRST slot and took the LAST value.
      if p.secItems[1].len() != 3 { return 5; }
      if show(ini.keyBytes(src, p, 1, 0)) != "k" { return 6; }
      if show(ini.valueBytes(src, p, 1, 0)) != "last" { return 7; }
      // Single quotes: no escape processing, the backslash is data.
      let raw = ini.valueBytes(src, p, 1, 1);
      if raw.len() != 6 || raw[2] != 0x5C { return 8; }
      if show(ini.keyBytes(src, p, 1, 1)) != "path" { return 9; }
      if show(ini.keyBytes(src, p, 1, 2)) != "cmd" { return 10; }
      let semi = ini.valueBytes(src, p, 1, 2);
      if semi.len() != 2 || semi[0] != 0x3B { return 11; }
      // The double-quoted \\n unescaped to one real newline byte.
      let msg = ini.valueBytes(src, p, 2, 0);
      if msg.len() != 3 || msg[1] != 0x0A { return 12; }
      // writeIni re-quotes what would not survive: the ';' value comes
      // back double-quoted, and the whole document round-trips.
      let out = ini.writeIni(src, p);
      let mut sawQuotedSemi = false;
      let mut i = 0;
      while i + 1 < out.len() {
        if out[i] == 0x22 && out[i + 1] == 0x3B {
          sawQuotedSemi = true;
        }
        i += 1;
      }
      if !sawQuotedSemi { return 13; }
      match ini.parse(out) {
        Ok(p2) => {
          if show(ini.valueBytes(out, p2, 1, 0)) != "last" { return 14; }
          if show(ini.valueBytes(out, p2, 1, 2)) != ";x" { return 15; }
          let m2 = ini.valueBytes(out, p2, 2, 0);
          if m2.len() != 3 || m2[1] != 0x0A { return 16; }
        },
        Err(_) => { return 17; },
      }
    },
    Err(_) => { return 18; },
  }
  // Malformed lines answer positioned errors: a line with no '=', text
  // after a closing quote, an empty section name.
  match ini.parse("justkey\\n".intoBytes()) {
    Ok(_) => { return 19; },
    Err(e) => {
      if e.msg != "expected '='" || e.line != 1 { return 20; }
    },
  }
  match ini.parse("a = \\"x\\" y\\n".intoBytes()) {
    Ok(_) => { return 21; },
    Err(e) => {
      if e.msg != "unexpected text after value" { return 22; }
    },
  }
  match ini.parse("[]\\n".intoBytes()) {
    Ok(_) => { return 23; },
    Err(e) => {
      if e.msg != "empty section name" { return 24; }
    },
  }
  // The churn law: 200 parse/access rounds end leak-free.
  let mut i = 0;
  while i < 200 {
    match ini.parse(src) {
      Ok(p) => {
        if show(ini.valueBytes(src, p, 1, 0)) != "last" { return 25; }
      },
      Err(_) => { return 26; },
    }
    i += 1;
  }
  0
}
`, "", 0],

  // std/hex's encoding law: two digits per byte, MSB nibble first, lower
  // (default) or upper; encodeStr hexes the string's UTF-8 bytes so both
  // entry points answer identically; decoding is STRICT — either case per
  // digit mixed freely, odd length an error at charsCount, a bad digit an
  // error at its own index, no prefixes or whitespace — and the empty
  // input round-trips both ways, 200 rounds leak-free.
  ["std-law/hex-strict-decode", "STDDEP " + `import "std/hex";

fn pushAll(mut b: Bytes, vals: Array[i32]) {
  for v in vals {
    b.push(v);
  }
}

fn main() -> i32 {
  let mut b = Bytes.new();
  pushAll(b, [0x00, 0xDE, 0xAD, 0xBE, 0xEF, 0xFF]);
  if hex.encode(b, false) != "00deadbeefff" { return 1; }
  if hex.encode(b, true) != "00DEADBEEFFF" { return 2; }
  // encodeStr hexes the UTF-8 bytes: same text, same answer either way.
  if hex.encodeStr("héllo", false) != hex.encode("héllo".intoBytes(), false) { return 3; }
  if hex.encodeStr("é", false) != "c3a9" { return 4; }
  // Decoding accepts either case per digit, mixed freely.
  match hex.decode("Ff0a") {
    Ok(d) => {
      if d.len() != 2 || d[0] != 0xFF || d[1] != 0x0A { return 5; }
    },
    Err(_) => { return 6; },
  }
  // Odd length fails at charsCount — where the missing digit would sit.
  match hex.decode("abc") {
    Ok(_) => { return 7; },
    Err(e) => {
      if e.msg != "odd length" || e.pos != 3 { return 8; }
    },
  }
  // A non-hex digit fails at its own character index.
  match hex.decode("zz") {
    Ok(_) => { return 9; },
    Err(e) => {
      if e.msg != "invalid hex digit" || e.pos != 0 { return 10; }
    },
  }
  // The invalid digit needs an even length (odd length answers first,
  // at charsCount): the space at index 2 is the offender.
  match hex.decode("aa z") {
    Ok(_) => { return 11; },
    Err(e) => {
      if e.msg != "invalid hex digit" || e.pos != 2 { return 12; }
    },
  }
  // The digit table: both sides of every range, either case; the
  // characters just outside answer -1.
  if hex.digitVal('0' as i32) != 0 || hex.digitVal('9' as i32) != 9 { return 13; }
  if hex.digitVal('A' as i32) != 10 || hex.digitVal('F' as i32) != 15 { return 14; }
  if hex.digitVal('a' as i32) != 10 || hex.digitVal('f' as i32) != 15 { return 15; }
  if hex.digitVal('g' as i32) != -1 || hex.digitVal('/' as i32) != -1 || hex.digitVal(':' as i32) != -1 { return 16; }
  // The whole literal only: "0x" prefixes fail like any bad digit.
  match hex.decode("0xFF") {
    Ok(_) => { return 17; },
    Err(e) => {
      if e.pos != 1 { return 18; }
    },
  }
  // Round trips in both directions, empty included, under churn.
  let mut i = 0;
  while i < 200 {
    let s = hex.encode(b, i % 2 == 0);
    match hex.decode(s) {
      Ok(back) => {
        if back != b { return 19; }
      },
      Err(_) => { return 20; },
    }
    i += 1;
  }
  if hex.encode(Bytes.new(), false) != "" { return 21; }
  match hex.decode("") {
    Ok(d) => { if d.len() != 0 { return 22; } },
    Err(_) => { return 23; },
  }
  0
}
`, "", 0],

  // std/bigint's magnitude law: zero IS the empty array (and
  // fromI64 of a negative lands on it); compare orders by VALUE, not
  // limb count; add/sub carry every bit at any size; sub below zero
  // answers the zero magnitude (magnitudes cannot go negative); the
  // decimal conversions are exact both ways and strict on parse;
  // divmodSmall out of its domain answers (zero, 0); toI64 answers None
  // past i64 — and none of it ever traps.
  ["std-law/bigint-magnitude-laws", "STDDEP " + `import "std/bigint";

fn main() -> i32 {
  // Zero is the empty array; a negative i64 yields the zero magnitude.
  if bigint.fromI64(0).len() != 0 { return 1; }
  if bigint.fromI64(-5).len() != 0 { return 2; }
  // Value order over limb count: 1 < 2^100 even though 2^100 has the
  // longer array.
  let one = bigint.fromI64(1);
  let big = bigint.pow2(100);
  if bigint.compare(one, big) != -1 { return 3; }
  if bigint.compare(big, one) != 1 { return 4; }
  if bigint.compare(big, big) != 0 { return 5; }
  // 2^100 exact — a value no i64 can hold.
  if bigint.toDecimalString(big) != "1267650600228229401496703205376" { return 6; }
  // add carries every bit: 2^100 + 2^100 IS 2^101.
  if bigint.compare(bigint.add(big, big), bigint.pow2(101)) != 0 { return 7; }
  // sub below zero answers the ZERO magnitude; a - a trims to it too.
  if bigint.sub(one, big).len() != 0 { return 8; }
  if bigint.sub(big, big).len() != 0 { return 9; }
  // mul carries every bit: 20! exact through the loop.
  let mut f = one;
  let mut k = 2;
  while k <= 20 {
    f = bigint.mul(f, bigint.fromI64(k as i64));
    k += 1;
  }
  if bigint.toDecimalString(f) != "2432902008176640000" { return 10; }
  // fromDecimalString round-trips and refuses non-decimal text.
  match bigint.fromDecimalString("2432902008176640000") {
    Some(v) => {
      if bigint.toDecimalString(v) != "2432902008176640000" { return 11; }
    },
    None => { return 12; },
  }
  match bigint.fromDecimalString("12x3") {
    Some(_) => { return 13; },
    None => {},
  }
  // divmodSmall: 2^100 / 10 floor with remainder 6, quotient exact.
  let dm = bigint.divmodSmall(big, 10i64);
  if dm.1 != 6 { return 14; }
  if bigint.toDecimalString(dm.0) != "126765060022822940149670320537" { return 15; }
  // Out of the divisor domain: (zero, 0), never a trap.
  let bad = bigint.divmodSmall(big, 0i64);
  if bad.0.len() != 0 || bad.1 != 0 { return 16; }
  // toI64 answers None past i64, Some inside it.
  match bigint.toI64(big) {
    Some(_) => { return 17; },
    None => {},
  }
  match bigint.toI64(f) {
    Some(v) => { if v != 2432902008176640000 { return 18; } },
    None => { return 19; },
  }
  // fromDigits / toDigits round-trip 2^100's 31 digits, and a digit past
  // 9 or the empty array answers None.
  let pow100 = bigint.pow2(100);
  let ds = bigint.toDigits(pow100);
  if ds.len() != 31 || ds[0] != 1 || ds[30] != 6 { return 21; }
  match bigint.fromDigits(ds) {
    Some(v) => { if bigint.compare(v, pow100) != 0 { return 22; } },
    None => { return 23; },
  }
  let mut badDigit: Array[byte] = Array.new();
  badDigit.push(10);
  match bigint.fromDigits(badDigit) {
    Some(_) => { return 24; },
    None => {},
  }
  let emptyDigits: Array[byte] = Array.new();
  match bigint.fromDigits(emptyDigits) {
    Some(_) => { return 25; },
    None => {},
  }
  // Churn: 200 doublings ride to 2^200 — beyond any machine word, still
  // exact — and the run ends leak-free.
  let mut acc = one;
  let mut i = 0;
  while i < 200 {
    acc = bigint.mul(acc, bigint.fromI64(2));
    i += 1;
  }
  if bigint.compare(acc, bigint.pow2(200)) != 0 { return 20; }
  0
}
`, "", 0],

  // std/bits' bit-order law: MSB-first walks bit 7 first and flush
  // zero-pads the LOW bits of the final byte; LSB-first walks bit 0
  // first and pads the HIGH bits; put writes v's LOW n bits (the mask
  // law, n = 0 writes nothing); a wide put produces exactly the
  // one-bit-at-a-time sequence; 33..64-bit fields ride the 64-bit
  // spellings; a read past the end fails "exhausted" at the cursor it
  // was asked at, never a trap; and a negative START clamps to bit 0.
  ["std-law/bits-msb-lsb-orders", "STDDEP " + `import "std/bits";

fn main() -> i32 {
  // MSB-first: 101 then 11111111 packs as BF E0.
  let mut w2 = bits.writerMSB();
  w2.put(5, 3);
  w2.put(255, 8);
  if w2.tell() != 11 { return 1; }
  let out = w2.flush();
  if out.len() != 2 || out[0] != 0xBF || out[1] != 0xE0 { return 2; }
  // Reading walks the same order, cursor advancing with the value.
  let mut r = bits.readerMSB(out);
  match r.read(3) {
    Ok(t) => {
      if t != 5 || r.tell() != 3 { return 3; }
    },
    Err(_) => { return 4; },
  }
  match r.read(8) {
    Ok(t) => {
      if t != 255 || r.tell() != 11 { return 5; }
    },
    Err(_) => { return 6; },
  }
  // LSB-first: the same value lands mirrored, flush pads the HIGH bits.
  let mut lw = bits.writerLSB();
  lw.put(5, 3);
  let lout = lw.flush();
  if lout.len() != 1 || lout[0] != 0x05 { return 7; }
  let mut lr = bits.readerLSB(lout);
  match lr.read(3) {
    Ok(t) => {
      if t != 5 { return 8; }
    },
    Err(_) => { return 9; },
  }
  // The mask law: only v's low 4 bits reach the buffer (0xDF -> F0).
  let mut mw = bits.writerMSB();
  mw.put(0xDF, 4);
  let mout = mw.flush();
  if mout.len() != 1 || mout[0] != 0xF0 { return 10; }
  // n = 0 writes nothing at all.
  let mut zw = bits.writerMSB();
  zw.put(255, 0);
  if zw.tell() != 0 || zw.flush().len() != 0 { return 11; }
  // A 12-bit put IS the one-bit-at-a-time sequence (the spill law).
  let mut ww = bits.writerMSB();
  ww.put(0x9DE, 12);
  let wout = ww.flush();
  if wout.len() != 2 || wout[0] != 0x9D || wout[1] != 0xE0 { return 12; }
  let mut bitByBit = bits.writerMSB();
  let mut k = 11;
  while k >= 0 {
    bitByBit.put((0x9DE >> k) & 1, 1);
    k -= 1;
  }
  let bout = bitByBit.flush();
  if bout.len() != 2 || bout[0] != wout[0] || bout[1] != wout[1] { return 13; }
  // 33..64 bits ride the 64-bit spellings, masked to their width.
  let mut qw = bits.writerMSB();
  qw.put64(0x123456789Ai64, 36);
  let qout = qw.flush();
  if qout.len() != 5 { return 14; }
  let mut qr = bits.readerMSB(qout);
  match qr.read64(36) {
    Ok(t) => {
      if t != 0x23456789Ai64 || qr.tell() != 36 { return 15; }
    },
    Err(_) => { return 16; },
  }
  let mut qr2 = bits.readerMSB(qout);
  match qr2.read(32) {
    Ok(t) => {
      if t != 0x23456789 { return 17; }
    },
    Err(_) => { return 18; },
  }
  // No function traps: a read past the end fails "exhausted" at the
  // cursor it was asked at; a negative START clamps to bit 0, so its
  // read lands on the buffer's first bit.
  let mut er = bits.readerMSBat(out, 16);
  match er.read(1) {
    Ok(_) => { return 19; },
    Err(e) => {
      if e.msg != "exhausted" || e.pos != 16 { return 20; }
    },
  }
  let mut nr = bits.readerMSBat(out, 0 - 1);
  match nr.read(1) {
    Ok(t) => {
      if t != 1 { return 21; }
    },
    Err(_) => { return 22; },
  }
  // The helpers: remaining bits to the buffer end, next byte boundary.
  if bits.bitRemaining(qout, 5) != 35 { return 23; }
  if bits.bitsAlign(5) != 8 || bits.bitsAlign(8) != 8 { return 24; }
  // Churn: 300 put/flush/read rounds of a 16-bit counter, leak-free.
  let mut i = 0;
  let mut sum = 0;
  while i < 300 {
    let mut cw = bits.writerMSB();
    cw.put(i, 16);
    let ob = cw.flush();
    let mut cr = bits.readerMSB(ob);
    match cr.read(16) {
      Ok(t) => { sum += t; },
      Err(_) => { return 25; },
    }
    i += 1;
  }
  if sum != 299 * 300 / 2 { return 26; }
  0
}
`, "", 0],

  // collections/bitset's layout law: words grow by whole zero words and stay
  // TRIMMED (never ending in an all-zero word), so equality is the
  // structural one the impl Eq spells; complement flips only the
  // ALLOCATED span (complement of empty is empty; complement of
  // {0,1,2} over one allocated word sets exactly bits 3..63); negative
  // indices never trap; ranges clamp and grow to hi - 1; the set
  // operations return NEW bitsets with the inputs unchanged; and bits()
  // answers the indices ascending.
  ["std-law/bitset-trim-universe", "STDDEP " + `import "collections/bitset";

fn main() -> i32 {
  let s0 = bitset.new();
  if !s0.isEmpty() || s0.count() != 0 { return 1; }
  // Words grow by whole zero words: bits 0, 65, 130 span three words.
  let mut s1 = s0;
  s1[0] = true;
  s1[65] = true;
  s1[130] = true;
  if s1.count() != 3 || s1.allocatedWords() != 3 { return 2; }
  // TRIMMED: clearing the high bits shrinks the allocation back to one.
  s1[130] = false;
  s1[65] = false;
  let s2 = s1;
  if s2.count() != 1 || s2.allocatedWords() != 1 { return 3; }
  // Structural equality on the trimmed arrays.
  let mut t1 = bitset.new();
  t1[0] = true;
  t1[65] = true;
  let mut t2 = bitset.new();
  t2[0] = true;
  t2[65] = true;
  if t1 != t2 { return 4; }
  // THE UNIVERSE LAW: complement(empty) is empty; complement of
  // {0,1,2} flips exactly the allocated window (bits 3..63 = 61 bits).
  if !bitset.new().complement().isEmpty() { return 5; }
  let mut three = bitset.new();
  three[0] = true;
  three[1] = true;
  three[2] = true;
  let c3 = three.complement();
  if c3.count() != 61 { return 6; }
  if !c3.test(5) || c3.test(0) { return 7; }
  // NEGATIVE INDICES never trap: test is false, set/flip leave the
  // bitset unchanged, ranges clamp their low end.
  if s1.test(-1) { return 8; }
  let mut neg = s0;
  neg[3] = true;
  let withThree = neg;
  neg.flip(-7);
  if neg != withThree { return 9; }
  let mut rng = bitset.new();
  rng.setRange(-3, 2);
  if rng.count() != 2 || !rng.test(0) || !rng.test(1) { return 10; }
  // setRange grows to cover hi - 1: bits 10..69 span two words.
  let mut sr = bitset.new();
  sr.setRange(10, 70);
  if sr.count() != 60 || sr.allocatedWords() != 2 { return 11; }
  // Set operations return NEW bitsets; neither argument is modified.
  let mut a = bitset.new();
  a[1] = true;
  a[2] = true;
  let mut b = bitset.new();
  b[2] = true;
  b[3] = true;
  let u = a.union(b);
  let x = a.intersection(b);
  let df = a.difference(b);
  if u.count() != 3 || x.count() != 1 || df.count() != 1 { return 12; }
  let mut a2 = bitset.new();
  a2[1] = true;
  a2[2] = true;
  let mut b2 = bitset.new();
  b2[2] = true;
  b2[3] = true;
  if a != a2 { return 13; }
  if b != b2 { return 14; }
  // bits() answers the indices ASCENDING — the iteration story.
  let idx = u.bits();
  if idx.len() != 3 || idx[0] != 1 || idx[1] != 2 || idx[2] != 3 { return 15; }
  // Churn: complement ∩ the set itself is empty, 200 rounds, leak-free.
  let mut i = 0;
  while i < 200 {
    let mut p = bitset.new();
    p.setRange(i, i + 64);
    if !p.complement().intersection(p).isEmpty() { return 16; }
    i += 1;
  }
  0
}
`, "", 0],

  // collections/deque's ring law: from lays out front-to-back with the first
  // power-of-two capacity; the ring wraps at the power-of-two
  // boundaries (pop two off the front, push two onto the back — the
  // back walks off the end and lands at index 0); growth doubles and
  // re-lays-out with the front at index 0 (capacity 16 after ten
  // pushes); the empty ends answer None and leave the deque unchanged;
  // a copied value is another view of the SAME deque (one storage, one
  // cursor — the stdalias law); and the snapshot toFrontArray is the
  // iteration story, front to back.
  ["std-law/deque-ring-wraparound", "STDDEP " + `import "collections/deque";

fn eqArr(a: Array[i32], b: Array[i32]) -> bool {
  if a.len() != b.len() {
    return false;
  }
  let mut i = 0;
  while i < a.len() {
    if a[i] != b[i] {
      return false;
    }
    i += 1;
  }
  true
}

fn main() -> i32 {
  let d0 = deque.from([1, 2, 3, 4]);
  if d0.len() != 4 || d0.capacity() != 4 { return 1; }
  // The ring wraps: head moves to 2, the back walks off the end of the
  // four slots and lands at index 0.
  let mut d = d0;
  match d.popFront() {
    Some(v) => { if v != 1 { return 2; } },
    None => { return 3; },
  }
  match d.popFront() {
    Some(v) => { if v != 2 { return 4; } },
    None => { return 5; },
  }
  d.pushBack(5);
  d.pushBack(6);
  if !eqArr(d.toFrontArray(), [3, 4, 5, 6]) { return 6; }
  // pushFront past the front edge re-lays-out (front back at index 0).
  d.pushFront(0);
  if !eqArr(d.toFrontArray(), [0, 3, 4, 5, 6]) { return 7; }
  // Growth across the doublings keeps the front-to-back order; ten
  // pushes from capacity 4 land on 16 (amortized O(1), never shrinks).
  let mut d2 = deque.new[i32]();
  let mut i = 1;
  while i <= 10 {
    d2.pushBack(i);
    i += 1;
  }
  if !eqArr(d2.toFrontArray(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) { return 8; }
  if d2.capacity() != 16 { return 9; }
  // The empty ends answer None and leave the deque unchanged.
  let mut e = deque.new[i32]();
  match e.popFront() {
    Some(_) => { return 10; },
    None => {},
  }
  match e.popBack() {
    Some(_) => { return 11; },
    None => {},
  }
  if !e.isEmpty() { return 12; }
  // One storage: the value copied before the push sees it too.
  let mut h = deque.from([1, 2]);
  let alias = h;
  h.pushBack(9);
  if !eqArr(alias.toFrontArray(), [1, 2, 9]) { return 13; }
  // The drain spells while-let over the Option pops, front to back.
  let mut dd = deque.from([7, 8, 9]);
  let mut sum = 0;
  while let Some(v) = dd.popFront() {
    sum += v;
  }
  if sum != 24 || !dd.isEmpty() { return 14; }
  // Churn: 300 rounds pushing and popping across the wrap, leak-free.
  let mut r = 0;
  while r < 300 {
    let mut q = deque.new[i32]();
    let mut k = 0;
    while k < 6 {
      q.pushBack(k);
      q.pushFront(k);
      k += 1;
    }
    if q.len() != 12 { return 15; }
    r += 1;
  }
  0
}
`, "", 0],

  // collections/omap's storage law: keys iterate in KEY order (the closure
  // ordering, not insertion order); an insert of a key ALREADY present
  // replaces its value IN PLACE in the shared array — the old map value
  // sees the replacement; an insert of a NEW key and a remove COPY the
  // arrays — the old map value keeps its old content (the honest
  // snapshot cost); removing an ABSENT key returns the map unchanged;
  // a duplicate insert replaces the value and keeps the position; and
  // the min/max and lower/upper bounds land on the sorted slots.
  ["std-law/omap-replace-snapshot", "STDDEP " + `import "std/omap";

fn lessInt(a: i32, b: i32) -> bool {
  a < b
}

fn main() -> i32 {
  let mut m1 = omap.new[i32, i32](lessInt);
  if m1.len() != 0 { return 1; }
  // Insertion order 5, 1, 4 — the keys iterate in KEY order.
  m1 = m1.insert(5, 50);
  m1 = m1.insert(1, 10);
  m1 = m1.insert(4, 40);
  let ks = m1.keys();
  if ks.len() != 3 || ks[0] != 1 || ks[1] != 4 || ks[2] != 5 { return 2; }
  let vs = m1.values();
  if vs.len() != 3 || vs[0] != 10 || vs[1] != 40 || vs[2] != 50 { return 3; }
  match m1.get(4) {
    Some(v) => { if v != 40 { return 4; } },
    None => { return 5; },
  }
  match m1.get(99) {
    Some(_) => { return 6; },
    None => {},
  }
  // THE STORAGE LAW, replace half: the insert of a present key replaces
  // IN PLACE — the old map value sees the replacement, no new entry.
  let mut m2 = m1;
  m2 = m2.insert(4, 44);
  match m1.get(4) {
    Some(v) => { if v != 44 { return 7; } },
    None => { return 8; },
  }
  if m1.len() != 3 { return 9; }
  // THE STORAGE LAW, snapshot half: a NEW key copies the arrays — the
  // old map value keeps its old content.
  let mut m3 = m2;
  m3 = m3.insert(9, 90);
  match m2.get(9) {
    Some(_) => { return 10; },
    None => {},
  }
  if m2.len() != 3 || m3.len() != 4 { return 11; }
  // Remove of an ABSENT key returns the map unchanged; remove of a
  // PRESENT key snapshots too.
  let m4 = m3.remove(77);
  if m4.len() != 4 { return 12; }
  let m5 = m3.remove(4);
  match m3.get(4) {
    Some(v) => { if v != 44 { return 13; } },
    None => { return 14; },
  }
  match m5.get(4) {
    Some(_) => { return 15; },
    None => {},
  }
  // min/max ride the ordering; the bounds land on the sorted slots.
  match m5.min() {
    Some(p) => {
      if p.0 != 1 || p.1 != 10 { return 16; }
    },
    None => { return 17; },
  }
  match m5.max() {
    Some(p) => {
      if p.0 != 9 || p.1 != 90 { return 18; }
    },
    None => { return 19; },
  }
  if m5.lowerBound(5) != 1 || m5.upperBound(5) != 2 { return 20; }
  if m5.lowerBound(0) != 0 || m5.lowerBound(100) != 3 { return 21; }
  // A duplicate insert REPLACES the value and keeps the position.
  let mut m6 = m5;
  m6 = m6.insert(9, 99);
  let ks6 = m6.keys();
  if ks6.len() != 3 || ks6[2] != 9 { return 22; }
  match m6.get(9) {
    Some(v) => { if v != 99 { return 23; } },
    None => { return 24; },
  }
  // Churn: 200 fresh-key inserts (the O(n) copy path) end leak-free.
  let mut m = m6;
  let mut i = 0;
  while i < 200 {
    m = m.insert(i, i * 2);
    i += 1;
  }
  if m.len() != 200 { return 25; }
  0
}
`, "", 0],

  // std/omap's sorted reads over the UNORDERED map: the builtin table
  // iterates in hash-table slot order (unspecified), so the sorted twins
  // answer the stated order — sortedKeys the key snapshot under the
  // ordering given, sortedEntries the (key, value) pairs aligned (value i
  // belongs to key i), string keys under std/text's code-point compare,
  // an empty table empty snapshots from both, and the map itself only
  // read (the run stays leak-free).
  ["std-law/omap-sorted-reads", "STDDEP " + `import "std/omap";
import "std/text";

fn lessInt(a: i32, b: i32) -> bool {
  a < b
}

fn lessStr(a: string, b: string) -> bool {
  text.compare(a, b) < 0
}

fn main() -> i32 {
  let mut m: Map[i32, string] = Map.new();
  m.set(7, "g");
  m.set(2, "b");
  m.set(5, "e");
  let ks = omap.sortedKeys(m, lessInt);
  if ks.len() != 3 || ks[0] != 2 || ks[1] != 5 || ks[2] != 7 { return 1; }
  let ps = omap.sortedEntries(m, lessInt);
  if ps.len() != 3 { return 2; }
  if ps[0].0 != 2 || ps[0].1 != "b" { return 3; }
  if ps[1].0 != 5 || ps[1].1 != "e" { return 4; }
  if ps[2].0 != 7 || ps[2].1 != "g" { return 5; }
  // String keys under the code-point compare.
  let mut w: Map[string, i32] = Map.new();
  w.set("pear", 3);
  w.set("fig", 1);
  w.set("kiwi", 2);
  let ws = omap.sortedEntries(w, lessStr);
  if ws.len() != 3 || ws[0].0 != "fig" || ws[0].1 != 1 { return 6; }
  if ws[1].0 != "kiwi" || ws[2].0 != "pear" { return 7; }
  // An empty table answers empty snapshots; the twins never trap.
  let e: Map[i32, string] = Map.new();
  if omap.sortedKeys(e, lessInt).len() != 0 { return 8; }
  if omap.sortedEntries(e, lessInt).len() != 0 { return 9; }
  0
}
`, "", 0],

  // collections/pqueue's heap law: the minimum is always peekable at slot 0;
  // the drain pops in ascending order (distinct keys — ties carry no
  // documented order); the empty pop answers None and leaves the heap
  // unchanged; a value copied before a push is another view of the SAME
  // heap (one storage — the stdalias law); and 500 seeded pushes with
  // duplicate keys drain non-decreasing, leak-free.
  ["std-law/pqueue-drain-order", "STDDEP " + `import "collections/pqueue";

fn lessInt(a: i32, b: i32) -> bool {
  a < b
}

fn main() -> i32 {
  let mut h = pqueue.new(lessInt);
  if !h.isEmpty() { return 1; }
  h.push(5);
  h.push(3);
  h.push(8);
  h.push(1);
  h.push(9);
  h.push(2);
  if h.len() != 6 { return 2; }
  // The minimum sits at the root; peek answers it and leaves the heap.
  match h.peek() {
    Some(v) => { if v != 1 { return 3; } },
    None => { return 4; },
  }
  // The drain pops ascending.
  let mut last = 0;
  let mut n = 0;
  while let Some(v) = h.pop() {
    if n > 0 && v <= last { return 5; }
    last = v;
    n += 1;
  }
  if n != 6 || last != 9 { return 6; }
  // The empty pop answers None and leaves the heap unchanged.
  match h.pop() {
    Some(_) => { return 7; },
    None => {},
  }
  if !h.isEmpty() { return 8; }
  // One storage: the value copied before the push sees it.
  let mut h2 = pqueue.new(lessInt);
  h2.push(4);
  let alias = h2;
  h2.push(0);
  match alias.peek() {
    Some(v) => { if v != 0 { return 9; } },
    None => { return 10; },
  }
  // Churn: 500 seeded pushes (duplicates included) drain non-decreasing.
  let mut big = pqueue.new(lessInt);
  let mut i = 0;
  while i < 500 {
    big.push((i * 7919) % 503);
    i += 1;
  }
  let mut prev = -1;
  let mut count = 0;
  while let Some(v) = big.pop() {
    if count > 0 && v < prev { return 11; }
    prev = v;
    count += 1;
  }
  if count != 500 { return 12; }
  0
}
`, "", 0],

  // std/props' runner law: check draws 'iterations' values from ONE
  // seeded stream (attempts answers the count), a passing run leaves
  // failure and shrunk empty, a failing run SHRINKS toward the origin —
  // genI32's chain of first-failing-candidates lands ANY negative
  // counterexample at exactly -1 — and the whole report is exactly
  // reproducible: the same seed replays the same draws (verified here by
  // replaying std/random's stream by hand), the same failure, the same
  // verdict.
  ["std-law/props-seeded-shrink", "STDDEP " + `import "std/props";
import "std/random";

fn main() -> i32 {
  // A passing run: attempts == iterations, no failure recorded.
  let always = fn(v: i32) -> bool { v == v };
  let r1 = props.check(always, props.genI32(), 20, 42);
  if !r1.pass || r1.attempts != 20 { return 1; }
  match r1.failure {
    Some(_) => { return 2; },
    None => {},
  }
  // The failing run: prop v >= 0 fails on the first negative draw, and the
  // report carries the failing draw itself with attempts < iterations.
  let nonneg = fn(v: i32) -> bool { v >= 0 };
  let f1 = props.check(nonneg, props.genI32(), 40, 7);
  if f1.pass || f1.attempts > 40 { return 3; }
  let failedV = match f1.failure {
    Some(v) => v,
    None => { return 4; },
  };
  if failedV >= 0 { return 5; }
  // THE SHRINK LAW: integers shrink toward 0 — the first failing
  // candidate repeatedly — so any negative counterexample lands on
  // exactly -1 (-1's own candidates all pass the prop).
  match f1.shrunk {
    Some(v) => { if v != -1 { return 6; } },
    None => { return 7; },
  }
  // Same seed, same values: replay the seeded stream by hand — the
  // first negative draw of xoshiro256new(7) IS the failure value.
  let mut st = random.xoshiro256new(7);
  let mut replay = 0;
  let mut found = false;
  let mut i = 0;
  while i < 40 && !found {
    let p = st.nextXo();
    st = p.0;
    let v = p.1 as i32;
    if v < 0 {
      replay = v;
      found = true;
    }
    i += 1;
  }
  if !found || replay != failedV { return 8; }
  // The whole report is reproducible: run it again, same everything.
  let f2 = props.check(nonneg, props.genI32(), 40, 7);
  if f2.pass || f2.attempts != f1.attempts { return 9; }
  match f2.failure {
    Some(v) => { if v != failedV { return 10; } },
    None => { return 11; },
  }
  match f2.shrunk {
    Some(v) => { if v != -1 { return 12; } },
    None => { return 13; },
  }
  // A different seed answers a different stream; when it too fails, the
  // shrink law holds there as well.
  let f3 = props.check(nonneg, props.genI32(), 40, 8);
  if !f3.pass {
    match f3.shrunk {
      Some(v) => { if v != -1 { return 14; } },
      None => { return 15; },
    }
  }
  // Bytes shrink toward empty: a too-long buffer lands at exactly three
  // bytes (the shortest length the prop still refuses).
  let shortEnough = fn(b: Bytes) -> bool { b.len() <= 2 };
  let fb = props.check(shortEnough, props.genBytes(), 30, 11);
  if !fb.pass {
    match fb.shrunk {
      Some(b) => {
        if b.len() != 3 { return 16; }
      },
      None => { return 17; },
    }
    match fb.failure {
      Some(b) => {
        if b.len() <= 2 { return 18; }
      },
      None => { return 19; },
    }
  }
  0
}
`, "", 0],

  // std/sort's ordering law: sortBy is the stable merge sort (ties keep
  // their input order — the left half's element goes first) and answers
  // a NEW array; byCmp drives the same sort from the SIGN convention;
  // the binary searches pin lowerBound at the first equivalent slot and
  // upperBound one past the last, empty input included; dedupAdjacent
  // compacts runs; and the two documented in-place exceptions — fill
  // overwriting a range, retain compacting — are visible through a
  // copied value (shared storage) and answer the touched count.
  ["std-law/sort-stability-inplace", "STDDEP " + `import "std/sort";

fn lessKey(a: (i32, i32), b: (i32, i32)) -> bool {
  a.0 < b.0
}

fn cmpDesc(a: i32, b: i32) -> i32 {
  if a > b {
    -1
  } else {
    if a < b {
      1
    } else {
      0
    }
  }
}

fn main() -> i32 {
  // STABILITY: ties keep their input order.
  let pairs: Array[(i32, i32)] = [(1, 100), (0, 101), (1, 102), (0, 103), (1, 104)];
  let sorted = sort.sortBy(pairs, lessKey);
  if sorted.len() != 5 { return 1; }
  if sorted[0].1 != 101 || sorted[1].1 != 103 { return 2; }
  if sorted[2].1 != 100 || sorted[3].1 != 102 || sorted[4].1 != 104 { return 3; }
  // A NEW array: the input keeps its original order.
  if pairs[0].1 != 100 || pairs[1].1 != 101 || pairs[4].1 != 104 { return 4; }
  // byCmp: the sign closure answers negative when a orders first —
  // descending here — through the same stable merge.
  let desc = sort.byCmp([5, 1, 4, 2, 3], cmpDesc);
  if desc[0] != 5 || desc[1] != 4 || desc[2] != 3 || desc[3] != 2 || desc[4] != 1 { return 5; }
  // The searches: lowerBound the first equivalent slot, upperBound one
  // past the last; binarySearch hits the only slot of a dup-free array
  // and answers None for an absent key.
  let dup: Array[i32] = [1, 2, 2, 2, 3];
  if sort.lowerBound(dup, 2, fn(a, b) => a < b) != 1 { return 6; }
  if sort.upperBound(dup, 2, fn(a, b) => a < b) != 4 { return 7; }
  let uni: Array[i32] = [1, 3, 5, 7];
  match sort.binarySearch(uni, 5, fn(a, b) => a < b) {
    Some(ix) => { if ix != 2 { return 8; } },
    None => { return 9; },
  }
  match sort.binarySearch(uni, 4, fn(a, b) => a < b) {
    Some(_) => { return 10; },
    None => {},
  }
  // Empty in, empty out; searches on empty never trap.
  if sort.lowerBound([], 1, fn(a, b) => a < b) != 0 { return 11; }
  if sort.upperBound([], 1, fn(a, b) => a < b) != 0 { return 12; }
  match sort.binarySearch([], 1, fn(a, b) => a < b) {
    Some(_) => { return 13; },
    None => {},
  }
  // dedupAdjacent compacts runs to one; reverse is the one permutation.
  let d = sort.dedupAdjacent([1, 1, 2, 2, 2, 3], fn(a, b) => a == b);
  if d.len() != 3 || d[0] != 1 || d[1] != 2 || d[2] != 3 { return 14; }
  let rv = sort.reverse([1, 2, 3]);
  if rv[0] != 3 || rv[1] != 2 || rv[2] != 1 { return 15; }
  // The TWO in-place exceptions answer the touched count and are seen
  // through a copied value (shared storage).
  let mut f: Array[i32] = [0, 0, 0, 0];
  let alias = f;
  let touched = sort.fill(f, 9, 1, 3);
  if touched != 2 || alias[1] != 9 || alias[2] != 9 || alias[0] != 0 { return 16; }
  let mut g: Array[i32] = [1, 2, 3, 4, 5];
  let kept = sort.retain(g, fn(v) => v % 2 == 1);
  if kept != 3 || g[0] != 1 || g[1] != 3 || g[2] != 5 { return 17; }
  // Churn: 40 fresh 200-element sorts, each exact and leak-free.
  let mut r = 0;
  while r < 40 {
    let mut a: Array[i32] = Array.new();
    let mut i = 0;
    while i < 200 {
      a.push((i * 977 + r * 13) % 503);
      i += 1;
    }
    let s2 = sort.sortBy(a, fn(x, y) => x < y);
    if s2.len() != 200 { return 18; }
    let mut k = 1;
    while k < s2.len() {
      if s2[k - 1] > s2[k] { return 19; }
      k += 1;
    }
    r += 1;
  }
  0
}
`, "", 0],

  // std/test's Suite law: checks thread the suite value and count up
  // without ever stopping the run; eq is the one equality check, generic
  // == over every type (f64 keeps plain IEEE ==: the zeros unite, a NaN
  // equals nothing — the pin that must answer on a NaN spells the is-NaN
  // idiom through isTrue — and infinity equals itself); a failing check
  // records ONE line naming the label with want and got spelled; the
  // failures array is ONE shared storage (a suite value taken BEFORE the
  // failing check the failure line spells the label, want and got in the
  // shortest floats); and the exit status is 0 clean, 1 failed.
  ["std-law/test-suite-nan-alias", "STDDEP " + `import "std/test";

fn main() -> i32 {
  let nan = 0.0 / 0.0;
  let mut s = test.suite();
  if s.failed() || s.exitCode() != 0 { return 1; }
  // The checks record through the receiver; passing answers stay silent.
  s.eq("add", 4, 2 + 2);
  s.eq("text", "abc", "a" + "bc");
  if s.failed() || s.checked() != 2 || s.report() != "" { return 2; }
  // THE F64 LAWS: +0 == -0 as IEEE says; a NaN equals nothing, so the
  // is-NaN idiom carries the NaN pin; infinity equals itself.
  s.eq("zero signs", 0.0, -0.0);
  s.isTrue("nan is nan", nan != nan);
  s.eq("inf", 1.0 / 0.0, 1.0 / 0.0);
  if s.failed() || s.checked() != 5 { return 3; }
  // THE ALIASING LAW: one suite, one counter — the failures array is the
  // shared storage every read sees, and the count advances in place.
  s.eq("off by two", 1.0, 2.0);
  if !s.failed() || s.exitCode() != 1 { return 4; }
  if s.checked() != 6 { return 5; }
  // The failure line spells the label, want and got (shortest floats).
  if s.report() != "off by two: want 1.0, got 2.0" { return 8; }
  // The suite composes: both failures sit in one run, newline-joined,
  // and the run never stopped.
  s.eq("still counting", 2, 2);
  s.isTrue("cond", false);
  if s.checked() != 8 { return 9; }
  if s.report() != "off by two: want 1.0, got 2.0\\ncond: want true, got false" { return 10; }
  // eq still refuses genuinely different values, NaN pairs included.
  s.eq("distinct", 1.5, 2.5);
  if !s.failed() { return 11; }
  s.eq("nan pair", nan, nan);
  if s.checked() != 10 { return 12; }
  0
}
`, "", 0],

  // std/test's method form and the generic eq[T]: the mut self checks
  // record into the one suite object (every alias sees the count advance),
  // the verdicts ride the receiver, and eq[T] is the generic == check —
  // the builtin structural equality over the primitives, tuples and
  // arrays, a user Eq impl over a struct and an enum, no Show anywhere,
  // both failure sides rendered through Show, f64 kept on plain IEEE ==
  // (the NaN pair fails: NaN equals nothing). The receiver
  // spelling s.eq(...) is the language's receiver-first ride onto the
  // module function and counts exactly like a method call.
  ["std-law/test-suite-method-eq", "STDDEP " + `import "std/test";

struct P {
  x: i32,
  y: i32,
}

impl Eq for P {
  fn eq(self, other: P) -> bool {
    self.x == other.x && self.y == other.y
  }
}

enum Sh {
  Dot(f64),
  End,
}

impl Eq for Sh {
  fn eq(self, other: Sh) -> bool {
    match self {
      Sh.Dot(a) => match other {
        Sh.Dot(b) => a == b,
        Sh.End => false,
      },
      Sh.End => match other {
        Sh.End => true,
        Sh.Dot(_) => false,
      },
    }
  }
}

fn main() -> i32 {
  // The method form: every check counts on the one suite object.
  let mut s = test.suite();
  if s.failed() || s.exitCode() != 0 { return 1; }
  s.eq("add", 4, 2 + 2);
  s.eq("text", "abc", "a" + "bc");
  if s.failed() || s.checked() != 2 || s.report() != "" { return 2; }
  // The generic eq[T]: builtin structural equality over the value shapes.
  s.eq("gen i32", 3, 3);
  s.eq("gen str", "ab", "ab");
  s.eq("gen tuple", (1, "x", 2.5), (1, "x", 2.5));
  s.eq("gen nested", ((1, 2), 3.0), ((1, 2), 3.0));
  let mut xs = Array.new[i32]();
  xs.push(7);
  let mut ys = Array.new[i32]();
  ys.push(7);
  s.eq("gen array", xs, ys);
  // The user Eq impls: the struct and the enum, no Show bound anywhere.
  s.eq("gen struct", P { x: 1, y: 2 }, P { x: 1, y: 2 });
  s.eq("gen enum", Sh.Dot(1.5), Sh.Dot(1.5));
  s.eq("gen enum unit", Sh.End, Sh.End);
  if s.failed() || s.checked() != 10 { return 3; }
  // The receiver spelling rides the module function and counts in place.
  s.eq("gen bad", 3, 4);
  if !s.failed() || s.exitCode() != 1 || s.checked() != 11 { return 4; }
  if s.report() != "gen bad: want 3, got 4" { return 5; }
  // The generic failure line renders both sides through Show.
  let mut f = test.suite();
  f.eq("struct bad", P { x: 1, y: 2 }, P { x: 3, y: 4 });
  f.eq("enum bad", Sh.Dot(1.5), Sh.Dot(2.5));
  f.eq("tuple bad", (1, "x"), (1, "y"));
  // f64 stays on plain IEEE == here: the NaN pair fails — NaN equals nothing.
  f.eq("nan bad", 0.0 / 0.0, 0.0 / 0.0);
  if f.checked() != 4 || !f.failed() { return 6; }
  if f.report() != "struct bad: want P { x: 1, y: 2 }, got P { x: 3, y: 4 }\\nenum bad: want Dot(1.5), got Dot(2.5)\\ntuple bad: want (1, \\"x\\"), got (1, \\"y\\")\\nnan bad: want nan, got nan" { return 7; }
  // The verdict methods answer the suite they rode.
  if s.checked() != 11 || s.exitCode() != 1 { return 8; }
  0
}
`, "", 0],

  // std/time's calendar law: the proleptic Gregorian leap rule (2000 and
  // 2400 leap, 1900 and 2100 not); Hinnant's day conversions exact in
  // both directions, negatives included; dayAndWall floors (a negative
  // instant lands on the previous day's late times); RFC 3339 renders
  // the millisecond fraction only when nonzero, always three digits,
  // with the offset form local = instant + offset (whole minutes only,
  // else the empty string); parseRfc3339 is the strict inverse (dot or
  // comma fractions, T or t, Z or z, real calendar validation, the leap
  // second refused); and Duration keeps canonical nanos with checked
  // arithmetic None at the i64 ends, mulChecked's documented 1e9 bound,
  // and divModBy's FLOOR remainder (unit 0 never traps).
  ["std-law/time-calendar-rfc3339", "STDDEP " + `import "std/time";

fn main() -> i32 {
  // THE LEAP RULE.
  if !time.isLeapYear(2000) || !time.isLeapYear(2400) || !time.isLeapYear(2024) { return 1; }
  if time.isLeapYear(1900) || time.isLeapYear(2100) || time.isLeapYear(2023) { return 2; }
  if time.daysInMonth(2000, 2) != 29 || time.daysInMonth(1900, 2) != 28 { return 3; }
  if time.daysInMonth(2026, 12) != 31 || time.daysInMonth(2023, 4) != 30 { return 4; }
  // Hinnant's era-based conversions, exact both ways, negatives in.
  if time.daysFromCivil(1970, 1, 1) != 0 { return 5; }
  let c0 = time.civilFromDays(0);
  if c0.0 != 1970 || c0.1 != 1 || c0.2 != 1 { return 6; }
  let cm = time.civilFromDays(-1);
  if cm.0 != 1969 || cm.1 != 12 || cm.2 != 31 { return 7; }
  if time.daysFromCivil(1969, 12, 31) != -1 { return 8; }
  let c1 = time.civilFromDays(11017);
  if c1.0 != 2000 || c1.1 != 3 || c1.2 != 1 { return 9; }
  if time.daysFromCivil(2000, 3, 1) != 11017 { return 10; }
  // Far past the 1900..2100 window, both directions.
  let far = time.daysFromCivil(2920, 5, 18);
  let cb = time.civilFromDays(far);
  if cb.0 != 2920 || cb.1 != 5 || cb.2 != 18 { return 11; }
  // dayAndWall floors: -1s is 1969-12-31T23:59:59.
  let dw = time.dayAndWall(-1);
  if dw.0 != -1 || dw.1 != 86399 { return 12; }
  let dw2 = time.dayAndWall(86400);
  if dw2.0 != 1 || dw2.1 != 0 { return 13; }
  // RFC 3339 out: the fraction only when nonzero, always three digits.
  if time.formatRfc3339(0, 0) != "1970-01-01T00:00:00Z" { return 14; }
  if time.formatRfc3339(1000000000, 0) != "2001-09-09T01:46:40Z" { return 15; }
  if time.formatRfc3339(1000000000, 500) != "2001-09-09T01:46:40.500Z" { return 16; }
  // The offset form: local = instant + offset, whole minutes only.
  if time.formatRfc3339Offset(0, 0, 7200) != "1970-01-01T02:00:00+02:00" { return 17; }
  if time.formatRfc3339Offset(0, 0, -3600) != "1969-12-31T23:00:00-01:00" { return 18; }
  if time.formatRfc3339Offset(0, 0, 7261) != "" { return 19; }
  // Strict parse: one- and two-digit fractions pad to milliseconds,
  // comma or dot, T or t, Z or z; the offset rides along.
  match time.parseRfc3339("2001-09-09T01:46:40.5Z") {
    Ok(t) => {
      if t.0 != 1000000000 || t.1 != 500 { return 20; }
    },
    Err(_) => { return 21; },
  }
  match time.parseRfc3339("2001-09-09t01:46:40,25z") {
    Ok(t) => {
      if t.0 != 1000000000 || t.1 != 250 { return 22; }
    },
    Err(_) => { return 23; },
  }
  match time.parseRfc3339("1970-01-01T02:00:00+02:00") {
    Ok(t) => {
      if t.0 != 0 || t.1 != 0 { return 24; }
    },
    Err(_) => { return 25; },
  }
  // Real calendar validation: Feb 30 named, hour 24 refused, the leap
  // second refused.
  match time.parseRfc3339("2021-02-30T00:00:00Z") {
    Ok(_) => { return 26; },
    Err(e) => {
      if e.msg != "bad day" { return 27; }
    },
  }
  match time.parseRfc3339("2021-01-01T24:00:00Z") {
    Ok(_) => { return 28; },
    Err(_) => {},
  }
  match time.parseRfc3339("1990-12-31T23:59:60Z") {
    Ok(_) => { return 29; },
    Err(_) => {},
  }
  // DURATION: checked arithmetic None at the i64 ends, saturating clamps.
  let big = time.ofSeconds(9223372036854775807i64);
  match big.addChecked(time.ofSeconds(1)) {
    Some(_) => { return 30; },
    None => {},
  }
  let sat = big.addSat(time.ofSeconds(1));
  if sat.seconds != 9223372036854775807i64 { return 31; }
  // mulChecked's documented bound: |k| <= 1e9 accepted, larger None.
  match time.ofSeconds(1).mulChecked(1000000000) {
    Some(_) => {},
    None => { return 32; },
  }
  match time.ofSeconds(1).mulChecked(1000000001) {
    Some(_) => { return 33; },
    None => {},
  }
  // divModBy floors: -90s by 60s units is -2 pieces plus 30s (the
  // remainder always in [0, unit)); unit 0 answers (0, d), never a trap.
  let dm = time.ofSeconds(-90).divModBy(60);
  if dm.0 != -2 || dm.1.seconds != 30 { return 34; }
  let dm0 = time.ofSeconds(90).divModBy(0);
  if dm0.0 != 0 || dm0.1.seconds != 90 { return 35; }
  // Churn: 200 format/parse round trips (fraction and none), leak-free.
  let base: i64 = 1760000000;
  let mut i = 0;
  while i < 200 {
    let ms = if i % 2 == 0 { 123 } else { 0 };
    let stamp = time.formatRfc3339(base + i as i64, ms);
    match time.parseRfc3339(stamp) {
      Ok(t) => {
        if t.0 != base + i as i64 || t.1 != ms { return 36; }
      },
      Err(_) => { return 37; },
    }
    i += 1;
  }
  0
}
`, "", 0],

  // audio/wav's normalization law: samples surface LEFT-ALIGNED into 32
  // bits — every width's full scale spans the full i32 range (8-bit
  // byte b becomes (b - 128) << 24, 16-bit v << 16, 24-bit v << 8,
  // 32-bit stays) — and write takes each sample's top bits back with an
  // arithmetic shift, so a left-aligned sample round-trips bit-exactly
  // at every width. The writer emits exactly the canonical RIFF file,
  // and malformed input answers a positioned WavErr, never a trap.
  ["std-law/wav-normalization-roundtrip", "STDDEP " + `import "audio/wav";

fn main() -> i32 {
  // 16-bit stereo: full-scale negative, full-scale positive, a value
  // with nonzero low bits (they must survive: 16-bit samples ARE the
  // top half), and zero.
  let samples: Array[i32] = [-2147483647 - 1, 0x7FFF0000, 0x12340000, 0];
  let file = wav.write(8000, 2, 16, samples);
  // The canonical writer: RIFF...WAVE, nothing else.
  if file[0] != 0x52 || file[1] != 0x49 || file[2] != 0x46 || file[3] != 0x46 { return 1; }
  if file[8] != 0x57 || file[9] != 0x41 || file[10] != 0x56 || file[11] != 0x45 { return 2; }
  match wav.read(file) {
    Ok(d) => {
      if d.channels != 2 || d.sampleRate != 8000 || d.bits != 16 { return 3; }
      if d.samples.len() != 4 || d.frameCount() != 2 { return 4; }
      let mut i = 0;
      while i < 4 {
        if d.samples[i] != samples[i] { return 5; }
        i += 1;
      }
    },
    Err(_) => { return 6; },
  }
  // 8-bit rides the (b - 128) << 24 law: the left-aligned samples round
  // trip bit-exactly through the unsigned bytes.
  let s8: Array[i32] = [0, 127 << 24, -128 << 24];
  match wav.read(wav.write(44100, 1, 8, s8)) {
    Ok(d) => {
      if d.bits != 8 || d.channels != 1 || d.sampleRate != 44100 { return 7; }
      let mut i = 0;
      while i < 3 {
        if d.samples[i] != s8[i] { return 8; }
        i += 1;
      }
    },
    Err(_) => { return 9; },
  }
  // 24-bit: v << 8, round trip exact for low-24-zero samples.
  let s24: Array[i32] = [0x12345600, -2147483647 - 1];
  match wav.read(wav.write(8000, 1, 24, s24)) {
    Ok(d) => {
      if d.bits != 24 || d.samples.len() != 2 { return 10; }
      if d.samples[0] != s24[0] || d.samples[1] != s24[1] { return 11; }
    },
    Err(_) => { return 12; },
  }
  // 32-bit: identity for every value.
  let s32: Array[i32] = [2147483647, -2147483647 - 1, 0x01020304, -1];
  match wav.read(wav.write(8000, 1, 32, s32)) {
    Ok(d) => {
      if d.bits != 32 { return 13; }
      let mut i = 0;
      while i < 4 {
        if d.samples[i] != s32[i] { return 14; }
        i += 1;
      }
    },
    Err(_) => { return 15; },
  }
  // STRICTNESS: not a riff, and too short to even carry the header —
  // each a positioned WavErr, never a trap.
  match wav.read("nope".intoBytes()) {
    Ok(_) => { return 16; },
    Err(e) => {
      if e.msg != "not a riff file" || e.pos != 0 { return 17; }
    },
  }
  let mut short = Bytes.new();
  let mut i = 0;
  while i < 8 {
    short.push(0x52);
    i += 1;
  }
  match wav.read(short) {
    Ok(_) => { return 18; },
    Err(_) => {},
  }
  // Churn: 100 write/read rounds stay leak-free.
  let mut r = 0;
  while r < 100 {
    match wav.read(wav.write(8000, 2, 16, samples)) {
      Ok(_) => {},
      Err(_) => { return 19; },
    }
    r += 1;
  }
  0
}
`, "", 0],

  // std/clock's law: instants compare only through the helpers and the
  // span is the exact f64 difference (reversed pairs negate exactly, a
  // span against itself is zero); the monotonic clock never answers a
  // negative span; the wall view stamps through std/time with the
  // millisecond fraction rendered only when nonzero — and a module that
  // reads the clock rides the host's built-in rho_clock pair (this
  // probe instantiates with it, exactly what `rho run` supplies).
  ["std-law/clock-instant-wall", "STDDEP " + `import "std/clock";
import "std/time";

fn main() -> i32 {
  // THE INSTANT LAW: readings in hand from atMs, compared only through
  // the helpers; the difference is exact both ways.
  let a = clock.atMs(1000.0);
  let b = clock.atMs(2500.0);
  if a.betweenMs(b) != 1500.0 { return 1; }
  if b.betweenMs(a) != -1500.0 { return 2; }
  if a.betweenMs(b) + b.betweenMs(a) != 0.0 { return 3; }
  if a.betweenMs(a) != 0.0 { return 4; }
  // The host's monotonic clock: a later reading is never earlier;
  // sinceMs reads the clock once and subtracts.
  let t0 = clock.now();
  let t1 = clock.now();
  if t0.betweenMs(t1) < 0.0 { return 5; }
  if t0.sinceMs() < 0.0 { return 6; }
  // since answers a canonical Duration, never negative.
  let d = t0.since();
  if d.seconds < 0 { return 7; }
  // toDuration splits whole seconds from milliseconds.
  let td = clock.toDuration(1500.0);
  if td.seconds != 1 || td.nanos != 500000000 { return 8; }
  // THE WALL VIEW: whole milliseconds since the epoch; the stamp is the
  // std/time formatter's answer for that instant, fraction only when
  // nonzero — and it parses back to the same moment.
  let now = clock.epochMs();
  if now < 1600000000000 { return 9; }
  if clock.epochRfc3339(0) != "1970-01-01T00:00:00Z" { return 10; }
  if clock.epochRfc3339(1600000000123) != "2020-09-13T12:26:40.123Z" { return 11; }
  if clock.epochRfc3339(1600000000000) != "2020-09-13T12:26:40Z" { return 12; }
  match time.parseRfc3339(clock.epochRfc3339(now)) {
    Ok(t) => {
      let frac = now % 1000;
      if t.0 != now / 1000 || t.1 != frac as i32 { return 13; }
    },
    Err(_) => { return 14; },
  }
  // nowRfc3339 is the wall reading of now: parsing it back lands within
  // two seconds of the epoch reading taken beside it (a wall clock may
  // step; the margin only absorbs the read boundary).
  match time.parseRfc3339(clock.nowRfc3339()) {
    Ok(t) => {
      let diff = t.0 - now / 1000;
      if diff < -2 || diff > 2 { return 15; }
    },
    Err(_) => { return 16; },
  }
  0
}
`, "", 0],

  // std/bench's measurement law: `bench` runs five batches of exactly
  // `iters` calls each (a counting body proves the call shape, not a
  // timing), benchBatches spells the batch count, counts below 1 run as
  // 1, every span is >= 0 with minMs <= medianMs <= totalMs, nsPerOp is
  // the documented ms * 1e6 / iters recompute, and summarize renders
  // the one plain line naming the counts (a display helper, never a
  // wall number). A module that benchmarks rides the host clock exactly
  // like std/clock.
  ["std-law/bench-span-order", "STDDEP " + `import "std/bench";

fn main() -> i32 {
  // THE CALL-COUNT LAW: five default batches, exactly iters calls each.
  let mut calls = 0;
  let body = fn() -> unit { calls += 1; };
  let r = bench.bench("probe", 20, body);
  if calls != 100 { return 1; }
  if r.batches != 5 || r.iters != 20 || r.name != "probe" { return 2; }
  // THE SPAN LAWS: every span >= 0, the minimum never above the lower
  // median, the total carrying every batch.
  if r.minMs < 0.0 || r.medianMs < 0.0 || r.totalMs < 0.0 { return 3; }
  if r.minMs > r.medianMs { return 4; }
  if r.totalMs < r.medianMs { return 5; }
  // nsPerOp: the documented scaling, recomputed bit-exactly.
  if r.nsPerOpMin() != r.minMs * 1000000.0 / 20.0 { return 6; }
  if r.nsPerOpMedian() != r.medianMs * 1000000.0 / 20.0 { return 7; }
  // benchBatches spells the batch count: 3 x 7 = 21 calls.
  let mut calls2 = 0;
  let body2 = fn() -> unit { calls2 += 1; };
  let r2 = bench.benchBatches("batched", 3, 7, body2);
  if calls2 != 21 || r2.batches != 3 || r2.iters != 7 { return 8; }
  // Counts below 1 run as 1 — one batch of one call.
  let mut calls3 = 0;
  let body3 = fn() -> unit { calls3 += 1; };
  let r3 = bench.benchBatches("coerced", 0, 0, body3);
  if calls3 != 1 || r3.batches != 1 || r3.iters != 1 { return 9; }
  // summarize renders one plain line naming the counts (the spans are
  // the machine's; the prefix is not).
  let line = r.summarize();
  let pre = "probe: batches=5 iters=20 min=";
  let cs = line.chars();
  let pcs = pre.chars();
  if cs.len() < pcs.len() { return 10; }
  let mut i = 0;
  while i < pcs.len() {
    if cs[i] != pcs[i] { return 11; }
    i += 1;
  }
  0
}
`, "", 0],

  // std/simd/raw's module-spelling law: the same one-instruction lanes the
  // method spellings carry, driven through the raw module's free functions
  // (the implementation escape hatch the SIMD family demoted the mnemonics
  // to) — splat is the only constructor, the arithmetic is per-lane exact,
  // bitwise and/or/xor are bitwise, and the window loads/stores over
  // Array[f32]/Array[i32] and Bytes move whole 4-lane windows (the
  // checked forms trap, the raw module's spellings included). A V128 stays
  // a pure value: locals, parameters and returns, never the heap.
  ["std-law/simd-module-spellings", "STDDEP " + `import "std/simd/raw";

fn main() -> i32 {
  // Splat is the only scalar-to-vector constructor; the lane reads are
  // the immediate-index methods.
  let a = raw.i32x4Splat(10);
  let b = raw.i32x4Splat(3);
  let sum = raw.i32x4Add(a, b);
  if sum.i32x4ExtractLane(0) != 13 || sum.i32x4ExtractLane(3) != 13 { return 1; }
  let prod = raw.i32x4Mul(a, b);
  if prod.i32x4ExtractLane(1) != 30 { return 2; }
  let dif = raw.i32x4Sub(a, b);
  if dif.i32x4ExtractLane(2) != 7 { return 3; }
  // Bitwise lanes.
  let m = raw.i32x4Splat(0xF0F0);
  let n = raw.i32x4Splat(0x0FF0);
  if raw.i32x4And(m, n).i32x4ExtractLane(0) != 0x00F0 { return 4; }
  if raw.i32x4Or(m, n).i32x4ExtractLane(0) != 0xFFF0 { return 5; }
  if raw.i32x4Xor(m, n).i32x4ExtractLane(0) != 0xFF00 { return 6; }
  // f32 lanes: exact through toBits (no float equality in the check).
  let x = raw.f32x4Splat(2.0);
  let y = raw.f32x4Splat(0.5);
  let q = raw.f32x4Div(x, y);
  if (q.f32x4ExtractLane(0) as i32) != 4 { return 7; }
  let r = raw.f32x4Sqrt(raw.f32x4Splat(16.0));
  if (r.f32x4ExtractLane(1) as i32) != 4 { return 8; }
  let neg = raw.f32x4Neg(raw.f32x4Splat(1.5));
  if (neg.f32x4ExtractLane(2) as i32) != -1 { return 9; }
  // The window spellings over an Array[i32]: store, load back.
  let mut xs: Array[i32] = Array.new();
  let mut i = 0;
  while i < 8 {
    xs.push(i);
    i += 1;
  }
  raw.storeI32x4(xs, 4, raw.i32x4Splat(99));
  let back = raw.loadI32x4(xs, 4);
  if back.i32x4ExtractLane(0) != 99 || xs[4] != 99 || xs[7] != 99 { return 10; }
  if xs[3] != 3 || xs.get(3) != 3 { return 11; }
  // The Bytes windows at a byte index (unaligned lands fine).
  let mut bs = Bytes.new();
  let mut k = 0;
  while k < 24 {
    bs.push(0);
    k += 1;
  }
  raw.storeBytesI32x4(bs, 4, raw.i32x4Splat(7));
  let bb = raw.loadBytesI32x4(bs, 4);
  if bb.i32x4ExtractLane(1) != 7 { return 12; }
  if bs[4] != 7 || bs[5] != 0 || bs[8] != 7 || bs[12] != 7 || bs[16] != 7 || bs[20] != 0 { return 13; }
  0
}
`, "", 0],

  ["toml/manifest-dependencies", "PROJECT toml", TOML_OUT.join("\n") + "\n", 0],
];

