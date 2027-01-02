/**
 * The `rho abi <file.wasm>` arm — the module's self-description, spelled out
 * for a consumer that holds only the bytes: the declarations (.d.ts), the
 * abi.json (identity, memory law, boundary), and the capability list on
 * stdout. Any rho module — a program, a library, a pruned link — reads
 * through the one reader; a module without the section refuses naming it.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { generateAbiJson, generateDeclarations, readRhoAbi } from "@play-rho/compiler/host";
import { readModuleBytes, refuseRhoSourceInput } from "./wasm.js";
import { USAGE_EXIT, displayPath, parseArgs } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runAbi({ args }: CommandContext): Promise<void> {
  const { values } = parseArgs(
    "abi",
    args.slice(1),
    ["--out"],
    "accepted flags: --out <dir>",
    ["--out"],
    false,
    true,
  );
  const input = args[1];
  if (input === undefined) {
    console.error("error: 'rho abi' needs a module file — rho abi <file.wasm>");
    process.exit(USAGE_EXIT);
  }
  const wasmPath = resolve(process.cwd(), input);
  // A source path is the wrong kind of input for a module reader: the
  // build-first cure answers before the section reader can name a verdict
  // the file kind makes meaningless.
  refuseRhoSourceInput(input, "abi");
  // The bytes go through the shared module read: a module file that does
  // not resolve is the usage refusal's 2 — the same words every source
  // command speaks — and an unreadable one the compile lane's 1, the
  // split `rho api diff` keeps for the identical shape.
  const wasm = readModuleBytes(input);
  let refuse: string | undefined;
  const abi = readRhoAbi(wasm, { refuse: (reason) => { refuse = reason; } });
  if (abi === undefined) {
    // The section verdict carries its reason only when the reader names one
    // the head does not already say; a bare no-section refusal states the
    // producer cure instead of repeating itself.
    const verdict =
      refuse !== undefined && refuse !== "the module carries no rho_abi section"
        ? ` — ${refuse}`
        : " — it is not a module the rho compiler built ('rho build' writes the section)";
    console.error(`error: '${displayPath(wasmPath)}' carries no readable rho_abi section${verdict}`);
    process.exit(1);
  }
  const outDir = values.has("--out") ? resolve(process.cwd(), values.get("--out")!) : dirname(wasmPath);
  const stem = basename(wasmPath).replace(/\.wasm$/, "");
  const dts = generateDeclarations(wasm, { moduleName: stem });
  if (dts === undefined) {
    console.error(`error: '${displayPath(wasmPath)}' carries no readable rho_abi section — no declarations to write`);
    process.exit(1);
  }
  const dtsPath = join(outDir, `${stem}.d.ts`);
  const abiJson = generateAbiJson(wasm, { moduleName: stem });
  const abiJsonPath = join(outDir, `${stem}.abi.json`);
  try {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(dtsPath, dts.text, "utf8");
    if (abiJson !== undefined) writeFileSync(abiJsonPath, abiJson, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write the ABI artifacts into '${displayPath(outDir)}': ${msg}`);
    process.exit(1);
  }
  console.log(`module ${displayPath(wasmPath)} — rho ABI ${abi.abiVersion.major}.${abi.abiVersion.minor}, core ${abi.coreVersion.major}.${abi.coreVersion.minor}`);
  console.log(`wrote ${displayPath(dtsPath)} (declarations)`);
  if (abiJson !== undefined) console.log(`wrote ${displayPath(abiJsonPath)} (ABI identity, memory layout and boundary signatures)`);
  console.log(`capabilities: ${abi.capabilities.length > 0 ? abi.capabilities.join(" ") : "none — a pure module"}`);
  if (abi.link !== undefined) {
    console.log(`link doors: ${abi.link.doors.length > 0 ? abi.link.doors.map((d) => d.name).join(" ") : "none"}`);
  }
  process.exit(0);
}
