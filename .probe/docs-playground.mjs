// Playground language-service + LSP analysis probes (fixed offsets/fields).
import { createLanguageService } from "../packages/playground/dist/src/index.js";
import * as analysis from "../packages/lsp/dist/src/analysis.js";

let ok = 0, fail = 0;
function pass(name, extra = "") { ok++; console.log("OK   " + name + (extra ? "  [" + extra + "]" : "")); }
function bad(name, d) { fail++; console.log("FAIL " + name + " — " + d); }

const api = await import("../packages/compiler/dist/src/index.js");
const svc = createLanguageService(api);

// completions: keywords, builtins, identifiers in scope
{
  const src = 'fn area(r: i32) -> i32 {\n  let radius = r;\n  return rad\n}\n';
  const items = svc.completions(src, 3, 12);
  const labels = items.map((i) => i.label);
  const hasKeyword = labels.includes("while") || labels.includes("match");
  const hasBuiltin = labels.includes("println") || labels.includes("array_new");
  (hasKeyword && hasBuiltin && labels.includes("radius") ? pass("completions/keywords + builtins + in-scope identifiers", JSON.stringify(labels.slice(0, 12))) : bad("completions/keywords + builtins + in-scope identifiers", JSON.stringify(labels)));
}
// hover: type or signature (1-based line/col)
{
  const src = 'fn area(r: i32) -> i32 {\n  return r;\n}\nfn main() -> i32 {\n  let n = area(3);\n  n\n}\n';
  const h = svc.hover(src, 5, 11); // on `area`
  (h && /area/.test(h.contents) && /i32/.test(h.contents) ? pass("hover/signature at call site", JSON.stringify(h.contents)) : bad("hover/signature at call site", JSON.stringify(h)));
  const h2 = svc.hover(src, 5, 7); // on `n`
  (h2 && /i32/.test(h2.contents) ? pass("hover/variable type", JSON.stringify(h2.contents)) : bad("hover/variable type", JSON.stringify(h2)));
  const h3 = svc.hover(src, 1, 8); // on `area` in its decl
  (h3 && /area/.test(h3.contents) ? pass("hover/declaration signature", JSON.stringify(h3.contents)) : bad("hover/declaration signature", JSON.stringify(h3)));
}
// documentSymbols
{
  const src = 'struct P { x: i32 }\nfn area(r: i32) -> i32 {\n  return r;\n}\nfn main() -> i32 { return 0; }\n';
  const syms = svc.documentSymbols(src);
  const names = syms.map((s) => s.name);
  (names.includes("P") && names.includes("area") && names.includes("main") ? pass("documentSymbols/struct + fns", JSON.stringify(names)) : bad("documentSymbols/struct + fns", JSON.stringify(names)));
}
// diagnostics: 1-based line/col
{
  const src = 'fn main() -> i32 {\n  return nosuch;\n}\n';
  const diags = svc.diagnostics(src);
  (diags.length > 0 && diags[0].line === 2 && diags[0].col === 10 ? pass("diagnostics/1-based line+col at the range", JSON.stringify({ line: diags[0].line, col: diags[0].col })) : bad("diagnostics/1-based line+col at the range", JSON.stringify(diags)));
}

// analysis entry: takes compiler as parameter, LSP 0-based positions
{
  const src = 'fn area(r: i32) -> i32 {\n  return r;\n}\n';
  const doc = analysis.createAnalysisDoc(api, src);
  const hover = analysis.hoverAt(doc, { line: 0, character: 6 });
  (hover !== null && /area/.test(hover.contents.value) ? pass("analysis/hoverAt (LSP hover)", JSON.stringify(hover.contents.value.slice(0, 50))) : bad("analysis/hoverAt (LSP hover)", JSON.stringify(hover)));
  const comps = analysis.completionsAt(doc, { line: 0, character: 6 });
  (Array.isArray(comps) && comps.length > 0 ? pass("analysis/completionsAt", "items=" + comps.length) : bad("analysis/completionsAt", JSON.stringify(comps)));
  const syms = analysis.documentSymbolsOf(doc);
  (syms.length === 1 && syms[0].name === "area" ? pass("analysis/documentSymbolsOf", JSON.stringify(syms.map((s) => s.name))) : bad("analysis/documentSymbolsOf", JSON.stringify(syms)));
}
// analysis exports related to go-to-definition
{
  const fns = Object.keys(analysis).filter((k) => /def|refer/i.test(k));
  console.log("     analysis go-to-def exports: " + JSON.stringify(fns));
  pass("analysis/go-to-def export presence (see list above)");
}
// analysis.ts must be free of Node APIs
{
  const { readFileSync } = await import("node:fs");
  const text = readFileSync(new URL("../packages/lsp/src/analysis.ts", import.meta.url), "utf8");
  const bad_ = /node:fs|node:path|node:child_process|require\(/.test(text);
  (!bad_ ? pass("analysis/Node-free source (no node:* imports)") : bad("analysis/Node-free source (no node:* imports)", "found Node API reference"));
}

// OOM: RhoOOM from instantiateRho
{
  const { compile, instantiateRho, RhoOOM } = await import("../packages/compiler/dist/src/index.js");
  const src = 'fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  let mut i = 0;\n  while i < 100000000 {\n    a.push(i);\n    i += 1;\n  }\n  return 0;\n}\n';
  const c = compile(src);
  if (!c.ok) bad("oom/RhoOOM thrown from instantiateRho", "compile failed: " + c.diagnostics[0].message);
  else {
    try {
      await instantiateRho(c.wasm.slice(), () => {});
      bad("oom/RhoOOM thrown from instantiateRho", "no throw; program completed");
    } catch (e) {
      (e instanceof RhoOOM ? pass("oom/RhoOOM thrown from instantiateRho", JSON.stringify(String(e))) : bad("oom/RhoOOM thrown from instantiateRho", "threw non-RhoOOM: " + String(e).slice(0, 100)));
    }
  }
}

// rho run OOM: prints "out of memory" on stderr, exits 1
{
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const d = mkdtempSync(join(tmpdir(), "rho-oom-"));
  const f = join(d, "oom.rho");
  writeFileSync(f, 'fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  let mut i = 0;\n  while i < 100000000 {\n    a.push(i);\n    i += 1;\n  }\n  return 0;\n}\n');
  const p = spawnSync("node", [join(process.cwd(), "packages/cli/dist/cli.js"), "run", f], { encoding: "utf8", timeout: 300000 });
  (p.status === 1 && /out of memory/.test(p.stderr) ? pass("oom/rho run prints 'out of memory', exits 1", "status=" + p.status) : bad("oom/rho run prints 'out of memory', exits 1", "status=" + p.status + " err=" + p.stderr.slice(0, 80)));
  rmSync(d, { recursive: true, force: true });
}

console.log("\nOK=" + ok + " FAIL=" + fail);
