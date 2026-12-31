/** The `rho --explain <code>` arm: one diagnostic code's manual page. */

import { DIAGNOSTIC_BLOCKS, DIAGNOSTIC_CODES, errorsAnchor, registryEntry } from "@play-rho/compiler/diagnostics";
import { HELP_EXPLAIN } from "../help.js";
import { USAGE_EXIT, closestMatch } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runExplain({ args, cmd }: CommandContext): Promise<void> {
  const code = args[1];
  if (code === undefined || code === "--help" || code === "-h") {
    if (code !== undefined) {
      console.log(HELP_EXPLAIN);
      process.exit(0);
    }
    console.error("error: 'rho --explain' needs a diagnostic code — try 'rho --explain E0208'");
    process.exit(USAGE_EXIT);
  }
  if (args.length > 2) {
    console.error(`error: unexpected argument '${args[2]}' for 'rho --explain' — it takes one code`);
    process.exit(USAGE_EXIT);
  }
  const normalized = code.toUpperCase();
  const entry = registryEntry(normalized);
  if (entry === undefined) {
    const near = closestMatch(
      normalized,
      DIAGNOSTIC_CODES.map((row) => row.code),
    );
    const allocated = DIAGNOSTIC_CODES.map((row) => row.code).join(", ");
    const reserved = DIAGNOSTIC_BLOCKS.filter((b) => b.reserved === true)
      .map((b) => `${b.prefix}xx`)
      .join(", ");
    console.error(
      `error: unknown diagnostic code '${code}'${
        near !== undefined ? ` — did you mean '${near}'?` : ""
      }`,
    );
    console.error(`allocated codes: ${allocated}${reserved !== "" ? `; reserved blocks: ${reserved}` : ""}`);
    process.exit(USAGE_EXIT);
  }
  console.log(`${entry.code} — ${entry.name}`);
  console.log(`${entry.phase} · family: ${entry.family}`);
  console.log("");
  console.log(entry.summary);
  console.log("");
  console.log("Cause:");
  console.log(`  ${entry.cause}`);
  console.log("");
  console.log("Fix:");
  console.log(`  ${entry.fix}`);
  console.log("");
  console.log("Example message:");
  console.log(`  ${entry.example}`);
  console.log("");
  if (entry.exampleNotes !== undefined && entry.exampleNotes.length > 0) {
    console.log("Example notes:");
    for (const note of entry.exampleNotes) {
      console.log(`  note: ${note}`);
    }
    console.log("");
  }
  if (entry.repro !== undefined) {
    console.log("Reproducer:");
    for (const line of entry.repro.source.split("\n")) {
      console.log(`  ${line}`);
    }
    console.log("");
  }
  console.log(`More: ${errorsAnchor(entry.code)}`);
  process.exit(0);
}
