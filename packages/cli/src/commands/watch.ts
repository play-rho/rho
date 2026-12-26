/** The `rho watch` arm: rebuild on every save, `--run` keeping the program
 * live between builds. The watch module (and the pipeline it pulls) loads
 * only on this arm. */

import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isProjectInput, projectInput, readSource } from "./project.js";
import { isWasmPath } from "./wasm.js";
import { USAGE_EXIT, displayPath, parseArgs } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runWatch({ args, cmd }: CommandContext): Promise<void> {
  const { input, flags } = parseArgs(
    "watch",
    args.slice(1),
    ["--run"],
    "accepted flags: --run",
    [],
    false,
    true,
  );
  const runIt = flags.has("--run");
  // A compiled module has no source to watch — its bytes never change with
  // a save: refused with the cure, the way the source-only commands refuse
  // it.
  if (input !== "" && !isProjectInput(input) && isWasmPath(input)) {
    console.error(
      `error: '${displayPath(input)}' is a compiled module — 'rho watch' recompiles rho sources, and a module's bytes never change with a save; run it with 'rho run'`,
    );
    process.exit(USAGE_EXIT);
  }
  // The startup resolution: the same source-or-project law `rho run`
  // keeps, and the one place watch refuses — a target with no manifest
  // behind it (or a single file that cannot be read) exits 1 before
  // anything is watched. Everything after this point is a line, not an
  // exit: a failed compile is watch's daily bread.
  const manifest = projectInput(cmd, input);
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  let watchInput: string;
  const kind: "project" | "file" = manifest === undefined ? "file" : "project";
  if (manifest !== undefined) {
    // The directory the manifest is found from: the named directory, the
    // named rho.toml's directory, or the working directory. The filesystem-
    // real spelling is what fs.watch events come back in.
    const base =
      input === ""
        ? process.cwd()
        : basename(input) === "rho.toml"
          ? dirname(resolve(process.cwd(), input))
          : resolve(process.cwd(), input);
    watchInput = real(base);
  } else {
    readSource(input); // proves the file readable, with the clean errors
    watchInput = real(resolve(process.cwd(), input));
  }
  // The watch module (and the pipeline it pulls) loads only on the watch
  // arm itself. The entry handed to it stays this CLI's own — the built
  // cli.js one directory up, the script the spawned `rho run` children
  // re-enter through.
  const { runWatch } = await import("../watch.js");
  process.exit(
    await runWatch(
      { input: watchInput, kind, cwd: process.cwd(), run: runIt },
      fileURLToPath(new URL("../cli.js", import.meta.url)),
    ),
  );
}
