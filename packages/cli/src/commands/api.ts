/**
 * The `rho api diff <from.wasm> <to.wasm>` arm — the API stability tool
 * spec/versions.md's "tooling tomorrow" names: two builds' public surfaces,
 * every change classified against the versioning policy's classes. Exit 0
 * only additive/patch; exit 1 breaking (or a module without a readable
 * section); 2 a usage refusal, the global shape — the command takes exactly
 * the subcommand and two positional modules, so a flag-shaped argument is
 * refused in the standard spelling.
 */

import { resolve } from "node:path";
import { readRhoAbi } from "@play-rho/compiler/host";
import { diffAbi, hasBreaking, renderChange, renderTally } from "../apidiff.js";
import { readModuleBytes, refuseRhoSourceInput } from "./wasm.js";
import { USAGE_EXIT, displayPath } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runApi({ args }: CommandContext): Promise<void> {
  for (const arg of args.slice(1)) {
    if (arg.startsWith("-") && arg !== "-" && arg !== "--") {
      console.error(`error: unknown flag '${arg}' for 'rho api'`);
      console.error("accepted flags: none — 'rho api diff' takes two positional modules");
      console.error("run 'rho help api' for this command's manual");
      process.exit(USAGE_EXIT);
    }
  }
  if (args[1] !== "diff") {
    console.error("error: 'rho api' spells one subcommand — rho api diff <from.wasm> <to.wasm>");
    process.exit(USAGE_EXIT);
  }
  const from = args[2];
  const to = args[3];
  if (from === undefined || to === undefined) {
    console.error("error: 'rho api diff' needs two modules — rho api diff <from.wasm> <to.wasm>");
    process.exit(USAGE_EXIT);
  }
  if (args[4] !== undefined) {
    console.error(`error: unexpected argument '${args[4]}' — rho api diff <from.wasm> <to.wasm> takes two modules`);
    process.exit(USAGE_EXIT);
  }
  const readSide = (input: string) => {
    // A source path is the wrong kind of input for a module reader: the
    // build-first cure answers before the section reader can name a verdict
    // the file kind makes meaningless.
    refuseRhoSourceInput(input, "api diff");
    // The shared module read: a module that does not resolve is the
    // usage refusal's 2, an unreadable one the compile lane's 1 — the
    // same split `rho abi` keeps for the identical shape.
    const bytes = readModuleBytes(input);
    const wasmPath = resolve(process.cwd(), input);
    let refusal: string | undefined;
    const abi = readRhoAbi(bytes, { refuse: (reason) => (refusal = refusal ?? reason) });
    if (abi === undefined) {
      // The verdict carries the reader's reason only when it says something
      // the head does not already say; a bare no-section refusal keeps the
      // producer cure, exactly `rho abi`'s face for the same bytes.
      const verdict =
        refusal !== undefined && refusal !== "the module carries no rho_abi section"
          ? ` (${refusal})`
          : "";
      console.error(
        `error: '${displayPath(wasmPath)}' carries no readable rho_abi section${verdict} — both sides must be modules the rho compiler built ('rho build' writes the section)`,
      );
      process.exit(1);
    }
    return abi;
  };
  const fromAbi = readSide(from);
  const toAbi = readSide(to);
  const changes = diffAbi(fromAbi, toAbi);
  for (const change of changes) console.log(renderChange(change));
  console.log(renderTally(changes));
  process.exit(hasBreaking(changes) ? 1 : 0);
}
