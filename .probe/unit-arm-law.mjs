// Verify the checker's law: in a non-unit match, an arm body that COMPLETES
// with unit type must be rejected; only always-returning bodies are exempt.
import { check } from "../packages/compiler/dist/src/index.js";

const cases = [
  ["completing unit arm + string arm", `fn f(n: i32) -> string {\n  match n {\n    1 => { println("x"); }\n    _ => "y"\n  }\n}\n`],
  ["all completing unit arms, string fn", `fn f(n: i32) -> string {\n  match n {\n    1 => { println("x"); }\n    _ => { println("y"); }\n  }\n}\n`],
  ["always-returning arms (pick shape)", `fn f(n: i32) -> string {\n  match n {\n    1 => { return "a"; }\n    _ => { return "b"; }\n  }\n}\n`],
  ["mixed: returning + value arm", `fn f(n: i32) -> string {\n  match n {\n    1 => { return "a"; }\n    _ => "b"\n  }\n}\n`],
];
for (const [label, src] of cases) {
  const r = check(src);
  console.log(`${label}: ${r.ok ? "ACCEPT" : "reject — " + (r.diagnostics[0]?.message ?? "?")}`);
}
