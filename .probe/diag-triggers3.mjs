// Third batch of checker trigger verification.
import { check } from "../packages/compiler/dist/src/index.js";

const wrap = (body) => `fn main() {\n${body}\n}`;
const snippets = {
  int_f32_suffix_hex: wrap("let x = 0xF_f32;"),
  int_f64_suffix_hex: wrap("let x = 0xF_f64;"),
  struct_field_unknown: "struct S { x: Missing } fn main() {}",
  generic_enum_variant_ambig:
    "enum E[T] { One(T), Two } fn f(e: E[i32]) -> i32 { 0 } fn main() { let x = Two; }",
  tp_method_unbounded:
    "trait Draw { fn draw(self) -> i32; } struct S { n: i32 } impl Draw for S { fn draw(self) -> i32 { self.n } } fn f[T: Draw](x: T) -> i32 { x.draw() } fn main() { let r = f(5); }",
  tp_method_no_impl:
    "trait Draw { fn draw(self) -> i32; } struct S { n: i32 } fn f[T: Draw](x: T) -> i32 { x.draw() } fn main() { let s = S { n: 1 }; let r = f(s); }",
  struct_pat_on_prim:
    "struct S { x: i32 } fn main() { match 5 { S { x } => (), _ => () } }",
  generic_impl_own_tp:
    "trait Get { fn get(self) -> i32; } struct Box[T] { v: T } impl Get for Box[T] { fn get[U](self) -> i32 { 1 } } fn main() {}",
  unknown_generic_type_annot: "fn f(x: Missing[i32]) -> i32 { 0 } fn main() {}",
  generic_struct_bad_scrutinee:
    "struct P[T] { x: T } struct Q { y: i32 } fn f(p: P[i32]) -> i32 { p.x } fn main() { let q = Q { y: 1 }; let v = f(q); }",
};
for (const [k, src] of Object.entries(snippets)) {
  const r = check(src);
  const msgs = r.diagnostics.map((d) => `${d.severity[0]} ${d.message}`).join(" || ");
  console.log(k.padEnd(30), "->", msgs || "(none)");
}
