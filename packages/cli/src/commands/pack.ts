/**
 * The `rho pack` arm — stage the npm publication from rho.toml. The staging
 * package.json is the one-way publication projection, generated fresh
 * every run — or, for a MIXED package (the root's authored package.json
 * spells a JS surface), the merged document: the authored JS surface
 * preserved, the rho-owned identity and dependency entries from the
 * projection. A package.json spelling no JS surface (a materialized
 * install manifest, a stale copy) is never read as authority, so
 * packing cannot drift toward a stale cache.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, join, resolve } from "node:path";
import { packStagingPath, publicationForPack } from "../manifest.js";
import { enclosingManifest, isProjectInput, manifestFromInput } from "./project.js";
import { USAGE_EXIT, displayPath, parseArgs, withManifestErrors } from "./shared.js";
import type { CommandContext } from "./context.js";

export async function runPack({ args, cmd }: CommandContext): Promise<void> {
  const { input, values } = parseArgs(
    "pack",
    args.slice(1),
    ["--out"],
    "accepted flags: --out <dir>",
    ["--out"],
    false,
    true,
  );
  if (input !== "" && !isProjectInput(input)) {
    console.error(
      `error: '${input}' is not a project directory or a rho.toml — 'rho pack' stages a rho project (the enclosing one when no argument is given)`,
    );
    process.exit(USAGE_EXIT);
  }
  const manifest = input === "" ? enclosingManifest(cmd) : manifestFromInput(cmd, input);
  const publication = withManifestErrors(() => publicationForPack(manifest));
  const staging = resolve(values.get("--out") ?? packStagingPath(manifest));
  // The ephemeral `.rho.d.ts` sidecars the bundler plugins write beside
  // the sources during a dev build never stage: the sidecar is a
  // gitignored bundler-dev convenience, promised by no resolution mode
  // and shipped by no package — the tarball's types are the facade's own
  // `.d.ts`.
  const skipEntry = (name: string): boolean =>
    name === "node_modules" ||
    name === "target" ||
    name.startsWith(".") ||
    name.endsWith(".rho.d.ts");
  const copyTree = (from: string, to: string, relative: string): void => {
    try {
      cpSync(from, to, {
        recursive: true,
        filter: (source) => {
          if (source === from) return true;
          return !skipEntry(basename(source));
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to copy '${relative}' into '${displayPath(staging)}': ${msg}`);
      process.exit(1);
    }
  };
  try {
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, "package.json"), publication.json, "utf8");
    writeFileSync(join(staging, "rho.toml"), new Uint8Array(readFileSync(manifest.filePath)));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write the publication staging into '${displayPath(staging)}': ${msg}`);
    process.exit(1);
  }
  console.log(
    publication.merged
      ? `wrote ${displayPath(join(staging, "package.json"))} (the authored JS surface merged with the projection of rho.toml)`
      : `wrote ${displayPath(join(staging, "package.json"))} (the npm publication projection of rho.toml)`,
  );
  console.log(`wrote ${displayPath(join(staging, "rho.toml"))}`);
  // The source tree, under its configured root.
  const sourceDir = join(manifest.dir, manifest.source);
  if (manifest.source === ".") {
    // The sources sit at the package root: stage the staged document's
    // own file list (the projection's carried-rho-source entries, the
    // authored surface's entries) minus the entries the dedicated steps
    // below write — the manifest, the README/LICENSE pair, the vendored
    // path targets.
    const dedicated = new Set<string>([
      "rho.toml",
      "README.md",
      "LICENSE",
      ...manifest.dependencies.filter((d) => d.kind === "path").map((d) => d.path!),
      ...publication.authoredFiles,
    ]);
    for (const name of publication.files) {
      if (dedicated.has(name)) continue;
      const full = join(manifest.dir, name);
      if (!existsSync(full)) continue;
      if (statSync(full).isDirectory()) copyTree(full, join(staging, name), name);
      else writeFileSync(join(staging, name), new Uint8Array(readFileSync(full)));
    }
  } else if (existsSync(sourceDir)) {
    copyTree(sourceDir, join(staging, manifest.source), manifest.source);
  } else {
    console.error(
      `error: source root '${manifest.source}' does not exist under ${displayPath(manifest.dir)} — '[package] source' names the directory the sources live in`,
    );
    process.exit(1);
  }
  // The vendored path targets, at their declared paths, each carrying its
  // own rho.toml so a consumer's install routes its imports transitively.
  for (const dep of manifest.dependencies) {
    if (dep.kind !== "path") continue;
    copyTree(dep.root, join(staging, dep.path), dep.path);
  }
  // README and LICENSE, when the package carries them.
  for (const name of ["README.md", "LICENSE"]) {
    const full = join(manifest.dir, name);
    if (existsSync(full)) {
      writeFileSync(join(staging, name), new Uint8Array(readFileSync(full)));
      console.log(`wrote ${displayPath(join(staging, name))}`);
    }
  }
  // The mixed package's authored surface entries: the generated facade
  // (`dist/`, the `rho build --lib` artifact set the author built before
  // packing) and the authored TS host, at the paths the merged document's
  // authored `files` list names. A missing entry stages nothing — npm's
  // own tolerance; the exports map is the author's contract with their
  // consumers, and packing before building ships exactly what is on disk.
  const stagedNames = new Set<string>([
    "rho.toml",
    "package.json",
    "README.md",
    "LICENSE",
    manifest.source,
    ...manifest.dependencies.filter((d) => d.kind === "path").map((d) => d.path!),
  ]);
  for (const name of publication.authoredFiles) {
    if (stagedNames.has(name)) continue;
    const full = join(manifest.dir, name);
    if (!existsSync(full)) continue;
    if (statSync(full).isDirectory()) copyTree(full, join(staging, name), name);
    else writeFileSync(join(staging, name), new Uint8Array(readFileSync(full)));
  }
  // The map privacy gate. A published map carries no source text by
  // default: a staged `.wasm.map` embedding `sourcesContent` refuses the
  // pack unless the manifest spells the key — `paths`, the publishable
  // spelling (package-relative sources, absolute paths refused too, so a
  // stale embedded map refuses naming the file and its cure), or an
  // explicit `"embed"`, the acknowledgment that the source text rides the
  // published artifact. The manifest's absent spelling IS the default
  // embed, so the value alone carries the law: `undefined` refused,
  // `"embed"` acknowledged, `"paths"` held to the full publishable
  // contract.
  const mapFiles: string[] = [];
  const walkMaps = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries.sort()) {
      if (skipEntry(name)) continue;
      const full = join(dir, name);
      let stat: Stats;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) walkMaps(full);
      else if (name.endsWith(".wasm.map")) mapFiles.push(full);
    }
  };
  walkMaps(staging);
  const sourcesMode = manifest.build.sourcemapSources;
  for (const mapFile of mapFiles) {
    let doc: { sources?: unknown; sourcesContent?: unknown };
    try {
      doc = JSON.parse(readFileSync(mapFile, "utf8")) as { sources?: unknown; sourcesContent?: unknown };
    } catch {
      console.error(
        `error: cannot publish: ${displayPath(mapFile)} is not a readable source map — the pack reads every staged .wasm.map to hold it to the sources law; rebuild the map and pack again`,
      );
      process.exit(1);
    }
    if (doc.sourcesContent !== undefined) {
      if (sourcesMode === undefined) {
        console.error(
          `error: cannot publish: ${displayPath(mapFile)} embeds the sources ('sourcesContent') — a published map carries no source text by default; rebuild the map with [build] sourcemap-sources = "paths", or spell sourcemap-sources = "embed" to acknowledge the source rides, and pack again`,
        );
        process.exit(1);
      }
      if (sourcesMode === "paths") {
        console.error(
          `error: cannot publish: ${displayPath(mapFile)} embeds the sources ('sourcesContent') — [build] sourcemap-sources = "paths" publishes package-relative source paths only; rebuild the map with the key set and pack again`,
        );
        process.exit(1);
      }
    }
    if (sourcesMode === "paths") {
      const sources = Array.isArray(doc.sources) ? doc.sources : [];
      for (const entry of sources) {
        if (typeof entry !== "string") continue;
        if (entry.startsWith("/") || entry.startsWith("file:") || /^[A-Za-z]:[\\/]/.test(entry)) {
          console.error(
            `error: cannot publish: ${displayPath(mapFile)} names an absolute source path ('${entry}') — [build] sourcemap-sources = "paths" publishes package-relative paths only; rebuild the map with the key set and pack again`,
          );
          process.exit(1);
        }
      }
    }
  }
  const count = readdirSync(staging).length;
  console.log(
    `staged ${displayPath(staging)} (${count} top-level entries) — 'npm pack' inside it builds the tarball`,
  );
  if (!publication.merged && existsSync(join(manifest.dir, "package.json"))) {
    console.log(
      `note: the package.json beside rho.toml was not read — packing regenerates the projection from rho.toml`,
    );
  }
  process.exit(0);
}
