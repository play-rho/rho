import { compileProject } from "/private/tmp/rho-lane-perf9/packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";

// Compile the real std/image test driver (imports image.rho + inflate.rho)
// and count the bulk-copy/fill helper calls the final IR carries.
const root = "/private/tmp/rho-lane-perf9/std/";
const entry = readFileSync(root + "tests/image_api.rho", "utf8");
const resolve = (path, importingFile) => {
  const dir = importingFile.slice(0, importingFile.lastIndexOf("/"));
  const joined = `${dir}/${path}`;
  const parts = [];
  for (const seg of joined.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg === "." || seg === "") continue;
    else parts.push(seg);
  }
  try {
    return readFileSync("/" + parts.join("/"), "utf8");
  } catch {
    return null;
  }
};
const r = compileProject(entry, { resolve, path: root + "tests/image_api.rho" });
const rr = r.result;
if (!rr?.ok) {
  console.log("COMPILE FAIL:", (rr?.diagnostics ?? []).slice(0, 3).map((d) => d.message).join(" | ").slice(0, 300));
  process.exit(1);
}
const counts = new Map();
const walk = (instrs) => {
  for (const i of instrs) {
    if (i.k === "call") counts.set(i.func, (counts.get(i.func) ?? 0) + 1);
    if (i.k === "if") walk(i.then), walk(i.else);
    if (i.k === "while") walk(i.condInstrs), walk(i.body);
    if (i.k === "blockScope") walk(i.body);
  }
};
for (const fn of rr.ir.funcs) walk(fn.body);
const copy = counts.get("__rho_bytes_copy") ?? 0;
const fill = counts.get("__rho_bytes_fill") ?? 0;
const setU = counts.get("rho_bytes_set_unchecked") ?? 0;
const getU = counts.get("rho_bytes_get_unchecked") ?? 0;
console.log(`image_api driver: __rho_bytes_copy=${copy} __rho_bytes_fill=${fill} (remaining scalar unchecked: get=${getU} set=${setU}) wasm=${rr.wasm.length} bytes`);
