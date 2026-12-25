/**
 * Path-shaped projects: every scratch elsewhere in this suite is ASCII, so
 * the path arithmetic the CLI does — sourcemap sources relativization, the
 * pack staging and the tarball's member names, the watch set — has no pin
 * carrying names a user's machine actually carries. These tests build, run,
 * package and watch inside a directory whose absolute path holds SPACES and
 * one whose name is CJK, exactly the way a user does: the built CLI as a
 * new process per command. The harness pieces (the atomic save, the watch
 * session, the zip reader) follow watch.test.mjs and build.test.mjs.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { declareWorkspace } from "./std-fixture.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-paths-"));
  declareWorkspace(dir);
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The entries of one of `rho package`'s STORE zips, from the central
 * directory: `{ name, data }` with the file data decoded as UTF-8 text
 * (the same reader build.test.mjs pins its own zips with).
 */
function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, "zip: end of central directory found");
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const entries = [];
  for (let n = 0; n < count; n++) {
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const localNameLen = view.getUint16(localOffset + 26, true);
    const dataStart = localOffset + 30 + localNameLen;
    entries.push({ name, data: new TextDecoder().decode(bytes.subarray(dataStart, dataStart + size)) });
    at += 46 + nameLen;
  }
  return entries;
}

/**
 * A save a watching session can never see half-written: the text lands in a
 * sibling temp file and rename(2) swaps it in (the watch harness's own
 * primitive).
 */
function save(file, text) {
  const tmp = `${file}.pathstest-tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

const OK_LINE = /^\d\d:\d\d:\d\d ok — \d+\.\d+ ms$/gm;

/** A watch session: the CLI as a child process, its output accumulated. */
class Watch {
  constructor(cwd, args, debounceMs) {
    this.proc = spawn(process.execPath, [CLI, ...args], {
      cwd,
      env: { ...process.env, RHO_WATCH_DEBOUNCE_MS: String(debounceMs) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.stdout = "";
    this.stderr = "";
    this.proc.stdout.on("data", (d) => (this.stdout += d));
    this.proc.stderr.on("data", (d) => (this.stderr += d));
    this.exited = new Promise((resolve) => this.proc.once("close", (code) => resolve(code)));
  }

  async waitFor(regex, nth = null, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const matches = this.stdout.match(regex);
      if (matches !== null && (nth === null || matches.length >= nth)) return matches;
      if (Date.now() > deadline) {
        throw new Error(
          `timed out waiting for ${regex} — stdout:\n${this.stdout}\nstderr:\n${this.stderr}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  stop() {
    this.proc.kill("SIGINT");
  }
}

async function withSession(cwd, args, body, debounceMs = 25) {
  const session = new Watch(cwd, args, debounceMs);
  try {
    return await body(session);
  } finally {
    session.stop();
  }
}

/** A two-source project whose manifest spells the given [build] rows. */
function writeProject(dir, name, buildRows) {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, "rho.toml"),
    ["[package]", `name = "${name}"`, 'version = "0.2.0"', "", "[build]", ...buildRows, "", ""].join("\n"),
  );
  writeFileSync(join(dir, "src", "main.rho"), 'import "util";\n\nfn main() -> i32 {\n  println(util.twice(21));\n  0\n}\n');
  writeFileSync(join(dir, "src", "util.rho"), "pub fn twice(n: i32) -> i32 {\n  return n * 2;\n}\n");
  return dir;
}

describe("path-shaped projects — a directory whose absolute path holds spaces", () => {
  it("paths-mode maps relativize under the spaced root; the cached rebuild answers the same document", () =>
    inScratch((dir) => {
      const project = writeProject(join(dir, "rho pro ject"), "spaced", ['sourcemap = "external"', 'sourcemap-sources = "paths"']);
      const built = rhoIn(project, "build");
      assert.equal(built.status, 0, built.stderr);
      const mapPath = join(project, "target", "spaced", "spaced.wasm.map");
      const first = readFileSync(mapPath, "utf8");
      const parsed = JSON.parse(first);
      // The relativization must peel the spaced absolute root off exactly:
      // every source is the package-relative spelling, never the absolute
      // path with its spaces, never a mangled remainder of the split.
      assert.deepEqual(parsed.sources, ["src/main.rho", "src/util.rho"]);
      assert.ok(!("sourcesContent" in parsed), "the publishable spelling omits the field");
      // The rebuild answers the same document from the cache — the spaced
      // path's cache identity keys the same entry twice.
      const again = rhoIn(project, "build");
      assert.equal(again.status, 0, again.stderr);
      assert.equal(readFileSync(mapPath, "utf8"), first, "the cached map is the same document");
    }));

  it("the embed spelling carries the spaced absolute display path through the map", () =>
    inScratch((dir) => {
      const project = writeProject(join(dir, "rho pro ject"), "spaced", ['sourcemap = "external"']);
      const built = rhoIn(project, "build");
      assert.equal(built.status, 0, built.stderr);
      const parsed = JSON.parse(readFileSync(join(project, "target", "spaced", "spaced.wasm.map"), "utf8"));
      // The root unit rides its package-relative display name; the imported
      // unit's display path is absolute and must carry the spaces verbatim
      // through the map JSON — the space is the pin.
      assert.deepEqual(parsed.sources.slice(0, 1), ["src/main.rho"]);
      const imported = parsed.sources[1];
      assert.ok(imported.includes(" "), `the spaced display path should carry the space: ${imported}`);
      assert.ok(imported.includes("rho pro ject"), `the spaced directory is in the display path: ${imported}`);
      assert.ok(imported.endsWith("/src/util.rho"), `the imported unit's display path: ${imported}`);
      assert.ok(parsed.sourcesContent[1].includes("twice"), "sourcesContent embedded");
    }));

  it("rho run works under the spaced root, and a trap names the spaced path", () =>
    inScratch((dir) => {
      const project = writeProject(join(dir, "rho pro ject"), "spaced", []);
      const ran = rhoIn(project, "run");
      assert.equal(ran.status, 0, ran.stderr);
      assert.equal(ran.stdout, "42\n");

      // The trap's diagnostic carries the path as given — spaces and all —
      // at the trapping expression's own line:column.
      const trapPath = join(project, "trap.rho");
      writeFileSync(trapPath, "fn main() -> i32 {\n  let xs = Array.new[i32]();\n  xs[3]\n}\n");
      const trapped = rho("run", trapPath);
      assert.equal(trapped.status, 1);
      // The project manifest above the file logs the run's mode line first;
      // the error line trails it and names the spaced path verbatim.
      const errorLine = trapped.stderr.split("\n").filter((line) => line !== "").pop() ?? "";
      assert.equal(
        errorLine,
        `error: index 3 out of bounds (length 0) at ${trapPath}:3:3`,
        "the trap names the spaced path",
      );
    }));
});

describe("path-shaped projects — a CJK-named directory", () => {
  /** npm's environment for a run under the test's scratch dir (hermetic cache, as pack-sync.test.mjs). */
  function npmEnv(scratch) {
    return { ...process.env, npm_config_cache: join(scratch, "npm-cache") };
  }

  it("build, run and package under the CJK root: the zip's members round-trip", () =>
    inScratch((dir) => {
      const project = writeProject(join(dir, "中文项目"), "app", ['sourcemap = "external"', 'sourcemap-sources = "paths"']);
      const ran = rhoIn(project, "run");
      assert.equal(ran.status, 0, ran.stderr);
      assert.equal(ran.stdout, "42\n");

      const built = rhoIn(project, "build");
      assert.equal(built.status, 0, built.stderr);
      const parsed = JSON.parse(readFileSync(join(project, "target", "app", "app.wasm.map"), "utf8"));
      assert.deepEqual(parsed.sources, ["src/main.rho", "src/util.rho"], "paths mode relativizes under the CJK root");

      const packed = rhoIn(project, "package");
      assert.equal(packed.status, 0, packed.stderr);
      const archive = join(project, "target", "package", "app-0.2.0.zip");
      const entries = zipEntries(readFileSync(archive));
      assert.deepEqual(
        entries.map((e) => e.name).sort(),
        ["app.wasm", "rho.toml", "src/main.rho", "src/util.rho"],
        "the member names list exactly the staged tree",
      );
      assert.equal(
        entries.find((e) => e.name === "src/main.rho").data,
        readFileSync(join(project, "src", "main.rho"), "utf8"),
        "the staged source's bytes round-trip",
      );
    }));

  it("the staged projection installs from its npm tarball into an isolated consumer", () =>
    inScratch((dir) => {
      const project = writeProject(join(dir, "中文项目"), "app", []);
      assert.equal(rhoIn(project, "pack").status, 0);

      const packed = spawnSync("npm", ["pack", "--pack-destination", dir], {
        cwd: join(project, "target", "pack"),
        encoding: "utf8",
        env: npmEnv(dir),
      });
      assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr}`);
      const tarball = join(dir, "app-0.2.0.tgz");
      const listing = spawnSync("tar", ["-tzf", tarball], { encoding: "utf8" });
      assert.equal(listing.status, 0, listing.stderr);
      const members = listing.stdout.split("\n").filter((line) => line !== "").sort();
      assert.deepEqual(members, ["package/package.json", "package/rho.toml", "package/src/main.rho", "package/src/util.rho"]);

      // The consumer: a fresh project that installs the tarball and routes
      // the installed package's own unit.
      const consumer = join(dir, "consumer");
      mkdirSync(join(consumer, "src"), { recursive: true });
      writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "consumer", private: true }, null, 2) + "\n");
      writeFileSync(
        join(consumer, "rho.toml"),
        ['[package]', 'name = "consumer"', 'version = "0.1.0"', "", "[dependencies]", 'app = { npm = "^0.2.0" }', "", ""].join("\n"),
      );
      writeFileSync(join(consumer, "src", "main.rho"), 'import "app/util";\n\nfn main() -> i32 {\n  println(util.twice(21));\n  0\n}\n');
      const installed = spawnSync(
        "npm",
        ["install", "--no-save", "--no-audit", "--no-fund", "--loglevel=error", tarball],
        { cwd: consumer, encoding: "utf8", env: npmEnv(dir) },
      );
      assert.equal(installed.status, 0, `npm install failed: ${installed.stderr}`);
      assert.equal(rhoIn(consumer, "run").stdout, "42\n", "the consumer resolves, compiles and runs the installed package");
    }));
});

describe("watch inside a spaced directory", () => {
  it("an atomic save under the spaced path rebuilds, and Ctrl-C sums the session up", async () => {
    await inScratch(async (dir) => {
      const spaced = join(dir, "rho pro ject");
      mkdirSync(spaced, { recursive: true });
      const file = join(spaced, "app.rho");
      writeFileSync(file, "fn main() -> i32 {\n  7\n}\n");

      // The target spells the spaced path relatively; the banner, the
      // rebuild and the summary all ride it.
      await withSession(dir, ["watch", join("rho pro ject", "app.rho")], async (session) => {
        await session.waitFor(/watching 1 file from rho pro ject\/app\.rho \(Ctrl-C to stop\)\n/);
        await session.waitFor(OK_LINE);
        assert.equal(session.stderr, "");

        save(file, "fn main() -> i32 {\n  8\n}\n");
        await session.waitFor(OK_LINE, 2);

        session.stop();
        assert.equal(await session.exited, 0, "clean Ctrl-C exits 0");
        assert.equal(session.stderr, "", "a clean session keeps stderr empty");
        assert.match(session.stdout, /watched 1 file, 2 builds, 0 errors\n/);
      });
    });
  });
});
