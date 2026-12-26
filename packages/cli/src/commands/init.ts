/** The `rho init` / `rho new` arm: scaffold a project's files. */

import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { scaffoldFiles, scaffoldLibFiles, scaffoldName } from "../manifest.js";
import { USAGE_EXIT, displayPath, parseArgs, withManifestErrors } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runInit({ args, cmd }: CommandContext): Promise<void> {
  const { input: dirArg, flags } = parseArgs(
    cmd,
    args.slice(1),
    ["--force", "--lib"],
    "accepted flags: --force, --lib",
    [],
    false,
    true,
  );
  const force = flags.has("--force");
  // --lib scaffolds the library author's project: no main, the pub fns are
  // the exports, and the npm harness's commands are the workflow (see
  // scaffoldLibFiles). Everything else — the target's laws, --force's
  // never-rewrite — is the program scaffold's.
  const libMode = flags.has("--lib");
  const target = resolve(process.cwd(), dirArg === "" ? "." : dirArg);

  let targetIsDir = false;
  try {
    targetIsDir = statSync(target).isDirectory();
  } catch {
    // Does not exist yet; the scaffold creates it.
  }
  if (existsSync(target) && !targetIsDir) {
    console.error(`error: '${displayPath(target)}' exists and is not a directory`);
    process.exit(USAGE_EXIT);
  }
  if (targetIsDir) {
    const contents = readdirSync(target);
    if (contents.length > 0 && !force) {
      console.error(
        `error: refusing to scaffold into non-empty '${displayPath(target)}' — pass --force to add only the missing scaffold files`,
      );
      process.exit(USAGE_EXIT);
    }
  }

  const name = withManifestErrors(() => scaffoldName(target));
  let created = 0;
  let kept = 0;
  for (const [relPath, content] of Object.entries(libMode ? scaffoldLibFiles(name) : scaffoldFiles(name))) {
    const full = join(target, relPath);
    const display = displayPath(full);
    if (existsSync(full)) {
      // --force never rewrites: an existing file is the visitor's work.
      console.log(`kept ${display}`);
      kept += 1;
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
    console.log(`created ${display}`);
    created += 1;
  }
  if (created === 0) {
    console.log("nothing to scaffold: every scaffold file already exists");
  } else if (libMode) {
    console.log(
      `scaffolded '${name}' — run 'rho test' inside ${displayPath(target)}, and 'rho build --lib --out dist' for the npm package`,
    );
  } else {
    console.log(
      `scaffolded '${name}' — run 'rho run' inside ${displayPath(target)} to build and run it`,
    );
  }
  process.exit(0);
}
