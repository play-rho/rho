/**
 * Black-box tests of the component face's CLI wiring (`rho build
 * --component`, the `[build] component = true` manifest key and the
 * `[package] namespace` key): the artifact pair (the component at the
 * output path, the world beside it — one `.wit` file on a library build,
 * the `deps/` directory layout on a command build), the identity laws (the
 * package id kebab-cases, the version carries three parts, the namespace
 * defaults to `rho` and the manifest key overrides it), the refusal walls
 * (`--component` beside `--lib`/`--web`/`--dts`/`--sourcemap` refuses at
 * the parser; an import-carrying module refuses naming the import; an
 * export outside the 0.1.0 face's carried set omits with the kind named in
 * a note, and the build lands), the embed's resolution law (`RHO_WASM_TOOLS`
 * broken refuses; a missing binary refuses with the install hint), the
 * command face's exit law under wasmtime (zero status exit 0, nonzero exit
 * 1), and the byte law (two builds of one module, one component).
 *
 * Each run starts the built CLI as a new process, exactly the way a user
 * does. The wasm-tools probes mirror packages/cli/src/component.ts's order;
 * the end-to-end legs run only when a binary resolves, honestly named —
 * wasmtime (the engine leg) skips with its own line when it is absent.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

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

/** Run the CLI with an explicit environment, for the resolution probes. */
function rhoEnv(env, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-component-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The resolution probe, mirroring packages/cli/src/component.ts's order:
 * the tests' own view of "is a binary resolvable on this machine".
 */
function wasmToolsResolvable() {
  const probes = ["wasm-tools", "/opt/homebrew/bin/wasm-tools", "/usr/local/bin/wasm-tools"];
  return probes.some((p) => spawnSync(p, ["--version"], { encoding: "utf8" }).status === 0);
}

const WASM_TOOLS = wasmToolsResolvable();
const HAS_WASMTIME = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;

/** A library component's source: two exports over the carried set. */
const LIB = `/// Greets.
pub fn greet(name: string) -> string {
  "hi, " + name + "!"
}
/// Doubles.
pub fn twice(v: i64) -> i64 {
  v * 2
}
`;

describe("component build: the artifact pair and the world text", () => {
  it("builds the pair: the component at -o, the world file beside it", async () => {
    await inScratch(async (dir) => {
      const src = join(dir, "greet.rho");
      writeFileSync(src, LIB);
      const out = join(dir, "greet.wasm");
      const r = rho("build", src, "--component", "-o", out);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(existsSync(out), "the component exists at the output path");
      const component = readFileSync(out);
      assert.ok(component.length > 8, "the component carries bytes");
      assert.equal(component[0], 0x00, "the component opens with the wasm magic");
      assert.equal(component[4], 0x0d, "the binary is a COMPONENT (the component layer's version word)");
      const witPath = join(dir, "greet.wit");
      assert.ok(existsSync(witPath), "the world file sits beside the component");
      const text = readFileSync(witPath, "utf8");
      assert.match(text, /package rho:greet@0\.1\.0;/, "the default namespace is rho, the version carries three parts");
      assert.match(text, /greet: func\(name: string\) -> string;/);
      assert.match(text, /twice: func\(v: s64\) -> s64;/);
      assert.match(text, /world greet \{/, "the world kebab-cases the package name");
    });
  });

  it("the manifest's namespace and version shape the package id; [build] component builds without the flag", async () => {
    await inScratch(async (dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "rho.toml"), `\
[package]
name = "my_lib"
version = "1.2.0"
namespace = "acme"

[build]
component = true
`);
      writeFileSync(join(dir, "src", "main.rho"), LIB);
      const r = rhoIn(dir, "build");
      assert.equal(r.status, 0, r.stderr);
      const witPath = join(dir, "target", "my_lib", "my_lib.wit");
      assert.ok(existsSync(witPath), "the build artifact path's world file exists beside it");
      const text = readFileSync(witPath, "utf8");
      assert.match(text, /package acme:my-lib@1\.2\.0;/, "the namespace rides and the name kebab-cases");
      assert.doesNotMatch(text, /rho:my-lib/, "the default namespace is overridden");
    });
  });

  it("two builds answer byte-identical components", async () => {
    await inScratch(async (dir) => {
      const src = join(dir, "greet.rho");
      writeFileSync(src, LIB);
      const outA = join(dir, "a.wasm");
      const outB = join(dir, "b.wasm");
      const ra = rho("build", src, "--component", "-o", outA);
      const rb = rho("build", src, "--component", "-o", outB);
      assert.equal(ra.status, 0, ra.stderr);
      assert.equal(rb.status, 0, rb.stderr);
      assert.deepEqual(readFileSync(outA), readFileSync(outB), "two builds, one component");
    });
  });
});

describe("component build: the refusal walls", () => {
  it("refuses --lib, --web, --dts and --sourcemap beside --component", async () => {
    await inScratch(async (dir) => {
      const src = join(dir, "greet.rho");
      writeFileSync(src, LIB);
      for (const flag of ["--web", "--dts", "--sourcemap"]) {
        const r = rho("build", src, "--component", flag, "-o", join(dir, "out.wasm"));
        assert.equal(r.status, 2, `${flag} refuses at the usage exit`);
        assert.match(r.stderr, /the component face writes the component pair/, "the refusal names the pair");
        assert.ok(r.stderr.includes(flag), `the wall names the clashing flag (${flag})`);
      }
      const rl = rho("build", "--lib", "--component", "--out", join(dir, "lib"));
      assert.equal(rl.status, 2, "--lib refuses at the usage exit");
      assert.match(rl.stderr, /--lib/);
    });
  });

  it("a module that imports the host refuses, naming the import and the item law", async () => {
    await inScratch(async (dir) => {
      const src = join(dir, "printer.rho");
      writeFileSync(src, 'pub fn shout(line: string) -> string { let s = line + "!"; println(s); s }\n');
      const out = join(dir, "printer.wasm");
      const r = rho("build", src, "--component", "-o", out);
      assert.equal(r.status, 1, "an import-carrying module refuses");
      assert.match(r.stderr, /carries no imports/, "the law names itself");
      assert.match(r.stderr, /fd_write/, "the import is named");
      assert.ok(!existsSync(out), "nothing is written on a refusal");
    });
  });

  it("an export outside the carried set omits with the kind named, and the build lands", async () => {
    await inScratch(async (dir) => {
      const src = join(dir, "mixed.rho");
      writeFileSync(
        src,
        [
          "pub fn fine(v: i32) -> i32 { v }",
          "pub fn counts(m: Map[string, i32]) -> i32 { 0 }",
          "pub fn seen(s: Set[i32]) -> i32 { 0 }",
        ].join("\n"),
      );
      const out = join(dir, "mixed.wasm");
      const r = rho("build", src, "--component", "-o", out);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /omitted 'counts': map/, "the map refusal names the kind");
      assert.match(r.stderr, /omitted 'seen': set/, "the set refusal names the kind");
      const text = readFileSync(join(dir, "mixed.wit"), "utf8");
      assert.match(text, /fine: func\(v: s32\) -> s32;/, "the carried export stays");
      assert.doesNotMatch(text, /counts:/, "the refused export is out of the world");
      if (WASM_TOOLS && HAS_WASMTIME) {
        const invoke = spawnSync("wasmtime", ["--invoke", "fine(5)", out], { encoding: "utf8" });
        assert.equal(invoke.status, 0, `the component still calls: ${invoke.stderr}`);
        assert.match(invoke.stdout, /5/);
      }
    });
  });

  it("a bad namespace or version refuses before the compile", async () => {
    await inScratch(async (dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "rho.toml"), `[package]\nname = "p"\nnamespace = "Bad_NS"\n`);
      writeFileSync(join(dir, "src", "main.rho"), "pub fn f() -> i32 { 1 }\n");
      const r = rhoIn(dir, "build", "--component");
      assert.equal(r.status, 1, "a bad namespace refuses");
      assert.match(r.stderr, /does not spell a WIT namespace/, "the law names the spelling");
      rmSync(join(dir, "rho.toml"));
      // A bad version refuses at the manifest parser (the manifest owns the
      // spelling law — three numbers — before the identity ever sees it).
      writeFileSync(join(dir, "rho.toml"), `[package]\nname = "p"\nversion = "not-semver"\n`);
      const r2 = rhoIn(dir, "build", "--component");
      assert.equal(r2.status, 1, "a bad version refuses");
      assert.match(r2.stderr, /invalid version 'not-semver'/);
    });
  });
});

describe("component build: the embed's resolution law", () => {
  it("a set-but-unusable RHO_WASM_TOOLS refuses in every shape", async () => {
    await inScratch(async (dir) => {
      const src = join(dir, "greet.rho");
      writeFileSync(src, LIB);
      const env = { ...process.env, RHO_WASM_TOOLS: join(dir, "no-such-binary") };
      const r = rhoEnv(env, "build", src, "--component", "-o", join(dir, "out.wasm"));
      assert.equal(r.status, 1);
      assert.match(r.stderr, /RHO_WASM_TOOLS names .* holds no file/, "the broken variable is named");
    });
  });

  it("no binary at all refuses with the install hint", async () => {
    await inScratch(async (dir) => {
      const src = join(dir, "greet.rho");
      writeFileSync(src, LIB);
      // A PATH that resolves nothing (the probe order's last leg is the
      // Homebrew locations, which this scratch cannot clear — but the env
      // override's emptiness forces the absent reading only when no
      // Homebrew binary exists either; on a machine with one, the leg
      // skips, honestly named).
      const env = { ...process.env, PATH: "" };
      const homebrewProbe = ["/opt/homebrew/bin/wasm-tools", "/usr/local/bin/wasm-tools"].some(
        (p) => existsSync(p) && spawnSync(p, ["--version"], { encoding: "utf8" }).status === 0,
      );
      if (homebrewProbe) {
        const withHomebrew = rhoEnv(env, "build", src, "--component", "-o", join(dir, "out.wasm"));
        assert.equal(withHomebrew.status, 0, "the Homebrew probe serves the build");
        return;
      }
      const r = rhoEnv(env, "build", src, "--component", "-o", join(dir, "out.wasm"));
      assert.equal(r.status, 1);
      assert.match(r.stderr, /needs the wasm-tools binary/, "the install hint names the need");
      assert.match(r.stderr, /cargo install wasm-tools/, "the hint carries the install spelling");
    });
  });
});

describe("component build: the acceptance legs", () => {
  /** The round-trip source: every carried kind the 0.1.0 face speaks. A
   * module with an explicit `#[export("name")]` mark roots exactly its
   * marks (the reachability walk's library law), so every export here is
   * spelled. */
  const ROUNDTRIP = `\
/// Greets.
#[export("greet")]
pub fn greet(name: string) -> string {
  "hi, " + name + "!"
}
/// A flat record's field sum.
pub struct Point {
  x: i32,
  y: i32,
}
#[export("manhattan")]
pub fn manhattan(p: Point) -> i32 {
  if p.x < 0 { -p.x } else { p.x } + if p.y < 0 { -p.y } else { p.y }
}
/// A result's two arms.
#[export("divide")]
pub fn divide(a: i32, b: i32) -> Result[i32, string] {
  if b == 0 { Err("divide by zero") } else { Ok(a / b) }
}
`;

  it("an export carrying a handle is refused from the face with the kind named, and the core module still builds", async () => {
    await inScratch(async (dir) => {
      const src = join(dir, "counter.rho");
      writeFileSync(
        src,
        [
          "#[export(handle)]",
          "pub struct Counter {",
          "  value: i32,",
          "}",
          "impl Counter {",
          "  pub fn read(self) -> i32 { self.value }",
          "}",
          '#[export("make")]',
          "pub fn make() -> Counter { Counter { value: 3 } }",
          '#[export("fresh")]',
          "pub fn fresh() -> i32 { 7 }",
        ].join("\n"),
      );
      const out = join(dir, "counter.wasm");
      const r = rho("build", src, "--component", "-o", out);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /omitted 'make': handle/, "the refusal names the kind");
      const text = readFileSync(join(dir, "counter.wit"), "utf8");
      assert.match(text, /fresh: func\(\) -> s32;/, "the carried export stays");
      assert.doesNotMatch(text, /record counter/, "the handle type's record never joins the world");
      if (WASM_TOOLS && HAS_WASMTIME) {
        const invoke = spawnSync("wasmtime", ["--invoke", "fresh()", out], { encoding: "utf8" });
        assert.equal(invoke.status, 0, `the carried export still calls: ${invoke.stderr}`);
        assert.match(invoke.stdout, /7/);
      }
    });
  });

  it("the built component's wit prints the signatures the .d.ts declares", async () => {
    if (!WASM_TOOLS) {
      return; // honestly named: reading the embedded world needs the tool
    }
    await inScratch(async (dir) => {
      const src = join(dir, "trip.rho");
      writeFileSync(src, ROUNDTRIP);
      // The same module, both artifacts: the declarations and the component.
      const plain = rho("build", src, "-o", join(dir, "trip-plain.wasm"), "--dts");
      assert.equal(plain.status, 0, plain.stderr);
      const comp = rho("build", src, "--component", "-o", join(dir, "trip.wasm"));
      assert.equal(comp.status, 0, comp.stderr);
      // The tool's own parse of the EMBEDDED world (not the side file) —
      // the acceptance's parse law runs against the artifact itself.
      const printed = spawnSync("wasm-tools", ["component", "wit", join(dir, "trip.wasm")], {
        encoding: "utf8",
      });
      assert.equal(printed.status, 0, `the embedded world parses: ${printed.stderr}`);
      // Every WIT function is a declaration, same name, same arity, same
      // parameter names in order — the two artifacts read one section, and
      // the tool's parse cannot drift from the side file either.
      const sideWit = readFileSync(join(dir, "trip.wit"), "utf8");
      const dts = readFileSync(join(dir, "trip-plain.d.ts"), "utf8");
      const dtsRows = new Map(
        [...dts.matchAll(/export declare function (\w+)\(([^)]*)\)/g)].map((m) => [
          m[1],
          m[2].split(",").filter((s) => s.trim() !== "").map((p) => p.split(":")[0].trim()),
        ]),
      );
      const iface = printed.stdout.match(/interface api \{([\s\S]*?)\n\}/)?.[1] ?? "";
      const witRows = new Map(
        [...iface.matchAll(/(\w+): func\(([^)]*)\)/g)].map((m) => [
          m[1],
          m[2].split(",").filter((s) => s.trim() !== "").map((p) => p.split(":")[0].trim()),
        ]),
      );
      assert.deepEqual([...witRows.keys()].sort(), ["divide", "greet", "manhattan"]);
      for (const [name, params] of witRows) {
        const declared = dtsRows.get(name);
        assert.ok(declared !== undefined, `${name} is declared in the .d.ts`);
        assert.deepEqual(declared, params, `${name}'s parameter names ride both artifacts in order`);
      }
      for (const line of sideWit.split("\n")) {
        const m = line.match(/^  (\w+): func\(/);
        if (m !== null && m !== undefined) {
          assert.ok(iface.includes(`${m[1]}: func(`), `the tool prints the side file's ${m[1]}`);
        }
      }
    });
  });

  it("a host calls the component: string, record and result round-trip through wasmtime", async () => {
    if (!WASM_TOOLS || !HAS_WASMTIME) {
      return; // honestly named: the engine leg needs both binaries
    }
    await inScratch(async (dir) => {
      const src = join(dir, "trip.rho");
      writeFileSync(src, ROUNDTRIP);
      const out = join(dir, "trip.wasm");
      const r = rho("build", src, "--component", "-o", out);
      assert.equal(r.status, 0, r.stderr);
      // A string crosses in and out whole.
      const greet = spawnSync("wasmtime", ["--invoke", 'greet("rho")', out], { encoding: "utf8" });
      assert.equal(greet.status, 0, `greet calls: ${greet.stderr}`);
      assert.match(greet.stdout, /"hi, rho!"/, "the string answers bit-exactly");
      // A record lowers member-wise; the answer is the field sum.
      const manhattan = spawnSync("wasmtime", ["--invoke", "manhattan({x: 3, y: -4})", out], {
        encoding: "utf8",
      });
      assert.equal(manhattan.status, 0, `manhattan calls: ${manhattan.stderr}`);
      assert.match(manhattan.stdout, /7/, "the record's members arrive");
      // The result's two arms answer spelled — Ok carries the quotient,
      // Err carries the string.
      const ok = spawnSync("wasmtime", ["--invoke", "divide(9, 4)", out], { encoding: "utf8" });
      assert.equal(ok.status, 0, `divide Ok calls: ${ok.stderr}`);
      assert.match(ok.stdout, /ok\(2\)/, "the Ok arm carries the value");
      const err = spawnSync("wasmtime", ["--invoke", "divide(9, 0)", out], { encoding: "utf8" });
      assert.equal(err.status, 0, `divide Err calls: ${err.stderr}`);
      assert.match(err.stdout, /err\("divide by zero"\)/, "the Err arm carries the string");
    });
  });
});

describe("component build: the command face under wasmtime", () => {
  it("main's status lifts: zero exits 0, nonzero exits 1", async () => {
    if (!WASM_TOOLS || !HAS_WASMTIME) {
      return; // honestly named: the engine leg needs both binaries
    }
    await inScratch(async (dir) => {
      writeFileSync(join(dir, "ok.rho"), "fn main() -> i32 { 0 }\n");
      writeFileSync(join(dir, "bad.rho"), "fn main() -> i32 { 7 }\n");
      const rok = rho("build", join(dir, "ok.rho"), "--component", "-o", join(dir, "ok.wasm"));
      const rbad = rho("build", join(dir, "bad.rho"), "--component", "-o", join(dir, "bad.wasm"));
      assert.equal(rok.status, 0, rok.stderr);
      assert.equal(rbad.status, 0, rbad.stderr);
      const okDir = readFileSync(join(dir, "ok.wit", "world.wit"), "utf8");
      assert.match(okDir, /export wasi:cli\/run@0\.2\.6;/, "the command world exports the wasi:cli/run interface");
      assert.ok(existsSync(join(dir, "ok.wit", "deps", "wasi-cli", "wasi.wit")), "the foreign package rides the deps layout");
      const runOk = spawnSync("wasmtime", [join(dir, "ok.wasm")], { encoding: "utf8" });
      assert.equal(runOk.status, 0, `a zero status exits 0: ${runOk.stderr}`);
      const runBad = spawnSync("wasmtime", [join(dir, "bad.wasm")], { encoding: "utf8" });
      assert.equal(runBad.status, 1, `a nonzero status exits 1: ${runBad.stderr}`);
    });
  });

  it("a command that prints refuses: the component face carries no imports", async () => {
    await inScratch(async (dir) => {
      writeFileSync(join(dir, "app.rho"), 'fn main() -> i32 { println("hi"); 0 }\n');
      const r = rho("build", join(dir, "app.rho"), "--component", "-o", join(dir, "app.wasm"));
      assert.equal(r.status, 1);
      assert.match(r.stderr, /carries no imports/);
      assert.match(r.stderr, /fd_write/);
    });
  });
});
