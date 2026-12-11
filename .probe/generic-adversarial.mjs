// Adversarial generic probes beyond the agent's own tests.
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

const cases = [
  ["generic-i64-infer", 'fn biggest[T](a: T, b: T) -> T {\n  if a == b {\n    return a;\n  }\n  return b;\n}\nfn main() -> i64 {\n  return biggest(5i64, 9i64);\n}\n', 9n],
  ["generic-enum-match-multipayload", 'enum Shape[T] {\n  Pt(T, T),\n  Named(T)\n}\nfn main() -> i32 {\n  let s: Shape[i32] = Shape::Pt(3, 4);\n  match s {\n    Shape::Pt(a, b) => {\n      return a * 10 + b;\n    }\n    Shape::Named(_) => {\n      return 0;\n    }\n  }\n}\n', 34],
  ["generic-map-value", 'struct Box2[T] {\n  v: T\n}\nfn main() -> i32 {\n  let m: Map[string, i32] = map_new();\n  m.set("k", 7);\n  match m.get("k") {\n    Option::Some(v) => {\n      return v;\n    }\n    Option::None => {\n      return 0;\n    }\n  }\n}\n', 7],
  ["generic-recursive-depth", 'fn grow[T](x: T) -> T {\n  return grow(grow(x)); // self-recursion: same T, same instantiation — legal, traps at runtime like while(true)\n}\nfn main() -> i32 {\n  return 0;\n}\n', 0],
  ["generic-nested-pair-tree", 'struct Pair[A, B] {\n  l: A,\n  r: B\n}\nenum Tree[T] {\n  Leaf(T),\n  Node(Tree[T], T)\n}\nfn sum(t: Tree[i32]) -> i32 {\n  match t {\n    Tree::Leaf(v) => {\n      return v;\n    }\n    Tree::Node(left, v) => {\n      return v + sum(left);\n    }\n  }\n}\nfn main() -> i32 {\n  let t: Tree[i32] = Tree::Node(Tree::Node(Tree::Leaf(1), 2), 3);\n  let p: Pair[i32, string] = Pair {\n    l: sum(t),\n    r: "xy"\n  };\n  return p.l + p.r.len(); // 6 + 2\n}\n', 8],
];

let ok = 0, bad = 0;
for (const [name, src, want] of cases) {
  const c = compile(src);
  if (want === "COMPILE-REJECT") {
    if (!c.ok) { ok++; console.log("OK  " + name + " rejected: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 70) : "?")); }
    else { bad++; console.log("BAD " + name + " — should have been rejected"); }
    continue;
  }
  if (!c.ok) { bad++; console.log("BAD " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 80) : "?")); continue; }
  try {
    const i = await instantiateRho(c.wasm.slice(), () => {});
    const r = i.exports.main();
    const live = i.exports.__rho_live_objects();
    if (String(r) === String(want) && live === 0) { ok++; console.log("OK  " + name + " -> " + r); }
    else { bad++; console.log("BAD " + name + " -> " + r + " live=" + live + " (want " + want + ")"); }
  } catch (e) { bad++; console.log("BAD " + name + " runtime: " + String(e).slice(0, 90)); }
}
console.log("ok=" + ok + " bad=" + bad);
