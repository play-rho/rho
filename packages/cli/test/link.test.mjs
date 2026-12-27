/**
 * Black-box tests of the link: a package built with
 * `rho build --lib` ships its `$name` doors in its section's link record; a
 * consumer build links the binary dependency — synthesizes the surface from
 * the dep's own section, prunes the linked module to the doors the program
 * reaches, and writes the link manifest — and `rho run` loads the chain
 * (core provider, the pruned dependency, the app on the shared heap). The
 * run's output is held bit-identical against the all-source build of the
 * same program, `[link] separate` rides the same chain, and `rho abi` reads
 * any module's self-description.
 *
 * Each run starts the built CLI as a new process, exactly the way a user
 * does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, readRhoAbi } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-link-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The dependency package: eight concrete exports, a private helper chain
 * nothing reaches, and one generic item the package lists an instantiation
 * of. Written into `root` with its manifest. */
function writeDepSources(root) {
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "rho.toml"),
    '[package]\nname = "image"\nversion = "0.1.0"\nentry = "src/image.rho"\n\n[lib.instantiate]\n"dup[i32]" = true\n',
  );
  writeFileSync(
    join(root, "src", "image.rho"),
    [
      "pub fn shout(s: string) -> string {",
      "  s + \"!\"",
      "}",
      "",
      "pub fn twice(x: i32) -> i32 {",
      "  x * 2",
      "}",
      "",
      "pub fn whisper(s: string) -> string {",
      "  \"shh: \" + s",
      "}",
      "",
      "pub fn widen(x: i32, y: i32) -> i64 {",
      "  x as i64 * 1000 + y as i64",
      "}",
      "",
      "pub fn half(x: f64) -> f64 {",
      "  x / 2.0",
      "}",
      "",
      "fn buried() -> i32 {",
      "  whisper(\"private\").len() as i32 + 1",
      "}",
      "",
      "pub fn dup[T](x: T) -> T {",
      "  let a = x;",
      "  a",
      "}",
      "",
    ].join("\n"),
  );
}

/** The consumer's main: three calls across the link, two concrete doors and
 * the listed instantiation's door (its mangled surface name). */
const CONSUMER_MAIN = [
  'import "image" as img;',
  "",
  "fn main() -> i32 {",
  '  let s = img.shout("hello");',
  "  let t = img.twice(21);",
  "  let d = img.dup__i32(5);",
  "  println(s);",
  "  println(t);",
  "  println(d);",
  "  0",
  "}",
  "",
].join("\n");

/** Build the dep package with `rho build --lib` and stage it as a binary
 * dependency under `dir/packages/image` (the module, its abi.json, the
 * package skeleton — no rho sources, which is what makes it binary). */
function buildAndStageDep(dir) {
  const dep = join(dir, "dep");
  writeDepSources(dep);
  const build = rhoIn(dep, "build", "--lib", "--shared");
  assert.equal(build.status, 0, `the dep's --lib build failed:\n${build.stderr}`);
  const staged = join(dir, "packages", "image");
  mkdirSync(staged, { recursive: true });
  for (const file of ["image.wasm", "image.abi.json", "package.json"]) {
    copyFileSync(join(dep, "dist", file), join(staged, file));
  }
  return { dep, staged };
}

/** The consumer project over a staged binary dep: manifest, sources. The
 * staged package copies INSIDE the app's tree (a path dependency never
 * climbs out of the project), so the manifest names a relative path under
 * it. */
function writeConsumer(dir, extraManifest = "") {
  const app = join(dir, "app");
  mkdirSync(join(app, "src"), { recursive: true });
  writeFileSync(
    join(app, "rho.toml"),
    `[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\nimage = "packages/image"\n${extraManifest}`,
  );
  writeFileSync(join(app, "src", "main.rho"), CONSUMER_MAIN);
  return app;
}

/** Stage the built dep as a binary package inside the app's tree. */
function stageIntoApp(app, builtDist) {
  const staged = join(app, "packages", "image");
  mkdirSync(staged, { recursive: true });
  for (const file of ["image.wasm", "image.abi.json", "package.json"]) {
    copyFileSync(join(builtDist, file), join(staged, file));
  }
  return staged;
}

describe("the link: binary dependencies, the consumer's prune, the run chain", () => {
  it("builds a dep, links a consumer against its doors, and the chain runs bit-identical to the all-source build", async () => {
    await inScratch(async (dir) => {
      const { dep, staged } = buildAndStageDep(dir);
      // The dep's section carries the link record: a door per export plus
      // the listed instantiation's, each keyed by its signature hash.
      const depWasm = readFileSync(join(staged, "image.wasm"));
      const depAbi = readRhoAbi(depWasm);
      assert.ok(depAbi.link, "the --lib build writes the link record");
      const doorNames = depAbi.link.doors.map((d) => d.name);
      for (const name of ["$shout", "$twice", "$whisper", "$widen", "$half", "$dup[i32]"]) {
        assert.ok(doorNames.includes(name), `the dep ships the '${name}' door`);
      }
      assert.ok(depAbi.core, "the dep carries the core record");

      // The consumer build: the surface is synthesized from the dep's own
      // section, the program is checked against it, and the linked module
      // is pruned to the doors the program reaches.
      const app = writeConsumer(dir);
      const appStaged = stageIntoApp(app, join(dir, "packages", "image"));
      void appStaged;
      const appBuild = rhoIn(app, "build");
      assert.equal(appBuild.status, 0, `the consumer build failed:\n${appBuild.stderr}`);
      const outDir = join(app, "target", "app");
      const appWasmPath = join(outDir, "app.wasm");
      const prunedPath = join(outDir, "app.deps", "image.wasm");
      const manifestPath = join(outDir, "app.link.json");
      assert.ok(existsSync(appWasmPath), "the app's module lands in its target");
      assert.ok(existsSync(prunedPath), "the pruned dependency lands beside it");
      assert.ok(existsSync(manifestPath), "the link manifest lands beside it");
      // The link manifest: the chain's facts, the reached doors, the prune
      // counts.
      const linkManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      assert.equal(linkManifest.rho, 1);
      assert.ok(Number.isInteger(linkManifest.app.heapStart) && linkManifest.app.heapStart > 0);
      assert.equal(linkManifest.dependencies.length, 1);
      const depRow = linkManifest.dependencies[0];
      assert.equal(depRow.name, "image");
      assert.equal(depRow.key, "rho.link.image");
      for (const door of ["$shout", "$twice", "$dup[i32]"]) {
        assert.ok(depRow.doors.includes(door), `the manifest names the reached door '${door}'`);
      }
      assert.equal(depRow.doors.length, 3, "exactly the doors the program reaches");
      assert.ok(depRow.prunedFunctions >= 5, `the unreached bodies prune (got ${depRow.prunedFunctions})`);
      // The pruned module re-reads through the one reader, and it is
      // smaller than what shipped.
      const prunedWasm = readFileSync(prunedPath);
      const prunedAbi = readRhoAbi(prunedWasm);
      assert.ok(prunedAbi.link, "the pruned module carries its rewritten section");
      assert.ok(prunedWasm.length < depWasm.length, "the prune sheds the dependency's unreached bodies");
      // The pruned module still carries the doors (their export entries ride
      // the rewrite; the unreached ones' bodies are `unreachable`).
      assert.equal(
        prunedAbi.link.doors.length,
        depAbi.link.doors.length,
        "the doors ride the rewrite unchanged",
      );

      // The chain runs: core provider, the pruned dependency, the app.
      const run = rhoIn(app, "run", "target/app/app.wasm");
      assert.equal(run.status, 0, `the linked run failed:\n${run.stderr}`);
      assert.equal(run.stdout, "hello!\n42\n5\n", `the chain's output:\n${run.stdout}`);

      // The all-source twin of the same program prints the same bytes.
      const twin = join(dir, "appsrc");
      mkdirSync(join(twin, "src"), { recursive: true });
      writeFileSync(
        join(twin, "rho.toml"),
        '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n',
      );
      copyFileSync(join(dep, "src", "image.rho"), join(twin, "src", "image.rho"));
      writeFileSync(
        join(twin, "src", "main.rho"),
        CONSUMER_MAIN.replace("img.dup__i32(5)", "img.dup(5)"),
      );
      assert.equal(rhoIn(twin, "build").status, 0, "the all-source twin builds");
      const srcRun = rhoIn(twin, "run", "target/app/app.wasm");
      assert.equal(srcRun.status, 0, srcRun.stderr);
      assert.equal(run.stdout, srcRun.stdout, "the linked run is bit-identical to the all-source build");
    });
  });

  it("[link] separate builds the source dependency into the linked shape and the chain runs the same", async () => {
    await inScratch(async (dir) => {
      // The dependency stays a source project beside the app; the manifest's
      // `[link] separate` asks the consumer's build to compile it with the
      // lib shape and link the resulting module instead of the sources.
      const app = join(dir, "app");
      const depLink = join(app, "dep-link");
      writeDepSources(depLink);
      writeFileSync(join(depLink, "image.rho"), readFileSync(join(depLink, "src", "image.rho")));
      writeFileSync(
        join(depLink, "rho.toml"),
        '[package]\nname = "image"\nversion = "0.1.0"\nentry = "image.rho"\n\n[lib.instantiate]\n"dup[i32]" = true\n',
      );
      rmSync(join(depLink, "src"), { recursive: true, force: true });

      mkdirSync(join(app, "src"), { recursive: true });
      writeFileSync(
        join(app, "rho.toml"),
        '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\nimage = "dep-link"\n\n[link]\nseparate = ["image"]\n',
      );
      writeFileSync(join(app, "src", "main.rho"), CONSUMER_MAIN);
      const appBuild = rhoIn(app, "build");
      assert.equal(appBuild.status, 0, `the separate-link build failed:\n${appBuild.stderr}`);
      // The staged module and its abi.json land under the app's target.
      const stagedWasm = join(app, "target", "app", "separate", "image.wasm");
      assert.ok(existsSync(stagedWasm), "the separately built dependency stages beside the app's output");
      const outDir = join(app, "target", "app");
      assert.ok(existsSync(join(outDir, "app.deps", "image.wasm")), "the staged module prunes into the deps directory");
      assert.ok(existsSync(join(outDir, "app.link.json")), "the link manifest lands beside it");
      const run = rhoIn(app, "run", "target/app/app.wasm");
      assert.equal(run.status, 0, `the separate-link run failed:\n${run.stderr}`);
      assert.equal(run.stdout, "hello!\n42\n5\n", run.stdout);
    });
  });

  it("malformed [link] keys are manifest refusals naming the key and the constraint", async () => {
    await inScratch(async (dir) => {
      // The refusals are the manifest parse's: no dependency chain needed,
      // `rho build` refuses before it reads any source.
      const app = join(dir, "app");
      mkdirSync(join(app, "src"), { recursive: true });
      writeFileSync(join(app, "src", "main.rho"), "fn main() -> i32 {\n  0\n}\n");
      const manifest = join(app, "rho.toml");
      const cases = [
        ['[link]\nseperate = ["image"]\n', `unknown '[link]' key 'seperate' — known keys: separate`],
        ['[link]\nseparate = "image"\n', `'[link] separate' must be an array of names, found string`],
      ];
      for (const [extra, message] of cases) {
        writeFileSync(manifest, `[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n${extra}`);
        const build = rhoIn(app, "build");
        assert.equal(build.status, 1, `build should fail on: ${extra}`);
        assert.equal(build.stderr, `error: rho.toml: ${message}\n`, `build on: ${extra}`);
      }
    });
  });

  it("a call to an unlisted generic item refuses naming the two fixes", async () => {
    await inScratch(async (dir) => {
      buildAndStageDep(dir);
      const app = writeConsumer(dir);
      stageIntoApp(app, join(dir, "packages", "image"));
      // The plain generic spelling — what a consumer writes before reading
      // the surface: the item is the dep's, no listed instantiation answers.
      writeFileSync(
        join(app, "src", "main.rho"),
        CONSUMER_MAIN.replace("img.dup__i32(5)", "img.dup(5)"),
      );
      const appBuild = rhoIn(app, "build");
      assert.notEqual(appBuild.status, 0, "the unlisted generic call refuses");
      assert.match(appBuild.stderr, /E0204/);
      assert.match(
        appBuild.stderr,
        /'dup' is a generic item of the binary dependency 'image'[\s\S]*depend on the package's sources[\s\S]*\[lib\.instantiate\]/,
        `the refusal names the two fixes:\n${appBuild.stderr}`,
      );
    });
  });

  it("a binary dependency without its abi.json refuses naming the rebuild", async () => {
    await inScratch(async (dir) => {
      buildAndStageDep(dir);
      const app = writeConsumer(dir);
      const staged = stageIntoApp(app, join(dir, "packages", "image"));
      rmSync(join(staged, "image.abi.json"));
      const appBuild = rhoIn(app, "build");
      assert.notEqual(appBuild.status, 0, "the abi.json-less dep refuses");
      assert.match(appBuild.stderr, /ships no image\.abi\.json[\s\S]*rho build --lib/);
    });
  });

  it("rho abi reads any module's self-description: declarations, abi.json, capabilities, doors", async () => {
    await inScratch(async (dir) => {
      const { dep } = buildAndStageDep(dir);
      const abiRun = rhoIn(dep, "abi", "dist/image.wasm");
      assert.equal(abiRun.status, 0, abiRun.stderr);
      assert.match(abiRun.stdout, /module .*image\.wasm — rho ABI 1\.\d+, core 1\.\d+/);
      assert.match(abiRun.stdout, /link doors: .*\$shout.*\$dup\[i32\]/);
      assert.match(abiRun.stdout, /wrote .*image\.d\.ts/);
      const dts = readFileSync(join(dep, "dist", "image.d.ts"), "utf8");
      assert.ok(dts.includes("shout"), "the declarations carry the host surface");
      assert.ok(!/\$\w/.test(dts), "the doors never ride the declarations (the `$` prefix is not a TS name)");
      assert.ok(existsSync(join(dep, "dist", "image.abi.json")));
      // A module without the section refuses naming it.
      const plain = join(dep, "plain.wasm");
      writeFileSync(plain, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
      const refused = rhoIn(dep, "abi", "plain.wasm");
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /no readable rho_abi section/);
    });
  });

  it("a [lib.instantiate] key that is not an instantiation spelling refuses with E0242 naming the fix", async () => {
    await inScratch(async (dir) => {
      const libBuild = (instantiate, source) => {
        const pkg = join(dir, `dep-${Math.random().toString(36).slice(2, 8)}`);
        mkdirSync(join(pkg, "src"), { recursive: true });
        writeFileSync(
          join(pkg, "rho.toml"),
          `[package]\nname = "dep"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[lib.instantiate]\n"${instantiate}" = true\n`,
        );
        writeFileSync(join(pkg, "src", "main.rho"), source);
        return rhoIn(pkg, "build", "--lib", "--shared");
      };
      const generic = "pub fn dup[T](x: T) -> T {\n  x\n}\n";
      // The bare item name is not an instantiation spelling.
      const bare = libBuild("dup", generic);
      assert.notEqual(bare.status, 0, "a key without type arguments refuses");
      assert.match(bare.stderr, /E0242/);
      assert.match(bare.stderr, /the \[lib\.instantiate\] key 'dup' is not an instantiation spelling/);
      assert.match(bare.stderr, /with its type arguments in brackets/);
      // A key naming no generic item of the package refuses too.
      const absent = libBuild("nosuch[i32]", "pub fn keep() -> i32 {\n  1\n}\n");
      assert.notEqual(absent.status, 0, "a key naming no generic item refuses");
      assert.match(absent.stderr, /E0242/);
      assert.match(absent.stderr, /'nosuch\[i32\]' names no generic function of this package/);
      // An arity mismatch refuses with both counts named.
      const arity = libBuild("dup[i32, string]", generic);
      assert.notEqual(arity.status, 0, "a key with the wrong arity refuses");
      assert.match(arity.stderr, /E0242/);
      assert.match(arity.stderr, /carries 2 type argument\(s\) but 'dup' declares 1/);
    });
  });

  it("a [lib.instantiate] key whose signature leaves the flat door boundary refuses with E0243", async () => {
    await inScratch(async (dir) => {
      const pkg = join(dir, "dep");
      mkdirSync(join(pkg, "src"), { recursive: true });
      writeFileSync(
        join(pkg, "rho.toml"),
        '[package]\nname = "dep"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[lib.instantiate]\n"pick[Map[i32, i32]]" = true\n',
      );
      writeFileSync(join(pkg, "src", "main.rho"), "pub fn pick[T](x: T) -> T {\n  x\n}\n");
      const build = rhoIn(pkg, "build", "--lib", "--shared");
      assert.notEqual(build.status, 0, "a door over a table refuses");
      assert.match(build.stderr, /E0243/);
      assert.match(
        build.stderr,
        /door 'pick\[Map\[i32, i32\]\]' cannot carry 'Map\[i32, i32\]'[\s\S]*boundary set only/,
        `the refusal names the type and the boundary set:\n${build.stderr}`,
      );
    });
  });

  it("a consumer reaching two of a forty-export dependency prunes the other thirty-eight bodies to `unreachable` and drops their data segments", async () => {
    await inScratch(async (dir) => {
      // The dependency: forty self-contained exports — ten scalar, ten
      // carrying a distinct string literal (the string pool's segment a
      // reached door reads), and twenty over heap-array constants (the
      // const pool's segment only UNREACHED doors read) — plus no private
      // helpers, so the module's internal functions are the forty exports
      // and the emitter's module-shaped disposal pair.
      const dep = join(dir, "wide");
      mkdirSync(join(dep, "src"), { recursive: true });
      const lines = [];
      for (let i = 1; i <= 10; i++) lines.push(`pub fn f${i}() -> i32 { ${i} }`);
      for (let i = 1; i <= 10; i++) lines.push(`pub fn s${i}() -> string { "wide-literal-${i}-padding-padding-padding" }`);
      for (let i = 1; i <= 20; i++) {
        lines.push(`const C${i}: Array[i32] = [${Array.from({ length: 10 }, (_, k) => k * 100 + i).join(", ")}];`);
      }
      for (let i = 1; i <= 20; i++) lines.push(`pub fn c${i}() -> i32 { C${i}[2] + C${i}[9] }`);
      writeFileSync(
        join(dep, "rho.toml"),
        '[package]\nname = "wide"\nversion = "0.1.0"\nentry = "src/wide.rho"\n',
      );
      writeFileSync(join(dep, "src", "wide.rho"), lines.join("\n") + "\n");
      const depBuild = rhoIn(dep, "build", "--lib", "--shared");
      assert.equal(depBuild.status, 0, `the wide dep's --lib build failed:\n${depBuild.stderr}`);

      // The consumer reaches exactly two of the forty: one scalar, one
      // string.
      const app = join(dir, "app");
      mkdirSync(join(app, "src"), { recursive: true });
      writeFileSync(
        join(app, "rho.toml"),
        '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\nwide = "packages/wide"\n',
      );
      writeFileSync(
        join(app, "src", "main.rho"),
        'import "wide" as w;\n\nfn main() -> i32 {\n  let n = w.f1();\n  let t = w.s1();\n  println(n + t.len() as i32);\n  0\n}\n',
      );
      const staged = join(app, "packages", "wide");
      mkdirSync(staged, { recursive: true });
      for (const file of ["wide.wasm", "wide.abi.json", "package.json"]) {
        copyFileSync(join(dep, "dist", file), join(staged, file));
      }
      const appBuild = rhoIn(app, "build");
      assert.equal(appBuild.status, 0, `the consumer build failed:\n${appBuild.stderr}`);

      // The manifest names exactly the two reached doors, the prune tally,
      // and the dropped segments. The prune count rides the record's whole
      // internal-function list: the forty exports minus the two reached,
      // PLUS the module-shaped disposal pair (`rho_drop`,
      // `__rho_drop_child`) the string-returning bodies embed and nothing
      // in the pruned graph reaches — the acceptance's thirty-eight is the
      // EXPORTS' count, pinned exactly below.
      const outDir = join(app, "target", "app");
      const manifest = JSON.parse(readFileSync(join(outDir, "app.link.json"), "utf8"));
      assert.equal(manifest.dependencies.length, 1);
      const depRow = manifest.dependencies[0];
      assert.deepEqual(
        [...depRow.doors].sort(),
        ["$f1", "$s1"],
        `exactly the doors the program reaches: ${JSON.stringify(depRow.doors)}`,
      );
      assert.ok(depRow.prunedFunctions >= 38, `the unreached bodies prune (got ${depRow.prunedFunctions})`);
      assert.ok(depRow.droppedSegments >= 1, `the unreached literals' segments drop (got ${depRow.droppedSegments})`);

      // The pruned module: of the forty door functions, exactly the
      // thirty-eight unreached ones carry the three-byte `unreachable`
      // body — the two reached doors keep their real bodies — the const
      // pool's segment (whose only readers pruned) is gone whole, and the
      // string pool's segment survives.
      const prunedWasm = readFileSync(join(outDir, "app.deps", "wide.wasm"));
      const prunedAbi = readRhoAbi(prunedWasm);
      const bodies = codeSectionBodies(prunedWasm);
      const isStub = (b) => b.length === 3 && b[0] === 0 && b[1] === 0 && b[2] === 0x0b;
      const link = prunedAbi.link;
      let stubbedDoors = 0;
      let keptDoors = 0;
      for (const door of link.doors) {
        const body = bodies[door.funcIndex - link.importFuncCount];
        if (isStub(body)) stubbedDoors += 1;
        else keptDoors += 1;
      }
      assert.equal(stubbedDoors, 38, `thirty-eight unreached exports are ` + "`unreachable`" + ` (got ${stubbedDoors})`);
      assert.equal(keptDoors, 2, "the two reached doors keep their bodies");
      const totalStubs = bodies.filter(isStub).length;
      assert.equal(totalStubs, depRow.prunedFunctions, "every pruned function's body is the stub");
      assert.equal(dataSegmentCount(prunedWasm), dataSegmentCount(readFileSync(join(staged, "wide.wasm"))) - depRow.droppedSegments, "the data section lost exactly the dropped segments");

      // The linked run is bit-identical to the all-source build's.
      const run = rhoIn(app, "run", "target/app/app.wasm");
      assert.equal(run.status, 0, `the linked run failed:\n${run.stderr}`);
      const twin = join(dir, "appsrc");
      mkdirSync(join(twin, "src"), { recursive: true });
      writeFileSync(
        join(twin, "rho.toml"),
        '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n',
      );
      writeFileSync(join(twin, "src", "wide.rho"), lines.join("\n") + "\n");
      writeFileSync(join(twin, "src", "main.rho"), readFileSync(join(app, "src", "main.rho"), "utf8"));
      assert.equal(rhoIn(twin, "build").status, 0, "the all-source twin builds");
      const srcRun = rhoIn(twin, "run", "target/app/app.wasm");
      assert.equal(srcRun.status, 0, srcRun.stderr);
      assert.equal(run.stdout, srcRun.stdout, "the linked run is bit-identical to the all-source build");
      assert.equal(run.stdout, "39\n", `the two reached doors answer: ${run.stdout}`);
    });
  });
});

/** One small entry module's sources: a string-literal door (the literal
 * rides the module's own pool window — a colliding window corrupts it) and
 * a scalar door. Written into `root/<name>` with its manifest. */
function writeEntrySources(root, name, literal) {
  const pkg = join(root, name);
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "rho.toml"), `[package]\nname = "${name}"\nversion = "0.1.0"\nentry = "${name}.rho"\n`);
  writeFileSync(
    join(pkg, `${name}.rho`),
    [
      `pub fn mark() -> string {`,
      `  "${literal}"`,
      `}`,
      "",
      "pub fn bump(x: i32) -> i32 {",
      "  x + 1",
      "}",
      "",
    ].join("\n"),
  );
  return pkg;
}

/** The two-entry consumer: imports both modules, calls all four doors. The
 * entry modules' sources are written INSIDE the app's tree (a path
 * dependency never climbs out of the project), so this helper moves them
 * under the app first when they were written beside it. */
function writeTwoEntryApp(dir, manifestExtra = "[link]\nseparate = [\"alpha\", \"beta\"]\n") {
  const app = join(dir, "app");
  mkdirSync(join(app, "src"), { recursive: true });
  for (const name of ["alpha", "beta"]) {
    const beside = join(dir, name);
    const inside = join(app, name);
    if (existsSync(beside)) {
      rmSync(inside, { recursive: true, force: true });
      renameSync(beside, inside);
    }
  }
  writeFileSync(
    join(app, "rho.toml"),
    `[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\nalpha = "alpha"\nbeta = "beta"\n\n${manifestExtra}`,
  );
  writeFileSync(
    join(app, "src", "main.rho"),
    [
      'import "alpha" as a;',
      'import "beta" as b;',
      "",
      "fn main() -> i32 {",
      "  println(a.mark());",
      "  println(b.mark());",
      "  println(a.bump(41));",
      "  println(b.bump(41));",
      "  0",
      "}",
      "",
    ].join("\n"),
  );
  return app;
}

describe("several entry modules over one core instance", () => {
  it("two separately linked entries take disjoint pool windows and the chain runs bit-identical to the all-source build", async () => {
    await inScratch(async (dir) => {
      writeEntrySources(dir, "alpha", "alpha-mark-padding-padding");
      writeEntrySources(dir, "beta", "beta-mark-more-padding-padding");
      const app = writeTwoEntryApp(dir);
      const build = rhoIn(app, "build");
      assert.equal(build.status, 0, `the two-entry build failed:\n${build.stderr}`);
      const manifest = JSON.parse(readFileSync(join(app, "target", "app", "app.link.json"), "utf8"));
      assert.equal(manifest.dependencies.length, 2, "both entries ride the link manifest");
      // The window law: each entry's static pool sits in its own page
      // window, the second above the first's, the app above both — the
      // build walked the dynamic region and never handed one window to two
      // modules (the pools would overwrite each other's literals).
      const [first, second] = manifest.dependencies;
      assert.equal(first.staticDataBase, 65536, "the first entry takes the dynamic base");
      assert.equal(first.staticDataBase % 65536, 0, "the first window is page-aligned");
      assert.equal(second.staticDataBase % 65536, 0, "the second window is page-aligned");
      assert.equal(
        second.staticDataBase,
        Math.ceil(first.heapStart / 65536) * 65536,
        "the second window is the first page boundary past the first entry's data",
      );
      assert.ok(manifest.app.heapStart > second.heapStart, "the app relocates above both entries");
      const run = rhoIn(app, "run", "target/app/app.wasm");
      assert.equal(run.status, 0, `the two-entry run failed:\n${run.stderr}`);
      assert.equal(
        run.stdout,
        "alpha-mark-padding-padding\nbeta-mark-more-padding-padding\n42\n42\n",
        `both entries' literals read whole over the shared chain:\n${run.stdout}`,
      );

      // The all-source twin of the same program prints the same bytes.
      const twin = join(dir, "appsrc");
      mkdirSync(join(twin, "src"), { recursive: true });
      writeFileSync(join(twin, "rho.toml"), '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n');
      writeFileSync(join(twin, "src", "alpha.rho"), readFileSync(join(app, "alpha", "alpha.rho"), "utf8"));
      writeFileSync(join(twin, "src", "beta.rho"), readFileSync(join(app, "beta", "beta.rho"), "utf8"));
      writeFileSync(join(twin, "src", "main.rho"), readFileSync(join(app, "src", "main.rho"), "utf8"));
      assert.equal(rhoIn(twin, "build").status, 0, "the all-source twin builds");
      const srcRun = rhoIn(twin, "run", "target/app/app.wasm");
      assert.equal(srcRun.status, 0, srcRun.stderr);
      assert.equal(run.stdout, srcRun.stdout, "the several-entry run is bit-identical to the all-source build");
    });
  });

  it("two entry modules instantiate against ONE core instance and each keeps its own literals", async () => {
    await inScratch(async (dir) => {
      writeEntrySources(dir, "alpha", "alpha-mark-padding-padding");
      writeEntrySources(dir, "beta", "beta-mark-more-padding-padding");
      const app = writeTwoEntryApp(dir);
      assert.equal(rhoIn(app, "build").status, 0);
      const outDir = join(app, "target", "app");
      const manifest = JSON.parse(readFileSync(join(outDir, "app.link.json"), "utf8"));

      // The chain's load, driven directly — the acceptance shape: ONE core
      // provider instantiated once, every entry module instantiated against
      // the SAME exports object, the shared memory grown once over the
      // whole chain's windows.
      const core = await makeChainCore();
      const heapTop = Math.max(manifest.app.heapStart, ...manifest.dependencies.map((d) => d.heapStart));
      const need = Math.ceil(heapTop / 65536);
      const have = core.memory.buffer.byteLength / 65536;
      if (have < need) core.memory.grow(need - have);
      const decode = (ptr) => {
        const view = new DataView(core.memory.buffer);
        const len = view.getInt32(ptr + 12, true);
        return new TextDecoder().decode(new Uint8Array(core.memory.buffer, ptr + 24, len));
      };
      const entries = manifest.dependencies.map((row) => {
        const bytes = readFileSync(join(outDir, row.wasm));
        const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { "rho.core": core });
        assert.equal(instance.exports.memory, core.memory, `${row.name} instantiates against the core's own memory`);
        return { row, instance };
      });
      assert.equal(entries.length, 2, "both entries loaded against the one core");
      const [alpha, beta] = entries;
      const g1 = alpha.instance.exports.$mark();
      const b1 = beta.instance.exports.$mark();
      assert.equal(decode(g1), "alpha-mark-padding-padding", "the first entry's literal reads whole");
      assert.equal(decode(b1), "beta-mark-more-padding-padding", "the second entry's literal reads whole");
      // The second entry's instantiation did not disturb the first's pool:
      // its door answers the same object with the same bytes after the fact.
      const g2 = alpha.instance.exports.$mark();
      assert.equal(g2, g1, "the first entry's literal keeps its address");
      assert.equal(decode(g2), "alpha-mark-padding-padding", "the first entry's literal keeps its bytes");
      assert.equal(alpha.instance.exports.$bump(41), 42);
      assert.equal(beta.instance.exports.$bump(41), 42);
    });
  });

  it("three separately linked entries take three disjoint windows in walk order and the chain runs bit-identically to the all-source build", async () => {
    await inScratch(async (dir) => {
      // Three entries: the build's window walk hands each the next free page
      // above the windows already claimed, in manifest order — never one
      // window to two modules, and the app relocates above all three.
      const app = join(dir, "app");
      mkdirSync(join(app, "src"), { recursive: true });
      const names = ["alpha", "beta", "gamma"];
      const literals = {
        alpha: "alpha-mark-padding-padding",
        beta: "beta-mark-more-padding-padding",
        gamma: "gamma-mark-the-third-entry",
      };
      for (const name of names) writeEntrySources(app, name, literals[name]);
      writeFileSync(
        join(app, "rho.toml"),
        `[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\n${names.map((n) => `${n} = "${n}"`).join("\n")}\n\n[link]\nseparate = [${names.map((n) => `"${n}"`).join(", ")}]\n`,
      );
      writeFileSync(
        join(app, "src", "main.rho"),
        [
          'import "alpha" as a;',
          'import "beta" as b;',
          'import "gamma" as g;',
          "",
          "fn main() -> i32 {",
          "  println(a.mark());",
          "  println(b.mark());",
          "  println(g.mark());",
          "  println(a.bump(40) + b.bump(40) + g.bump(40));",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const build = rhoIn(app, "build");
      assert.equal(build.status, 0, `the three-entry build failed:\n${build.stderr}`);
      const manifest = JSON.parse(readFileSync(join(app, "target", "app", "app.link.json"), "utf8"));
      assert.equal(manifest.dependencies.length, 3, "all three entries ride the link manifest");
      assert.deepEqual(manifest.dependencies.map((d) => d.name), names, "the manifest rows keep the walk order");
      let top = 0;
      let nextWindow = 65536; // the dynamic base: the walk's first window
      for (const row of manifest.dependencies) {
        assert.equal(row.staticDataBase % 65536, 0, `${row.name}'s window is page-aligned`);
        assert.equal(
          row.staticDataBase,
          nextWindow,
          `${row.name}'s window is the first page boundary past everything claimed before it`,
        );
        assert.ok(row.heapStart > row.staticDataBase, `${row.name}'s pool is not empty`);
        top = row.heapStart;
        nextWindow = Math.ceil(top / 65536) * 65536;
      }
      assert.ok(manifest.app.heapStart > top, "the app relocates above all three entries");
      const run = rhoIn(app, "run", "target/app/app.wasm");
      assert.equal(run.status, 0, `the three-entry run failed:\n${run.stderr}`);
      assert.equal(
        run.stdout,
        "alpha-mark-padding-padding\nbeta-mark-more-padding-padding\ngamma-mark-the-third-entry\n123\n",
        `all three literals read whole over one core:\n${run.stdout}`,
      );

      // The all-source twin prints the same bytes.
      const twin = join(dir, "appsrc");
      mkdirSync(join(twin, "src"), { recursive: true });
      writeFileSync(join(twin, "rho.toml"), '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n');
      for (const name of names) {
        writeFileSync(join(twin, "src", `${name}.rho`), readFileSync(join(app, name, `${name}.rho`), "utf8"));
      }
      writeFileSync(join(twin, "src", "main.rho"), readFileSync(join(app, "src", "main.rho"), "utf8"));
      assert.equal(rhoIn(twin, "build").status, 0, "the all-source twin builds");
      const srcRun = rhoIn(twin, "run", "target/app/app.wasm");
      assert.equal(srcRun.status, 0, srcRun.stderr);
      assert.equal(run.stdout, srcRun.stdout, "the three-entry run is bit-identical to the all-source build");
    });
  });

  it("an entry whose static pool spans several pages pushes the next window past its whole pool", async () => {
    await inScratch(async (dir) => {
      // The first entry carries a literal pool over 64 KiB: its window is
      // more than one page, and the NEXT entry's window must start past the
      // pool's end — the walk's `next page past the heap start` shape over
      // a multi-page pool — with the long literal reading whole through the
      // chain (a window landing inside the pool would corrupt its tail).
      const app = join(dir, "app");
      mkdirSync(join(app, "src"), { recursive: true });
      const longTail = `${"B".repeat(70000)}-END`;
      writeEntrySources(app, "big", longTail);
      writeEntrySources(app, "small", "small-mark");
      writeFileSync(
        join(app, "rho.toml"),
        '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\nbig = "big"\nsmall = "small"\n\n[link]\nseparate = ["big", "small"]\n',
      );
      writeFileSync(
        join(app, "src", "main.rho"),
        [
          'import "big" as b;',
          'import "small" as s;',
          "",
          "fn main() -> i32 {",
          "  println(b.mark().len() as i32);",
          "  println(s.mark());",
          "  println(b.bump(41));",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const build = rhoIn(app, "build");
      assert.equal(build.status, 0, `the multi-page build failed:\n${build.stderr}`);
      const manifest = JSON.parse(readFileSync(join(app, "target", "app", "app.link.json"), "utf8"));
      assert.equal(manifest.dependencies.length, 2);
      const [big, small] = manifest.dependencies;
      assert.equal(big.name, "big");
      assert.equal(big.staticDataBase, 65536, "the first entry takes the dynamic base");
      assert.ok(big.heapStart >= 65536 + 65536, `the big pool spans past its first page (heap at ${big.heapStart})`);
      assert.equal(
        small.staticDataBase,
        Math.ceil(big.heapStart / 65536) * 65536,
        `the next window starts at the first page boundary past the big pool's end (${small.staticDataBase})`,
      );
      assert.ok(small.staticDataBase > big.heapStart, "the windows never overlap");
      const run = rhoIn(app, "run", "target/app/app.wasm");
      assert.equal(run.status, 0, `the multi-page run failed:\n${run.stderr}`);
      assert.equal(
        run.stdout,
        `70004\nsmall-mark\n42\n`,
        `the 70004-char literal reads whole over its multi-page window:\n${run.stdout}`,
      );
    });
  });

  it("a second binary dependency shipped at the same window refuses naming the collision; a separate entry beside one binary dependency composes", async () => {
    await inScratch(async (dir) => {
      // Two prebuilt packages: every `rho build --lib` ships its window at
      // the dynamic base, so the two shipped windows collide and the build
      // refuses naming both — a shipped artifact's baked pool addresses
      // cannot move, the refusal is the honest overlap law.
      const alphaSrc = writeEntrySources(dir, "alpha", "alpha-mark-padding-padding");
      const betaSrc = writeEntrySources(dir, "beta", "beta-mark-more-padding-padding");
      assert.equal(rhoIn(alphaSrc, "build", "--lib", "--shared").status, 0);
      assert.equal(rhoIn(betaSrc, "build", "--lib", "--shared").status, 0);
      const stage = (built, name) => {
        const staged = join(dir, "app", "packages", name);
        mkdirSync(staged, { recursive: true });
        for (const file of [`${name}.wasm`, `${name}.abi.json`, "package.json"]) {
          copyFileSync(join(built, "dist", file), join(staged, file));
        }
        return staged;
      };
      stage(alphaSrc, "alpha");
      stage(betaSrc, "beta");
      const app = join(dir, "app");
      mkdirSync(join(app, "src"), { recursive: true });
      writeFileSync(
        join(app, "rho.toml"),
        '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\nalpha = "packages/alpha"\nbeta = "packages/beta"\n',
      );
      writeFileSync(
        join(app, "src", "main.rho"),
        [
          'import "alpha" as a;',
          'import "beta" as b;',
          "",
          "fn main() -> i32 {",
          "  println(a.mark());",
          "  println(b.mark());",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const refused = rhoIn(app, "build");
      assert.notEqual(refused.status, 0, "two shipped windows at the dynamic base refuse");
      assert.match(refused.stderr, /overlapping static-data windows/);
      assert.match(refused.stderr, /'alpha' and 'beta'/);

      // The composition: ship alpha as the binary dependency, link beta
      // from sources as a separate entry — the build walks the shipped
      // window and stages beta on the next free page, and the chain runs
      // over one core instance.
      const mixed = join(dir, "mixed");
      mkdirSync(join(mixed, "src"), { recursive: true });
      const staged = join(mixed, "packages", "alpha");
      mkdirSync(staged, { recursive: true });
      for (const file of ["alpha.wasm", "alpha.abi.json", "package.json"]) {
        copyFileSync(join(alphaSrc, "dist", file), join(staged, file));
      }
      mkdirSync(join(mixed, "beta"), { recursive: true });
      writeFileSync(join(mixed, "beta", "rho.toml"), '[package]\nname = "beta"\nversion = "0.1.0"\nentry = "beta.rho"\n');
      writeFileSync(join(mixed, "beta", "beta.rho"), readFileSync(join(betaSrc, "beta.rho"), "utf8"));
      writeFileSync(
        join(mixed, "rho.toml"),
        '[package]\nname = "app"\nversion = "0.1.0"\nentry = "src/main.rho"\n\n[dependencies]\nalpha = "packages/alpha"\nbeta = "beta"\n\n[link]\nseparate = ["beta"]\n',
      );
      writeFileSync(join(mixed, "src", "main.rho"), readFileSync(join(app, "src", "main.rho"), "utf8"));
      const build = rhoIn(mixed, "build");
      assert.equal(build.status, 0, `the binary-plus-separate build failed:\n${build.stderr}`);
      const manifest = JSON.parse(readFileSync(join(mixed, "target", "app", "app.link.json"), "utf8"));
      assert.equal(manifest.dependencies.length, 2);
      const [binRow, sepRow] = manifest.dependencies;
      assert.equal(binRow.name, "alpha");
      assert.equal(sepRow.name, "beta");
      assert.ok(
        sepRow.staticDataBase >= Math.ceil(binRow.heapStart / 65536) * 65536,
        `the separate entry stages above the shipped window (${sepRow.staticDataBase} past ${binRow.heapStart})`,
      );
      const run = rhoIn(mixed, "run", "target/app/app.wasm");
      assert.equal(run.status, 0, `the mixed run failed:\n${run.stderr}`);
      assert.equal(
        run.stdout,
        "alpha-mark-padding-padding\nbeta-mark-more-padding-padding\n",
        `the shipped entry and the separate entry answer over one core:\n${run.stdout}`,
      );
    });
  });
});

/** A core instance for the several-entry chain: the provider build over a
 * trivial anchor, compiled in-process and instantiated in-process (the same
 * shape the run chain drives). */
async function makeChainCore() {
  const provider = compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
  assert.equal(provider.ok, true, "the core provider compile failed");
  const wasi = { fd_write: () => {}, fd_read: () => new Uint8Array(0), proc_exit: () => {} };
  const { instance } = await WebAssembly.instantiate(provider.wasm, { wasi_snapshot_preview1: wasi });
  return instance.exports;
}

/** Read a wasm module's code section: one body's byte array per function. */
function codeSectionBodies(wasm) {
  const readU32 = (p) => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = wasm[at++];
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if ((byte & 0x80) === 0) return [result, at - p];
    }
  };
  let p = 8;
  const bodies = [];
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, n] = readU32(p);
    p += n;
    const end = p + size;
    if (id === 10) {
      const [count, cn] = readU32(p);
      let q = p + cn;
      for (let i = 0; i < count; i++) {
        const [len, ln] = readU32(q);
        q += ln;
        bodies.push([...wasm.slice(q, q + len)]);
        q += len;
      }
    }
    p = end;
  }
  return bodies;
}

/** Count a wasm module's data segments (the section's leading u32). */
function dataSegmentCount(wasm) {
  const readU32 = (p) => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = wasm[at++];
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if ((byte & 0x80) === 0) return [result, at - p];
    }
  };
  let p = 8;
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, n] = readU32(p);
    p += n;
    if (id === 11) {
      const [count] = readU32(p);
      return count;
    }
    p += size;
  }
  return 0;
}
