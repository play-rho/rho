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
 * This script runs that command against THIS CHECKOUT's own CLI
 * (packages/cli/dist/cli.js), so the demo verifies in-repo with no registry
 * involved. Installed, the command is identical with `rho` on your PATH:
 * `npm install @play-rho/cli` (global or local) puts it there — see
 * README.md. The toolchain version, workspace or installed, is the only
 * difference; the produced artifacts are the same three files.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../packages/cli/dist/cli.js", import.meta.url));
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
