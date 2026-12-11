// Fifth batch: last hard-to-reach checker messages.
import { check } from "../packages/compiler/dist/src/index.js";

const snippets = {
  instantiation_scrutinee_prim2:
    "struct P[T] { x: T } fn f[T](p: P[T]) -> T { p.x } fn main() { let v = f(5); }",
  generic_impl_own_tp2:
    "trait Get { fn get(self) -> i32; } struct Box[T] { v: T } impl Get for Box[T] { fn get[U](self) -> i32 { 1 } } fn main() { let b = Box[i32] { v: 1 }; let g = b.get(); }",
  impl_arg_not_param:
    "trait Get { fn get(self) -> i32; } struct Box[T] { v: T } impl Get for Box[S] { fn get(self) -> i32 { 1 } } fn main() {}",
  impl_wrong_arity:
    "trait Get { fn get(self) -> i32; } struct Box[T] { v: T } impl Get for Box[string, i32] { fn get(self) -> i32 { 1 } } fn main() {}",
};
for (const [k, src] of Object.entries(snippets)) {
  const r = check(src);
  const msgs = r.diagnostics.map((d) => `${d.severity[0]} ${d.message}`).join(" || ");
  console.log(k.padEnd(30), "->", msgs || "(none)");
}
