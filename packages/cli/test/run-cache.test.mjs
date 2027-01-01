/**
 * Black-box tests of `rho run` riding the shared compile cache (`.rho-cache/`,
 * the same directory the build paths serve): a plain run's compile answers
 * from the cache on a no-change rerun, any edit in the import closure
 * recompiles, a `--set` override moves the key both ways, `--no-cache`
 * compiles fresh and records nothing, and a cached run's output — traps
 * included — is byte-identical to the fresh run's. Every identity input the
 * key law names gets its own row: the optimization level, the features
 * selection, the module identity path (file-mode builds keep the spelling as
 * typed), the host mode, and the warning-bearing compiles that are never
 * recorded at all. The compiler build itself is one of those inputs — the
 * key carries a content hash over the compiler build's emitted `.js` tree,
 * so a mid-iteration compiler rebuild can never answer from pre-change
 * entries, and the hash is content, not stat: a metadata-only touch of the
 * compiler tree keeps the entry answering. The verbose channel names every
 * hit and miss directly — a warm run says served, a cold one says
 * compiled — a manifest or std-source edit recompiles under its moved key,
 * and a `--report` run never touches the cache: the instrumented build is
 * the report's own product, and a recorded entry survives it untouched.
 * The directory's prune law rides the same runs: a write past the bound
 * prunes the oldest-first prefix end — entry groups whole, the live one
 * exempt, unlink errors swallowed — under the 128-entry and 256 MiB
 * budgets. Each run starts the built CLI as a new process, exactly the way
 * a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadGateSkip } from "../../../tools/load-gate.mjs";

const loadSkip = loadGateSkip();
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
/** The built compiler's emitted tree: the identity pins plant and touch files here. */
const COMPILER_DIST_SRC = fileURLToPath(new URL("../../compiler/dist/src", import.meta.url));

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-runcache-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** A project scaffolded by hand: src/main.rho imports src/lib.rho. */
function makeProject(dir, main, lib) {
  const project = join(dir, "app");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\n');
  writeFileSync(join(project, "src", "main.rho"), main);
  writeFileSync(join(project, "src", "lib.rho"), lib);
  return project;
}

const MAIN = 'import "lib" as l;\n\nfn main() -> i32 {\n  println(l.twice(21));\n  0\n}\n';
const LIB = "pub fn twice(n: i32) -> i32 {\n  n * 2\n}\n";

/** The one .wasm file a warm cache directory holds (a single compiled unit). */
function cacheWasm(dir) {
  return join(dir, ".rho-cache", readdirSync(join(dir, ".rho-cache")).find((f) => f.endsWith(".wasm")));
}

/** How many compiled entries a cache directory holds (the key-law tests read it). */
function cacheWasmCount(dir) {
  return readdirSync(join(dir, ".rho-cache")).filter((f) => f.endsWith(".wasm")).length;
}

/** The parsed cache records a project's cache directory holds. */
function cacheEntries(dir) {
  const cache = join(dir, ".rho-cache");
  return readdirSync(cache)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(cache, f), "utf8")));
}

/**
 * Swap an entry's wasm bytes and re-attest them in its record: the record is
 * the bytes' authority, so a swap the record carries is a hit the run
 * serves, and one it does not carry is the integrity law's miss.
 */
function attestEntry(project, bytes) {
  const cache = join(project, ".rho-cache");
  const jsonPath = join(cache, readdirSync(cache).find((f) => f.endsWith(".json")));
  const wasmPath = join(cache, readdirSync(cache).find((f) => f.endsWith(".wasm")));
  writeFileSync(wasmPath, bytes);
  const entry = JSON.parse(readFileSync(jsonPath, "utf8"));
  entry.wasmSha = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(jsonPath, JSON.stringify(entry));
}

/**
 * The cache directory's regular files ending with `suffix` (directories
 * named like files — the unlink-error pin plants one — do not count).
 */
function cacheFiles(cache, suffix) {
  return readdirSync(cache).filter((f) => {
    if (!f.endsWith(suffix)) return false;
    try {
      return statSync(join(cache, f)).isFile();
    } catch {
      return false;
    }
  });
}

/** One stale entry group the prune can order by mtime: a tiny .json/.wasm pair. */
function fakeEntry(cache, key, mtime) {
  for (const suffix of [".json", ".wasm"]) {
    const file = join(cache, `${key}${suffix}`);
    writeFileSync(file, Buffer.alloc(64));
    utimesSync(file, mtime, mtime);
  }
}

/**
 * A stale entry whose .wasm reports `size` bytes without writing them: one
 * byte at the last offset, the hole left to the filesystem. The prune reads
 * stat sizes, so the byte budget sees the logical size.
 */
function fakeHeavyEntry(cache, key, mtime, size) {
  const json = join(cache, `${key}.json`);
  writeFileSync(json, Buffer.alloc(64));
  utimesSync(json, mtime, mtime);
  const wasm = join(cache, `${key}.wasm`);
  const fd = openSync(wasm, "w");
  try {
    writeSync(fd, Buffer.from([0]), 0, 1, size - 1);
  } finally {
    closeSync(fd);
  }
  utimesSync(wasm, mtime, mtime);
}

describe("rho run rides the shared compile cache", { skip: loadSkip }, () => {
  it("a warm rerun serves the cache's bytes (the artifact assertion, the build test's own)", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 0, cold.stderr);
      assert.equal(cold.stdout, "42\n");
      assert.ok(existsSync(join(project, ".rho-cache")), "the cache lives beside the manifest");
      const entry = cacheWasm(project);
      const stored = readFileSync(entry);
      const sentinel = Buffer.from(stored);
      sentinel[64] = (sentinel[64] + 1) % 256;
      // The warm run answers from the cache: the artifact it writes beside
      // the manifest carries the sentinel, though the mutated module cannot
      // itself execute. The record is the bytes' authority, so the swap
      // attests itself in the record — a swap the record does NOT attest is
      // a corrupt entry, the integrity law's own pin above.
      attestEntry(project, sentinel);
      const warm = rhoIn(project, "run");
      assert.deepEqual(readFileSync(join(project, "target", "app", "app.wasm")), sentinel);
      // The entry restored, the run is the program again.
      attestEntry(project, stored);
      const restored = rhoIn(project, "run");
      assert.equal(restored.status, 0, restored.stderr);
      assert.equal(restored.stdout, "42\n");
    });
  });

  it("an edit to the entry file changes the second run's output", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const first = rhoIn(project, "run");
      assert.equal(first.status, 0, first.stderr);
      assert.equal(first.stdout, "42\n");
      writeFileSync(join(project, "src", "main.rho"), MAIN.replace("twice(21)", "twice(20)"));
      const second = rhoIn(project, "run");
      assert.equal(second.status, 0, second.stderr);
      assert.equal(second.stdout, "40\n", "the warm cache must not serve the pre-edit program");
    });
  });

  it("an edit inside the import closure changes the second run's output", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const first = rhoIn(project, "run");
      assert.equal(first.status, 0, first.stderr);
      assert.equal(first.stdout, "42\n");
      writeFileSync(join(project, "src", "lib.rho"), LIB.replace("n * 2", "n * 3"));
      const second = rhoIn(project, "run");
      assert.equal(second.status, 0, second.stderr);
      assert.equal(second.stdout, "63\n", "the recorded closure's re-hash must catch the imported edit");
    });
  });

  it("a --set override between runs changes the program, and the key carries it both ways", async () => {
    await inScratch(async (dir) => {
      const main = 'import "lib" as l;\n\nconst SCALE: i32 = 1;\n\nfn main() -> i32 {\n  println(l.twice(21 * SCALE));\n  0\n}\n';
      const project = makeProject(dir, main, LIB);
      const plain = rhoIn(project, "run");
      assert.equal(plain.status, 0, plain.stderr);
      assert.equal(plain.stdout, "42\n");
      const overridden = rhoIn(project, "run", "--set", "SCALE=5");
      assert.equal(overridden.status, 0, overridden.stderr);
      assert.equal(overridden.stdout, "210\n", "the override must compile a different program, not serve the plain entry");
      const back = rhoIn(project, "run");
      assert.equal(back.status, 0, back.stderr);
      assert.equal(back.stdout, "42\n", "dropping the override lands on the plain entry again");
    });
  });

  it("--no-cache compiles fresh and records no entry", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const fresh = rhoIn(project, "run", "--no-cache");
      assert.equal(fresh.status, 0, fresh.stderr);
      assert.equal(fresh.stdout, "42\n");
      assert.ok(!existsSync(join(project, ".rho-cache")), "the escape hatch touches no cache directory");
      const plain = rhoIn(project, "run");
      assert.equal(plain.status, 0, plain.stderr);
      assert.equal(plain.stdout, "42\n");
      assert.ok(existsSync(join(project, ".rho-cache")), "the plain run records the entry");
    });
  });

  it("the cached run's output is byte-identical to the fresh run's", async () => {
    await inScratch(async (dir) => {
      const main = 'fn main() -> i32 {\n  println("start");\n  println("héllo → wasm");\n  0\n}\n';
      const project = makeProject(dir, main, LIB);
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 0, cold.stderr);
      const warm = rhoIn(project, "run");
      assert.equal(warm.status, 0, warm.stderr);
      rmSync(join(project, ".rho-cache"), { recursive: true, force: true });
      const freshAgain = rhoIn(project, "run");
      assert.equal(freshAgain.status, 0, freshAgain.stderr);
      assert.equal(warm.stdout, freshAgain.stdout, "a hit answers what a fresh compile prints");
      assert.equal(warm.stderr, freshAgain.stderr);
    });
  });

  it("a trap in an imported file reports identically fresh and from the cache", async () => {
    await inScratch(async (dir) => {
      const main = 'import "lib" as l;\n\nfn main() -> i32 {\n  l.boom()\n}\n';
      const lib = "pub fn boom() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  xs.get(5)\n}\n";
      const project = makeProject(dir, main, lib);
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 1);
      assert.match(cold.stderr, /error: index 5 out of bounds \(length 1\) at src\/lib\.rho:\d+:\d+\n/);
      const warm = rhoIn(project, "run");
      assert.equal(warm.status, 1);
      assert.equal(warm.stderr, cold.stderr, "the hit's trap report must resolve the composite source identically");
    });
  });

  it("a leaking run's report names its types identically fresh and from the cache", async () => {
    await inScratch(async (dir) => {
      const main = "struct P { q: Option[P] }\nfn main() -> i32 {\n  let mut p = P { q: None };\n  p.q = Some(p);\n  0\n}\n";
      const project = makeProject(dir, main, LIB);
      const cold = rhoIn(project, "run", "--leak-report");
      assert.equal(cold.status, 1, cold.stderr);
      // The niche repr's face: the self-cycle is the P object alone (the
      // Option payload rides the niche — no wrapper box), so the report
      // names one type row; the law under it is unchanged — a cached run's
      // report must resolve the compile's type names identically.
      assert.match(cold.stderr, /1 × P \(allocated at src\/main\.rho:\d+\)/, cold.stderr);
      const warm = rhoIn(project, "run", "--leak-report");
      assert.equal(warm.status, 1, warm.stderr);
      assert.equal(warm.stderr, cold.stderr, "the hit's leak report must carry the compile's type names");
    });
  });

  it("a link build's run always compiles (the dependency's bytes are the compile's input)", async () => {
    await inScratch(async (dir) => {
      // A source dependency is cached content (the units re-hash); the pin
      // here is the binary shape: a [dependencies] entry shipping wasm and
      // abi.json compiles fresh every run, so its cache directory never
      // appears.
      const app = join(dir, "app");
      const dep = join(app, "vendor", "math");
      mkdirSync(join(app, "src"), { recursive: true });
      mkdirSync(dep, { recursive: true });
      writeFileSync(join(app, "rho.toml"), '[package]\nname = "app"\n\n[dependencies]\nmath = "vendor/math"\n');
      writeFileSync(join(app, "src", "main.rho"), "fn main() -> i32 {\n  0\n}\n");
      writeFileSync(join(dep, "math.wasm"), Buffer.alloc(0));
      writeFileSync(join(dep, "abi.json"), JSON.stringify({ name: "math" }));
      const refused = rhoIn(app, "run");
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /math/, "the binary dependency's own refusal names it");
      assert.ok(!existsSync(join(app, ".rho-cache")), "the link shape never reaches the cache");
    });
  });
});

describe("the run cache's key law: every identity input moves the key", { skip: loadSkip }, () => {
  it("an optimization level moves the key: a --opt none run compiles its own entry, never the plain run's bytes", async () => {
    await inScratch(async (dir) => {
      // The program's none-optimized bytes differ from the default build's
      // (the inliner runs at the default level only), so a served wrong
      // entry would be visible in the artifact the run writes.
      const main = [
        "fn square(x: i32) -> i32 {",
        "  x * x",
        "}",
        "",
        "fn main() -> i32 {",
        "  let mut acc = 0;",
        "  let mut i = 0;",
        "  while i < 40 {",
        "    acc += square(i) + square(i + 1);",
        "    i += 1;",
        "  }",
        "  println(acc);",
        "  0",
        "}",
        "",
      ].join("\n");
      const project = makeProject(dir, main, LIB);
      const plain = rhoIn(project, "run");
      assert.equal(plain.status, 0, plain.stderr);
      assert.equal(plain.stdout, "42680\n");
      const plainArtifact = readFileSync(join(project, "target", "app", "app.wasm"));
      assert.equal(cacheWasmCount(project), 1, "the plain run recorded exactly one entry");
      // The none run: the key moves (opt rides it), the compile runs, and
      // the artifact carries the none-optimized bytes — the healed hole's
      // shape (an opt run serving the plain build's entry) would land here
      // with the plain bytes and a single cache entry.
      const none = rhoIn(project, "run", "--opt", "none");
      assert.equal(none.status, 0, none.stderr);
      assert.equal(none.stdout, "42680\n", "the level changes the bytes, never the program");
      const noneArtifact = readFileSync(join(project, "target", "app", "app.wasm"));
      assert.notDeepEqual(noneArtifact, plainArtifact, "the none artifact is its own compile, not the plain entry");
      assert.equal(cacheWasmCount(project), 2, "the two levels hold two entries");
      // The plain spelling lands back on its own entry: the key moves both
      // ways, and the plain artifact is byte-identical to the first run's.
      const back = rhoIn(project, "run");
      assert.equal(back.status, 0, back.stderr);
      assert.deepEqual(readFileSync(join(project, "target", "app", "app.wasm")), plainArtifact);
      assert.equal(cacheWasmCount(project), 2, "no third entry appeared");
    });
  });

  it("a --features run compiles its own program: the selection rides the key both ways", async () => {
    await inScratch(async (dir) => {
      // cfg-gated code: the featured compile answers different bytes from
      // the plain one, so a hit on the plain entry would print the plain
      // program's words — the wrong-bytes shape, visible in the run's own
      // output.
      const main = [
        "#[cfg(png)]",
        'fn label() -> string { "featured" }',
        "",
        "#[cfg(not(png))]",
        'fn label() -> string { "plain" }',
        "",
        "fn main() -> i32 {",
        "  println(label());",
        "  0",
        "}",
        "",
      ].join("\n");
      const project = join(dir, "app");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\n\n[features]\npng = false\n');
      writeFileSync(join(project, "src", "main.rho"), main);
      const plain = rhoIn(project, "run");
      assert.equal(plain.status, 0, plain.stderr);
      assert.equal(plain.stdout, "plain\n");
      // The featured run: its own compile, the gated code included.
      const featured = rhoIn(project, "run", "--features", "png");
      assert.equal(featured.status, 0, featured.stderr);
      assert.equal(featured.stdout, "featured\n", "the featured run must not serve the plain entry's bytes");
      // Back to plain: the plain entry answers again.
      const back = rhoIn(project, "run");
      assert.equal(back.status, 0, back.stderr);
      assert.equal(back.stdout, "plain\n");
      assert.equal(cacheWasmCount(project), 2, "the two selections hold two entries");
    });
  });

  it("a --features file run above a manifest moves the key the same way", async () => {
    await inScratch(async (dir) => {
      const project = join(dir, "app");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\n\n[features]\npng = false\n');
      writeFileSync(
        join(project, "src", "main.rho"),
        [
          "#[cfg(png)]",
          'fn label() -> string { "featured" }',
          "",
          "#[cfg(not(png))]",
          'fn label() -> string { "plain" }',
          "",
          "fn main() -> i32 {",
          "  println(label());",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const plain = rhoIn(project, "run", "src/main.rho");
      assert.equal(plain.status, 0, plain.stderr);
      assert.equal(plain.stdout, "plain\n");
      assert.equal(cacheWasmCount(project), 1);
      const featured = rhoIn(project, "run", "src/main.rho", "--features", "png");
      assert.equal(featured.status, 0, featured.stderr);
      assert.equal(featured.stdout, "featured\n", "the file run's featured compile must not serve the plain entry");
      const back = rhoIn(project, "run", "src/main.rho");
      assert.equal(back.status, 0, back.stderr);
      assert.equal(back.stdout, "plain\n");
      assert.equal(cacheWasmCount(project), 2, "the file run's key carries the selection too");
    });
  });

  it("two spellings of one file hold two build entries, each artifact carrying its own module identity", async () => {
    await inScratch(async (dir) => {
      // File-mode builds key the module identity path AS TYPED (`./x.rho`
      // is not `x.rho`): the two spellings compile to different modules —
      // the trap source-name region carries the spelling — so a shared
      // entry would serve one spelling's bytes under the other's key. The
      // healed hole's shape: the second build's artifact would be
      // byte-identical to the first's.
      const home = join(dir, "solo");
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "x.rho"), 'fn main() -> i32 {\n  println("identity");\n  0\n}\n');
      const bare = rhoIn(home, "build", "x.rho", "-o", join(home, "bare.wasm"));
      assert.equal(bare.status, 0, bare.stderr);
      const dotted = rhoIn(home, "build", "./x.rho", "-o", join(home, "dotted.wasm"));
      assert.equal(dotted.status, 0, dotted.stderr);
      assert.equal(cacheWasmCount(home), 2, "each spelling holds its own entry");
      const bareBytes = readFileSync(join(home, "bare.wasm"));
      const dottedBytes = readFileSync(join(home, "dotted.wasm"));
      assert.notDeepEqual(dottedBytes, bareBytes, "the dotted build wrote its own module, not the bare spelling's entry");
      // Both artifacts run the same program.
      for (const artifact of ["bare.wasm", "dotted.wasm"]) {
        const run = rhoIn(home, "run", artifact);
        assert.equal(run.status, 0, run.stderr);
        assert.equal(run.stdout, "identity\n");
      }
    });
  });

  it("a run and a build never share an entry: the host mode rides the key", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const run = rhoIn(project, "run");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(cacheWasmCount(project), 1);
      const build = rhoIn(project, "build", "-o", join(project, "target", "out.wasm"));
      assert.equal(build.status, 0, build.stderr);
      // The mode is a key input: the build compiled its own entry even
      // though every other identity input (sources, manifest, options)
      // matched the run's.
      assert.equal(cacheWasmCount(project), 2, "the build recorded its own entry beside the run's");
      // And the run's entry still answers the plain spelling.
      const again = rhoIn(project, "run");
      assert.equal(again.status, 0, again.stderr);
      assert.equal(again.stdout, "42\n");
      assert.equal(cacheWasmCount(project), 2, "no third entry appeared");
    });
  });

  it("a warning-bearing compile is never recorded: every run recompiles and reprints the warning", async () => {
    await inScratch(async (dir) => {
      // W0006's print-in-a-worker-export warning: a successful compile with
      // diagnostics must never memoize — a hit carries no diagnostics, so
      // serving one would silence a warning the run owes its caller on
      // every invocation.
      const main = [
        "#[export(worker)]",
        "pub fn w(n: i32) -> i32 {",
        '  print("tick", n);',
        "  n",
        "}",
        "",
        "fn main() -> i32 {",
        "  println(w(3));",
        "  0",
        "}",
        "",
      ].join("\n");
      const project = makeProject(dir, main, LIB);
      const warning = /warning\[W0006\].*print/;
      const first = rhoIn(project, "run");
      assert.equal(first.status, 0, first.stderr);
      assert.equal(first.stdout, "tick 33\n", "the print's words and the returned value both reached stdout");
      assert.match(first.stderr, warning, "the first run compiles and warns");
      assert.ok(!existsSync(join(project, ".rho-cache")), "the warning-bearing compile recorded no entry");
      const second = rhoIn(project, "run");
      assert.equal(second.status, 0, second.stderr);
      assert.equal(second.stdout, "tick 33\n");
      assert.match(second.stderr, warning, "the second run recompiled and warned again");
      assert.ok(!existsSync(join(project, ".rho-cache")), "still no entry after the second run");
    });
  });
});

describe("rho run rides the cache in file mode", { skip: loadSkip }, () => {
  it("a warm rerun serves the cache's bytes", async () => {
    await inScratch(async (dir) => {
      // File mode writes no artifact, so the hit proves itself by swapping
      // in another valid program's bytes under this entry's key: the run
      // executes what the cache hands it.
      const one = join(dir, "one");
      const two = join(dir, "two");
      mkdirSync(one, { recursive: true });
      mkdirSync(two, { recursive: true });
      writeFileSync(join(one, "solo.rho"), 'fn main() -> i32 {\n  println("one");\n  0\n}\n');
      writeFileSync(join(two, "solo.rho"), 'fn main() -> i32 {\n  println("two");\n  0\n}\n');
      const cold = rhoIn(one, "run", "solo.rho");
      assert.equal(cold.status, 0, cold.stderr);
      assert.equal(cold.stdout, "one\n");
      const other = rhoIn(two, "run", "solo.rho");
      assert.equal(other.status, 0, other.stderr);
      // The other program's bytes, attested in one's record: the record is
      // the bytes' authority, and the hit executes what it serves.
      attestEntry(one, readFileSync(cacheWasm(two)));
      const warm = rhoIn(one, "run", "solo.rho");
      assert.equal(warm.status, 0, warm.stderr);
      assert.equal(warm.stdout, "two\n", "the hit executed the swapped-in cache bytes its record attests");
    });
  });

  it("an edit changes the second run's output", async () => {
    await inScratch(async (dir) => {
      const home = join(dir, "solo");
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "solo.rho"), 'fn main() -> i32 {\n  println("first");\n  0\n}\n');
      const first = rhoIn(home, "run", "solo.rho");
      assert.equal(first.status, 0, first.stderr);
      assert.equal(first.stdout, "first\n");
      writeFileSync(join(home, "solo.rho"), 'fn main() -> i32 {\n  println("second");\n  0\n}\n');
      const second = rhoIn(home, "run", "solo.rho");
      assert.equal(second.status, 0, second.stderr);
      assert.equal(second.stdout, "second\n", "the warm cache must not serve the pre-edit program");
    });
  });

  it("above a manifest, an edit recompiles, the cache sits beside the manifest, and --set moves the key", async () => {
    await inScratch(async (dir) => {
      const project = join(dir, "app");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\n');
      writeFileSync(join(project, "src", "main.rho"), 'const SCALE: i32 = 1;\n\nfn main() -> i32 {\n  println(21 * SCALE);\n  0\n}\n');
      const first = rhoIn(project, "run", "src/main.rho");
      assert.equal(first.status, 0, first.stderr);
      assert.equal(first.stdout, "21\n");
      assert.ok(existsSync(join(project, ".rho-cache")), "the cache lives beside the manifest");
      assert.ok(!existsSync(join(project, "src", ".rho-cache")), "no cache beside the file itself");
      const overridden = rhoIn(project, "run", "src/main.rho", "--set", "SCALE=10");
      assert.equal(overridden.status, 0, overridden.stderr);
      assert.equal(overridden.stdout, "210\n");
      const back = rhoIn(project, "run", "src/main.rho");
      assert.equal(back.status, 0, back.stderr);
      assert.equal(back.stdout, "21\n");
      writeFileSync(join(project, "src", "main.rho"), 'const SCALE: i32 = 1;\n\nfn main() -> i32 {\n  println(22 * SCALE);\n  0\n}\n');
      const edited = rhoIn(project, "run", "src/main.rho");
      assert.equal(edited.status, 0, edited.stderr);
      assert.equal(edited.stdout, "22\n", "the warm cache must not serve the pre-edit program");
    });
  });

  it("the cached run's output is byte-identical to the fresh run's", async () => {
    await inScratch(async (dir) => {
      const home = join(dir, "solo");
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "solo.rho"), 'fn main() -> i32 {\n  println("start");\n  println("héllo → wasm");\n  0\n}\n');
      const cold = rhoIn(home, "run", "solo.rho");
      assert.equal(cold.status, 0, cold.stderr);
      const warm = rhoIn(home, "run", "solo.rho");
      assert.equal(warm.status, 0, warm.stderr);
      rmSync(join(home, ".rho-cache"), { recursive: true, force: true });
      const freshAgain = rhoIn(home, "run", "solo.rho");
      assert.equal(freshAgain.status, 0, freshAgain.stderr);
      assert.equal(warm.stdout, freshAgain.stdout, "a hit answers what a fresh compile prints");
      assert.equal(warm.stderr, freshAgain.stderr);
    });
  });

  it("--no-cache compiles fresh and records no entry; a prebuilt module refuses it by name", async () => {
    await inScratch(async (dir) => {
      const home = join(dir, "solo");
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "solo.rho"), 'fn main() -> i32 {\n  println("one");\n  0\n}\n');
      const fresh = rhoIn(home, "run", "solo.rho", "--no-cache");
      assert.equal(fresh.status, 0, fresh.stderr);
      assert.equal(fresh.stdout, "one\n");
      assert.ok(!existsSync(join(home, ".rho-cache")), "the escape hatch touches no cache directory");
      const plain = rhoIn(home, "run", "solo.rho");
      assert.equal(plain.status, 0, plain.stderr);
      assert.equal(plain.stdout, "one\n");
      assert.ok(existsSync(join(home, ".rho-cache")), "the plain run records the entry");
      const prebuilt = rhoIn(home, "run", "target.wasm", "--no-cache");
      assert.equal(prebuilt.status, 2);
      assert.match(prebuilt.stderr, /--no-cache/);
      writeFileSync(join(home, "target.wasm"), readFileSync(cacheWasm(home)));
    });
  });
});

describe("the run's cache laws observed directly: the verbose hit line, the manifest, the std closure, the report bypass", { skip: loadSkip }, () => {
  it("the verbose channel names the hit: a warm run says served, a cold or edited run says compiled", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run", "--verbose");
      assert.equal(cold.status, 0, cold.stderr);
      assert.match(cold.stderr, /verbose: compiled the project in \d+ ms/);
      assert.ok(!/served the project/.test(cold.stderr), "the cold run names no hit");
      const warm = rhoIn(project, "run", "--verbose");
      assert.equal(warm.status, 0, warm.stderr);
      assert.equal(warm.stdout, "42\n");
      assert.match(warm.stderr, /verbose: served the project's compile from the cache in \d+ ms/);
      assert.ok(!/verbose: compiled the project/.test(warm.stderr), "the hit names no compile");
      writeFileSync(join(project, "src", "main.rho"), MAIN.replace("twice(21)", "twice(20)"));
      const edited = rhoIn(project, "run", "--verbose");
      assert.equal(edited.status, 0, edited.stderr);
      assert.equal(edited.stdout, "40\n");
      assert.match(edited.stderr, /verbose: compiled the project in \d+ ms/, "the edited run recompiles, named as such");
    });
  });

  it("the verbose channel names the file-mode hit the same way, input spelled as typed", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run", "--verbose", "src/main.rho");
      assert.equal(cold.status, 0, cold.stderr);
      assert.match(cold.stderr, /verbose: compiled src\/main\.rho in \d+ ms/);
      const warm = rhoIn(project, "run", "--verbose", "src/main.rho");
      assert.equal(warm.status, 0, warm.stderr);
      assert.equal(warm.stdout, "42\n");
      assert.match(warm.stderr, /verbose: served src\/main\.rho's compile from the cache in \d+ ms/);
      const home = join(dir, "solo");
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "solo.rho"), 'fn main() -> i32 {\n  println("one");\n  0\n}\n');
      const soloCold = rhoIn(home, "run", "--verbose", "solo.rho");
      assert.equal(soloCold.status, 0, soloCold.stderr);
      assert.match(soloCold.stderr, /verbose: compiled solo\.rho in \d+ ms/);
      const soloWarm = rhoIn(home, "run", "--verbose", "solo.rho");
      assert.equal(soloWarm.status, 0, soloWarm.stderr);
      assert.equal(soloWarm.stdout, "one\n");
      assert.match(soloWarm.stderr, /verbose: served solo\.rho's compile from the cache in \d+ ms/);
    });
  });

  it("a manifest edit invalidates: the same program recompiles under the moved key", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const first = rhoIn(project, "run", "--verbose");
      assert.equal(first.status, 0, first.stderr);
      assert.match(first.stderr, /verbose: compiled the project in \d+ ms/);
      assert.equal(cacheWasmCount(project), 1);
      // A comment-only edit: no meaning moves, the manifest TEXT does — the
      // key hashes the manifest's bytes, so the recorded entry must not
      // answer.
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\n\n# a note the key must see\n');
      const second = rhoIn(project, "run", "--verbose");
      assert.equal(second.status, 0, second.stderr);
      assert.equal(second.stdout, "42\n", "the program is unchanged");
      assert.match(second.stderr, /verbose: compiled the project in \d+ ms/, "the manifest edit moves the key: a miss, never the pre-edit entry");
      assert.equal(cacheWasmCount(project), 2, "the two manifest texts hold two entries");
      const third = rhoIn(project, "run", "--verbose");
      assert.equal(third.status, 0, third.stderr);
      assert.equal(third.stdout, "42\n");
      assert.match(third.stderr, /verbose: served the project's compile from the cache in \d+ ms/, "the new key answers warm");
      assert.equal(cacheWasmCount(project), 2, "no third entry appeared");
    });
  });

  it("a std-source edit invalidates: the imported std closure rides the recorded units", async () => {
    await inScratch(async (dir) => {
      // The std override roots the `std` dependency at a local tree — the
      // same shape the toolchain's builtin std rides (a dependency root's
      // units are closure files the cache records and re-hashes on every
      // lookup), so the pin edits a std unit without touching the repo's
      // own std tree.
      const project = join(dir, "app");
      mkdirSync(join(project, "src"), { recursive: true });
      mkdirSync(join(project, "vendor-std"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\n\n[dependencies]\nstd = "vendor-std"\n');
      // The vendored std route is a rho source package: its rho.toml opts it
      // into rho source consumption (the manifest-less shape refuses).
      writeFileSync(join(project, "vendor-std", "rho.toml"), '[package]\nname = "std"\nversion = "0.1.0"\nsource = "."\n');
      writeFileSync(join(project, "vendor-std", "math.rho"), "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n");
      writeFileSync(join(project, "src", "main.rho"), 'import "std/math" as m;\n\nfn main() -> i32 {\n  println(m.triple(14));\n  0\n}\n');
      const first = rhoIn(project, "run", "--verbose");
      assert.equal(first.status, 0, first.stderr);
      assert.equal(first.stdout, "42\n");
      // The entry names the std unit among its recorded inputs: the closure
      // law's subject, spelled out.
      const units = cacheEntries(project).flatMap((entry) => entry.units.map((unit) => unit.path));
      assert.ok(units.some((p) => p.endsWith("vendor-std/math.rho")), `the std unit rides the recorded closure: ${JSON.stringify(units)}`);
      const warm = rhoIn(project, "run", "--verbose");
      assert.equal(warm.status, 0, warm.stderr);
      assert.equal(warm.stdout, "42\n");
      assert.match(warm.stderr, /verbose: served the project's compile from the cache in \d+ ms/);
      // The std edit: the recorded hash no longer matches the file, the
      // lookup refuses, the run recompiles and answers the edited program.
      writeFileSync(join(project, "vendor-std", "math.rho"), "pub fn triple(n: i32) -> i32 {\n  n * 4\n}\n");
      const edited = rhoIn(project, "run", "--verbose");
      assert.equal(edited.status, 0, edited.stderr);
      assert.equal(edited.stdout, "56\n", "the edited std unit answers, never the stale bytes");
      assert.match(edited.stderr, /verbose: compiled the project in \d+ ms/, "the std edit refuses the entry");
    });
  });

  it("a --report run never touches the cache: it compiles on the verbose channel and a recorded entry survives it untouched", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      // A report run on a fresh tree: the instrumented build is the
      // report's own product, so no entry is read and none is written.
      const report = rhoIn(project, "run", "--report");
      assert.equal(report.status, 0, report.stderr);
      assert.ok(report.stderr.includes("run report"), report.stderr);
      assert.ok(!existsSync(join(project, ".rho-cache")), "the reporting run left no cache");
      // A plain run records the entry; poison its bytes with a sentinel.
      const plain = rhoIn(project, "run");
      assert.equal(plain.status, 0, plain.stderr);
      const entry = cacheWasm(project);
      const stored = readFileSync(entry);
      const sentinel = Buffer.from(stored);
      sentinel[64] = (sentinel[64] + 1) % 256;
      writeFileSync(entry, sentinel);
      // The warm report run compiles its own instrumented module — the
      // verbose channel names the compile, never a served entry — and the
      // poisoned entry survives byte-for-byte: no read answered it, no
      // write healed it, no count moved.
      const reportWarm = rhoIn(project, "run", "--report", "--verbose");
      assert.equal(reportWarm.status, 0, reportWarm.stderr);
      assert.ok(reportWarm.stderr.includes("run report"), reportWarm.stderr);
      assert.match(reportWarm.stderr, /verbose: compiled the project in \d+ ms/, "the report run compiles, named as such");
      assert.ok(!/served the project/.test(reportWarm.stderr), "the report run never names a hit");
      assert.deepEqual(readFileSync(entry), sentinel, "the reporting run touched no entry");
      assert.equal(cacheWasmCount(project), 1, "no second entry appeared");
      // The plain spelling still answers the recorded entry — the recorded
      // bytes restored first, the poisoned module is proof-shaped, not
      // runnable.
      writeFileSync(entry, stored);
      const back = rhoIn(project, "run", "--verbose");
      assert.equal(back.status, 0, back.stderr);
      assert.equal(back.stdout, "42\n");
      assert.match(back.stderr, /verbose: served the project's compile from the cache in \d+ ms/, "the recorded entry survived the report run and still answers");
    });
  });
});

describe("the hit path's stat fast path", { skip: loadSkip }, () => {
  it("a metadata-only touch still hits the cache: the moved stat falls to the content hash, which revalidates", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 0, cold.stderr);
      assert.equal(cold.stdout, "42\n");
      // Move the closure file's timestamps without touching its bytes: the
      // recorded (mtimeMs, size, ctimeMs) no longer matches, so the fast
      // path refuses — but the content hash the refusal falls to still
      // validates, and the entry answers. A touched file costs a read and
      // a hash, never a recompile.
      const lib = join(project, "src", "lib.rho");
      const before = statSync(lib);
      const shifted = new Date(before.mtimeMs - 5000);
      utimesSync(lib, shifted, shifted);
      const warm = rhoIn(project, "run", "--verbose");
      assert.equal(warm.status, 0, warm.stderr);
      assert.equal(warm.stdout, "42\n", "the untouched content revalidated and the entry answered");
      assert.match(warm.stderr, /verbose: served the project's compile from the cache in \d+ ms/);
    });
  });

  it("a same-size edit under a restored mtime never serves stale: the ctime leg refuses the reproduced pair", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const lib = join(project, "src", "lib.rho");
      // Quantize the file's timestamps to whole milliseconds BEFORE the
      // priming run, so the entry's recorded mtimeMs is exactly
      // reproducible through the ms-granularity restore APIs — the shape
      // tar extraction, rsync -a and other mtime-preserving writers
      // produce. This is the strongest form of the attack the ctime leg
      // exists for: content changed, size equal, mtime restored exactly.
      const quantized = new Date(Math.floor((Date.now() - 60000) / 5) * 5);
      utimesSync(lib, quantized, quantized);
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 0, cold.stderr);
      assert.equal(cold.stdout, "42\n");
      const warm = rhoIn(project, "run");
      assert.equal(warm.status, 0, warm.stderr);
      assert.equal(warm.stdout, "42\n");
      // Rewrite the content at the same byte size and restore the recorded
      // mtime exactly. mtime and size now both match the recorded pair;
      // only the kernel-maintained ctime moved, and it is what the fast
      // path must trip on into the content hash, which misses.
      const before = statSync(lib);
      writeFileSync(lib, LIB.replace("n * 2", "n * 3"));
      utimesSync(lib, before.atime, before.mtime);
      const after = statSync(lib);
      assert.equal(after.mtimeMs, before.mtimeMs, "precondition: the mtime was restored exactly");
      assert.equal(after.size, before.size, "precondition: the edit kept the byte size");
      const edited = rhoIn(project, "run");
      assert.equal(edited.status, 0, edited.stderr);
      assert.equal(edited.stdout, "63\n", "the forged (mtime, size) pair did not serve the pre-edit bytes");
    });
  });

  it("the fast-path identity is the full recorded tuple: a matching tuple serves with no content check, an incomplete one falls to the hash", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const first = rhoIn(project, "run");
      assert.equal(first.status, 0, first.stderr);
      assert.equal(first.stdout, "42\n");
      const cacheFile = readdirSync(join(project, ".rho-cache")).find((f) => f.endsWith(".json"));
      const entryPath = join(project, ".rho-cache", cacheFile);
      const lib = join(project, "src", "lib.rho");
      const forgedEntry = (statPatch) => {
        const entry = JSON.parse(readFileSync(entryPath, "utf8"));
        for (const unit of entry.units) {
          if (typeof unit.path === "string" && unit.path.endsWith("lib.rho")) unit.stat = statPatch;
        }
        writeFileSync(entryPath, JSON.stringify(entry));
      };
      // The boundary shape, pinned as readHit's law names it: a tuple that
      // matches the file's fresh stat serves the entry with no content
      // check — here the lib unit's content changed and the entry's
      // recorded tuple was set to the file's new (mtimeMs, size, ctimeMs),
      // so identity holds and the pre-edit bytes answer. This is the
      // no-rehash pin: a lookup that hashed anyway would catch the edit
      // and answer the edited program instead.
      writeFileSync(lib, LIB.replace("n * 2", "n * 3"));
      const st = statSync(lib);
      forgedEntry({ m: st.mtimeMs, s: st.size, c: st.ctimeMs });
      const warm = rhoIn(project, "run");
      assert.equal(warm.status, 0, warm.stderr);
      assert.equal(warm.stdout, "42\n", "the tuple identity held, so the entry answered without hashing");
      // The same shape with the ctime leg missing is a record the fast
      // path does not trust: the content hash decides, the edit is caught,
      // and the edited program answers.
      writeFileSync(lib, LIB.replace("n * 2", "n * 4"));
      const st4 = statSync(lib);
      forgedEntry({ m: st4.mtimeMs, s: st4.size });
      const edited = rhoIn(project, "run");
      assert.equal(edited.status, 0, edited.stderr);
      assert.equal(edited.stdout, "84\n", "a tuple without its ctime leg fell to the content hash and missed");
    });
  });

  it("a trap past a non-ASCII imported unit reports identically fresh and from the cache (the recorded lengths, not bytes)", async () => {
    await inScratch(async (dir) => {
      // The hit path derives the composite base offsets from the recorded
      // character lengths; a wide unit before the trapping one is the
      // discriminator — byte arithmetic would shift the offset and
      // misrender (or lose) the position.
      const project = join(dir, "app");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\n');
      writeFileSync(
        join(project, "src", "main.rho"),
        'import "wide" as w;\nimport "boomer" as b;\n\nfn main() -> i32 {\n  println(w.label());\n  b.boom()\n}\n',
      );
      writeFileSync(
        join(project, "src", "wide.rho"),
        'pub fn label() -> string {\n  "héllo → wasm → 世界 🌍 → more text here to pad the unit"\n}\n',
      );
      writeFileSync(
        join(project, "src", "boomer.rho"),
        "pub fn boom() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  xs.get(7)\n}\n",
      );
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 1);
      assert.match(cold.stderr, /error: index 7 out of bounds \(length 1\) at src\/boomer\.rho:4:3\n/);
      const warm = rhoIn(project, "run");
      assert.equal(warm.status, 1);
      assert.equal(warm.stderr, cold.stderr, "the fast path's recorded lengths lay the composite out identically");
    });
  });
});

describe("the cache directory's prune law: newest-first prefix within the entry and byte budgets", { skip: loadSkip }, () => {
  it("a write past the 128-entry bound prunes the oldest entries, group and all, and keeps the live one", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 0, cold.stderr);
      const cache = join(project, ".rho-cache");
      const realsBefore = cacheFiles(cache, ".json").filter((f) => !f.startsWith("fake")).length;
      assert.ok(realsBefore >= 1, "the priming run recorded its entry");
      // 130 stale groups, every one backdated strictly older than any real
      // entry, each a full .json/.wasm pair plus a .map riding the group:
      // the newest-first prefix can keep only some of them.
      const base = Date.now() - 3_600_000;
      for (let i = 0; i < 130; i++) fakeEntry(cache, `fake${i}`, new Date(base - i * 1000));
      for (let i = 0; i < 130; i++) {
        const map = join(cache, `fake${i}.map`);
        writeFileSync(map, Buffer.alloc(64));
        utimesSync(map, new Date(base - i * 1000), new Date(base - i * 1000));
      }
      // The edit's write mints a new key and prunes once: the keep set is
      // the live entry, the real entries (all newer than the fakes), then
      // the newest fakes up to the 128-entry bound.
      writeFileSync(join(project, "src", "main.rho"), MAIN.replace("twice(21)", "twice(20)"));
      const edited = rhoIn(project, "run");
      assert.equal(edited.status, 0, edited.stderr);
      assert.equal(edited.stdout, "40\n");
      const keptFakes = 128 - realsBefore - 1;
      assert.equal(cacheFiles(cache, ".json").length, 128, "the directory holds exactly the bound after the prune");
      assert.equal(cacheFiles(cache, ".json").filter((f) => f.startsWith("fake")).length, keptFakes);
      for (let i = 0; i < 130; i++) {
        if (i < keptFakes) {
          assert.ok(existsSync(join(cache, `fake${i}.json`)), `fake${i}, among the newest fakes, survives`);
          assert.ok(existsSync(join(cache, `fake${i}.map`)), "the map rides its group's survival");
        } else {
          assert.ok(!existsSync(join(cache, `fake${i}.json`)), `fake${i}, past the prefix end, is pruned`);
          assert.ok(!existsSync(join(cache, `fake${i}.wasm`)), "the pruned group's bytes go with it");
          assert.ok(!existsSync(join(cache, `fake${i}.map`)), "the pruned group's map goes with it");
        }
      }
      // The live entry survived the prune: a warm rerun serves it.
      const warm = rhoIn(project, "run", "--verbose");
      assert.equal(warm.status, 0, warm.stderr);
      assert.equal(warm.stdout, "40\n");
      assert.match(warm.stderr, /verbose: served the project's compile from the cache in \d+ ms/);
      assert.equal(cacheFiles(cache, ".json").length, 128, "the warm run's hit writes nothing and prunes nothing");
    });
  });

  it("the byte budget ends the prefix: entries past 256 MiB combined are pruned, sized by stat", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 0, cold.stderr);
      const cache = join(project, ".rho-cache");
      const realsBefore = cacheFiles(cache, ".json").filter((f) => !f.startsWith("fake")).length;
      // Six stale entries whose .wasm files report 60 MiB each (sparse —
      // the hole costs no disk): four fit the 256 MiB budget beside the
      // real entries, the fifth crosses it and ends the prefix.
      const base = Date.now() - 3_600_000;
      for (let i = 0; i < 6; i++) fakeHeavyEntry(cache, `heavy${i}`, new Date(base - i * 1000), 60 * 1024 * 1024);
      writeFileSync(join(project, "src", "main.rho"), MAIN.replace("twice(21)", "twice(20)"));
      const edited = rhoIn(project, "run");
      assert.equal(edited.status, 0, edited.stderr);
      assert.equal(edited.stdout, "40\n");
      const keptHeavy = 4;
      const groups = cacheFiles(cache, ".json").length;
      assert.equal(groups, realsBefore + 1 + keptHeavy, `the keep set is live + real + the ${keptHeavy} heavy entries the budget fits`);
      for (let i = 0; i < 6; i++) {
        if (i < keptHeavy) assert.ok(existsSync(join(cache, `heavy${i}.json`)), `heavy${i} fits the budget and survives`);
        else assert.ok(!existsSync(join(cache, `heavy${i}.json`)), `heavy${i} crosses the 256 MiB budget and is pruned`);
      }
      // The live entry rides the budget too and still answers.
      const warm = rhoIn(project, "run", "--verbose");
      assert.equal(warm.status, 0, warm.stderr);
      assert.match(warm.stderr, /verbose: served the project's compile from the cache in \d+ ms/);
    });
  });

  it("an unlink failure inside the prune is swallowed: the run succeeds, the rest of the pass lands", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 0, cold.stderr);
      const cache = join(project, ".rho-cache");
      // A stale group whose .json is a real file and whose .wasm is a
      // directory: unlinking it fails exactly the way a file held by a
      // racing process fails, and the pass must carry on regardless. It
      // stands in for the concurrent-prune race — every unlink error
      // (ENOENT from a racing prune, EISDIR here) rides the same swallow.
      mkdirSync(join(cache, "doomed.wasm"), { recursive: true });
      const doomedJson = join(cache, "doomed.json");
      writeFileSync(doomedJson, Buffer.alloc(64));
      const oldest = Date.now() - 7_200_000;
      utimesSync(doomedJson, new Date(oldest), new Date(oldest));
      utimesSync(join(cache, "doomed.wasm"), new Date(oldest), new Date(oldest));
      // Enough stale fillers that the doomed group and the older fillers
      // fall past the 128-entry prefix.
      const base = Date.now() - 3_600_000;
      for (let i = 0; i < 200; i++) fakeEntry(cache, `fake${i}`, new Date(base - i * 1000));
      writeFileSync(join(project, "src", "main.rho"), MAIN.replace("twice(21)", "twice(20)"));
      const edited = rhoIn(project, "run");
      assert.equal(edited.status, 0, edited.stderr, "the unlink error must not reach the run");
      assert.equal(edited.stdout, "40\n");
      assert.ok(!existsSync(doomedJson), "the doomed group's record was pruned");
      assert.ok(existsSync(join(cache, "fake0.json")), "the pass landed around the failure: the newest filler survives");
      assert.ok(!existsSync(join(cache, "fake199.json")), "the older fillers went with the pass");
      assert.ok(statSync(join(cache, "doomed.wasm")).isDirectory(), "the unlink failure left the directory standing, nothing thrown");
      assert.equal(cacheFiles(cache, ".json").length, 128, "the pass kept exactly the bound");
      const warm = rhoIn(project, "run", "--verbose");
      assert.equal(warm.status, 0, warm.stderr);
      assert.equal(warm.stdout, "40\n");
      assert.match(warm.stderr, /verbose: served the project's compile from the cache in \d+ ms/);
    });
  });
});

describe("the compiler build identity rides the key", { skip: loadSkip }, () => {
  // An inert extra file in the compiler's emitted tree: nothing imports it,
  // the compile never reads it — the only reader is the identity hash, so
  // its presence and removal are a pure identity move. The test plants it
  // beside the built compiler and removes it in the finally, whatever the
  // assertions answered.
  const probe = join(COMPILER_DIST_SRC, "zz-build-identity-probe.js");

  it("a compiler dist change invalidates: the pre-change entry never answers the new build, and the unchanged tree answers its own entry again", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run", "--verbose");
      assert.equal(cold.status, 0, cold.stderr);
      assert.equal(cold.stdout, "42\n");
      assert.match(cold.stderr, /verbose: compiled the project in \d+ ms/);
      assert.equal(cacheWasmCount(project), 1);
      // Poison the recorded bytes: any run that served this entry would
      // execute (or emit) a broken module, never print the program. The
      // entry stands in for the pre-change compiler's answer — exactly the
      // artifact a mid-iteration compiler rebuild must not serve green.
      const entry = cacheWasm(project);
      const stored = readFileSync(entry);
      const sentinel = Buffer.from(stored);
      sentinel[64] = (sentinel[64] + 1) % 256;
      writeFileSync(entry, sentinel);
      try {
        // The identity move: the compiler build's tree changes under the
        // standing version and ABI pair — the shape no version-keyed cache
        // could see.
        writeFileSync(probe, "// the identity hash reads this file; nothing imports it\n");
        const changed = rhoIn(project, "run", "--verbose");
        assert.equal(changed.status, 0, changed.stderr);
        assert.equal(changed.stdout, "42\n", "the new build compiled the program itself — the poisoned pre-change entry was never served");
        assert.match(changed.stderr, /verbose: compiled the project in \d+ ms/, "the moved identity is a miss, named as such");
        assert.ok(!/served the project/.test(changed.stderr), "the identity-changed run names no hit");
        assert.equal(cacheWasmCount(project), 2, "the new build recorded its own entry beside the old generation's");
        assert.deepEqual(readFileSync(entry), sentinel, "the pre-change entry survived untouched — no read answered it");
        // The probe leaves: the identity is content-derived, so the tree
        // reads exactly as it did at the prime — the SAME entry answers
        // again, the proof the identity is a hash and not a timestamp.
        writeFileSync(entry, stored);
        const back = rhoIn(project, "run", "--verbose");
        assert.equal(back.status, 0, back.stderr);
        assert.equal(back.stdout, "42\n");
        assert.match(back.stderr, /verbose: served the project's compile from the cache in \d+ ms/, "the unchanged tree serves its own recorded entry again");
        assert.equal(cacheWasmCount(project), 2, "the hit wrote nothing");
      } finally {
        rmSync(probe, { force: true });
      }
      assert.ok(!existsSync(probe), "the probe file left the compiler tree");
    });
  });

  it("the identity is content, not stat: a metadata-only touch of the compiler tree keeps the entry answering", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run", "--verbose");
      assert.equal(cold.status, 0, cold.stderr);
      assert.equal(cold.stdout, "42\n");
      assert.match(cold.stderr, /verbose: compiled the project in \d+ ms/);
      // Shift a real compiler file's timestamps without touching its
      // bytes: the identity must not move (a stat-keyed identity would
      // false-invalidate here, recompiling on every rebuild-with-no-changes
      // the incremental build skips emitting for).
      const touched = join(COMPILER_DIST_SRC, "index.js");
      const before = statSync(touched);
      const shifted = new Date(before.mtimeMs - 5000);
      utimesSync(touched, shifted, shifted);
      try {
        const warm = rhoIn(project, "run", "--verbose");
        assert.equal(warm.status, 0, warm.stderr);
        assert.equal(warm.stdout, "42\n");
        assert.match(warm.stderr, /verbose: served the project's compile from the cache in \d+ ms/, "the untouched content held the identity and the entry answered");
        assert.ok(!/verbose: compiled the project/.test(warm.stderr), "the touched tree names no compile");
        assert.equal(cacheWasmCount(project), 1, "no second entry appeared");
      } finally {
        utimesSync(touched, new Date(before.atimeMs), new Date(before.mtimeMs));
      }
    });
  });
});

describe("the entry bytes' integrity law", { skip: loadSkip }, () => {
  it("a truncated wasm entry is a miss: the run recompiles, answers the program, and heals the record's bytes", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run", "--verbose");
      assert.equal(cold.status, 0, cold.stderr);
      assert.match(cold.stderr, /verbose: compiled the project in \d+ ms/);
      // The entry's bytes cut in half — the shape a full disk, an
      // interrupted copy or a crash-recovered filesystem leaves. The served
      // bytes would fail the run's instantiation with an engine stack trace;
      // the law makes the entry a miss instead.
      const entry = cacheWasm(project);
      const stored = readFileSync(entry);
      writeFileSync(entry, stored.subarray(0, stored.length >> 1));
      const truncated = rhoIn(project, "run", "--verbose");
      assert.equal(truncated.status, 0, truncated.stderr);
      assert.equal(truncated.stdout, "42\n", "the truncated entry missed and the compile answered");
      assert.match(truncated.stderr, /verbose: compiled the project in \d+ ms/, "the truncation is a miss, named as such");
      assert.ok(!/served the project/.test(truncated.stderr), "the truncated entry was never served");
      // The miss's write healed the pair: the record's bytes hash matches
      // the file, and a warm run serves it again.
      assert.deepEqual(readFileSync(entry), stored, "the write rewrote the full bytes");
      const warm = rhoIn(project, "run", "--verbose");
      assert.equal(warm.status, 0, warm.stderr);
      assert.match(warm.stderr, /verbose: served the project's compile from the cache in \d+ ms/);
    });
  });

  it("a same-size corrupt wasm entry is a miss: the record hashes the bytes, not their length", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 0, cold.stderr);
      const entry = cacheWasm(project);
      const stored = readFileSync(entry);
      const flipped = Buffer.from(stored);
      flipped[64] = (flipped[64] + 1) % 256;
      writeFileSync(entry, flipped);
      const corrupt = rhoIn(project, "run", "--verbose");
      assert.equal(corrupt.status, 0, corrupt.stderr);
      assert.equal(corrupt.stdout, "42\n", "the flipped-byte entry missed and the compile answered");
      assert.match(corrupt.stderr, /verbose: compiled the project in \d+ ms/, "the corruption is a miss at equal size");
      const warm = rhoIn(project, "run", "--verbose");
      assert.equal(warm.status, 0, warm.stderr);
      assert.match(warm.stderr, /verbose: served the project's compile from the cache in \d+ ms/);
    });
  });

  it("a truncated or shapeless record is a miss: the parse fails, the run recompiles, and the record is rewritten whole", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      const cold = rhoIn(project, "run");
      assert.equal(cold.status, 0, cold.stderr);
      const cache = join(project, ".rho-cache");
      const recordPath = join(cache, readdirSync(cache).find((f) => f.endsWith(".json")));
      // Half a record is not JSON: the parse refusal is the miss.
      const stored = readFileSync(recordPath);
      writeFileSync(recordPath, stored.subarray(0, 24));
      const truncated = rhoIn(project, "run", "--verbose");
      assert.equal(truncated.status, 0, truncated.stderr);
      assert.equal(truncated.stdout, "42\n");
      assert.match(truncated.stderr, /verbose: compiled the project in \d+ ms/);
      // A record that parses but spells another key is a miss the same way —
      // the key check refuses before any unit is read.
      const entry = JSON.parse(stored.toString("utf8"));
      entry.key = "0".repeat(64);
      writeFileSync(recordPath, JSON.stringify(entry));
      const renamed = rhoIn(project, "run", "--verbose");
      assert.equal(renamed.status, 0, renamed.stderr);
      assert.equal(renamed.stdout, "42\n");
      assert.match(renamed.stderr, /verbose: compiled the project in \d+ ms/);
      // Both misses wrote whole records back: the on-disk record parses and
      // names the entry the wasm file answers.
      const healed = JSON.parse(readFileSync(recordPath, "utf8"));
      assert.equal(typeof healed.wasmSha, "string", "the healed record carries the bytes' hash");
      assert.equal(healed.key, readdirSync(cache).find((f) => f.endsWith(".wasm"))?.replace(/\.wasm$/, ""));
      const warm = rhoIn(project, "run", "--verbose");
      assert.equal(warm.status, 0, warm.stderr);
      assert.match(warm.stderr, /verbose: served the project's compile from the cache in \d+ ms/);
    });
  });
});

describe("concurrent writers of one project", { skip: loadSkip }, () => {
  it("two simultaneous cold runs both answer, one coherent entry lands, and a third run serves it", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, MAIN, LIB);
      // Two cold builds racing on the same key: each write lands through a
      // temp file renamed into place, so neither run can read a torn entry
      // and the directory ends with one coherent pair.
      const { spawn } = await import("node:child_process");
      const runs = ["first", "second"].map(() => {
        const child = spawn(process.execPath, [CLI, "run"], { cwd: project });
        let out = "";
        child.stdout.on("data", (chunk) => {
          out += chunk;
        });
        // Read through the closure: the captured string at map-return time
        // is always the empty prefix, so the assertion must ask the live
        // binding, not the snapshot.
        return { child, output: () => out };
      });
      const statuses = await Promise.all(
        runs.map(
          ({ child }) =>
            new Promise((resolve) => {
              // `close`, not `exit`: the exit event can beat the stdio
              // streams' last buffered chunks, and the assertion below
              // reads the stdout this handler collects.
              child.on("close", (code) => resolve(code));
            }),
        ),
      );
      for (const [index, status] of statuses.entries()) {
        assert.equal(status, 0, `run ${index} exited ${status}`);
        assert.equal(runs[index].output(), "42\n", `run ${index} answered the program`);
      }
      assert.equal(cacheWasmCount(project), 1, "one entry pair stands after the race");
      const entries = cacheEntries(project);
      assert.equal(entries.length, 1, "one record stands after the race");
      // The surviving pair is coherent: a third run serves it.
      const third = rhoIn(project, "run", "--verbose");
      assert.equal(third.status, 0, third.stderr);
      assert.equal(third.stdout, "42\n");
      assert.match(third.stderr, /verbose: served the project's compile from the cache in \d+ ms/);
    });
  });
});

describe("the compiler build identity's fail-closed law", { skip: loadSkip }, () => {
  it("an unattestable compiler build serves no entry and records nothing: the lookup misses, the write skips", async () => {
    // One inert file in the compiler's emitted tree, made unreadable: the
    // identity's walk reads every .js file under dist/src, so the read
    // failure leaves the build unattested — the fail-closed law disables
    // both cache directions (an entry keyed under a guessed identity would
    // be the false-green the identity exists to close). Nothing imports the
    // probe, so the compile itself still runs. The sandwich runs all three
    // phases in one scratch: the attested prime, the unattestable window
    // (a poisoned entry the lookup must refuse and the write must leave
    // alone), and the attested tail that serves the entry again.
    const probe = join(COMPILER_DIST_SRC, "zz-unreadable-probe.js");
    try {
      await inScratch(async (dir) => {
        const project = makeProject(dir, MAIN, LIB);
        // The attested prime records its entry.
        const prime = rhoIn(project, "run");
        assert.equal(prime.status, 0, prime.stderr);
        assert.ok(existsSync(join(project, ".rho-cache")), "the attested build recorded its entry");
        const entry = cacheWasm(project);
        const stored = readFileSync(entry);
        // The unattestable window: poison the recorded bytes first — a
        // served entry would execute broken bytes, so the correct outcome
        // is the run's own output, never the poison.
        const sentinel = Buffer.from(stored);
        sentinel[64] = (sentinel[64] + 1) % 256;
        writeFileSync(entry, sentinel);
        writeFileSync(probe, "// the identity walk will fail to read this\n");
        chmodSync(probe, 0o000);
        const blocked = rhoIn(project, "run", "--verbose");
        assert.equal(blocked.status, 0, blocked.stderr);
        assert.equal(blocked.stdout, "42\n", "the unattestable lookup did not serve the poisoned bytes");
        assert.match(blocked.stderr, /verbose: compiled the project in \d+ ms/, "the unattestable lookup misses");
        assert.deepEqual(readFileSync(entry), sentinel, "the write skipped: the poisoned bytes stand untouched");
        assert.equal(cacheWasmCount(project), 1, "no second entry appeared");
        const blockedAgain = rhoIn(project, "run");
        assert.equal(blockedAgain.status, 0, blockedAgain.stderr);
        assert.deepEqual(readFileSync(entry), sentinel, "still no write after the second blocked run");
        // The probe leaves, the build attests again, the bytes are theirs
        // to restore, and the entry answers — the refusal was the
        // identity's, not the entry's.
        chmodSync(probe, 0o644);
        rmSync(probe, { force: true });
        writeFileSync(entry, stored);
        const restored = rhoIn(project, "run", "--verbose");
        assert.equal(restored.status, 0, restored.stderr);
        assert.equal(restored.stdout, "42\n");
        assert.match(restored.stderr, /verbose: served the project's compile from the cache in \d+ ms/);
        assert.equal(cacheWasmCount(project), 1, "the restored window wrote nothing");
      });
    } finally {
      // Whatever the assertions answered, the tree returns to a readable
      // state before the probe file leaves.
      try {
        chmodSync(probe, 0o644);
      } catch {
        // Already gone or never landed.
      }
      rmSync(probe, { force: true });
    }
    assert.ok(!existsSync(probe), "the probe left the compiler tree");
  });

  it("a symlinked file in the dist tree neither breaks the attestation nor moves the identity", async () => {
    // The identity's walk reads dirent TYPES: real files ending .js, real
    // directories only. A symlinked entry is skipped — the walk does not
    // follow it into the hash, so a symlink (whatever it points at) neither
    // crashes the attestation nor orphans the warm entries. The residual is
    // named at the site: the tsc-emitted tree carries no symlinks, so the
    // bytes the compile loads stay attested in practice.
    const probe = join(COMPILER_DIST_SRC, "zz-symlink-probe.js");
    symlinkSync(join(COMPILER_DIST_SRC, "..", "package.json"), probe);
    try {
      await inScratch(async (dir) => {
        const project = makeProject(dir, MAIN, LIB);
        const cold = rhoIn(project, "run", "--verbose");
        assert.equal(cold.status, 0, cold.stderr);
        assert.match(cold.stderr, /verbose: compiled the project in \d+ ms/);
        const warm = rhoIn(project, "run", "--verbose");
        assert.equal(warm.status, 0, warm.stderr);
        assert.equal(warm.stdout, "42\n");
        assert.match(
          warm.stderr,
          /verbose: served the project's compile from the cache in \d+ ms/,
          "the symlinked entry moved nothing: the unchanged tree serves its own record",
        );
        assert.equal(cacheWasmCount(project), 1, "no second entry appeared");
      });
    } finally {
      rmSync(probe, { force: true });
    }
    assert.ok(!existsSync(probe), "the probe left the compiler tree");
  });

  it("the process holds its first identity: a dist tree that changes mid-process keys the writes it already read", async () => {
    // One process computes the identity on its first cache open and holds
    // it: the key it looked up under and the key it writes under are the
    // same answer, whatever lands in the dist tree between them. The next
    // process — the one that sees the change — is the lookup that misses.
    const cache = await import("../dist/cache.js");
    const first = cache.compilerBuildIdentity();
    assert.match(first, /^[0-9a-f]{64}$/, "the real build attests to a sha256");
    const probe = join(COMPILER_DIST_SRC, "zz-held-probe.js");
    try {
      writeFileSync(probe, "// the identity this process already held must not see me\n");
      const second = cache.compilerBuildIdentity();
      assert.equal(second, first, "the held identity answered the second open");
    } finally {
      rmSync(probe, { force: true });
    }
    const third = cache.compilerBuildIdentity();
    assert.equal(third, first, "the hold outlives the probe's removal too");
  });
});
