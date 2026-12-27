/**
 * `rho build --sourcemap` — the DevTools layer at the CLI: the external
 * spelling writes `<out>.wasm.map` beside the module and points the
 * module's `sourceMappingURL` custom section at it, the embedded spelling
 * rides a `data:` URL inside the module alone, the build without the flag
 * writes neither, a cached rebuild answers the same map from the cache, the
 * offline `wasm-opt` pass refuses the combination by name (it rewrites the
 * offsets the map names), and the `--web` glue embeds the compiled offset
 * table so a trapping export rethrows `RhoError` with the `.rho` lines on
 * its stack — while a build without the flag keeps the raw engine error
 * and a byte-identical glue.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const { rhoCachedProjectCompile } = await import("../dist/cache.js");

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-sourcemap-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The scratch dir's mutation journal: every filesystem event the dir sees
 * between `arm()` and `stop()`, named — a build writes its artifacts into
 * this dir and nothing else should touch it, so an artifact that reads
 * missing right after a status-0 build must leave a trace here (an unlink
 * surfaces as a `rename` event on Linux, a `change` on macOS; the journal
 * records both spellings). A platform that cannot watch the dir is named
 * in the journal itself — the evidence never lies by silence.
 */
function journalScratch(dir) {
  const events = [];
  let watcher;
  try {
    watcher = watch(dir, { persistent: false });
    const record = (eventName) => (_eventType, filename) => {
      events.push(`${eventName}:${filename ?? "?"}`);
    };
    watcher.on("rename", record("rename"));
    watcher.on("change", record("change"));
    watcher.on("error", (err) => events.push(`error:${err?.message ?? err}`));
  } catch (err) {
    events.push(`unavailable:${err?.code ?? err?.message ?? err}`);
  }
  return {
    events,
    stop() {
      try {
        watcher?.close();
      } catch {
        // The journal already holds what the watcher saw; a close error
        // costs nothing.
      }
    },
  };
}

/** One recursive relative listing of `root`: `path/` per dir, `path (N bytes)` per file. */
function listTree(root) {
  const rows = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch (err) {
      rows.push(`${rel || "."} (unreadable: ${err.code})`);
      return;
    }
    for (const entry of entries) {
      const child = rel ? join(rel, entry.name) : entry.name;
      if (entry.isDirectory()) {
        rows.push(`${child}/`);
        walk(child);
      } else {
        let size = "?";
        try {
          size = statSync(join(root, child)).size;
        } catch {
          // The entry vanished between the listing and the stat — the row
          // keeps the name with an honest `?`.
        }
        rows.push(`${child} (${size} bytes)`);
      }
    }
  };
  walk("");
  return rows;
}

/**
 * The `.rho-cache` contents beside a project build, read for the evidence:
 * the dir's file names, and the entry record's shape — its `map` flag names
 * whether the compile produced a map and cached it, which splits a missing
 * output map into the two possible worlds (the compile answered none, or
 * the write landed and something removed it). The record is summarized, not
 * dumped: its unit rows carry source texts.
 */
function cacheEvidence(dir) {
  const cacheDir = join(dir, ".rho-cache");
  if (!existsSync(cacheDir)) return "(no .rho-cache — the build recorded no entry)";
  const files = readdirSync(cacheDir).sort();
  const recordName = files.find((name) => name.endsWith(".json"));
  let record = null;
  if (recordName !== undefined) {
    try {
      const parsed = JSON.parse(readFileSync(join(cacheDir, recordName), "utf8"));
      record = {
        key: parsed.key,
        map: parsed.map,
        wasmSha: parsed.wasmSha,
        units: Array.isArray(parsed.units)
          ? parsed.units.map((unit) => ({ path: unit.path, sha: unit.sha, hasSource: unit.source !== undefined, stat: unit.stat !== undefined }))
          : parsed.units,
      };
    } catch (err) {
      record = `(unreadable: ${err.code})`;
    }
  }
  return { files, record };
}

/**
 * The map read with the failure's evidence: a status-0 build wrote every
 * artifact the emission made — the plain path writes the module and the map
 * synchronously and exits non-zero on any write error — so an ENOENT here
 * contradicts the build's own contract, and the error must carry the scene:
 * what the dir holds now, what the build printed, what the cache recorded,
 * what the watcher saw, and who else lives in the scratch root. A passing
 * read costs nothing beyond the read itself.
 */
async function readMapOrEvidence(dir, build, label, journal) {
  try {
    return readFileSync(join(dir, "out.wasm.map"), "utf8");
  } catch (err) {
    // The fs events the dir queued while the build ran deliver on the event
    // loop, which this synchronous body raced — a short bounded drain (the
    // failure path only) lets them land before the journal is read.
    await new Promise((resolve) => setTimeout(resolve, 25));
    await new Promise((resolve) => setTimeout(resolve, 25));
    const evidence = {
      label,
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      scratchDir: dir,
      scratchDirExists: existsSync(dir),
      scratchListing: existsSync(dir) ? listTree(dir) : "(the dir is gone)",
      outWasm: (() => {
        try {
          return `${statSync(join(dir, "out.wasm")).size} bytes`;
        } catch (statErr) {
          return `absent (${statErr.code})`;
        }
      })(),
      build: { status: build.status, stdout: build.stdout, stderr: build.stderr },
      cache: cacheEvidence(dir),
      watcherJournal: [...journal],
      scratchRoot: existsSync(SCRATCH_ROOT) ? readdirSync(SCRATCH_ROOT).sort() : "(gone)",
    };
    throw new Error(`the map read failed — ${label}; the scene:\n${JSON.stringify(evidence, null, 2)}`, { cause: err });
  }
}

const SOURCE = `fn boom(xs: Array[i32], n: i32) -> i32 {
  if n == 0 {
    return xs[3];
  }
  let v = boom(xs, n - 1);
  return v + 1;
}

pub fn go() -> i32 {
  let xs = Array.new[i32]();
  boom(xs, 2)
}
`;

/** The module's `sourceMappingURL` custom section, or undefined. */
function smSection(wasm) {
  const dv = new DataView(wasm.buffer, wasm.byteOffset, wasm.byteLength);
  const readU32 = () => {
    let r = 0, s = 0;
    for (;;) {
      const b = dv.getUint8(i++);
      r |= (b & 0x7f) << s;
      s += 7;
      if (!(b & 0x80)) return r;
    }
  };
  let i = 8;
  while (i < wasm.length) {
    const id = dv.getUint8(i++);
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      const nameLen = readU32();
      const name = new TextDecoder().decode(wasm.subarray(i, i + nameLen));
      if (name === "sourceMappingURL") return new TextDecoder().decode(wasm.subarray(i + nameLen, end));
    }
    i = end;
  }
  return undefined;
}

describe("rho build --sourcemap", () => {
  it("the external spelling writes the map beside the module and the section names it", () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), SOURCE);
      const build = rhoIn(dir, "build", "app.rho", "--sourcemap", "-o", "out.wasm");
      assert.equal(build.status, 0, build.stderr);
      assert.match(build.stdout, /wrote out\.wasm\.map/, "the map's own wrote line");
      const map = readFileSync(join(dir, "out.wasm.map"), "utf8");
      const parsed = JSON.parse(map);
      assert.equal(parsed.version, 3);
      assert.deepEqual(parsed.sources, ["app.rho"]);
      assert.ok(parsed.sourcesContent[0].includes("return xs[3];"), "sourcesContent embedded");
      const wasm = readFileSync(join(dir, "out.wasm"));
      assert.equal(smSection(wasm), "out.wasm.map", "the section names the side file");
    }));

  it("the embedded spelling rides the module alone and writes no side file", () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), SOURCE);
      const build = rhoIn(dir, "build", "app.rho", "--sourcemap=embedded", "-o", "out.wasm");
      assert.equal(build.status, 0, build.stderr);
      assert.equal(build.stdout.includes("wrote out.wasm.map"), false, "no side file");
      assert.throws(() => readFileSync(join(dir, "out.wasm.map")), "the side file does not exist");
      const url = smSection(readFileSync(join(dir, "out.wasm")));
      assert.ok(url.startsWith("data:application/json;base64,"), "the section is the data URL");
      const decoded = JSON.parse(Buffer.from(url.slice("data:application/json;base64,".length), "base64").toString("utf8"));
      assert.equal(decoded.version, 3);
    }));

  it("a build without the flag writes no map and no section — byte-identical to the plain shape", () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), SOURCE);
      const plain = rhoIn(dir, "build", "app.rho", "-o", "plain.wasm");
      assert.equal(plain.status, 0, plain.stderr);
      assert.equal(plain.stdout.includes("wrote"), true);
      assert.equal(smSection(readFileSync(join(dir, "plain.wasm"))), undefined);
      assert.throws(() => readFileSync(join(dir, "plain.wasm.map")));
      // Twice-compiled plain output stays byte-identical (the off build's own law).
      rhoIn(dir, "build", "app.rho", "-o", "plain2.wasm");
      assert.deepEqual(
        readFileSync(join(dir, "plain.wasm")),
        readFileSync(join(dir, "plain2.wasm")),
        "the plain build is stable",
      );
    }));

  it("a cached rebuild answers the same map from the cache", () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), SOURCE);
      const first = rhoIn(dir, "build", "app.rho", "--sourcemap", "-o", "out.wasm");
      assert.equal(first.status, 0, first.stderr);
      const map1 = readFileSync(join(dir, "out.wasm.map"), "utf8");
      // The second build is a cache hit (same source, same flags): the map
      // must come back from the cache, not vanish.
      const second = rhoIn(dir, "build", "app.rho", "--sourcemap", "-o", "out.wasm");
      assert.equal(second.status, 0, second.stderr);
      const map2 = readFileSync(join(dir, "out.wasm.map"), "utf8");
      assert.equal(map2, map1, "the cached map is the same document");
    }));

  it("the offline wasm-opt pass and the map refuse each other by name", () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), SOURCE);
      const refused = rhoIn(dir, "build", "app.rho", "--sourcemap", "--wasm-opt", "-o", "out.wasm");
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, /wasm-opt pass rewrites the code section/, "the refusal names the cause");
      assert.match(refused.stderr, /drop --sourcemap, or drop --wasm-opt/, "the refusal names both fixes");
      assert.throws(() => readFileSync(join(dir, "out.wasm")), "nothing was written");
    }));

  it("the --web glue embeds the offset table and rethrows RhoError with the .rho lines; the plain build keeps the raw error", () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), SOURCE);
      const mapped = rhoIn(dir, "build", "app.rho", "--sourcemap", "--web", "-o", "mapped.wasm");
      assert.equal(mapped.status, 0, mapped.stderr);
      const glueText = readFileSync(join(dir, "mapped.js"), "utf8");
      assert.match(glueText, /import \{ [^}]*\bRhoError\b[^}]*\} from "@play-rho\/runtime"/, "the runtime's trap error, imported by its own name (the glue's carrier is MappedRhoError — no alias needed)");
      assert.match(glueText, /translateWasmStack\(/, "the translation call");

      const glue = await import(pathToFileURL(join(dir, "mapped.js")));
      const load = glue[`load${"Mapped"}`];
      const m = await load(readFileSync(join(dir, "mapped.wasm")));
      let caught;
      try {
        m.go();
        assert.fail("the export should have trapped");
      } catch (err) {
        caught = err;
      }
      assert.equal(caught.name, "RhoError", "the rethrow's class");
      assert.match(caught.message, /index 3 out of bounds/, "the trap record's kind words");
      // The declaration polish law: the trap's location rides the error's
      // `at` field — the release source location, through the source map's
      // offset table (the top mapped frame of the same stack the rendering
      // translated).
      assert.equal(caught.at, "app.rho:3:12", "the structured location, top mapped frame");
      assert.match(caught.stack, /at boom \(app\.rho:3:12\)/, "the trapping frame names the .rho line:col");
      assert.match(caught.stack, /at go \(app\.rho:11:3\)/, "the entry frame names the call's line:col");
      assert.equal(m.liveObjects(), 1, "the trap's survivor law: the array go allocated stays live (a trap stops the call, never the instance)");

      // The plain build's glue: no table, so no translation and no `at` —
      // but the SAME named carrier: the kind words as the message, a
      // RhoError a consumer catches, never the engine's bare error.
      const plain = rhoIn(dir, "build", "app.rho", "--web", "-o", "plain.wasm");
      assert.equal(plain.status, 0, plain.stderr);
      const plainText = readFileSync(join(dir, "plain.js"), "utf8");
      assert.equal(plainText.includes("translateWasmStack"), false, "no translation table in the plain build");
      const plainGlue = await import(pathToFileURL(join(dir, "plain.js")));
      const plainModule = await plainGlue[`load${"Plain"}`](readFileSync(join(dir, "plain.wasm")));
      let rawCaught;
      try {
        plainModule.go();
        assert.fail("should have trapped");
      } catch (err) {
        rawCaught = err;
      }
      assert.equal(rawCaught.name, "RhoError", "the plain build names the same carrier");
      assert.match(rawCaught.message, /index 3 out of bounds/, "the kind words ride even without a table");
      assert.equal(rawCaught.at, undefined, "no table, no location");
    }));
});

/**
 * The manifest keys: `[build] sourcemap` asks for the map the same way the
 * flag does (a selected profile layers over it, the flag wins last), and
 * `[build] sourcemap-sources` decides what the map's `sources` carry —
 * `"embed"` (the default) the display paths with every source's text, and
 * `"paths"` the publishable spelling: the sources package-relative to the
 * manifest's directory and no `sourcesContent` field at all, so a shipped
 * map never carries an absolute path or the source bodies. A map spelling
 * the mode must ride the same keys on a rebuild from the cache.
 */
describe("rho build — [build] sourcemap and sourcemap-sources", () => {
  /** A two-file project whose manifest spells the given [build] rows. */
  function writeProject(dir, buildRows) {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "rho.toml"),
      ['[package]', 'name = "mapped"', 'version = "0.1.0"', "", "[build]", ...buildRows, "", ""].join("\n"),
    );
    writeFileSync(join(dir, "src", "main.rho"), 'import "util";\n\npub fn go() -> i32 {\n  return util.twice(21);\n}\n');
    writeFileSync(join(dir, "src", "util.rho"), "pub fn twice(n: i32) -> i32 { return n * 2; }\n");
  }

  it("the [build] sourcemap key asks for the map exactly as the flag does", () =>
    inScratch(async (dir) => {
      writeProject(dir, ['sourcemap = "external"']);
      const build = rhoIn(dir, "build", "-o", "out.wasm");
      assert.equal(build.status, 0, build.stderr);
      assert.match(build.stdout, /wrote out\.wasm\.map/, "the map's own wrote line");
      const parsed = JSON.parse(readFileSync(join(dir, "out.wasm.map"), "utf8"));
      assert.equal(parsed.version, 3);
      // The embed spelling is the default sources mode: the root file at
      // its display path, the imported unit at its full display path, the
      // texts embedded.
      assert.deepEqual(parsed.sources.slice(0, 1), ["src/main.rho"]);
      assert.ok(isAbsolute(parsed.sources[1]), "the imported unit's display path, the embed spelling");
      assert.ok(parsed.sourcesContent[0].includes("util.twice"), "sourcesContent embedded");
      // The flag overrides the key: the embedded spelling wins last.
      const overridden = rhoIn(dir, "build", "-o", "emb.wasm", "--sourcemap=embedded");
      assert.equal(overridden.status, 0, overridden.stderr);
      assert.throws(() => readFileSync(join(dir, "emb.wasm.map")), "the embedded spelling writes no side file");
    }));

  it("sourcemap-sources = \"paths\" publishes package-relative sources and no sourcesContent", () =>
    inScratch(async (dir) => {
      writeProject(dir, ['sourcemap = "external"', 'sourcemap-sources = "paths"']);
      const journal = journalScratch(dir);
      try {
        const build = rhoIn(dir, "build", "-o", "out.wasm");
        assert.equal(build.status, 0, build.stderr);
        assert.match(build.stdout, /wrote out\.wasm\.map/, "the map's own wrote line");
        const parsed = JSON.parse(await readMapOrEvidence(dir, build, "the first build's map", journal.events));
        // Every source is the path relative to the package root — the shape
        // a shipped map names, never an absolute or machine-shaped one.
        assert.deepEqual(parsed.sources, ["src/main.rho", "src/util.rho"]);
        assert.ok(!("sourcesContent" in parsed), "the publishable spelling omits the field entirely");
        // The mappings still resolve: the original sides name real lines.
        assert.match(parsed.mappings, /^[A-Za-z0-9+/]+$/, "the mappings string rides");
      } finally {
        journal.stop();
      }
    }));

  it("the sources mode rides the cache: a rebuilt paths map is the same document", () =>
    inScratch(async (dir) => {
      writeProject(dir, ['sourcemap = "external"', 'sourcemap-sources = "paths"']);
      const journal = journalScratch(dir);
      try {
        const first = rhoIn(dir, "build", "-o", "out.wasm");
        assert.equal(first.status, 0, first.stderr);
        assert.match(first.stdout, /wrote out\.wasm\.map/, "the first build's map wrote line");
        const map1 = await readMapOrEvidence(dir, first, "the first build's map", journal.events);
        const second = rhoIn(dir, "build", "-o", "out.wasm");
        assert.equal(second.status, 0, second.stderr);
        assert.match(second.stdout, /wrote out\.wasm\.map/, "the rebuilt build's map wrote line");
        assert.equal(await readMapOrEvidence(dir, second, "the rebuilt build's map", journal.events), map1, "the cached map is the same document");
      } finally {
        journal.stop();
      }
    }));

  it("a single-file build under a manifest spells the paths relative to the package root", () =>
    inScratch(async (dir) => {
      writeProject(dir, ['sourcemap = "external"', 'sourcemap-sources = "paths"']);
      const build = rhoIn(dir, "build", "src/main.rho", "-o", "out.wasm");
      assert.equal(build.status, 0, build.stderr);
      const parsed = JSON.parse(readFileSync(join(dir, "out.wasm.map"), "utf8"));
      assert.deepEqual(parsed.sources, ["src/main.rho", "src/util.rho"]);
      assert.ok(!("sourcesContent" in parsed));
    }));

  it("the manifest-key map refuses the offline wasm-opt pass by the same wall", () =>
    inScratch(async (dir) => {
      writeProject(dir, ['sourcemap = "external"', 'wasm-opt = true']);
      const refused = rhoIn(dir, "build", "-o", "out.wasm");
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, /wasm-opt pass rewrites the code section/);
      assert.throws(() => readFileSync(join(dir, "out.wasm")), "nothing was written");
    }));

  it("a profile layers the sources mode over [build]; a bad spelling refuses at the manifest", () =>
    inScratch(async (dir) => {
      writeProject(dir, ['sourcemap = "external"', 'sourcemap-sources = "embed"', "", "[profiles.ship]", 'sourcemap-sources = "paths"']);
      const profiled = rhoIn(dir, "build", "--profile", "ship", "-o", "out.wasm");
      assert.equal(profiled.status, 0, profiled.stderr);
      const parsed = JSON.parse(readFileSync(join(dir, "out.wasm.map"), "utf8"));
      assert.deepEqual(parsed.sources, ["src/main.rho", "src/util.rho"]);
      assert.ok(!("sourcesContent" in parsed), "the profile's spelling wins over [build]");

      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "mapped"', 'version = "0.1.0"', "", "[build]", 'sourcemap-sources = "relative"', "", ""].join("\n"),
      );
      const bad = rhoIn(dir, "build", "-o", "out.wasm");
      assert.equal(bad.status, 1);
      assert.equal(
        bad.stderr,
        'error: rho.toml: \'sourcemap-sources\' must be "embed" or "paths", found string\n',
        "the two-state key refuses by name at the manifest",
      );
    }));
});

/**
 * The shared cache's serve-shape law at the exact seam the node-26 CI red
 * rode: a compile the cache does not store — the caller's `noStore`, or a
 * compiler build the identity cannot attest (`compilerBuildIdentity`'s
 * fail-closed law answers undefined on a resolution, walk or read failure,
 * and the runner's process storm made two builds land there) — still
 * answers what the compile answered. The bytes alone were never the whole
 * answer: a build that asked for a map must receive the map's JSON even
 * when no entry lands, the same shape a stored entry serves back. The red
 * was this arm dropping the map: the manifest-project builds wrote the
 * module, printed no map line, and exited 0 map-less, while the
 * single-file and --profile builds beside them attested fine.
 */
describe("the unstored compile's served shape still carries the map", () => {
  it("a noStore compile answers the source map the build asked for, and records no entry", () =>
    inScratch(async (dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        join(dir, "rho.toml"),
        ['[package]', 'name = "mapped"', 'version = "0.1.0"', "", "[build]", 'sourcemap = "external"', 'sourcemap-sources = "paths"', "", ""].join("\n"),
      );
      const mainText = 'import "util";\n\npub fn go() -> i32 {\n  return util.twice(21);\n}\n';
      const utilText = "pub fn twice(n: i32) -> i32 { return n * 2; }\n";
      writeFileSync(join(dir, "src", "main.rho"), mainText);
      writeFileSync(join(dir, "src", "util.rho"), utilText);
      const manifestText = readFileSync(join(dir, "rho.toml"), "utf8");
      const theMap = JSON.stringify({ version: 3, sources: ["src/main.rho", "src/util.rho"] });
      const outcome = rhoCachedProjectCompile({
        file: join(dir, "src", "main.rho"),
        source: mainText,
        manifestPath: join(dir, "rho.toml"),
        manifestText,
        mode: "build",
        modulePath: "src/main.rho",
        build: { sourcemap: "external", sourcemapSources: "paths" },
        compile: () => ({
          ok: true,
          wasm: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]),
          modules: [
            { path: "src/main.rho", source: mainText },
            { path: join(dir, "src", "util.rho"), source: utilText },
          ],
          noStore: true,
          sourceMap: theMap,
        }),
      });
      assert.equal(outcome.ok, true);
      assert.equal(outcome.hit, false, "the noStore compile is not a hit");
      assert.equal(outcome.sourceMap, theMap, "the compile's own map answers the lookup, unstored or not");
      assert.equal(existsSync(join(dir, ".rho-cache")), false, "nothing was recorded beside the manifest");
    }));
});
