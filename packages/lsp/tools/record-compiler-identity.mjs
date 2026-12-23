/**
 * The artifact's compiler-identity record: a content hash of the
 * `@play-rho/compiler` tree this package was built against, written to
 * `dist/src/compiler-identity.json` after `tsc` emits. The startup
 * self-check (`src/identity.ts`) reads it and re-hashes the compiler the
 * running server actually resolved; the degrade laws keep the check inert
 * (a mismatch warns and the session continues).
 *
 * Run by the package's `build` script, never by hand. Exits 0 on every
 * inability (the compiler did not resolve, the tree did not read) — the
 * record is an honesty aid, not a gate; the self-check's "unrecorded"
 * status covers its absence.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashTree, resolveCompilerRoot } from "../dist/src/identity.js";

const HERE = fileURLToPath(new URL("..", import.meta.url));

// The compiler root resolves the way the running server resolves it: the
// ESM main entry through the workspace resolution (identity.js is the
// resolving module, sitting in this package's dist), then the nearest
// enclosing package root. The exports map hides package.json, so the
// entry file's directory walk is the honest route.
const compilerRoot = resolveCompilerRoot();

if (compilerRoot === undefined) {
  console.log("record-compiler-identity: @play-rho/compiler did not resolve; no record written");
} else {
  const compilerPackageJson = join(compilerRoot, "package.json");
  const distDir = join(compilerRoot, "dist");
  const treeDir = existsSync(distDir) ? distDir : compilerRoot;
  const hash = hashTree(treeDir);
  if (hash === undefined) {
    console.log(`record-compiler-identity: ${treeDir} did not read; no record written`);
  } else {
    let version = "unknown";
    try {
      version = JSON.parse(readFileSync(compilerPackageJson, "utf8")).version ?? version;
    } catch {
      // The record stays useful without the version string.
    }
    const outDir = join(HERE, "dist", "src");
    mkdirSync(outDir, { recursive: true });
    const record = { compiler: "@play-rho/compiler", version, hash };
    writeFileSync(join(outDir, "compiler-identity.json"), `${JSON.stringify(record, null, 2)}\n`);
    console.log(`record-compiler-identity: @play-rho/compiler ${version} hash ${hash.slice(0, 12)}… recorded`);
  }
}
