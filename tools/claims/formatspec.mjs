// The format-spec knobs the core probe's battery does not carry: the
// alignment letters (`<` forced left, `>` forced right, `^` center with
// the need/2 split), the grouping comma (after the sign, and behind a
// radix on a byte), the radix prefix (`#x`/`#X`, composed with the
// zero-fill `0#8x`), the scientific form (`e`/`E` with and without a
// precision, the shortest round-trip digits), the dynamic width (a
// `${expr}` knob any i32 expression evaluates at run time, so one
// template pads differently per call), and the non-number widths (a
// `bool` and a `char` left-align like strings). Every refusal the grammar
// names at its site: an unknown letter, an empty spec, a radix on a
// float, a `+` on a `bool`, a dynamic width whose expression is not i32.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const formatspec = [
  // The alignment letters: `<` and `>` force the pad to the named side,
  // `^` splits it need/2 left and the rest right — all over the fixed
  // float form behind a precision.
  ['interp/spec-alignments', 'fn main() -> i32 {\n  let v = 3.14159;\n  if "${v:<8.2}" != "3.14    " {\n    return 1;\n  }\n  if "${v:>8.2}" != "    3.14" {\n    return 2;\n  }\n  if "${v:^8.2}" != "  3.14  " {\n    return 3;\n  }\n  println("align ok");\n  return 0;\n}\n', "align ok\n", 0],

  // The grouping comma: every three digits after the sign (`:,d` and the
  // bare `:,` on a negative), and behind a radix — a byte's binary form
  // groups to `11,001,000`.
  ['interp/spec-grouping', 'fn main() -> i32 {\n  let n = 1234567;\n  if "${n:,d}" != "1,234,567" {\n    return 1;\n  }\n  let neg = -1234567;\n  if "${neg:,}" != "-1,234,567" {\n    return 2;\n  }\n  let b: byte = 200;\n  if "${b:,b}" != "11,001,000" {\n    return 3;\n  }\n  println("group ok");\n  return 0;\n}\n', "group ok\n", 0],

  // The radix prefix: `#x`/`#X` spell `0x`/`0X`, and the composed
  // `0#8x` puts the zero-fill behind the prefix — `0x0000ff`.
  ['interp/spec-radix-prefix', 'fn main() -> i32 {\n  let x = 255;\n  if "${x:#x}" != "0xff" {\n    return 1;\n  }\n  if "${x:#X}" != "0XFF" {\n    return 2;\n  }\n  if "${x:0#8x}" != "0x0000ff" {\n    return 3;\n  }\n  println("prefix ok");\n  return 0;\n}\n', "prefix ok\n", 0],

  // The scientific form: a precision fixes the digits after the point
  // (`12345.678:.2e` is `1.23e4`), no precision answers the shortest
  // round-trip digits (`1e21:e` is `1e21`), `:E` upper-cases the letter,
  // and the binary truth keeps its snapped digits (`9.95:.1e` is
  // `9.9e0`).
  ['interp/spec-scientific', 'fn main() -> i32 {\n  let d = 12345.678;\n  if "${d:.2e}" != "1.23e4" {\n    return 1;\n  }\n  let big = 1e21;\n  if "${big:e}" != "1e21" {\n    return 2;\n  }\n  if "${big:E}" != "1E21" {\n    return 3;\n  }\n  let f = 9.95;\n  if "${f:.1e}" != "9.9e0" {\n    return 4;\n  }\n  println("sci ok");\n  return 0;\n}\n', "sci ok\n", 0],

  // The dynamic width: a `${expr}` knob (any i32 expression) evaluates at
  // run time, so the one template pads differently per call — width 6
  // pads `42` to four spaces, width 2 leaves it, width 1 leaves a
  // five-digit value unpadded.
  ['interp/spec-dynamic-width', 'fn field(w: i32, v: i32) -> i32 {\n  let s = "${v:${w}}";\n  return s.len() * 100 + v;\n}\nfn main() -> i32 {\n  let a = field(6, 42);\n  let b = field(2, 42);\n  let c = field(1, 12345);\n  return a * 10000 + b * 100 + c;\n}\n', "", 6457045],

  // The non-number widths: a `bool` and a `char` left-align (pad right)
  // like strings — the alignment defaults read the value's family, and a
  // char counts as one character.
  ['interp/spec-bool-char-width', 'fn main() -> i32 {\n  let t = true;\n  if "${t:6}" != "true  " {\n    return 1;\n  }\n  let c = \'x\';\n  if "${c:4}" != "x   " {\n    return 2;\n  }\n  println("bc ok");\n  return 0;\n}\n', "bc ok\n", 0],

  // E0100: an unknown letter refuses, naming the character.
  ['interp/spec-unknown-letter-reject', 'fn main() -> i32 {\n  let x = 5;\n  let s = "${x:z}";\n  return 0;\n}\n', "DIAG", { message: "unknown format spec character 'z'" }],

  // E0100: an empty spec (a colon with nothing after it) refuses.
  ['interp/spec-empty-reject', 'fn main() -> i32 {\n  let x = 5;\n  let s = "${x:}";\n  return 0;\n}\n', "DIAG", { message: "empty format spec after ':'" }],

  // E0208: a radix spec on a float refuses, naming the integer-only
  // family and the found type.
  ['interp/spec-radix-f64-reject', 'fn main() -> i32 {\n  let v = 1.5;\n  let s = "${v:x}";\n  return 0;\n}\n', "DIAG", { message: "radix spec 'x' applies to integers" }],

  // E0208: a `+` on a `bool` refuses — only a width and an alignment
  // apply.
  ['interp/spec-plus-bool-reject', 'fn main() -> i32 {\n  let t = true;\n  let s = "${t:+}";\n  return 0;\n}\n', "DIAG", { message: "format spec '+' does not apply to 'bool'; only a width and an alignment do" }],

  // E0208: a dynamic width whose expression is not i32 refuses.
  ['interp/spec-dynwidth-not-i32-reject', 'fn main() -> i32 {\n  let v = 1.5;\n  let s = "${42:${v}}";\n  return 0;\n}\n', "DIAG", { message: "a dynamic format-spec width must be i32, found 'f64'" }],
];
