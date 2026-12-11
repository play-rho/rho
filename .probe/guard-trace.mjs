// Trace the k=14 guarded-lit crash with the full stack.
Error.stackTraceLimit = 1e6;
const { compile } = await import("../packages/compiler/dist/src/index.js");
let src = "fn f(n: i32) -> i32 {\n  match n {\n";
for (let i = 0; i < 14; i++) src += `    ${i} if n >= 0 => ${i},\n`;
src += "    _ => -1,\n  }\n}\nfn main() -> i32 { f(3) }\n";
try {
  compile(src);
  console.log("ok");
} catch (e) {
  const frames = String(e.stack).split("\n").filter((l) => l.includes(" at "));
  console.log("frames:", frames.length);
  console.log(frames.slice(0, 30).join("\n"));
  const kinds = {};
  for (const l of frames) {
    const k = l.replace(/:\d+:\d+\)?$/, "").replace(/^ +at /, "").replace(/\[as [^\]]+\]/, "[*]");
    kinds[k] = (kinds[k] || 0) + 1;
  }
  console.log(Object.entries(kinds).sort((a, b) => b[1] - a[1]).slice(0, 8));
}
