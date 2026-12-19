/**
 * The demo's build: the exact command the README documents —
 *
 *   rho build -o build/app.wasm --web --dts
 *
 * which compiles the project's entry into build/app.wasm and writes the
 * ES-module glue (build/app.js) plus its TypeScript declarations
 * (build/app.d.ts) beside it. The declarations are what make the npm ->
 * rho wiring safe to write: AppRhoImports spells the exact import keys
 * (`pluralize` / `leven` namespaces, `words::`-prefixed fields) and the
 * value types (strings in and out, i32 back), so the consumer's imports
 * object either types or refuses.
 *
 * The CLI resolves through the package graph, never a checkout path — the
 * same substitution `demo/interop/js-caller/build.mjs` documents; a checkout
 * without an install falls back to the workspace's own CLI build.
 */
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function rhoCliBin() {
  try {
    const packageJson = fileURLToPath(import.meta.resolve("@play-rho/cli/package.json"));
    const manifest = JSON.parse(readFileSync(packageJson, "utf8"));
    const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.rho;
    if (typeof bin !== "string") throw new Error("@play-rho/cli has no rho bin");
    const resolved = fileURLToPath(new URL(bin, `file://${packageJson}`));
    if (existsSync(resolved)) return resolved;
  } catch {
    // Not installed here; the workspace fallback below applies.
  }
  const workspaceCli = fileURLToPath(new URL("../../../../packages/cli/dist/cli.js", import.meta.url));
  if (!existsSync(workspaceCli)) {
    throw new Error(
      "no @play-rho/cli installed and no workspace CLI build found — run `pnpm build` in the repository root (it writes packages/cli/dist/cli.js)",
    );
  }
  return workspaceCli;
}

const cli = rhoCliBin();
const run = spawnSync(process.execPath, [cli, "build", "-o", "build/app.wasm", "--web", "--dts"], {
  cwd: fileURLToPath(new URL(".", import.meta.url)),
  stdio: "inherit",
});
if (run.error) throw run.error;
process.exit(run.status ?? 1);
