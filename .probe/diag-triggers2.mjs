// Second batch of checker trigger verification.
import { check } from "../packages/compiler/dist/src/index.js";

const wrap = (body) => `fn main() {\n${body}\n}`;
const snippets = {
  generic_arg_shape:
    "fn first[T](xs: Array[T]) -> T { xs[0] } fn main() { let x = first(5); }",
  generic_arg_instantiation:
    "struct Pair[T] { a: T, b: T } struct Circle { r: i32 } fn f(p: Pair[i32]) -> i32 { p.a } fn main() { let c = Circle { r: 1 }; let x = f(c); }",
  weak_typeargs_2: wrap("let x: weak[i32, i32] = weak_new[array[i32]](array_new[i32]());"),
  int_suffix_hex: wrap("let x = 0xFFf32;"),
  int_suffix_hex2: wrap("let x = 0xf32;"),
  tp_field_access: "struct S { x: i32 } fn f[T](x: T) -> i32 { x.x } fn main() { let s = S { x: 1 }; let r = f(s); }",
  tp_method_call: "trait Draw { fn draw(self) -> i32; } fn f[T](x: T) -> i32 { x.draw() } fn main() {}",
  generic_impl_method_tp:
    "trait Get { fn get(self) -> i32; } struct S { n: i32 } impl Get for S { fn get[U](self) -> i32 { self.n } } fn main() {}",
  impl_generic_needs_params: "trait Get { fn get(self) -> i32; } struct Box[T] { v: T } impl Get for Box { fn get(self) -> i32 { 1 } } fn main() {}",
  method_arity:
    "struct S { n: i32 } impl S { fn set(self, v: i32) -> i32 { v } } fn main() { let s = S { n: 1 }; let x = s.set(1, 2); }",
  variant_take_no_payload: "enum E { A, Has(i32) } fn main() { let x = E::A(5); }",
  variant_ambiguous_ctor:
    "enum C1 { Blue } enum C2 { Blue } fn main() { let c = Blue(); }",
  variant_ambiguous_pat:
    "enum C1 { Blue } enum C2 { Blue } fn main() { match C1::Blue { Blue => (), _ => () } }",
  unknown_generic_type: "struct P[T] { x: T } fn f[T](p: P[T]) -> i32 { let q: T[i32]; 0 } fn main() {}",
  unknown_type_param: "fn f(x: Missing) -> i32 { 0 } fn main() {}",
  q_on_non_result_fn:
    "fn may() -> Result[i32, string] { Result::Ok(1) } fn main() -> i32 { let x = may()?; 0 }",
  struct_infer_not_determined:
    "struct P[T] { x: i32 } fn main() { let p = P { x: 1 }; }",
  enum_unknown_variant_qualified: "enum E { A } enum F { B } fn main() { let x = F::C; }",
  struct_pattern_unknown_scrut:
    "struct S { x: i32 } fn main() { match S { x: i32 } { S { x } => (), _ => () } }",
  res_variant_qualified: wrap("let x = Result::Err(\"boom\");"),
  fn_reserved_main: "fn main2() {} fn main() {}",
  reserved_names: "fn print() {} fn main() {}",
  str_len_2: wrap("str_len(\"a\", \"b\");"),
  bytes_get_2b: wrap("let b = bytes_new(); bytes_get(b, 1, 2);"),
};
for (const [k, src] of Object.entries(snippets)) {
  const r = check(src);
  const msgs = r.diagnostics.map((d) => `${d.severity[0]} ${d.message}`).join(" || ");
  console.log(k.padEnd(30), "->", msgs || "(none)");
}
