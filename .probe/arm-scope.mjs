// Probe: cross-arm pattern-binding scope leakage in the lowerer.
// The recursive buildArm kept arm i's scope pushed while arm i+1 lowered, so
// a name bound by an earlier arm shadowed an outer variable in a later arm.
// Checker semantics: each arm's bindings are scoped to that arm only, so the
// wildcard arm's `x` is the OUTER x (5), not arm 1's binding (the scrutinee).
// Old lowerer: f(0) read arm 1's binding -> 0*10+9 = 9.
// Fixed lowerer: f(0) reads the outer x -> 5*10+9 = 59.
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

const src = `fn f(n: i32) -> i32 {
  let x = 5;
  match n {
    1 => 100,
    x if x > 2 => x,
    _ => x,
  }
}
fn main() -> i32 { f(0) * 10 + f(9) }
`;
const c = compile(src);
if (!c.ok) {
  console.log("COMPILE-REJECT: " + (c.diagnostics[0]?.message ?? "?"));
} else {
  const inst = await instantiateRho(c.wasm.slice(), () => {});
  const v = inst.exports.main();
  console.log("main() = " + v + "  (checker semantics expect 59; leaked binding gave 9)");
}
