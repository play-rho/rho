/**
 * Black-box tests of the link (item 125's slice 3): a package built with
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
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readRhoAbi } from "@play-rho/compiler";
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
  const build = rhoIn(dep, "build", "--lib");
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
      assert.match(appBuild.stderr, /E0241/);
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
      const depBuild = rhoIn(dep, "build", "--lib");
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
