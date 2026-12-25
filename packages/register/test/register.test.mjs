/**
 * Tests for @play-rho/register — the real import path, no mocks:
 *
 * 1. A plain Node app (`node --import @play-rho/register app.mjs`) imports a
 *    .rho file and calls its exports — named, default, `main`, `setWrite`,
 *    `liveObjects` — with program output landing on stdout.
 * 2. A rho.toml project shapes the compile: a `[dependencies]` path entry
 *    resolves, which only a loaded manifest can answer.
 * 3. A single-file .rho with no manifest still imports `std/hex` — the
 *    builtin std dependency every host registers.
 * 4. A broken .rho file refuses the import with the compiler's diagnostic —
 *    file:line:col and snippet in the message, the RHO_COMPILE_ERROR code on
 *    the error, and no stack frames of a raw engine crash.
 * 5. Externs: without a configured host module the import refuses naming the
 *    pair; with one (`rhoRegister({ externs })` from a wrapper), the host
 *    function answers through the compiled module.
 *
 * Every fixture runs in a fresh temp dir whose node_modules symlinks this
 * package — the documented `--import @play-rho/register` spelling, resolved
 * the way an installed app would resolve it.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installPackage, STD_PKG_ROOT } from "../../cli/test/std-fixture.mjs";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));

/**
 * A fresh fixture dir with `@play-rho/register` resolvable from it, the way
 * `npm install` would lay it down: node_modules/@play-rho/register -> this
 * package. The package's own dependencies (@play-rho/compiler, @play-rho/cli)
 * resolve from its real home in the workspace.
 */
function fixture(name) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, `rho-register-${name}-`));
  mkdirSync(join(dir, "node_modules", "@play-rho"), { recursive: true });
  symlinkSync(PACKAGE, join(dir, "node_modules", "@play-rho", "register"), "dir");
  return {
    dir,
    /** Write one fixture file (path relative to the fixture dir). */
    write(rel, text) {
      const file = join(dir, rel);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, text);
      return file;
    },
    /**
     * Run `node --import <preloaded> app.mjs` in the fixture dir: the
     * documented command, with the entry and any wrapper spelled out.
     * `args` ride after the entry (the program's argv), `extraEnv` extends
     * this process's environment.
     */
    run(app, preloaded = "@play-rho/register", args = [], extraEnv = undefined) {
      return spawnSync(process.execPath, ["--import", preloaded, app, ...args], {
        cwd: dir,
        encoding: "utf8",
        ...(extraEnv !== undefined ? { env: { ...process.env, ...extraEnv } } : {}),
      });
    },
    clean() {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

const MATH_RHO = `pub fn double(x: i32) -> i32 { x * 2 }

pub fn scale(x: i64, by: i64) -> i64 { x * by }

fn main() -> i32 {
  println("rho ready");
  double(2)
}
`;

describe("@play-rho/register", () => {
  it("a plain Node script imports a .rho file and calls an export — named, default, main", () => {
    const f = fixture("run");
    try {
      f.write("math.rho", MATH_RHO);
      f.write(
        "app.mjs",
        [
          `import lib, { double, scale, main } from "./math.rho";`,
          ``,
          `const named = double(21); // 42`,
          `const viaDefault = lib.double(5); // 10`,
          `const wide = scale(6n, 7n); // 42n — an i64 export crosses exactly`,
          `const status = main(); // prints "rho ready", returns 4`,
          ``,
          `console.log(\`named=\${named} default=\${viaDefault} wide=\${wide} status=\${status}\`);`,
          `if (named !== 42 || viaDefault !== 10) process.exit(2);`,
          `if (wide !== 42n || status !== 4) process.exit(3);`,
          ``,
        ].join("\n"),
      );
      const run = f.run("app.mjs");
      assert.equal(run.status, 0, `the app failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "rho ready\nnamed=42 default=10 wide=42 status=4\n");
    } finally {
      f.clean();
    }
  });

  it("the module surface binds liveObjects and setWrite", () => {
    const f = fixture("surface");
    try {
      f.write("count.rho", MATH_RHO);
      f.write(
        "app.mjs",
        [
          `import { main, liveObjects, setWrite } from "./count.rho";`,
          ``,
          `// Nothing runs at import time: point the output at a buffer BEFORE`,
          `// main() and nothing reaches stdout.`,
          `let printed = "";`,
          `setWrite((text) => { printed += text; });`,
          `const status = main();`,
          `const leaks = liveObjects();`,
          ``,
          `console.log(\`captured=\${JSON.stringify(printed)} status=\${status} leaks=\${leaks}\`);`,
          `if (printed !== "rho ready\\n") process.exit(2);`,
          `if (status !== 4 || leaks !== 0) process.exit(3);`,
          ``,
        ].join("\n"),
      );
      const run = f.run("app.mjs");
      assert.equal(run.status, 0, `the app failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, 'captured="rho ready\\n" status=4 leaks=0\n');
    } finally {
      f.clean();
    }
  });

  it("a .rho file's own imports resolve like the CLI's: the project driver flattens them", () => {
    const f = fixture("multifile");
    try {
      f.write("lib/util.rho", `pub fn answer() -> i32 { 12 }\n`);
      f.write("app.rho", `import "lib/util" as util;\n\npub fn twice() -> i32 { util.answer() * 2 }\n\nfn main() -> i32 { 0 }\n`);
      f.write(
        "app.mjs",
        [
          `import { twice } from "./app.rho";`,
          `if (twice() !== 24) process.exit(2);`,
          `console.log("twice:", twice());`,
          ``,
        ].join("\n"),
      );
      const run = f.run("app.mjs");
      assert.equal(run.status, 0, `the app failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "twice: 24\n");
    } finally {
      f.clean();
    }
  });

  it("a rho.toml above the file shapes the compile: a [dependencies] path entry resolves", () => {
    const f = fixture("manifest");
    try {
      // The dependency table is the observable: without the manifest walk,
      // `import "geom/len";` cannot resolve at all.
      f.write("rho.toml", ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'geom = "vendor/geom"', ""].join("\n"));
      f.write("vendor/geom/len.rho", `pub fn len(x: i32, y: i32) -> i64 { ((x * x) + (y * y)) as f64.sqrt().ceil() as i64 }\n`);
      f.write("src/lib.rho", `import "geom/len" as len;\n\npub fn hypotInt(x: i32, y: i32) -> i64 { len.len(x, y) }\n\nfn main() -> i32 { 0 }\n`);
      f.write(
        "app.mjs",
        [
          `import { hypotInt } from "./src/lib.rho";`,
          `// i32 parameters validate as numbers; the i64 result answers bigint.`,
          `if (hypotInt(3, 4) !== 5n) process.exit(2);`,
          `console.log("hypot:", hypotInt(3, 4));`,
          ``,
        ].join("\n"),
      );
      const run = f.run("app.mjs");
      assert.equal(run.status, 0, `the app failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "hypot: 5n\n"); // console.log formats a bigint with the n suffix
    } finally {
      f.clean();
    }
  });

  it("a declared std dependency answers import \"std/hex\"", () => {
    const f = fixture("std");
    try {
      f.write(
        "rho.toml",
        [
          "[package]",
          'name = "app"',
          'version = "0.1.0"',
          "",
          "[dependencies]",
          'std = { package = "@play-rho/std", version = "^0.1.0" }',
          "",
        ].join("\n"),
      );
      installPackage(f.dir, "@play-rho/std", STD_PKG_ROOT);
      f.write("hexy.rho", `import "std/hex" as hex;\n\npub fn byteHex(v: i32) -> string { hex.encodeI32(v, 8, false) }\n\nfn main() -> i32 { 0 }\n`);
      f.write(
        "app.mjs",
        [
          `import { byteHex } from "./hexy.rho";`,
          `if (byteHex(255) !== "000000ff") process.exit(2);`,
          `console.log(byteHex(255));`,
          ``,
        ].join("\n"),
      );
      const run = f.run("app.mjs");
      assert.equal(run.status, 0, `the app failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "000000ff\n");
    } finally {
      f.clean();
    }
  });

  it("the built-in program environment answers std/env with no externs config: the process argv and environment", () => {
    const f = fixture("env");
    try {
      f.write(
        "rho.toml",
        [
          "[package]",
          'name = "app"',
          'version = "0.1.0"',
          "",
          "[dependencies]",
          'std = { package = "@play-rho/std", version = "^0.1.0" }',
          "",
        ].join("\n"),
      );
      installPackage(f.dir, "@play-rho/std", STD_PKG_ROOT);
      f.write(
        "greet.rho",
        [
          `import "std/env";`,
          ``,
          `pub fn who() -> string {`,
          `  let all = env.args();`,
          `  if all.len() > 1 { all[1] } else { "nobody" }`,
          `}`,
          ``,
          `pub fn marker() -> string {`,
          `  match env.env("RHO_REGISTER_ENV_MARKER") {`,
          `    Option.Some(v) => v,`,
          `    Option.None => "unset",`,
          `  }`,
          `}`,
          ``,
          `pub fn pairs() -> i32 { env.envAll().len() }`,
          ``,
          `fn main() -> i32 { 0 }`,
        ].join("\n"),
      );
      f.write(
        "app.mjs",
        [
          `import greet from "./greet.rho";`,
          `// argv: node, app.mjs, then the user's words — the module's own name`,
          `// first, the convention every host keeps.`,
          `if (greet.who() !== process.argv[2]) process.exit(2);`,
          `if (greet.marker() !== "set") process.exit(3);`,
          `if (greet.pairs() <= 0) process.exit(4);`,
          `console.log("who=" + greet.who() + " pairs=" + greet.pairs());`,
          ``,
        ].join("\n"),
      );
      const run = f.run("app.mjs", "@play-rho/register", ["Ada"], {
        RHO_REGISTER_ENV_MARKER: "set",
      });
      assert.equal(run.status, 0, `the app failed:\n${run.stderr || run.stdout}`);
      assert.match(run.stdout, /who=Ada pairs=\d+/);
    } finally {
      f.clean();
    }
  });

  it("a broken .rho file refuses the import with a diagnostic, never a crash", () => {
    const f = fixture("broken");
    try {
      // The source sits on line 3, so the pin sees the real file:line:col,
      // not a generic record.
      f.write("bad.rho", `fn helper() -> i32 { 1 }\n\nfn main() -> i32 { nope }\n`);
      f.write("app.mjs", [`import { main } from "./bad.rho";`, `main();`, ``].join("\n"));
      const run = f.run("app.mjs");
      assert.notEqual(run.status, 0, "the import must fail");
      // The compiler's own diagnostic, with the file, line:col, code, message
      // and the caret snippet — the same print `rho build` gives.
      assert.match(run.stderr, /bad\.rho does not compile:/);
      assert.match(run.stderr, /bad\.rho:3:20: error\[E0200\]: undefined variable 'nope'/);
      assert.match(run.stderr, /3 \| fn main\(\) -> i32 \{ nope \}/);
      assert.match(run.stderr, /RhoModuleError/);
      assert.match(run.stderr, /RHO_COMPILE_ERROR/);
      // Clean refusal, not a raw engine crash: no stack frames anywhere in
      // the report (the diagnostic IS the location information), and no
      // wasm/parse internals from Node chewing on the source.
      assert.ok(!/^\s+at /.test(run.stderr), `stack frames leaked:\n${run.stderr}`);
      assert.doesNotMatch(run.stderr, /WebAssembly|SyntaxError|Unexpected/);
    } finally {
      f.clean();
    }
  });

  it("externs without a configured host module refuse the import, naming the pair", () => {
    const f = fixture("externs-missing");
    try {
      f.write("host.rho", `extern "env" fn scale(n: i32) -> i32;\n\npub fn twice(n: i32) -> i32 { scale(n) * 2 }\n\nfn main() -> i32 { 0 }\n`);
      f.write("app.mjs", [`import { twice } from "./host.rho";`, `twice(1);`, ``].join("\n"));
      const run = f.run("app.mjs");
      assert.notEqual(run.status, 0, "the import must fail");
      assert.match(run.stderr, /host\.rho imports "env\.scale" from the host/);
      assert.match(run.stderr, /rhoRegister\(\{ externs: \.\.\. \}\)/);
      assert.ok(!/^\s+at /.test(run.stderr), `stack frames leaked:\n${run.stderr}`);
    } finally {
      f.clean();
    }
  });

  it("rhoRegister({ externs }) from a wrapper binds the host functions, relative to the .rho", () => {
    const f = fixture("externs");
    try {
      f.write("host.rho", `extern "env" fn scale(n: i32) -> i32;\n\npub fn twice(n: i32) -> i32 { scale(n) * 2 }\n\nfn main() -> i32 { 0 }\n`);
      f.write(
        "rho-env.mjs",
        [
          `// The host side of host.rho's extern declaration.`,
          `const env = {`,
          `  env: {`,
          `    scale: (n) => n * 10,`,
          `  },`,
          `};`,
          `export default env;`,
          ``,
        ].join("\n"),
      );
      f.write(
        "rho-register.mjs",
        [`import { rhoRegister } from "@play-rho/register";`, `rhoRegister({ externs: "./rho-env.mjs" });`, ``].join("\n"),
      );
      f.write(
        "app.mjs",
        [
          `import { twice } from "./host.rho";`,
          `if (twice(21) !== 420) process.exit(2);`,
          `console.log("twice:", twice(21));`,
          ``,
        ].join("\n"),
      );
      const run = f.run("app.mjs", "./rho-register.mjs");
      assert.equal(run.status, 0, `the app failed:\n${run.stderr || run.stdout}`);
      assert.equal(run.stdout, "twice: 420\n");
    } finally {
      f.clean();
    }
  });

  it("rhoRegister refuses an unknown option by name", async () => {
    const dist = await import(pathToFileURL(join(PACKAGE, "dist", "index.js")).href);
    assert.throws(
      () => dist.rhoRegister({ extern: "./x.mjs" }),
      /unknown rhoRegister option 'extern' — known keys: externs, config, mode, debug, features, define, strict/,
    );
    assert.throws(() => dist.rhoRegister({ externs: 3 }), /must be a module specifier string/);
    assert.throws(() => dist.rhoRegister({ stdRoot: "/tmp/v" }), /unknown rhoRegister option 'stdRoot'/);
  });

  it("a .rho file outside the hook's law (a missing one) stays Node's own clean error", () => {
    const f = fixture("missing");
    try {
      f.write("app.mjs", [`import { nope } from "./gone.rho";`, `nope();`, ``].join("\n"));
      const run = f.run("app.mjs");
      assert.notEqual(run.status, 0);
      assert.match(run.stderr, /ERR_MODULE_NOT_FOUND|Cannot find module/);
    } finally {
      f.clean();
    }
  });
});

describe("@play-rho/register: the host's mode decides debug", () => {
  /** The overflowing fixture: the export the entry calls traps under debug. */
  const OVERFLOW_RHO = [
    "fn inner(x: i32) -> i32 {",
    "  let mut s = x;",
    ...Array.from({ length: 40 }, (_, k) => `  s += ${k + 1};`),
    "  let big = 2147483647;",
    "  s + big",
    "}",
    "",
    "pub fn overflow(x: i32) -> i32 {",
    "  inner(x)",
    "}",
    "",
  ].join("\n");

  /** Run with NODE_ENV spelled. */
  function runEnv(f, env, app, preloaded = "@play-rho/register") {
    return spawnSync(process.execPath, ["--import", preloaded, app], {
      cwd: f.dir,
      encoding: "utf8",
      env: env === undefined ? process.env : { ...process.env, ...env },
    });
  }

  it("NODE_ENV=development over [profiles.dev] debug = true compiles the debug build: the trap renders with the trace, and the decision line prints once", () => {
    const f = fixture("mode-dev");
    try {
      f.write("rho.toml", `[package]\nname = "app"\n\n[profiles.dev]\ndebug = true\n`);
      f.write("src/over.rho", OVERFLOW_RHO);
      f.write(
        "app.mjs",
        ['import { overflow } from "./src/over.rho";', "", "try {", "  overflow(1);", '  console.log("no trap");', "} catch (err) {", "  console.log(err.message);", "}", ""].join("\n"),
      );
      const run = runEnv(f, { NODE_ENV: "development" }, "app.mjs");
      assert.equal(run.status, 0, `the app failed:\n${run.stderr || run.stdout}`);
      assert.match(run.stdout, /integer overflow at .*src\/over\.rho:44:3/);
      assert.match(run.stdout, /at overflow \(/, "the shadow stack renders under the trap line");
      assert.match(
        run.stderr,
        /rho: register: mode dev \(NODE_ENV=development\); profile 'dev' \(\[profiles\.dev\] over \[build\]\)/,
        "the decision line names mode, signal and profile",
      );
    } finally {
      f.clean();
    }
  });

  it("NODE_ENV=production over [build] debug = true warns on the first load", () => {
    const f = fixture("mode-prod");
    try {
      f.write("rho.toml", `[package]\nname = "app"\n\n[build]\ndebug = true\n`);
      f.write("src/quiet.rho", "pub fn id(x: i32) -> i32 { x }\n");
      f.write("app.mjs", ['import { id } from "./src/quiet.rho";', "", "console.log(id(7));", ""].join("\n"));
      const run = runEnv(f, { NODE_ENV: "production" }, "app.mjs");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "7\n");
      assert.match(
        run.stderr,
        /rho: warning: release build with debug = true — .*set debug = false in \[profiles\.release\] or drop the override/,
      );
    } finally {
      f.clean();
    }
  });

  it("an undeclared std import refuses with the cure; the declared dependency resolves it", () => {
    const f = fixture("mode-std");
    try {
      f.write("src/abs.rho", 'import "std/math";\n\npub fn abs2(x: i32) -> i32 { math.abs(x) }\n');
      f.write("app.mjs", ['import { abs2 } from "./src/abs.rho";', "", "console.log(abs2(-4));", ""].join("\n"));
      // No [dependencies] table: the std route is not the project's, and
      // the refusal names the declaration and the install.
      const refused = f.run("app.mjs");
      assert.notEqual(refused.status, 0);
      const text = `${refused.stderr}`;
      assert.match(text, /imports 'std\/math'/);
      assert.match(text, /declare it in rho\.toml's \[dependencies\]/);
      assert.match(text, /npm install @play-rho\/std/);
      // Declaring the route (and the install under the fixture's
      // node_modules) compiles the same project.
      f.write(
        "rho.toml",
        [
          "[package]",
          'name = "app"',
          'version = "0.1.0"',
          "",
          "[dependencies]",
          'std = { package = "@play-rho/std", version = "^0.1.0" }',
          "",
        ].join("\n"),
      );
      installPackage(f.dir, "@play-rho/std", STD_PKG_ROOT);
      const ok = f.run("app.mjs");
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(ok.stdout, "4\n");
    } finally {
      f.clean();
    }
  });
});
