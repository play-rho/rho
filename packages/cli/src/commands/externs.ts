/**
 * The `rho externs` arm — the TypeScript → rho declaration generator:
 * `rho externs from <pkg> [-- members …]` reads the package's .d.ts and
 * emits `extern "ns" class …` declarations for the members the project
 * uses. The output is an ordinary .rho file the project edits and commits;
 * members the boundary mapping cannot carry are skipped and named.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { generateExternDeclarations, resolveDeclarationFile } from "../externs-from.js";
import { findManifest, loadManifest } from "../manifest.js";
import { USAGE_EXIT, displayPath, parseArgs } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runExterns({ args }: CommandContext): Promise<void> {
  const { values, inputs } = parseArgs(
    "externs",
    args.slice(1),
    ["--ns", "--out"],
    "accepted flags: --ns <name>, --out <file>",
    ["--ns", "--out"],
    true,
    true,
  );
  if (inputs[0] !== "from" || inputs[1] === undefined || inputs[1] === "") {
    console.error("error: the form is 'rho externs from <pkg> [-- members …]'");
    console.error("accepted flags: --ns <name>, --out <file>, -q/--quiet, --verbose (global output flags)");
    console.error("run 'rho help externs' for this command's manual");
    process.exit(USAGE_EXIT);
  }
  const spec = inputs[1]!;
  const memberNames = inputs.slice(2);
  const resolved = resolveDeclarationFile(spec, process.cwd());
  if (!resolved.ok) {
    // The from-argument names no .d.ts on disk — an input that does not
    // resolve, the usage refusal's class (a missing .d.ts path here, a
    // directory or package name that names no declarations there).
    console.error(`error: ${resolved.error}`);
    process.exit(USAGE_EXIT);
  }
  const ns = values.get("--ns") ?? resolved.source.pkgName;
  const generation = generateExternDeclarations(resolved.source.file, {
    ns,
    members: memberNames.length > 0 ? memberNames : undefined,
    pkgName: resolved.source.pkgName,
  });
  if (!generation.ok) {
    console.error(`error: ${generation.error}`);
    // The marked refusals — a selection that names nothing, a --ns value
    // that is not a rho identifier — are the invocation's fault, the
    // usage refusal's class; every other generation failure — an
    // unreadable file, nothing generated — is operational.
    process.exit(generation.refusal === true ? USAGE_EXIT : 1);
  }
  // The destination: --out wins; inside a project the file joins
  // src/externs/ (an importable module beside the sources), outside one
  // it lands beside the cwd.
  let outPath = values.get("--out");
  if (outPath === undefined) {
    const found = findManifest(process.cwd());
    const base = `${resolved.source.pkgName}.rho`;
    outPath = found !== null ? join(loadManifest(found).dir, "src", "externs", base) : join(process.cwd(), base);
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, generation.result.text);
  console.log(`wrote ${displayPath(outPath)} (${generation.result.generated.length} members, namespace "${ns}")`);
  for (const skip of generation.result.skipped) {
    console.log(`skipped ${skip.name} — ${skip.reason}`);
  }
  process.exit(0);
}
