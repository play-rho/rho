#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { compile, VERSION } from "@play-rho/compiler";

const args = process.argv.slice(2);
const cmd = args[0];

if (!cmd || cmd === "--help" || cmd === "-h") {
  console.log(`rho ${VERSION} — WebAssembly-first programming language`);
  console.log("");
  console.log("Usage:");
  console.log("  rho build <file.rho> [-o out.wasm]");
  console.log("  rho --version");
  process.exit(0);
}

if (cmd === "--version" || cmd === "-V") {
  console.log(`rho ${VERSION}`);
  process.exit(0);
}

if (cmd === "build") {
  const input = args[1];
  if (!input) {
    console.error("error: missing input file");
    process.exit(1);
  }
  const outIdx = args.indexOf("-o");
  const output = outIdx !== -1 && args[outIdx + 1] ? args[outIdx + 1]! : "out.wasm";
  const source = readFileSync(input, "utf8");
  const result = compile(source);
  if (!result.ok || !result.wasm) {
    for (const d of result.diagnostics) {
      console.error(`${d.severity}: ${d.message}`);
    }
    process.exit(1);
  }
  writeFileSync(output, result.wasm);
  console.log(`wrote ${output} (${result.wasm.length} bytes)`);
  process.exit(0);
}

console.error(`error: unknown command '${cmd}'`);
process.exit(1);
