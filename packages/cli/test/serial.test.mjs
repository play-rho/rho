/**
 * Black-box tests of `rho run`'s built-in host serial ports: the
 * `rho_serial` replay group web/serial wraps, bound on every run — the
 * empty recorded farm by default (every open refuses with the
 * no-such-device condition, and the module still instantiates),
 * `--serial-transcripts <dir>` naming the fixture directory the group
 * replays (the round trip runs through the real CLI with recorded bytes
 * and exact timing-independent answers), `--extern rho_serial=<module.mjs>`
 * replacing the group wholesale like any other namespace, a broken
 * fixture a clean exit-1 error naming the file, and `--wasmtime` refusing
 * a serial module up front. A module that never opens a port carries no
 * rho_serial import: its run is untouched.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { declareWorkspace } from "./std-fixture.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const FIXTURES = join(ROOT, "packages", "std", "tests", "fixtures", "serial");

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-serial-"));
  declareWorkspace(dir, ["binary", "web"]);
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The round-trip program: codec's CRC framing out, the recorded answer in. */
const ROUNDTRIP = [
  'import "binary/codec";',
  'import "binary/io";',
  'import "web/serial";',
  "",
  "fn main() -> i32 {",
  "  let p = match serial.open(\"/dev/tty.replay-sensor\", serial.settings(9600)) {",
  "    Result.Err(e) => {",
  '      println("open refused: ${serial.errMsg(e)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(port) => port,",
  "  };",
  "  let mut e = codec.encoder();",
  "  let _ = e.varint(1, 4);",
  "  let sent = match p.write(codec.frameCrc32(e.intoBytes())) {",
  "    Result.Err(we) => {",
  '      println("write refused: ${serial.errMsg(we)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(n) => n,",
  "  };",
  "  let frame = match p.readAll(64) {",
  "    Result.Err(re) => {",
  '      println("read refused: ${serial.errMsg(re)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(f) => f,",
  "  };",
  "  let payload = match codec.unframeCrc32(frame) {",
  "    Result.Err(_) => {",
  '      println("frame bad");',
  "      return 1;",
  "    },",
  "    Result.Ok(pl) => pl,",
  "  };",
  "  let mut r = io.overBytes(payload);",
  "  let mut d = codec.decoder(r);",
  "  let _ = d.uvarintField(1);",
  "  let mv = match d.fixed32Field(2) {",
  "    Result.Ok(v) => v,",
  "    Result.Err(_) => 0 - 1,",
  "  };",
  '  println("sent ${sent} read ${frame.len()} mv ${mv}");',
  "  0",
  "}",
].join("\n");

describe("rho run: the built-in host serial ports", () => {
  it("the round trip runs through the recorded fixtures with no debugging output: the replay answers exactly", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--serial-transcripts", FIXTURES, join(dir, "prog.rho"));
      assert.equal(result.status, 0, result.stderr);
      // The recorded exchange: the eight-byte framed request out, the
      // twenty-byte recorded answer back, its millivolt field decoded.
      assert.equal(result.stdout, "sent 8 read 20 mv 3300\n");
    }));

  it("without --serial-transcripts the farm is empty: the open refuses with no-such-device and the module still runs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", join(dir, "prog.rho"));
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "open refused: no such device\n");
    }));

  it("a module that never opens a port carries no rho_serial import (the plain run is untouched)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "plain.rho"), 'fn main() -> i32 {\n  println("plain");\n  0\n}\n');
      const result = rho("run", join(dir, "plain.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "plain\n");
      const built = rho("build", join(dir, "plain.rho"), "-o", join(dir, "plain.wasm"));
      assert.equal(built.status, 0, built.stderr);
      const mod = new WebAssembly.Module(readFileSync(join(dir, "plain.wasm")));
      const names = WebAssembly.Module.imports(mod).map((imp) => `${imp.module}.${imp.name}`);
      assert.ok(!names.some((name) => name.startsWith("rho_serial.")), `got ${names.join(", ")}`);
    }));

  it("a broken fixture is a clean exit-1 error naming the file, before anything runs", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "fixtures"), { recursive: true });
      writeFileSync(join(dir, "fixtures", "bad.json"), '{"path": "/dev/x", "baud": 9600}');
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--serial-transcripts", join(dir, "fixtures"), join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: .*bad\.json: 'exchanges' must be an array/);
      assert.equal(result.stdout, "");
    }));

  it("a transcript directory that does not exist is the same clean error", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--serial-transcripts", join(dir, "absent"), join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: --serial-transcripts cannot read/);
    }));

  it("--extern rho_serial replaces the built-in group wholesale (a shim with no devices refuses every open)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      // The shim's whole law: every open refuses, whatever transcripts the
      // command names — the namespace was replaced, not merged.
      writeFileSync(
        join(dir, "shim.mjs"),
        [
          "// The shim's whole law: no device ever exists.",
          "const ENOENT = -1;",
          "export function serialOpenHost(path, baud, dataBits, stopBits, parity, flow) {",
          "  return ENOENT;",
          "}",
          "export function serialCloseHost() {",
          "  return -3;",
          "}",
          "export function serialWriteHost() {",
          "  return -3;",
          "}",
          "export function serialReadHost() {",
          "  return -3;",
          "}",
          "export function serialSetSignalsHost() {",
          "  return -3;",
          "}",
          "export function serialSignalsHost() {",
          "  return -3;",
          "}",
          "export function serialErrPosHost() {",
          "  return 0;",
          "}",
          "export function serialIsOpenHost() {",
          "  return 0;",
          "}",
        ].join("\n"),
      );
      const result = rho(
        "run",
        "--serial-transcripts",
        FIXTURES,
        "--extern",
        `rho_serial=${join(dir, "shim.mjs")}`,
        join(dir, "prog.rho"),
      );
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "open refused: no such device\n");
    }));

  it("rho test --serial-transcripts binds the same group: a serial pin suite runs green", () =>
    inScratch((dir) => {
      // A std/test suite pinning the round trip's shape, run by `rho test`.
      writeFileSync(
        join(dir, "serial.test.rho"),
        [
          'import "web/serial";',
          'import "std/test";',
          "",
          "fn main() -> i32 {",
          "  let mut s = test.suiteNew();",
          "  let p = match serial.open(\"/dev/tty.replay-sensor\", serial.settings(9600)) {",
          "    Result.Ok(port) => port,",
          "    Result.Err(e) => {",
          '      println("refused ${serial.errMsg(e)}");',
          "      return 1;",
          "    },",
          "  };",
          "  s = test.isTrue(s, \"open\", p.isOpen());",
          "  let empty = match p.readAll(16) {",
          "    Result.Err(e) => serial.errMsg(e),",
          "    Result.Ok(_) => \"opened\",",
          "  };",
          "  s = test.eqStr(s, \"would block before its exchange\", empty, \"would block\");",
          "  println(s.report());",
          "  test.exitCode(s)",
          "}",
        ].join("\n"),
      );
      const result = rho("test", "--serial-transcripts", FIXTURES, "-q", join(dir, "serial.test.rho"));
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /1 passed, 0 failed/);
    }));

  it("--wasmtime refuses a serial-reading module up front, naming the pairs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--wasmtime", join(dir, "prog.rho"));
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /error: module '.*' imports the host serial ports \(rho_serial\.serial\.serialOpenHost/,
      );
      assert.match(result.stderr, /drop --wasmtime to run with the built-in serial ports/);
    }));

  it("--serial-transcripts beside --wasmtime is the flag refusal, the --extern precedent", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--wasmtime", "--serial-transcripts", FIXTURES, join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(
        result.stderr,
        /error: --serial-transcripts applies to the in-process engine only/,
      );
    }));
});
