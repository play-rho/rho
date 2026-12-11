// Dump the IR + RC instrumentation for the mutual weak cycle, to see where the
// weak count is (not) bumped when the weak is read out of b.a.
import { check } from "../packages/compiler/dist/src/index.js";
import { lowerModule } from "../packages/compiler/dist/src/lower.js";
import { insertRc } from "../packages/compiler/dist/src/rc.js";

const src = `
  struct A { b: Option[weak[B]] }
  struct B { a: Option[weak[A]] }
  fn main() -> i32 {
    let mut a = A { b: None };
    let mut b = B { a: Some(weak_new(a)) };
    a.b = Some(weak_new(b));
    let w = match b.a { Some(x) => x, None => weak_new(A { b: None }) };
    a = A { b: None };
    b = B { a: None };
    return match weak_upgrade(w) { Some(v) => 1, None => 0 };
  }
`;
const res = check(src);
if (!res.ok) {
  console.log("check failed:", res.diagnostics.map((d) => d.message));
  process.exit(0);
}
const lowered = lowerModule(res);
const rc = insertRc(lowered);
const main = rc.funcs.find((f) => f.name === "main");
const short = (t) => {
  if (!t) return "?";
  if (t.kind === "weak") return `weak[${short(t.inner)}]`;
  if (t.kind === "struct") return t.def?.name ?? "struct";
  if (t.kind === "enum") return t.def?.name ?? "enum";
  return t.kind;
};
console.log("locals of main:");
main.locals.forEach((l, i) => console.log(`  ${i}: ${short(l.type)} heap=${l.heap}`));
console.log("\ninstructions:");
main.instrs.forEach((ins, i) => console.log(`  ${String(i).padStart(3)} ${JSON.stringify(ins)}`));
