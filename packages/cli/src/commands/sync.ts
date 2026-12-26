/**
 * The `rho sync` arm — materialize the publication projection as
 * package.json beside rho.toml, the generated cache a local package manager
 * or workspace tool insists on. It is written from rho.toml alone and rho
 * never reads it back as authority; --check reports drift.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { syncState } from "@play-rho/resolver";
import { publicationProjectionFor } from "../manifest.js";
import { enclosingManifest, isProjectInput, manifestFromInput } from "./project.js";
import { USAGE_EXIT, displayPath, parseArgs, withManifestErrors } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runSync({ args, cmd }: CommandContext): Promise<void> {
  const { input, flags } = parseArgs(
    cmd,
    args.slice(1),
    ["--check", "--force"],
    "accepted flags: --check, --force",
    [],
    false,
    true,
  );
  if (input !== "" && !isProjectInput(input)) {
    console.error(
      `error: '${input}' is not a project directory or a rho.toml — 'rho sync' materializes a rho project's publication projection (the enclosing project when no argument is given)`,
    );
    process.exit(USAGE_EXIT);
  }
  const manifest = input === "" ? enclosingManifest(cmd) : manifestFromInput(cmd, input);
  const projection = withManifestErrors(() => publicationProjectionFor(manifest));
  const target = join(manifest.dir, "package.json");
  let onDisk: string | null = null;
  try {
    onDisk = readFileSync(target, "utf8");
  } catch {
    onDisk = null;
  }
  const state = syncState(projection.json, onDisk);
  if (flags.has("--check")) {
    if (state === "synced") {
      console.log(`${displayPath(target)} is in sync with rho.toml's publication projection`);
      process.exit(0);
    }
    if (state === "missing") {
      console.error(
        `error: no package.json beside ${displayPath(manifest.filePath)} — run 'rho sync' to materialize the publication projection`,
      );
      process.exit(1);
    }
    console.error(
      `error: ${displayPath(target)} has drifted from rho.toml's publication projection — rerun 'rho sync' to rewrite it from rho.toml (the projection is generated, never authored)`,
    );
    process.exit(1);
  }
  if (state === "synced") {
    console.log(`${displayPath(target)} is already in sync with rho.toml`);
    process.exit(0);
  }
  if (state === "drift" && !flags.has("--force")) {
    console.error(
      `error: ${displayPath(target)} exists and does not match rho.toml's projection — a package.json rho did not generate is an authored JS surface, and 'rho sync' never overwrites one: delete or move it first, or pass --force to treat it as a stale materialized copy and rewrite it from rho.toml`,
    );
    process.exit(1);
  }
  try {
    writeFileSync(target, projection.json, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write '${displayPath(target)}': ${msg}`);
    process.exit(1);
  }
  console.log(`wrote ${displayPath(target)} (the npm publication projection of rho.toml)`);
  console.log(
    `it is a generated cache — edit rho.toml and rerun 'rho sync'; rho never reads it as authority`,
  );
  process.exit(0);
}
