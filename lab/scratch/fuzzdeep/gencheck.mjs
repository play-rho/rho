// Generator shakeout: compile + run + mirror-check every program the NEW
// generators emit, over N seeds each, and report accept rates per generator.
// Usage: node gencheck.mjs [N]
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, instantiateRho } from "../../../packages/compiler/dist/src/index.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const N = parseInt(process.argv[2] ?? "150", 10);

// Extract everything from fuzz.mjs up to the extern section (all gen-side
// generators, R, sprinkleComment), stripping the imports the harness
// provides itself.
const fuzz = readFileSync(join(repo, "lab", "scratch", "fuzzdeep", "fuzzsnapshot.mjs"), "utf8");
const cut = fuzz.indexOf("// ---------- extern mode ----------");
let code = fuzz.slice(0, cut)
  .replace(/^import [\s\S]*?from "node:(fs|path|url)";$/gm, "")
  .replace(/^import childProcess from .*$/gm, "")
  .replace(/^import zlib from .*$/gm, "")
  .replace(/^import \{$[\s\S]*?^\} from .*$/gm, "");
code = code.replace(/const emitRateN.*$/gm, "");
// Drop the emit-rate block and the driver pieces that live after the cut anyway.
code = code.replace(/const here = dirname\(fileURLToPath\(import\.meta\.url\)\);/, 'const here = "/";')
  .replace(/const repo = join\(here, "\.\."\);/, 'const repo = "/";')
  .replace(/const failDir = join\(here, "fuzz-fail"\);/, 'const failDir = "/";');
const factory = new Function(code + "\nreturn { R, genIfLetProgram, genWhileLetProgram, genResultMainProgram, genOptMethodsProgram, genStructUpdateProgram, genCharStringProgram, genMathProgram, genCrossUnitProject };");
const gens = factory();

const stdUnits = new Map(["math"].map((u) => [`${u}.rho`, readFileSync(join(repo, "std", `${u}.rho`), "utf8")]));
const stdResolver = (p) => stdUnits.get(p.replace(/^.*\//, "")) ?? null;

const names = [
  "genIfLetProgram",
  "genWhileLetProgram",
  "genResultMainProgram",
  "genOptMethodsProgram",
  "genStructUpdateProgram",
  "genCharStringProgram",
  "genMathProgram",
  "genCrossUnitProject",
];

let bad = 0;
for (const name of names) {
  let okCount = 0;
  let mirrorBad = 0;
  const firstDiags = [];
  const firstMirror = [];
  const dumpDir = join(dirname(fileURLToPath(import.meta.url)), "fails");
  for (let k = 0; k < N; k++) {
    const seed = 900000 + k * 7 + names.indexOf(name); // distinct per generator
    const g = gens[name](new gens.R(seed));
    let out;
    try {
      if (g.files) {
        // multi project: inline mini-compile via compile of joined? Use the
        // project path through the compiler's compileProject instead.
        const { compileProject } = await import("../../../packages/compiler/dist/src/index.js");
        const table = new Map(g.files);
        const pc = compileProject(table.get("main.rho"), {
          path: "main.rho",
          resolve: (p) => table.get(p.replace(/^\.\//, "")) ?? null,
        });
        out = pc.result;
      } else {
        out = compile(g.src, g.std !== undefined ? { resolve: stdResolver } : undefined);
      }
    } catch (e) {
      out = { ok: false, diagnostics: [{ message: "THREW: " + e.message }] };
    }
    if (!out.ok) {
      if (firstDiags.length < 3) firstDiags.push({ seed, msg: out.diagnostics[0]?.message });
      if (firstDiags.length === 3 && firstDiags.length === 3) { /* keep collecting counts only */ }
      const fs = await import("node:fs");
      fs.mkdirSync(dumpDir, { recursive: true });
      const label = `${name}-seed${seed}`;
      fs.writeFileSync(join(dumpDir, label.replace(/[^\w.-]/g, "_") + ".rho"), g.files ? g.files.map((f) => f[1]).join("\n// ---FILE---\n") : g.src);
      continue;
    }
    okCount++;
    if (g.expect !== undefined) {
      try {
        const inst = await instantiateRho(out.wasm.slice(), () => {});
        const ret = inst.exports.main();
        if (BigInt(ret) !== BigInt(g.expect)) {
          mirrorBad++;
          if (firstMirror.length < 2) firstMirror.push({ seed, got: String(ret), want: String(g.expect) });
        }
        const live = inst.exports.__rho_live_objects ? inst.exports.__rho_live_objects() : -1;
        if (live > 0) {
          mirrorBad++;
          if (firstMirror.length < 2) firstMirror.push({ seed, leak: live });
        }
      } catch (e) {
        mirrorBad++;
        if (firstMirror.length < 2) firstMirror.push({ seed, threw: String(e).slice(0, 100) });
      }
    }
  }
  const rejected = N - okCount;
  const flag = rejected > N * 0.05 || mirrorBad > 0 ? "BAD" : "ok ";
  if (flag === "BAD") bad++;
  console.log(`${flag} ${name.padEnd(22)} accepted ${okCount}/${N}${rejected ? `  first rejects: ${JSON.stringify(firstDiags)}` : ""}${mirrorBad ? `  MIRROR/LEAK FAILS: ${JSON.stringify(firstMirror)}` : ""}`);
}
process.exit(bad === 0 ? 0 : 1);
