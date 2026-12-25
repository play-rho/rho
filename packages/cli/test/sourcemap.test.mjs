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
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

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
      const build = rhoIn(dir, "build", "-o", "out.wasm");
      assert.equal(build.status, 0, build.stderr);
      const parsed = JSON.parse(readFileSync(join(dir, "out.wasm.map"), "utf8"));
      // Every source is the path relative to the package root — the shape
      // a shipped map names, never an absolute or machine-shaped one.
      assert.deepEqual(parsed.sources, ["src/main.rho", "src/util.rho"]);
      assert.ok(!("sourcesContent" in parsed), "the publishable spelling omits the field entirely");
      // The mappings still resolve: the original sides name real lines.
      assert.match(parsed.mappings, /^[A-Za-z0-9+/]+$/, "the mappings string rides");
    }));

  it("the sources mode rides the cache: a rebuilt paths map is the same document", () =>
    inScratch(async (dir) => {
      writeProject(dir, ['sourcemap = "external"', 'sourcemap-sources = "paths"']);
      const first = rhoIn(dir, "build", "-o", "out.wasm");
      assert.equal(first.status, 0, first.stderr);
      const map1 = readFileSync(join(dir, "out.wasm.map"), "utf8");
      const second = rhoIn(dir, "build", "-o", "out.wasm");
      assert.equal(second.status, 0, second.stderr);
      assert.equal(readFileSync(join(dir, "out.wasm.map"), "utf8"), map1, "the cached map is the same document");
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
