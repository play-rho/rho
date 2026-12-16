// Compile + run the smoke driver through the real pipeline.
import { compileProject, instantiateRho } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const entry = join(here, "smoke.rho");
const source = readFileSync(entry, "utf8");
const project = compileProject(source, {
  path: entry,
  resolve: (p, importingFile) => {
    try {
      return readFileSync(join(dirname(importingFile), p), "utf8");
    } catch {
      return null;
    }
  },
});
if (!project.result.ok) {
  console.error(project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n"));
  process.exit(1);
}
const stdout = { text: "" };
const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
  if (fd === 1) stdout.text += chunk;
});
instance.exports.main();
console.log(stdout.text.trimEnd());
console.log("wasm bytes:", project.result.wasm.length, "live objects:", instance.exports.__rho_live_objects());
