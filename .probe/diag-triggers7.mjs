// Seventh batch: match/pattern messages for match.test.ts.
import { check } from "../packages/compiler/dist/src/index.js";

const wrap = (body) => `fn main() {\n${body}\n}`;
const snippets = {
  payload_pattern_bare: wrap("enum E { Has(i32), U } fn main() { match E::Has(1) { Has => (), _ => () } }"),
  payload_pattern_qualified: wrap("enum E { Has(i32), U } fn main() { match E::Has(1) { E::Has => (), _ => () } }"),
  pat_refers_struct: "struct P { x: i32 } struct Q { y: i32 } fn main() { let q = Q { y: 1 }; match q { P { x } => (), _ => () } }",
  pat_unknown_struct: "struct P { x: i32 } fn main() { let p = P { x: 1 }; match p { Missing { x } => (), _ => () } }",
  pat_extra_field: "struct P { x: i32 } fn main() { let p = P { x: 1 }; match p { P { z } => (), _ => () } }",
  pat_missing_fields: "struct P { x: i32, y: i32 } fn main() { let p = P { x: 1, y: 2 }; match p { P { x } => (), _ => () } }",
  pat_dup_field: "struct P { x: i32 } fn main() { let p = P { x: 1 }; match p { P { x, x } => (), _ => () } }",
  guard_not_bool: wrap("match 1 { 1 if 5 => (), _ => () }"),
  scrutinee_array: wrap("match array_new[i32]() { _ => () }"),
  orpattern_only_bound:
    "enum E { A(i32), B } fn main() { match E::A(1) { E::A(x) | E::B => (), _ => () } }",
  pat_float_on_int: wrap("match 5 { 1.0 => (), _ => () }"),
  pat_char_on_int: wrap("match 5 { 'a' => (), _ => () }"),
  range_over_char_int_ends: wrap("match 'a' { 1..3 => (), _ => () }"),
  range_char_bad_ends: wrap("match 'a' { 'a'..1 => (), _ => () }"),
  range_int_char_ends: wrap("match 5 { 'a'..'z' => (), _ => () }"),
  range_str: wrap('match "s" { "a".."b" => (), _ => () }'),
  range_float_ends: wrap("match 5 { 1.0..2.0 => (), _ => () }"),
  variant_pat_on_wrong_enum:
    "enum E1 { A } enum E2 { B(i32) } fn main() { match E1::A { E2::B(x) => (), _ => () } }",
};
for (const [k, src] of Object.entries(snippets)) {
  const r = check(src);
  const msgs = r.diagnostics.map((d) => `${d.severity[0]} ${d.message}`).join(" || ");
  console.log(k.padEnd(28), "->", msgs || "(none)");
}
