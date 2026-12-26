#!/usr/bin/env node
/**
 * The release publish driver: the one place that knows HOW a public
 * package leaves the machine, so the workflow's jobs stay small and
 * resumable and the package list lives only in the catalog.
 *
 * The list is `tools/public-packages.mjs`'s PUBLIC — the same catalog
 * `tools/publish.test.mjs` packs and audits; this script never carries its
 * own copy. Sharding splits that one list contiguously, so the workflow can
 * spread the publish over bounded jobs and a re-run resumes where the last
 * one stopped.
 *
 * Per package, in order:
 *   1. `npm view <name>@<version>` — when the registry already has the
 *      exact version, the package is skipped by name. This is what makes a
 *      resumed run safe: a shard that died mid-way can be re-run (or the
 *      whole publish re-dispatched) without re-publishing anything.
 *   2. `pnpm publish --access public --no-git-checks` for the rest — pnpm
 *      substitutes the `workspace:^` ranges (plain `npm publish` does not),
 *      and the package's `prepack` hook builds its own closure first.
 *
 * The dist-tag law (spec/versions.md): a prerelease version — the hyphen —
 * publishes under `alpha`, never `latest`, so a prerelease never becomes a
 * consumer's default install.
 *
 * `--dry-run` passes npm's dry-run through pnpm: the full publish path
 * (the prepack builds, the pack, the manifest checks) rehearses without
 * touching the registry and without registry credentials.
 *
 * Usage:
 *   node tools/publish-packages.mjs --list
 *       print the plan (packages per shard, the dist-tag each version
 *       takes), then exit 0.
 *   node tools/publish-packages.mjs [--shard N --shards M] [--all]
 *       [--dry-run] [--pack-only --pack-destination DIR] [--registry URL]
 *       [--only NAME]
 *
 * `--shard N --shards M` publishes the Nth contiguous slice of M (1-based);
 * `--all` is the whole list in one run. Exactly one of the two forms is
 * required. Exit status: 0 when every package published or was skipped as
 * already published; 1 when any publish failed (a resumed run picks the
 * rest up).
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLIC, npmName } from "./public-packages.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function usage(exitCode = 2) {
  console.log(`usage: node tools/publish-packages.mjs --list
       node tools/publish-packages.mjs (--all | --shard N --shards M) [--dry-run] [--pack-only --pack-destination DIR] [--registry URL] [--only NAME]`);
  process.exit(exitCode);
}

function parseArgs(argv) {
  const opts = {
    list: false,
    all: false,
    shard: 0,
    shards: 0,
    dryRun: false,
    packOnly: false,
    packDestination: "",
    registry: "",
    only: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--list") opts.list = true;
    else if (a === "--all") opts.all = true;
    else if (a === "--shard") opts.shard = Number(argv[++i] ?? NaN);
    else if (a === "--shards") opts.shards = Number(argv[++i] ?? NaN);
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--pack-only") opts.packOnly = true;
    else if (a === "--pack-destination") opts.packDestination = argv[++i] ?? "";
    else if (a === "--registry") opts.registry = argv[++i] ?? "";
    else if (a === "--only") opts.only = argv[++i] ?? "";
    else usage();
  }
  if (!opts.list) {
    const selected = opts.all || opts.only !== "" || (opts.shard > 0 && opts.shards >= opts.shard);
    if (!selected) usage();
    if (opts.all && (opts.shard !== 0 || opts.shards !== 0 || opts.only !== "")) usage();
    if (opts.packOnly && !opts.packDestination) usage();
  }
  return opts;
}

/** The contiguous slice of PUBLIC shard `shard` of `shards` covers. */
function shardOf(shard, shards) {
  const start = Math.ceil((PUBLIC.length * (shard - 1)) / shards);
  const end = Math.ceil((PUBLIC.length * shard) / shards);
  return PUBLIC.slice(start, end);
}

/** The package manifest's version — the thing the workflow verified against
 * the tag before this script ever runs. */
function versionOf(pkg) {
  const manifest = JSON.parse(readFileSync(join(ROOT, "packages", pkg, "package.json"), "utf8"));
  if (typeof manifest.version !== "string" || manifest.version === "") {
    throw new Error(`packages/${pkg}/package.json carries no version`);
  }
  return manifest.version;
}

function run(cmd, args, env = {}) {
  return spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

/**
 * Is `<name>@<version>` already on the registry? Distinguishes a genuine
 * "not found" (a safe skip) from any other failure (a loud one): a broken
 * network or a broken registry must never read as "not published yet".
 * Returns "published", "absent", or "unknown".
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
  // npm reports a miss with code E404; anything else is not an answer.
  const combined = `${view.stderr}\n${view.stdout}`;
  if (/(^|\s)code E404/.test(combined) || /\bE404\b/.test(combined)) return "absent";
  return "unknown";
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  let packages;
  if (opts.list) {
    const shards = opts.shards > 0 ? opts.shards : 3;
    console.log(`the public list is tools/public-packages.mjs's PUBLIC (${PUBLIC.length} packages)`);
    for (let s = 1; s <= shards; s++) {
      const slice = shardOf(s, shards);
      console.log(`\nshard ${s}/${shards} (${slice.length} packages):`);
      for (const pkg of slice) {
        const version = versionOf(pkg);
        const distTag = version.includes("-") ? "alpha" : "latest";
        console.log(`  ${npmName(pkg)} ${version} -> dist-tag ${distTag}`);
      }
    }
    return;
  }

  packages = opts.all ? [...PUBLIC] : shardOf(opts.shard, opts.shards);
  if (opts.only !== "") {
    const entry = PUBLIC.find((pkg) => npmName(pkg) === opts.only || pkg === opts.only);
    if (entry === undefined) {
      console.error(`publish-packages: '${opts.only}' is not a public package (tools/public-packages.mjs)`);
      process.exit(2);
    }
    packages = [entry];
  }

  console.log(
    `publish-packages: ${packages.length} package(s)` +
      `${opts.dryRun ? " [DRY RUN — the registry is not touched]" : ""}` +
      `${opts.packOnly ? ` [pack only -> ${opts.packDestination}]` : ""}`,
  );

  let published = 0;
  let skipped = 0;
  let failed = 0;
  for (const pkg of packages) {
    const name = npmName(pkg);
    const version = versionOf(pkg);
    const distTagArgs = version.includes("-") ? ["--tag", "alpha"] : [];

    if (opts.packOnly) {
      const packed = run("pnpm", ["--filter", name, "pack", "--pack-destination", opts.packDestination]);
      if (packed.status !== 0) {
        console.log(`FAIL   ${name} ${version} — pack exited ${packed.status}\n${packed.stderr || packed.stdout}`);
        failed++;
        continue;
      }
      console.log(`PACKED ${name} ${version}`);
      published++;
      continue;
    }

    // The resumable skip: an exact version the registry already has is
    // never published twice. An unreadable registry stops the run loudly.
    const state = registryState(name, version, opts.registry);
    if (state === "published") {
      console.log(`SKIP   ${name} ${version} — already on the registry (resumed run)`);
      skipped++;
      continue;
    }
    if (state === "unknown") {
      console.log(`FAIL   ${name} ${version} — the registry state could not be read (npm view); not publishing on an unreadable registry`);
      failed++;
      continue;
    }

    const args = ["--filter", name, "publish", "--access", "public", "--no-git-checks"];
    if (opts.dryRun) args.push("--dry-run");
    args.push(...distTagArgs);
    const publishedRun = run("pnpm", args);
    if (publishedRun.status !== 0) {
      console.log(`FAIL   ${name} ${version} — publish exited ${publishedRun.status}\n${publishedRun.stderr || publishedRun.stdout}`);
      failed++;
      continue;
    }
    console.log(`OK     ${name} ${version}${opts.dryRun ? " (dry run)" : ""}${distTagArgs.length > 0 ? " -> alpha" : ""}`);
    published++;
  }

  console.log(
    `\npublish-packages: ${published} ${opts.packOnly ? "packed" : "published"}, ${skipped} skipped (already on the registry), ${failed} failed` +
      (opts.dryRun ? " — dry run: nothing was written to the registry" : ""),
  );
  process.exit(failed === 0 ? 0 : 1);
}

main();
