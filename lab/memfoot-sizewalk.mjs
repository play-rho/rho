// Structural sizes at each substrate stage for one shape, pool on/off.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const dist = new URL("../packages/compiler/dist/src/", import.meta.url).pathname;
const { buildProject } = require(dist + "project.js");
const { lowerModule } = require(dist + "index.js");
const { lowerToOir } = require(dist + "oir/form.js");
const { foldAndGvn } = require(dist + "oir/fold.js");
const { legalizeOir } = require(dist + "oir/legalize.js");
const { SOURCES } = await import(new URL("./memfoot-shapes-src.mjs", import.meta.url).href);

const N = Number(process.argv[2]);
const src = SOURCES(N)["while-str"];
const project = buildProject(src, {});
const checked = project.check;
if (!checked.ok) throw new Error(checked.diagnostics.map((d) => d.message).join("; "));
const ir = lowerModule(checked, { path: "probe.rho" });
const fn = ir.funcs.find((f) => f.name === "main");
const count = (list) => {
  let n = 0;
  const stack = [list];
  while (stack.length > 0) {
    for (const x of stack.pop()) {
      n++;
      if (x.k === "if") stack.push(x.then, x.else);
      else if (x.k === "while") stack.push(x.body, x.condInstrs);
      else if (x.k === "switch") for (const c of x.cases) stack.push(c.body);
      else if (x.k === "blockScope") stack.push(x.body);
    }
  }
  return n;
};
console.log(`n=${N} lowered: instrs ${count(fn.body)}, locals ${fn.locals.length}, bodyChars ${JSON.stringify(fn.body).length}`);
const oir = lowerToOir(fn);
let oirInstrs = 0;
for (const b of oir.blocks) oirInstrs += b.instrs.length;
console.log(`  oir: blocks ${oir.blocks.length}, instrs ${oirInstrs}, values ${oir.values.length}`);
const rep = foldAndGvn(oir);
let params = 0;
for (const b of oir.blocks) params += b.params.length;
let edges = 0;
for (const b of oir.blocks) edges += b.edgesIn.length;
console.log(`  post-fold: folded ${rep.folded} commoned ${rep.commoned}, params ${params}, edges ${edges}`);
const leg = legalizeOir(fn, oir);
const legCount = count(leg.body);
console.log(`  legalized: instrs ${legCount}, locals ${leg.locals.length}, bodyChars ${JSON.stringify(leg.body).length}`);
