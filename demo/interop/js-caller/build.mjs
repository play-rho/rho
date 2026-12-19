/**
 * The demo's build: the exact command the README documents —
 *
 *   rho build -o build/app.wasm --web --dts
 *
 * which compiles the project's entry into build/app.wasm and writes the
 * ES-module glue (build/app.js) plus its TypeScript declarations
 * (build/app.d.ts) beside it. Run inside this directory (the rho.toml
 * manifest above it makes it a project build; `rho` resolves the toolchain's
 * std the way any installed host does).
 *
 * The CLI resolves through the package graph, never a checkout path: this
 * directory declares `@play-rho/cli` as its dependency, so an installed
 * user — `npm install @play-rho/cli` once the package is on the registry
 * (see README.md) — runs the published package's bin. A checkout that has
 * not run an install inside this directory has no local @play-rho/cli to
 * resolve; there the script falls back to the workspace's own CLI build —
 * the same substitution `tools/publish.test.mjs` proves at pack level.
 * The toolchain version, installed or workspace, is the only difference;
 * the produced artifacts are the same three files.
 */
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** The `rho` bin of the @play-rho/cli package this demo depends on. */
function rhoCliBin() {
  try {
    const packageJson = fileURLToPath(import.meta.resolve("@play-rho/cli/package.json"));
    const manifest = JSON.parse(readFileSync(packageJson, "utf8"));
    const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.rho;
    if (typeof bin !== "string") throw new Error("@play-rho/cli has no rho bin");
    const resolved = fileURLToPath(new URL(bin, `file://${packageJson}`));
    if (existsSync(resolved)) return resolved;
  } catch {
    // Not installed here (no node_modules beside or above this directory);
    // the workspace fallback below applies.
  }
  // The checkout's own CLI build — the in-repo stand-in for the installed
  // binary, and the same files an installed run would produce.
  const workspaceCli = fileURLToPath(new URL("../../../packages/cli/dist/cli.js", import.meta.url));
  if (!existsSync(workspaceCli)) {
    throw new Error(
      "no @play-rho/cli installed and no workspace CLI build found — run `pnpm build` in the repository root (it writes packages/cli/dist/cli.js)",
    );
  }
  return workspaceCli;
}

const cli = rhoCliBin();
const run = spawnSync(
  process.execPath,
  [cli, "build", "-o", "build/app.wasm", "--web", "--dts"],
  {
    cwd: fileURLToPath(new URL(".", import.meta.url)),
    stdio: "inherit",
  },
);
if (run.error) throw run.error;
process.exit(run.status ?? 1);
