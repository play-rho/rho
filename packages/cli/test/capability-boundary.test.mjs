/**
 * The capability boundary's end-to-end pins: nothing about a name, a route,
 * a directory or a filename grants compiler behavior. One temp project
 * carries the std tree copied under a NON-std route (`mylibs`, mapped by the
 * manifest's `[dependencies]` table to a vendored path), and its container,
 * atomic, memory-statistics and seam modules compile and run with the same
 * behavior the official tree answers — the reserved `core/raw` intrinsic
 * module is the only door the vocabulary needs, in a manifest project and
 * in a manifest-less single file alike. The seam unit compiles alone. A
 * threads-off build refuses a direct atomic call with the pointed
 * diagnostic, and a vendored atomic unit whose cfg gates are stripped
 * refuses at its own internal sites — the diagnostic naming the dependency
 * file, never the caller's line. The exit intrinsic's cleanup survives a
 * user wrapper around it in an unwind build. A declared route named `core`
 * serves `core/other` while `core/raw` still binds the intrinsics: the
 * reserved spelling is answered before any dependency lookup, so the
 * route's own raw.rho never loads. The std profile's
 * module-example lint (W0208) runs only under the lint command's explicit
 * `--std-profile` flag.
 * Each run starts the built CLI as a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const REPO_STD = fileURLToPath(new URL("../../../packages/std/src/", import.meta.url));
// The copied units' keep home: the canonical package's lint-keeps.toml (the
// root std tree's own file holds only the test drivers' keeps).
const REPO_STD_KEEPS = fileURLToPath(new URL("../../../packages/std/lint-keeps.toml", import.meta.url));

/** Run the CLI from inside `dir`, so manifest discovery and search see that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: dir,
  });
  if (proc.error) throw proc.error;
  return {
    status: proc.status,
    stdout: proc.stdout ?? "",
    stderr: proc.stderr ?? "",
  };
}

/** Run `body` with a scratch directory (realpath'd — the CLI's display paths and the spawn cwd must name the same tree), removed afterwards. */
async function inScratch(body) {
  const made = mkdtempSync(join(tmpdir(), "rho-capability-"));
  const dir = realpathSync(made);
  try {
    return await body(dir);
  } finally {
    rmSync(made, { recursive: true, force: true });
  }
}

/** Write a file, creating parent directories. */
function put(dir, relPath, text) {
  const full = join(dir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

/**
 * Copy the official std tree into the project's vendored route directory,
 * rewriting the units' internal `import "std/…"` spellings to the new
 * route. Nothing else changes: the copied units are the official sources
 * under another route, which is exactly the parity claim. The vendored
 * tree carries a rho.toml of its own (`source = "."` — the copy sits flat
 * at the package root): only a rho.toml opts a package into rho source
 * consumption, so a dependency route needs one, exactly as the official
 * package ships one.
 */
function vendorStd(projectDir, route) {
  const out = join(projectDir, "vendor", route);
  mkdirSync(out, { recursive: true });
  put(out, "rho.toml", `[package]\nname = "${route}"\nversion = "0.1.0"\nsource = "."\n`);
  for (const entry of readdirSync(REPO_STD)) {
    const src = join(REPO_STD, entry);
    if (statSync(src).isDirectory()) {
      if (entry === "tests") continue;
      cpSync(src, join(out, entry), { recursive: true });
    } else if (entry.endsWith(".rho")) {
      cpSync(src, join(out, entry));
    }
  }
  // The keep file rides the tree: the keeps are the copied units' own
  // deliberate findings, so the copied tree answers the same gate. The
  // units' keeps live in the canonical package's keep home (its paths
  // spell the source root); the vendored tree is flat, so the src/
  // prefix comes off each path. The drivers' keeps stay behind with the
  // tests themselves — the tests directory is not vendored, so their
  // tables (path under tests/) drop out of the copied list.
  const unitKeeps = readFileSync(REPO_STD_KEEPS, "utf8")
    .replaceAll('path = "src/', 'path = "')
    .split(/(?=\[keep\.)/)
    .filter((chunk) => !chunk.includes('path = "tests/'))
    .join("");
  writeFileSync(join(out, "lint-keeps.toml"), unitKeeps);
  const rewrite = (file) => {
    const text = readFileSync(file, "utf8");
    // The package-internal spellings become the vendored package's
    // own sibling law (`import "text";` beside the unit — the same shape
    // the official libraries spell their internal imports with); the
    // driver's route-qualified imports ride the manifest mapping.
    const rewritten = text.replaceAll('import "std/', 'import "');
    if (rewritten !== text) writeFileSync(file, rewritten);
  };
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith(".rho")) rewrite(full);
    }
  };
  walk(out);
  return out;
}

/** The manifest the parity project compiles under: one path dependency, the custom route. */
const MANIFEST = `[package]
name = "parity"
version = "0.1.0"

[dependencies]
mylibs = "vendor/mylibs"

[build]
features = ["threads"]
`;

describe("the capability boundary: no name, route or filename grants anything", () => {
  it("a std tree under a non-std route implements the container, atomic, memory-stat and seam surface with identical behavior", async () => {
    await inScratch(async (dir) => {
      put(dir, "rho.toml", MANIFEST);
      vendorStd(dir, "mylibs");
      put(
        dir,
        "src/main.rho",
        [
          'import "mylibs/atomic" as atomic;',
          'import "mylibs/memory" as memory;',
          'import "mylibs/stream" as stream;',
          'import "mylibs/clock" as clock;',
          'import "core/raw" as raw;',
          "",
          "// The container primitive parity: the intrinsic module's wrappers",
          "// answer the official runtime bodies' own laws under the new route.",
          "fn containerRoundTrip() -> i32 {",
          "  let mut a = Array.new[i32]();",
          "  raw.arrayPush(a, 7);",
          "  raw.arrayPush(a, 9);",
          "  let first = raw.arrayGet(a, 0);",
          "  let len = raw.arrayLen(a);",
          "  let last = raw.arrayPop(a);",
          "  first * 100 + len * 10 + last - raw.arrayLen(a) * 4",
          "}",
          "",
          "fn main() -> i32 {",
          "  // 7*100 + 2*10 + 9 - 1*4 = 725.",
          "  let containers = containerRoundTrip();",
          "  println(containers);",
          "",
          "  // The statistics' identity: the live-object law the exit check reads.",
          "  let before = memory.allocations() - memory.deallocations();",
          '  let mut hold = "";',
          '  hold = hold + "payload";',
          "  let mid = memory.liveObjects();",
          '  hold = "";',
          "  let after = memory.liveObjects();",
          "  println(mid == after);",
          "  println(before >= 0);",
          "",
          "  // The seam's own surface, through the copied unit: stdout writes,",
          "  // the clock reads, and the scratch the seam composes its cells over.",
          "  let mut out = stream.stdout();",
          '  out.write("seam ".intoBytes());',
          "  let scratch = stream.newScratch();",
          "  println(scratch.len() >= 0);",
          "",
          "  let start = clock.now();",
          "  println(start.betweenMs(start) >= 0.0);",
          "",
          "  // The atomics under the copied unit: a threads build answers the",
          "  // same fetch-add and cas laws the official unit documents.",
          "  let base = atomic.regionBase();",
          "  let old = atomic.addI32(base, 5);",
          "  let now = atomic.loadI32(base);",
          "  let swapped = atomic.casI32(base, 5, 12);",
          "  println(old == 0 && now == 5 && swapped == 5 && atomic.loadI32(base) == 12);",
          "  if containers != 725 {",
          "    return 1;",
          "  }",
          "  0",
          "}",
        ].join("\n"),
      );
      const run = rhoIn(dir, "run");
      assert.equal(
        run.status,
        0,
        `the parity project must run clean:\n${run.stdout}\n${run.stderr}`,
      );
      const lines = run.stdout.split("\n").filter((l) => l !== "");
      // The seam's own write lands on stdout ahead of the println flow.
      assert.ok(
        run.stdout.includes("seam "),
        `the copied seam wrote to stdout:\n${run.stdout}`,
      );
      // The write's own text shares its line with the next println (the
      // writer adds no newline), so the filtered stream is the container
      // answer, the two statistics laws, the clock law and the atomic
      // laws — five lines, every one the official surface's own.
      assert.deepEqual(
        lines.filter((l) => !l.startsWith("seam")),
        ["725", "true", "true", "true", "true"],
      );
    });
  });

  it("a declared route named `core` serves core/other, and core/raw still binds the intrinsics", async () => {
    await inScratch(async (dir) => {
      // A user route that happens to be named `core`, vendored with its own
      // raw.rho decoy: the reserved spelling must never reach it. The
      // loader answers `core/raw` from the compiler before any dependency
      // lookup — the route's raw.rho is unreachable and gains nothing —
      // while `core/other` resolves through the route like any import.
      put(dir, "rho.toml", '[package]\nname = "core-route"\nversion = "0.1.0"\n\n[dependencies]\ncore = "vendor/core"\n');
      put(dir, "vendor/core/rho.toml", '[package]\nname = "core"\nversion = "0.1.0"\nsource = "."\n');
      put(dir, "vendor/core/other.rho", 'pub fn mark() -> string { return "route-other"; }\n');
      put(dir, "vendor/core/raw.rho", 'pub fn mark() -> string { return "decoy-raw"; }\n');
      put(
        dir,
        "src/main.rho",
        [
          'import "core/raw" as raw;',
          'import "core/other" as other;',
          "",
          "fn main() -> i32 {",
          "  // The intrinsic module's own words: the store/load pair the",
          "  // route's decoy does not carry. Had the route answered, this",
          "  // compile would refuse; the intrinsics answering is the proof",
          "  // the interception precedes the lookup.",
          "  raw.store32(1088, 41);",
          "  let round = raw.load32(1088) == 41;",
          "  println(other.mark());",
          "  println(round);",
          "  0",
          "}",
        ].join("\n"),
      );
      const run = rhoIn(dir, "run");
      assert.equal(run.status, 0, `the core-route project must run:\n${run.stdout}\n${run.stderr}`);
      assert.ok(run.stdout.includes("route-other"), `core/other answered through the route:\n${run.stdout}`);
      assert.ok(run.stdout.includes("true"), `core/raw bound the intrinsics:\n${run.stdout}`);
      assert.ok(!run.stdout.includes("decoy-raw"), `the route's raw.rho never served the import:\n${run.stdout}`);
    });
  });

  it("a seam unit compiles alone: the reserved module answers a manifest-less compile", async () => {
    await inScratch(async (dir) => {
      // The unit compiles ALONE — as the module it ships as (the lint
      // command's synthetic-root shape), no manifest above it: its own
      // sibling imports resolve beside it, and `core/raw` answers from the
      // compiler itself. The single-file shape is what this leg pins, so
      // the seam's file closure (stream -> io -> bytesio) is copied to a
      // bare directory — the vendored tree keeps its rho.toml (every
      // dependency route needs one), and a lint above the vendored copy
      // would compile the unit as that project's module instead.
      const alone = join(dir, "alone");
      mkdirSync(alone, { recursive: true });
      for (const unit of ["stream.rho", "io.rho", "bytesio.rho"]) {
        cpSync(join(REPO_STD, unit), join(alone, unit));
      }
      // The style keeps ride the canonical package's keep home: the copied
      // units' own deliberate findings, with the src/ prefix stripped off
      // each path (the alone dir's units sit flat beside the keep file) and
      // the drivers' tables dropped (their tests/ paths name nothing here),
      // so the exit status stays the compile's verdict.
      const unitKeeps = readFileSync(REPO_STD_KEEPS, "utf8")
        .replaceAll('path = "src/', 'path = "')
        .split(/(?=\[keep\.)/)
        .filter((chunk) => !chunk.includes('path = "tests/'))
        .join("");
      writeFileSync(join(alone, "lint-keeps.toml"), unitKeeps);
      const check = rhoIn(dir, "lint", join(alone, "stream.rho"));
      assert.equal(
        check.status,
        0,
        `the seam unit alone must compile:\n${check.stdout}\n${check.stderr}`,
      );
      assert.doesNotMatch(check.stderr, /error\[/);
      // The raw operations in a lone file: one store, one load, the same
      // module the manifest project sees.
      put(
        dir,
        "lone.rho",
        [
          'import "core/raw" as raw;',
          "",
          "fn main() -> i32 {",
          "  raw.store32(1088, 41);",
          "  let v = raw.load32(1088);",
          "  println(v == 41);",
          "  0",
          "}",
        ].join("\n"),
      );
      const run = rhoIn(dir, "run", "lone.rho");
      assert.equal(
        run.status,
        0,
        `the lone core/raw file must run:\n${run.stdout}\n${run.stderr}`,
      );
      assert.ok(run.stdout.includes("true"), run.stdout);
    });
  });

  it("a threads-off build refuses a direct atomic call, naming the feature and the fix", async () => {
    await inScratch(async (dir) => {
      put(
        dir,
        "src/main.rho",
        [
          "fn main() -> i32 {",
          "  let base = atomic_region_base();",
          "  let old = atomic_add_i32(base, 1);",
          "  println(old + 1);",
          "  0",
          "}",
        ].join("\n"),
      );
      // No [build].features list: the tier is off, the direct call refuses
      // at its site with the pointed cure.
      put(dir, "rho.toml", '[package]\nname = "gate"\nversion = "0.1.0"\n');
      const off = rhoIn(dir, "build");
      assert.equal(
        off.status,
        1,
        `the threads-off build must refuse:\n${off.stdout}\n${off.stderr}`,
      );
      assert.match(off.stderr, /E0213/);
      assert.match(off.stderr, /'threads' feature is off/);
      assert.match(off.stderr, /add 'threads' to the build's features/);
      // The feature named is the one cure: the same sources under the tier
      // compile and run.
      put(
        dir,
        "rho.toml",
        '[package]\nname = "gate"\nversion = "0.1.0"\n\n[build]\nfeatures = ["threads"]\n',
      );
      const on = rhoIn(dir, "run");
      assert.equal(
        on.status,
        0,
        `the threads-on build must run:\n${on.stdout}\n${on.stderr}`,
      );
      assert.ok(on.stdout.includes("1"), on.stdout);
    });
  });

  it("a vendored atomic unit without its cfg gates refuses at its own internal sites, naming the dependency file", async () => {
    await inScratch(async (dir) => {
      put(
        dir,
        "rho.toml",
        '[package]\nname = "gate"\nversion = "0.1.0"\n\n[dependencies]\nmylibs = "vendor/mylibs"\n',
      );
      vendorStd(dir, "mylibs");
      // The vendored tree is authored material: this variant strips the
      // copied unit's own cfg gates, so the unit's bodies stay in every
      // build — the tier gate must answer at the internal sites themselves,
      // inside the dependency file, wherever a caller lives.
      const atomicUnit = join(dir, "vendor", "mylibs", "atomic.rho");
      writeFileSync(atomicUnit, readFileSync(atomicUnit, "utf8").replaceAll("#[cfg(threads)]\n", ""));
      put(
        dir,
        "src/main.rho",
        [
          'import "mylibs/atomic" as atomic;',
          "",
          "fn main() -> i32 {",
          "  let base = atomic.regionBase();",
          "  let old = atomic.addI32(base, 5);",
          "  println(old);",
          "  0",
          "}",
        ].join("\n"),
      );
      const off = rhoIn(dir, "build");
      assert.equal(
        off.status,
        1,
        `the threads-off build must refuse:\n${off.stdout}\n${off.stderr}`,
      );
      // The refusal sits at the unit's own intrinsic sites — lines of the
      // dependency file — with the same pointed feature and cure, and the
      // caller's line in the root file stays clean.
      assert.match(off.stderr, /vendor\/mylibs\/atomic\.rho:\d+:\d+: error\[E0213\]/);
      assert.match(off.stderr, /atomic primitive 'atomic_region_base' is disabled/);
      assert.match(off.stderr, /'threads' feature is off/);
      assert.match(off.stderr, /add 'threads' to the build's features/);
      assert.doesNotMatch(off.stderr, /src\/main\.rho:\d+:\d+: error/);
      // The feature is the one cure here too: the same tree under the tier
      // runs, and the wrapper answers the fresh cell's old value.
      put(
        dir,
        "rho.toml",
        '[package]\nname = "gate"\nversion = "0.1.0"\n\n[dependencies]\nmylibs = "vendor/mylibs"\n\n[build]\nfeatures = ["threads"]\n',
      );
      const on = rhoIn(dir, "run");
      assert.equal(
        on.status,
        0,
        `the threads-on build must run:\n${on.stdout}\n${on.stderr}`,
      );
      assert.ok(on.stdout.includes("0"), on.stdout);
    });
  });

  it("cleanup survives a user wrapper around the exit intrinsic in an unwind build", async () => {
    await inScratch(async (dir) => {
      put(
        dir,
        "rho.toml",
        [
          "[package]",
          'name = "exit-wrap"',
          'version = "0.1.0"',
          "",
          "[build]",
          'panic = "unwind"',
        ].join("\n"),
      );
      put(
        dir,
        "src/main.rho",
        [
          'import "core/raw" as raw;',
          "",
          "struct Badge { tag: i32 }",
          "impl Drop for Badge {",
          '  fn drop(mut self) { println("badge", self.tag); }',
          "}",
          "",
          "// The user's own wrapper: any rho frame between the call and the",
          "// host handoff unwinds through its pads in an unwind build.",
          "fn quit(status: i32) {",
          "  raw.rawExit(status);",
          "}",
          "",
          "fn work() {",
          "  let b = Badge { tag: 1 };",
          '  defer println("defer work");',
          "  quit(3);",
          "}",
          "",
          "fn main() -> i32 {",
          "  let g = Badge { tag: 2 };",
          '  defer println("defer main");',
          "  work();",
          "  0",
          "}",
        ].join("\n"),
      );
      const run = rhoIn(dir, "run");
      // The exit status carries the wrapper's status; the pads ran the
      // defers and dropped the badges on the way out.
      assert.equal(
        run.status,
        3,
        `the wrapper's exit status must surface:\n${run.stdout}\n${run.stderr}`,
      );
      assert.match(run.stdout, /defer work/);
      assert.match(run.stdout, /badge 1/);
      assert.match(run.stdout, /defer main/);
      assert.match(run.stdout, /badge 2/);
      const order =
        run.stdout.indexOf("defer work") < run.stdout.indexOf("badge 1");
      assert.ok(order, `the defer runs before the drop:\n${run.stdout}`);
    });
  });

  it("W0208 runs only under --std-profile: absent without the flag, present with it", async () => {
    await inScratch(async (dir) => {
      // A minimal vendored rho source package: the profile selection is the
      // flag's, not the tree's, so the law pins on one unit. (The full std
      // tree rides the parity legs above; linting a full copy here would
      // couple this leg to the general style lints' verdict on those
      // sources, which are not this leg's subject.)
      put(dir, "vendor/mylibs/rho.toml", '[package]\nname = "mylibs"\nversion = "0.1.0"\nsource = "."\n');
      // A profiled unit that documents no example: the module-example law's
      // finding, named at the unit.
      put(
        dir,
        "vendor/mylibs/probe.rho",
        [
          "/// probe — a unit whose header run carries prose but no example.",
          "///",
          "/// The profile's law asks for a fenced rho block; none rides here.",
          "pub fn id(x: i32) -> i32 { x }",
        ].join("\n"),
      );
      const bare = rhoIn(dir, "lint", "vendor/mylibs");
      assert.equal(
        bare.status,
        0,
        `the bare lint must pass:\n${bare.stdout}\n${bare.stderr}`,
      );
      assert.deepEqual(
        bare.stderr.split("\n").filter((l) => l.includes("W0208")),
        [],
        `the bare run raises no W0208:\n${bare.stderr}`,
      );
      const profiled = rhoIn(dir, "lint", "--std-profile", "vendor/mylibs");
      assert.equal(
        profiled.status,
        1,
        `the profiled lint must report the finding:\n${profiled.stdout}\n${profiled.stderr}`,
      );
      assert.match(profiled.stderr, /W0208/);
      assert.match(
        profiled.stderr,
        /std-profile unit 'probe' documents no example/,
      );
    });
  });
});
