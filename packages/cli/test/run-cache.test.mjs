/**
 * Black-box tests of `rho run` riding the shared compile cache (`.rho-cache/`,
 * the same directory the build paths serve): a plain run's compile answers
 * from the cache on a no-change rerun, any edit in the import closure
 * recompiles, a `--set` override moves the key both ways, `--no-cache`
 * compiles fresh and records nothing, and a cached run's output — traps
 * included — is byte-identical to the fresh run's. Each run starts the built
 * CLI as a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadGateSkip } from "../../../tools/load-gate.mjs";

const loadSkip = loadGateSkip();
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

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
      writeFileSync(entry, sentinel);
      // The warm run answers from the cache: the artifact it writes beside
      // the manifest carries the sentinel, though the mutated module cannot
      // itself execute.
      const warm = rhoIn(project, "run");
      assert.deepEqual(readFileSync(join(project, "target", "app", "app.wasm")), sentinel);
      // The entry restored, the run is the program again.
      writeFileSync(entry, stored);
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
      assert.match(cold.stderr, /1 × Option\[P\] \(allocated at src\/main\.rho:\d+\)/, cold.stderr);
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
      const swaped = cacheWasm(one);
      writeFileSync(swaped, readFileSync(cacheWasm(two)));
      const warm = rhoIn(one, "run", "solo.rho");
      assert.equal(warm.status, 0, warm.stderr);
      assert.equal(warm.stdout, "two\n", "the hit executed the swapped-in cache bytes");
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
