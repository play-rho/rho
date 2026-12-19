import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const cli = "/tmp/rho-lane-guideacc/packages/cli/dist/cli.js";
const p = spawn("node", [cli, "watch", "."], { cwd: "/tmp/rho-lane-guideacc/scratch/testproj" });
let out = "";
p.stdout.on("data", (d) => { out += d.toString(); });
p.stderr.on("data", (d) => { out += d.toString(); });
const deadline = Date.now() + 15000;
const tick = () => {
  if (out.includes("ok —") && out.split("ok —").length >= 3) {
    p.kill("SIGINT");
    setTimeout(() => { console.log(out); process.exit(0); }, 200);
    return;
  }
  if (Date.now() > deadline) { p.kill("SIGINT"); setTimeout(() => { console.log("TIMEOUT\n" + out); process.exit(1); }, 200); return; }
  if (out.includes("ok —") && out.split("ok —").length === 2) {
    // first build done: save a change
    writeFileSync("/tmp/rho-lane-guideacc/scratch/testproj/src/main.rho", 'import "geom/math.rho";\n\nfn main() -> i32 {\n  math::add(2, 4)\n}\n');
  }
  setTimeout(tick, 100);
};
tick();
