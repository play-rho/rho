/**
 * The library install leg: every @rho-libs/* tarball installs into an
 * isolated consumer and runs. The publish gate packs and file-audits the
 * source packages; this is the leg that proves the install end serves the
 * imports — the acceptance law is "@play-rho/std and all 14 libraries
 * install from tarballs in isolated consumers", and std's own leg rides the
 * publish gate's CLI test (its smoke program imports std/json), so the
 * fourteen libraries get theirs here.
 *
 * The mechanics are the publish gate's isolated-prefix install: the
 * toolchain tarballs (compiler, runtime, resolver, cli) plus every source
 * package (std and the fourteen libraries) pack into a scratch dir and install
 * into a fresh prefix with npm — no repo, no checkout, no NODE_PATH. Each
 * library then gets a tiny consumer project whose rho.toml declares exactly
 * that library's route (`[dependencies] collections = { package =
 * "@rho-libs/collections", version = "^0.1.0" }`), whose program imports one
 * module from it and computes a known value. The library's own dependencies
 * (std everywhere, binary under graphics, kernels under ndarray) are
 * transitive: they resolve
 * through the declaring package's own manifest and the install's flat
 * node_modules, never through the consumer's table — the transitive shape
 * the acceptance names (graphics exercising std + binary through one
 * declared route).
 *
 * Every program prints one line and the run's stdout is pinned, so the
 * install serves real code, not just a clean compile.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLIC, npmName } from "./public-packages.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The library packages, directory names under packages/. */
const LIBS = PUBLIC.filter((pkg) => pkg.startsWith("rho-libs/")).map((pkg) => pkg.slice("rho-libs/".length));

/**
 * One consumer program per library: the route's module the program imports,
 * the source, and the one stdout line the run must print. Each program is
 * the same shape — import one module through the declared route, compute a
 * value the library's own laws pin, print it — so the tarball install
 * serves the import end to end.
 */
const PROGRAMS = {
  // audio: two channels interleave to one packed frame sequence.
  audio: {
    module: "audio/audio",
    program: [
      'import "audio/audio";',
      "",
      "fn main() {",
      "  match audio.interleave([1.0, 3.0], [2.0, 4.0]) {",
      "    Result.Ok(packed) => println(\"${packed[3] as i32}\"),",
      "    Result.Err(_) => println(\"err\"),",
      "  }",
      "}",
      "",
    ].join("\n"),
    stdout: "4\n",
  },
  // binary: 300's uvarint is two bytes (0xac 0x02).
  binary: {
    module: "binary/codec",
    program: [
      'import "binary/codec";',
      "",
      "fn main() {",
      '  println("${codec.uvarintLen(300i64)}");',
      "}",
      "",
    ].join("\n"),
    stdout: "2\n",
  },
  // collections: the sieve — composites below 50 marked in a bitset, the
  // complement trimmed back to the range leaves the 15 primes.
  collections: {
    module: "collections/bitset",
    program: [
      'import "collections/bitset";',
      "",
      "fn main() {",
      "  let mut comp = bitset.new();",
      "  comp[0] = true;",
      "  comp[1] = true;",
      "  let mut d = 2;",
      "  while d * d < 50 {",
      "    if !comp.test(d) {",
      "      let mut m = d * d;",
      "      while m < 50 {",
      "        comp[m] = true;",
      "        m += d;",
      "      }",
      "    }",
      "    d += 1;",
      "  }",
      "  let mut range = bitset.new();",
      "  range.setRange(0, 50);",
      '  println("${comp.complement().intersection(range).count()}");',
      "}",
      "",
    ].join("\n"),
    stdout: "15\n",
  },
  // crypto: sha256("abc")'s first byte is 0xba = 186.
  crypto: {
    module: "crypto/crypto",
    program: [
      'import "crypto/crypto";',
      "",
      "fn main() {",
      '  let h = crypto.sha256Str("abc");',
      '  println("${h[0] as i32}");',
      "}",
      "",
    ].join("\n"),
    stdout: "186\n",
  },
  // csv: three records parse (the header row included).
  csv: {
    module: "csv/csv",
    program: [
      'import "csv/csv";',
      "",
      "fn main() {",
      '  match csv.parse("h1,h2\\n1,2\\n3,4".intoBytes()) {',
      '    Result.Ok(plan) => println("${plan.recordCount()}"),',
      '    Result.Err(_) => println("err"),',
      "  }",
      "}",
      "",
    ].join("\n"),
    stdout: "3\n",
  },
  // decimal: 15 at scale 1 spells 1.5.
  decimal: {
    module: "decimal/decimal",
    program: [
      'import "decimal/decimal";',
      "",
      "fn main() {",
      '  println(decimal.fromI64Scaled(15, 1).toDecimalString());',
      "}",
      "",
    ].join("\n"),
    stdout: "1.5\n",
  },
  // graphics: the RGB triple through the hex face — and graphics is the
  // transitive leg (std and binary resolve through its own manifest).
  graphics: {
    module: "graphics/color",
    program: [
      'import "graphics/color";',
      "",
      "fn main() {",
      "  match color.rgb(255, 128, 0) {",
      "    Result.Ok(c) => println(c.toHex()),",
      '    Result.Err(_) => println("err"),',
      "  }",
      "}",
      "",
    ].join("\n"),
    stdout: "#ff8000\n",
  },
  // ini: the first key of the "" section reads raw — `x`.
  ini: {
    module: "ini/ini",
    program: [
      'import "ini/ini";',
      "",
      "fn show(b: Bytes) -> string {",
      '  string.fromBytes(b).unwrapOr("?")',
      "}",
      "",
      "fn main() {",
      '  let doc = "[a]\\nx = 2\\n".intoBytes();',
      "  match ini.parse(doc) {",
      '    Ok(p) => println(show(ini.keyBytes(doc, p, 0, 0))),',
      '    Err(_) => println("err"),',
      "  }",
      "}",
      "",
    ].join("\n"),
    stdout: "x\n",
  },
  // nn: the directory module's namespace — argmax over three samples
  // picks index 1.
  nn: {
    module: "nn/nn",
    program: [
      'import "nn/nn";',
      "",
      "fn main() {",
      "  match nn.argmax([0.1, 3.0, 1.0]) {",
      '    Result.Ok(i) => println("${i}"),',
      '    Result.Err(_) => println("err"),',
      "  }",
      "}",
      "",
    ].join("\n"),
    stdout: "1\n",
  },
  // kernels: the axpy core over a 4-cell triple — out[3] is 2*4 + 8 = 16.
  kernels: {
    module: "kernels/vector",
    program: [
      'import "kernels/vector";',
      "",
      "fn main() {",
      "  let x: Array[f64] = [1.0, 2.0, 3.0, 4.0];",
      "  let y: Array[f64] = [5.0, 6.0, 7.0, 8.0];",
      "  let mut z: Array[f64] = Array.new(4, 0.0);",
      "  match vector.axpyInto(z, 2.0, x, y) {",
      '    Ok(_) => println("${z[3] as i32}"),',
      '    Err(_) => println("err"),',
      "  }",
      "}",
      "",
    ].join("\n"),
    stdout: "16\n",
  },
  // ndarray: a 2x3 from six elements, reshaped to 3x2 — cell (2, 0) is the
  // flat 5th cell, 5 (row-major: flat = 2 * 2 + 0 = 4). The declared route
  // is ndarray alone; the kernels dependency resolves through its own
  // manifest (the transitive leg).
  ndarray: {
    module: "ndarray/array",
    program: [
      'import "ndarray/array";',
      "",
      "fn main() {",
      "  match array.fromElements([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {",
      "    Ok(a) => {",
      "      match array.reshape(a, [3, 2]) {",
      "        Ok(b) => println(\"${b[2, 0] as i32}\"),",
      '        Err(_) => println("reshape refused"),',
      "      }",
      "    },",
      '    Err(_) => println("from refused"),',
      "  }",
      "}",
      "",
    ].join("\n"),
    stdout: "5\n",
  },
  // tensors: the checksum face — the CRC-32 (the reflected 0xEDB88320
  // form) over the four bytes 01 02 03 04 reads -1237517363 as the i32
  // the function returns (the unsigned 3057449933, the zlib cross-check).
  // The declared route is tensors alone; the kernels and ndarray
  // dependencies resolve through their own manifests (the transitive leg).
  tensors: {
    module: "tensors/tensors",
    program: [
      'import "tensors/tensors";',
      "",
      "fn main() {",
      "  let mut b = Bytes.new(4, 0byte);",
      "  b[0] = 1;",
      "  b[1] = 2;",
      "  b[2] = 3;",
      "  b[3] = 4;",
      "  println(\"${tensors.crc32From(b, 0)}\");",
      "}",
      "",
    ].join("\n"),
    stdout: "-1237517363\n",
  },
  // web: the settings factory carries the baud through.
  web: {
    module: "web/serial",
    program: [
      'import "web/serial";',
      "",
      "fn main() {",
      '  println("${serial.settings(9600).baud}");',
      "}",
      "",
    ].join("\n"),
    stdout: "9600\n",
  },
  // xml: the module header's own example document — open, text, close,
  // comment (the raw `&amp;` stays text), the four named tokens the Eof
  // sentinel surrounds.
  xml: {
    module: "xml/xml",
    program: [
      'import "xml/xml";',
      "",
      "fn main() {",
      '  let mut t = xml.overStr("<p>Hi &amp; bye</p><!-- note -->");',
      "  let mut n = 0;",
      "  let mut more = true;",
      "  while more {",
      "    match t.next() {",
      "      Some(tok) => {",
      "        match tok {",
      "          xml.Tok.Eof => { more = false; }",
      "          _ => { n += 1; }",
      "        }",
      "      }",
      "      None => { more = false; }",
      "    }",
      "  }",
      '  println("${n}");',
      "}",
      "",
    ].join("\n"),
    stdout: "4\n",
  },
};

describe("the @rho-libs tarballs install into an isolated consumer and run", () => {
  /** The OS-temp scratch dir: the packs, the npm cache and the prefix. */
  let work;
  /** The installed prefix's CLI entry. */
  let cliEntry;
  /** The installed prefix — the consumer projects live inside it. */
  let prefix;

  before(() => {
    work = mkdtempSync(join(tmpdir(), "rho-lib-install-"));
    // The toolchain rides along so the CLI's own dependencies resolve
    // locally (nothing is published), and the std package joins because
    // every library's manifest declares it (graphics adds binary).
    const packs = ["compiler", "runtime", "resolver", "cli", "std", ...LIBS.map((l) => `rho-libs/${l}`)];
    for (const pkg of packs) {
      const packed = spawnSync("pnpm", ["pack", "--pack-destination", work], {
        cwd: join(ROOT, "packages", pkg),
        encoding: "utf8",
      });
      assert.equal(
        packed.status, 0,
        `pnpm pack failed for packages/${pkg}:\n${packed.stderr || packed.stdout}`,
      );
    }
    prefix = join(work, "prefix");
    const tarballs = readdirSync(work)
      .filter((f) => f.endsWith(".tgz"))
      .map((f) => join(work, f));
    assert.equal(tarballs.length, packs.length, "one tarball per packed package");
    const installed = spawnSync(
      "npm",
      [
        "install",
        "--prefix", prefix,
        "--no-audit", "--no-fund", "--loglevel=error",
        ...tarballs,
      ],
      {
        encoding: "utf8",
        // The install keeps its own npm cache under this test's scratch
        // dir: a hermetic run never needs a writable ~/.npm.
        env: { ...process.env, npm_config_cache: join(work, "npm-cache") },
      },
    );
    assert.equal(
      installed.status, 0,
      `npm install failed:\n${installed.stderr || installed.stdout}`,
    );
    // Every library's tree must have landed: the flat layout npm gives a
    // consumer, each package's own rho.toml and src/ inside it.
    for (const lib of LIBS) {
      assert.ok(
        existsSync(join(prefix, "node_modules", "@rho-libs", lib, "rho.toml")),
        `@rho-libs/${lib} did not install its rho.toml`,
      );
    }
    cliEntry = join(prefix, "node_modules", "@play-rho", "cli", "dist", "cli.js");
  });

  after(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  for (const lib of LIBS) {
    const { module, program, stdout } = PROGRAMS[lib];
    it(`@rho-libs/${lib}: a declared route import compiles and runs from the install`, () => {
      // The consumer lives INSIDE the prefix, the layout npm gives a real
      // consumer project: the declared dependency resolves through the
      // install's own node_modules, the nearest one walking up.
      const progDir = join(prefix, `consumer-${lib}`);
      mkdirSync(progDir, { recursive: true });
      writeFileSync(
        join(progDir, "rho.toml"),
        [
          "[package]",
          `name = "${lib}-consumer"`,
          'version = "0.1.0"',
          "",
          "[dependencies]",
          `${lib} = { package = "@rho-libs/${lib}", version = "^0.1.0" }`,
          "",
        ].join("\n"),
      );
      writeFileSync(join(progDir, "main.rho"), program);
      const run = spawnSync(process.execPath, [cliEntry, "run", "main.rho"], {
        cwd: progDir,
        encoding: "utf8",
      });
      assert.equal(
        run.status, 0,
        `the installed rho failed the ${lib} import (import "${module}"):\n` +
          `${run.stderr || run.stdout}`,
      );
      assert.equal(run.stdout, stdout, `the ${lib} consumer computed the wrong value`);
    });
  }
});
