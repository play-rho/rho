/**
 * The demo's publish step: the exact commands the README documents —
 *
 *   rho build --lib --out ../b32-pkg
 *
 * which compiles this project with the pub exports as the only
 * reachability roots and writes the artifact set into ../b32-pkg:
 * b32.wasm (the module), b32.js (the module-prefixed ES-module glue plus
 * the default loader that reads the sibling .wasm), b32.d.ts (the glue's
 * declarations) and a package.json skeleton.
 *
 * The skeleton's `name` is the manifest's module name (`b32`) — the same
 * name every generated TypeScript type carries as its prefix. The script
 * then completes the skeleton the way `rho build --lib`'s own message
 * asks ("fill in name and version before publishing"): the npm-facing
 * name `rho-demo-b32`, a real version and description, and
 * `private: true` (this demo stays off the registry; it is consumed
 * through the `file:` link the consumer's package.json spells).
 *
 * The CLI resolves through the package graph, never a checkout path — the
 * same substitution `demo/interop/js-caller/build.mjs` documents; a checkout
 * without an install falls back to the workspace's own CLI build.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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

const here = fileURLToPath(new URL(".", import.meta.url));
const cli = rhoCliBin();
const run = spawnSync(process.execPath, [cli, "build", "--lib", "--out", "../b32-pkg"], {
  cwd: here,
  stdio: "inherit",
});
if (run.error) throw run.error;
if ((run.status ?? 1) !== 0) process.exit(run.status ?? 1);

// Complete the skeleton: the npm-facing identity, one step the CLI asks
// the author to do by hand. Everything the skeleton computed — the
// exports map, types, files, the `rho` tooling field — is kept as is.
const pkgPath = new URL("../b32-pkg/package.json", import.meta.url);
const skeleton = JSON.parse(readFileSync(pkgPath, "utf8"));
const completed = {
  ...skeleton,
  // The npm-facing name; `b32` stays the MODULE name (the glue's type
  // prefix B32...) because the ABI and the declarations already carry it.
  name: "rho-demo-b32",
  version: "1.0.0",
  description: "base32 (RFC 4648 and Crockford) encoding and decoding, compiled from rho to WebAssembly",
  license: "MIT",
  // Off the registry for this demo: the consumer installs the artifact
  // set through a file: link. Publishing for real drops this flag (see
  // the README's publish section).
  private: true,
};
writeFileSync(pkgPath, JSON.stringify(completed, null, 2) + "\n");
console.log("completed b32-pkg/package.json (name rho-demo-b32, version 1.0.0, private)");
