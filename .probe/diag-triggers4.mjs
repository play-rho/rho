// Fourth batch: remaining hard-to-reach checker messages.
import { check } from "../packages/compiler/dist/src/index.js";

const wrap = (body) => `fn main() {\n${body}\n}`;
const snippets = {
  instantiation_scrutinee_prim:
    "struct P[T] { x: T } fn f(p: P[i32]) -> i32 { p.x } fn main() { let v = f(5); }",
  bare_variant_ctor:
    "enum E[T] { One(T), Two } fn f(e: E[i32]) -> i32 { 0 } fn g(e: E[string]) -> i32 { 0 } fn main() { let x = One(5); }",
  tp_no_bound_method:
    "trait Draw { fn draw(self) -> i32; } struct S { n: i32 } impl Draw for S { fn draw(self) -> i32 { self.n } } fn f[T](x: T) -> i32 { x.draw() } fn main() { let s = S { n: 1 }; let r = f(s); }",
  generic_fn_unknown_type: "fn f[T](x: Missing) -> i32 { 0 } fn main() {}",
  generic_impl_generic_target: "trait Get { fn get(self) -> i32; } struct Box[T] { v: T } impl Get for Box[string] { fn get(self) -> i32 { 1 } } fn main() {}",
  method_value_builtin: wrap("let a = array_new[i32](); let f = a.len;"),
  enum_generic_two_ambig:
    "enum E[T] { One(T), Two } fn main() { let a: E[i32] = E::Two; let b: E[string] = E::Two; let c = One(5); }",
};
for (const [k, src] of Object.entries(snippets)) {
  const r = check(src);
  const msgs = r.diagnostics.map((d) => `${d.severity[0]} ${d.message}`).join(" || ");
  console.log(k.padEnd(30), "->", msgs || "(none)");
}
