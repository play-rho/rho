#!/usr/bin/env node
/**
 * The registry install/import smoke: for the public packages, prove a
 * CONSUMER can get the exact released version off a registry and use it —
 * the post-publish leg of the release workflow, and the rehearsal tool
 * before one.
 *
 * Per package, in order:
 *   1. ask the registry for `<name>@<version>`; the script skips BY NAME
 *      when the registry has no such version — the shape of every run
 *      before the first publication. A registry that cannot answer at all
 *      (network down, wrong URL) is never read as "not published yet": the
 *      package fails loudly instead.
 *   2. install it into a fresh consumer under the OS temp dir — never under
 *      the repository, so nothing can resolve through a workspace
 *      node_modules; the install is exactly what `npm install` does at a
 *      user's desk, resolving the package's declared dependencies from the
 *      same registry.
 *   3. use it the way a consumer would:
 *      - a package with an importable entry (exports/main, no bin) is
 *        imported from the installed copy — the module must load and
 *        expose a surface;
 *      - a package whose surface is executables (`bin`) has its bin files
 *        checked for presence and a node shebang — importing a bin would
 *        execute it, so existence is the proof;
 *      - a pure rho source package (no exports, no main, no bin — the
 *        publication surface is rho sources) must have shipped its
 *        `rho.toml` and its source tree.
 *
 * `--tarballs DIR` (the rehearsal form, what the dry-run publish output
 * feeds) installs from the packed tarballs in DIR instead of the registry:
 * the same install/import law against the artifacts the publish would
 * ship, with no registry write and no credentials. `--registry URL` points
 * both the version probe and the installs at a registry (a local
 * verdaccio-style one for a rehearsal, the real one in CI).
 *
 * Usage:
 *   node tools/registry-install-smoke.mjs --list
 *   node tools/registry-install-smoke.mjs [--all | --shard N --shards M]
 *        [--tarballs DIR] [--registry URL] [--only NAME]
 *
 * Exit status: 0 when every package used (or skipped as not-yet-published);
 * 1 when any install or use failed.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PUBLIC, npmName } from "./public-packages.mjs";

const ROOT = new URL("..", import.meta.url).pathname;

function usage(exitCode = 2) {
  console.log(`usage: node tools/registry-install-smoke.mjs --list
       node tools/registry-install-smoke.mjs (--all | --shard N --shards M) [--tarballs DIR] [--registry URL] [--only NAME]`);
  process.exit(exitCode);
}

function parseArgs(argv) {
  const opts = { list: false, all: false, shard: 0, shards: 0, tarballs: "", registry: "", only: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--list") opts.list = true;
    else if (a === "--all") opts.all = true;
    else if (a === "--shard") opts.shard = Number(argv[++i] ?? NaN);
    else if (a === "--shards") opts.shards = Number(argv[++i] ?? NaN);
    else if (a === "--tarballs") opts.tarballs = argv[++i] ?? "";
    else if (a === "--registry") opts.registry = argv[++i] ?? "";
    else if (a === "--only") opts.only = argv[++i] ?? "";
    else usage();
  }
  if (!opts.list) {
    const selected = opts.all || opts.only !== "" || (opts.shard > 0 && opts.shards >= opts.shard);
    if (!selected) usage();
    if (opts.all && (opts.shard !== 0 || opts.shards !== 0 || opts.only !== "")) usage();
  }
  return opts;
}

/** The contiguous slice of PUBLIC shard `shard` of `shards` covers — the
 * same split `tools/publish-packages.mjs` uses, so a publish shard can be
 * smoked as itself. */
function shardOf(shard, shards) {
  const start = Math.ceil((PUBLIC.length * (shard - 1)) / shards);
  const end = Math.ceil((PUBLIC.length * shard) / shards);
  return PUBLIC.slice(start, end);
}

function versionOf(pkg) {
  const manifest = JSON.parse(readFileSync(join(ROOT, "packages", pkg, "package.json"), "utf8"));
  return manifest.version;
}

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", ...opts });
}

/**
 * Is `<name>@<version>` on the registry? "absent" is the named skip's
 * shape; anything else that is not "published" fails the run — a broken
 * registry must never read as pre-publication.
 */
function registryState(name, version, registry) {
  const args = [
    "view", `${name}@${version}`, "version",
    // A bounded probe: the answer must arrive promptly, and an unreadable
    // registry must fail the package loudly rather than hang the run.
    "--fetch-retries=1", "--fetch-retry-mintimeout=1000", "--fetch-retry-maxtimeout=2000", "--fetch-timeout=15000",
  ];
  if (registry !== "") args.push("--registry", registry);
  const view = run("npm", args);
  if (view.status === 0 && view.stdout.trim() !== "") return "published";
  const combined = `${view.stderr}\n${view.stdout}`;
  if (/(^|\s)code E404/.test(combined) || /\bE404\b/.test(combined)) return "absent";
  return "unknown";
}

/** The tarball `pnpm pack` wrote for a package in `--pack-destination DIR`
 * (scoped names flatten to `scope-name-version.tgz`). */
function tarballFor(name, version, dir) {
  const flat = `${name.replaceAll("@", "").replaceAll("/", "-")}-${version}.tgz`;
  const path = join(dir, flat);
  return existsSync(path) ? path : "";
}

/**
 * The consumer law for one installed package. Returns a line for the tally,
 * or throws with the failure.
 */
async function useInstalledPackage(name, installedDir, consumerDir) {
  const manifest = JSON.parse(readFileSync(join(installedDir, "package.json"), "utf8"));

  // Pure rho source package: the publication surface is the manifest and
  // the sources; there is no JavaScript entry to import.
  if (manifest.exports === undefined && manifest.main === undefined && manifest.bin === undefined) {
    if (!existsSync(join(installedDir, "rho.toml")) || !existsSync(join(installedDir, "src"))) {
      throw new Error("a pure rho package must ship rho.toml and its src tree");
    }
    return "rho surface (rho.toml + src)";
  }

  // Executable surface: bins exist and carry a node shebang. Importing one
  // would EXECUTE it — existence is the proof.
  if (manifest.bin !== undefined) {
    const bins = typeof manifest.bin === "string" ? { [name.split("/").pop()]: manifest.bin } : manifest.bin;
    for (const [bin, rel] of Object.entries(bins)) {
      const binPath = join(installedDir, rel);
      if (!existsSync(binPath)) throw new Error(`bin '${bin}' (${rel}) is missing from the install`);
      const first = readFileSync(binPath, "utf8").split("\n")[0] ?? "";
      if (!first.startsWith("#!")) throw new Error(`bin '${bin}' has no node shebang (first line: ${first})`);
    }
    return `${Object.keys(bins).length} bin(s) with node shebangs`;
  }

  // Importable surface: resolve the entry the way a consumer's import
  // would pick it and import the installed copy.
  const dot = typeof manifest.exports === "string" ? manifest.exports : manifest.exports?.["."];
  const entry =
    typeof dot === "string" ? dot : (dot?.import ?? dot?.default ?? dot?.node) ?? manifest.main;
  if (typeof entry !== "string" || entry === "") {
    throw new Error("no importable entry (exports['.'] / main) in the installed manifest");
  }
  const entryPath = join(installedDir, entry);
  if (!existsSync(entryPath)) throw new Error(`the entry ${entry} is missing from the install`);
  const mod = await import(pathToFileURL(entryPath).href);
  const surface = Object.keys(mod ?? {});
  if (surface.length === 0) throw new Error("the imported module exposes no surface");
  return `imported (${surface.length} export(s))`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  let packages;
  if (opts.list) {
    console.log(`the public list is tools/public-packages.mjs's PUBLIC (${PUBLIC.length} packages)`);
    console.log(PUBLIC.map(npmName).join("\n"));
    return;
  }
  packages = opts.all ? [...PUBLIC] : shardOf(opts.shard, opts.shards);
  if (opts.only !== "") {
    const entry = PUBLIC.find((pkg) => npmName(pkg) === opts.only || pkg === opts.only);
    if (entry === undefined) {
      console.error(`registry-install-smoke: '${opts.only}' is not a public package (tools/public-packages.mjs)`);
      process.exit(2);
    }
    packages = [entry];
  }

  console.log(
    `registry-install-smoke: ${packages.length} package(s) from ` +
      (opts.tarballs !== "" ? `the packed tarballs in ${opts.tarballs}` : (opts.registry !== "" ? opts.registry : "the default registry")),
  );

  const consumersRoot = mkdtempSync(join(tmpdir(), "rho-registry-smoke-"));
  let used = 0;
  let skipped = 0;
  let failed = 0;
  try {
    for (const pkg of packages) {
      const name = npmName(pkg);
      const version = versionOf(pkg);

      let source;
      if (opts.tarballs !== "") {
        source = tarballFor(name, version, opts.tarballs);
        if (source === "") {
          console.log(`FAIL   ${name} ${version} — no packed tarball in ${opts.tarballs} (${name.replaceAll("@", "").replaceAll("/", "-")}-${version}.tgz)`);
          failed++;
          continue;
        }
      } else {
        const state = registryState(name, version, opts.registry);
        if (state === "absent") {
          console.log(`SKIP   ${name} ${version} — not on the registry yet (pre-publication; re-run after the publish)`);
          skipped++;
          continue;
        }
        if (state !== "published") {
          console.log(`FAIL   ${name} ${version} — the registry state could not be read (npm view); a broken registry is not pre-publication`);
          failed++;
          continue;
        }
        source = `${name}@${version}`;
      }

      // A fresh consumer per package, under the OS temp dir: nothing can
      // resolve through a workspace node_modules from here.
      const consumer = mkdtempSync(join(consumersRoot, `${name.replaceAll("@", "").replaceAll("/", "-")}-`));
      const installArgs = ["install", "--prefix", consumer, "--no-audit", "--no-fund", "--loglevel", "warn"];
      if (opts.registry !== "" && opts.tarballs === "") installArgs.push("--registry", opts.registry);
      installArgs.push(source);
      const installed = run("npm", installArgs);
      if (installed.status !== 0) {
        console.log(`FAIL   ${name} ${version} — install exited ${installed.status}\n${installed.stderr || installed.stdout}`);
        failed++;
        continue;
      }
      const installedDir = join(consumer, "node_modules", ...name.split("/"));
      if (!existsSync(installedDir)) {
        console.log(`FAIL   ${name} ${version} — the install produced no package directory`);
        failed++;
        continue;
      }
      try {
        const how = await useInstalledPackage(name, installedDir, consumer);
        console.log(`OK     ${name} ${version} — ${how}`);
        used++;
      } catch (err) {
        console.log(`FAIL   ${name} ${version} — ${err?.message ?? err}`);
        failed++;
      }
    }
  } finally {
    rmSync(consumersRoot, { recursive: true, force: true });
  }

  console.log(`\nregistry-install-smoke: ${used} used, ${skipped} skipped (not on the registry yet), ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
