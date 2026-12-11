// Round 5: parser depth limit, user-None shadowing, LSP go-to-definition, relative-path check output.
import { compile, checkProject } from "../packages/compiler/dist/src/index.js";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

// 1. Nesting depth limit: deep expression is a normal compile error, not a RangeError.
{
  const deep = "fn main() -> i32 {\n  return " + "(".repeat(5000) + "1" + ")".repeat(5000) + ";\n}\n";
  let outcome;
  try {
    const c = compile(deep);
    outcome = c.ok ? "COMPILED" : "diagnostic: " + c.diagnostics[0].message.slice(0, 90);
  } catch (e) {
    outcome = "THREW: " + String(e).slice(0, 90);
  }
  console.log((outcome.startsWith("diagnostic") ? "OK   " : "FAIL ") + "depth/parser nesting limit — " + outcome);
}

// 2. User enum with its own None variant: does bare `None` resolve to Option elsewhere?
{
  // a) module with a struct field of Option type AND a user enum WITHOUT None:
  const srcA = `enum Color {\n  Red,\n  Green,\n}\nstruct Holder {\n  o: Option[i32],\n  c: Color,\n}\nfn main() -> i32 {\n  let h = Holder { o: None, c: Color::Red };\n  return match h.o { Some(v) => v, None => 9 };\n}\n`;
  const cA = compile(srcA);
  console.log((cA.ok ? "OK   " : "FAIL ") + "none/bare None with Option field + user enum (no None variant) — " + (cA.ok ? "compiles" : cA.diagnostics[0].message.slice(0, 80)));
  // b) user enum WITH a None variant: bare None means the user's variant where in scope;
  //    Option's None is still reachable qualified or... check both behaviors.
  const srcB = `enum Shape {\n  None,\n  Dot,\n}\nfn main() -> i32 {\n  let s = Shape::None;\n  match s {\n    Shape::None => {},\n    Shape::Dot => {},\n  }\n  let o: Option[i32] = None;\n  return match o { Some(v) => v, None => 5 };\n}\n`;
  const cB = compile(srcB);
  console.log((cB.ok ? "OK   " : "NOTE ") + "none/user enum WITH None variant + Option None — " + (cB.ok ? "both compile" : cB.diagnostics[0].message.slice(0, 100)));
  // c) unqualified None in a match against a user enum's variant:
  const srcC = `enum Shape {\n  None,\n  Dot,\n}\nfn main() -> i32 {\n  let s = Shape::None;\n  match s {\n    None => { return 1; }\n    Dot => { return 2; }\n  }\n}\n`;
  const cC = compile(srcC);
  console.log((cC.ok ? "OK   " : "NOTE ") + "none/unqualified None matches user variant — " + (cC.ok ? "compiles (shadows)" : cC.diagnostics[0].message.slice(0, 100)));
}

// 3. LSP go-to-definition crosses imports — look at handlers for a definition handler.
{
  const h = readFileSync(new URL("../packages/lsp/src/handlers.ts", import.meta.url), "utf8");
  console.log((/textDocument\/definition/.test(h) ? "OK   " : "FAIL ") + "lsp/handlers has textDocument/definition");
  const a = readFileSync(new URL("../packages/lsp/src/analysis.ts", import.meta.url), "utf8");
  console.log((/goToDefinition|definitionAt|resolveStructDefByName/.test(a) ? "OK   " : "FAIL ") + "lsp/analysis has definition lookup");
}

// 4. rho check with relative path prints the relative label (README Get started).
{
  const p = spawnSync("node", ["packages/cli/dist/cli.js", "check", "examples/03-result.rho"], { encoding: "utf8", cwd: new URL("..", import.meta.url).pathname });
  console.log((p.stdout.trim() === "examples/03-result.rho: ok" && p.status === 0 ? "OK   " : "FAIL ") + "cli/check relative path ok line — " + JSON.stringify(p.stdout.trim()));
}
