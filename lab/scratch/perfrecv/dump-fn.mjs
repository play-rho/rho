#!/usr/bin/env node
// dump the IR of one function from one corpus unit (survey's harness)
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { compile } from "../../../packages/compiler/dist/src/index.js";

const [, , fileArg, fnArg] = process.argv;
const src = readFileSync(fileArg, "utf8");
const STD = "/private/tmp/rho-lane-perfrecv/std";
const RESOLVE = (path, importingFile) => {
  const baseDir = dirname(resolve(importingFile === "<root>" ? process.cwd() : importingFile));
  try {
    return readFileSync(resolve(baseDir, path), "utf8");
  } catch {
    return null;
  }
};
const r = compile(src, {
  path: fileArg,
  resolve: RESOLVE,
  scopes: [{ dir: dirname(resolve(fileArg)), dependencies: [{ name: "std", root: STD }] }],
});
if (!r.ok) {
  console.log("compile failed:", r.diagnostics.slice(0, 4).map((d) => d.message));
  process.exit(1);
}
const fn = r.ir.funcs.find((f) => f.name.includes(fnArg));
if (!fn) {
  console.log("no fn matching", fnArg, "have:", r.ir.funcs.map((f) => f.name).slice(0, 40));
  process.exit(1);
}
console.log(JSON.stringify(fn, (k, v) => (typeof v === "bigint" ? "" + v : v), 1));
