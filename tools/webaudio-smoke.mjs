// Smoke test for the webaudio lane (temporary; deleted before the final gate).
import { compile, rhoWebAudioGroupFor } from "../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";

const resolve = (p, from) => {
  try {
    return readFileSync(new URL("../std/" + p.replace(/^std\//, ""), import.meta.url), "utf8");
  } catch {
    return null;
  }
};

const src = [
  'import "std/webaudio";',
  "",
  "fn main() -> i32 {",
  "  let ctx = webaudio.open(16000.0, 256);",
  "  let osc = ctx.oscillator(webaudio.Shape.Sine, 440.0);",
  "  let g = ctx.gain(0.5);",
  '  println("ctx: ${ctx.isOpen()} ${ctx.rate()} ${ctx.frames()}");',
  '  println("wired: ${ctx.connect(osc, g)} ${ctx.connectOut(g)}");',
  "  let mut out = webaudio.samplesBuffer(4);",
  "  let got = ctx.render(out, 4);",
  '  println("frames: ${got}, clock: ${ctx.clock()}");',
  '  println("sample 0: ${webaudio.sampleAt(out, 0)}");',
  '  println("sample 1: ${webaudio.sampleAt(out, 1)}");',
  "  0",
  "}",
].join("\n");

const c = compile(src, { path: "main.rho", resolve });
if (!c.ok) {
  console.log("COMPILE FAILED:", c.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n"));
  process.exit(1);
}
if (!c.rcVerify?.ok) console.log("RC VERIFY FAILED");
const binding = rhoWebAudioGroupFor(c.wasm);
if (binding === undefined) {
  console.log("NO GROUP BOUND");
  process.exit(1);
}
const out = { text: "" };
const instance = await import("../packages/compiler/dist/src/index.js").then((m) =>
  m.instantiateRho(c.wasm.slice(), (t) => {
    out.text += t;
  }, undefined, { imports: binding.imports }),
);
binding.attach(instance);
const ret = instance.exports.main();
console.log(out.text);
console.log("exit:", ret, "live:", instance.exports.__rho_live_objects());
