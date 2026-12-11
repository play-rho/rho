// Trace the 5000-arm tail-recursive compiler crash.
Error.stackTraceLimit = 1e6;
const { compile } = await import("../packages/compiler/dist/src/index.js");
let src = "fn deep(n: i32, acc: i32) -> i32 {\n  match n {\n";
for (let k = 0; k < 5000; k++) src += `    ${k} => deep(n - 1, acc + 1),\n`;
src += "    _ => acc,\n  }\n}\nfn main() -> i32 { deep(0, 0) }\n";
try {
  const c = compile(src);
  console.log("compiled ok:", c.ok);
} catch (e) {
  const frames = String(e.stack).split("\n").filter((l) => l.includes(" at "));
  console.log("frames:", frames.length);
  console.log(frames.slice(0, 14).join("\n"));
  const kinds = {};
  for (const l of frames) {
    const k = l.replace(/:\d+:\d+\)?$/, "").replace(/^ +at /, "").replace(/\[as [^\]]+\]/, "[*]");
    kinds[k] = (kinds[k] || 0) + 1;
  }
  console.log(Object.entries(kinds).sort((a, b) => b[1] - a[1]).slice(0, 6));
}
