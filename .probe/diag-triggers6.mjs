// Sixth batch: generic impl / runaway instantiation messages.
import { check } from "../packages/compiler/dist/src/index.js";

const snippets = {
  inherent_generic_impl_own_tp:
    "trait Get { fn get(self) -> i32; } struct Box[T] { v: T } impl Box[T] { fn get[U](self) -> i32 { self.v } } fn main() { let b = Box[i32] { v: 1 }; let g = b.get(); }",
  inherent_impl_wrong_arg:
    "struct Box[T] { v: T } impl Box[i32] { fn get(self) -> i32 { self.v } } fn main() {}",
  inherent_impl_wrong_arity:
    "struct Box[T] { v: T } impl Box[i32, string] { fn get(self) -> i32 { 1 } } fn main() {}",
  runaway_depth:
    "struct P[T] { a: T, b: T } fn w[T](x: T) -> i32 { w(P { a: x, b: x }) } fn main() -> i32 { w(1) }",
  runaway_name:
    "struct P[A, B, C, D] { a: A, b: B, c: C, d: D } fn w[T](x: T) -> i32 { w(P { a: x, b: x, c: x, d: x }) } fn main() -> i32 { w(1) }",
};
for (const [k, src] of Object.entries(snippets)) {
  const r = check(src);
  const msgs = r.diagnostics.map((d) => `${d.severity[0]} ${d.message}`).join(" || ");
  console.log(k.padEnd(30), "->", msgs.slice(0, 220) || "(none)");
}
