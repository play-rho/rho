// Probe: which declaration does the CHECKER bind a later arm's name to?
// Arm 1 binds `x` as i32 (scrutinee); the wildcard arm's `x` is either
// arm 1's binding (i32 — compiles) or the outer struct (type error).
import { compile } from "../packages/compiler/dist/src/index.js";

const src = `struct S { v: i32 }
fn f(n: i32) -> i32 {
  let x = S { v: 7 };
  match n {
    100 => x.v,
    x => x + 1,
    _ => x,
  }
}
fn main() -> i32 { f(9) }
`;
const c = compile(src);
if (!c.ok) {
  console.log("COMPILE-REJECT: " + (c.diagnostics[0]?.message ?? "?"));
} else {
  console.log("compiled — wildcard x resolved to arm 1's i32 binding (checker leaks)");
}
