/**
 * Black-box tests of `rho run`'s built-in host MIDI devices: the
 * `rho_midi` replay group web/midi wraps, bound on every run — the
 * empty recorded farm by default (every open refuses with the
 * no-such-device condition, and the module still instantiates),
 * `--midi-transcripts <dir>` naming the fixture directory the group
 * replays (the round trip runs through the real CLI with recorded
 * bytes and exact timing-independent answers), `--extern
 * rho_midi=<module.mjs>` replacing the group wholesale like any other
 * namespace, a broken fixture a clean error naming the file, and
 * `--wasmtime` refusing a midi module up front. A module that never
 * opens a device carries no rho_midi import: its run is untouched.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { declareWorkspace } from "./std-fixture.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const FIXTURES = join(ROOT, "packages", "std", "tests", "fixtures", "midi");

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-midi-"));
  declareWorkspace(dir, ["web"]);
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The round-trip program: the recorded CC read, the SysEx request out, the recorded reply in. */
const ROUNDTRIP = [
  'import "web/midi";',
  'import "std/hex";',
  "",
  "fn main() -> i32 {",
  '  let inp = match midi.openInput("replay-synth") {',
  "    Result.Err(e) => {",
  '      println("open refused: ${midi.errMsg(e)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(p) => p,",
  "  };",
  '  let out = match midi.openOutput("replay-synth") {',
  "    Result.Err(_) => {",
  '      println("open out refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(p) => p,",
  "  };",
  "  // The spontaneous delivery: the recorded control change at open.",
  "  let spont = match inp.readAll(64) {",
  "    Result.Err(re) => {",
  '      println("read refused: ${midi.errMsg(re)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(b) => b,",
  "  };",
  '  println("spont ${spont.len()} ${hex.encode(spont, false)}");',
  "  // The SysEx request through the output, the recorded reply in.",
  '  let sent = match out.send(hex.decode("f07e7f0901f7").unwrapOr(Bytes.new())) {',
  "    Result.Err(we) => {",
  '      println("send refused: ${midi.errMsg(we)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(n) => n,",
  "  };",
  "  let ack = match inp.readAll(64) {",
  "    Result.Err(re) => {",
  '      println("ack read refused: ${midi.errMsg(re)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(b) => b,",
  "  };",
  '  println("sent ${sent} ack ${hex.encode(ack, false)}");',
  "  0",
  "}",
].join("\n");

describe("rho run: the built-in host MIDI devices", () => {
  it("the round trip runs through the recorded fixtures with no debugging output: the replay answers exactly", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--midi-transcripts", FIXTURES, join(dir, "prog.rho"));
      assert.equal(result.status, 0, result.stderr);
      // The recorded session: the three-byte CC at open, the six-byte
      // SysEx request out, the recorded six-byte reply back.
      assert.equal(result.stdout, "spont 3 b00764\nsent 6 ack f07e7f0902f7\n");
    }));

  it("without --midi-transcripts the farm is empty: the open refuses with no-such-device and the module still runs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", join(dir, "prog.rho"));
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "open refused: no such device\n");
    }));

  it("a module that never opens a device carries no rho_midi import (the plain run is untouched)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "plain.rho"), 'fn main() -> i32 {\n  println("plain");\n  0\n}\n');
      const result = rho("run", join(dir, "plain.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "plain\n");
      const built = rho("build", join(dir, "plain.rho"), "-o", join(dir, "plain.wasm"));
      assert.equal(built.status, 0, built.stderr);
      const mod = new WebAssembly.Module(readFileSync(join(dir, "plain.wasm")));
      const names = WebAssembly.Module.imports(mod).map((imp) => `${imp.module}.${imp.name}`);
      assert.ok(!names.some((name) => name.startsWith("rho_midi.")), `got ${names.join(", ")}`);
    }));

  it("a broken fixture is a clean error naming the file, before anything runs", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "fixtures"), { recursive: true });
      writeFileSync(join(dir, "fixtures", "bad.json"), '{"name": "x"}');
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--midi-transcripts", join(dir, "fixtures"), join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: .*bad\.json: 'exchanges' must be an array/);
      assert.equal(result.stdout, "");
    }));

  it("a transcript directory that does not exist is the same clean error", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--midi-transcripts", join(dir, "absent"), join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: --midi-transcripts cannot read/);
    }));

  it("--extern rho_midi replaces the built-in group wholesale (a shim with no devices refuses every open)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      // The shim's whole law: every open refuses, whatever transcripts the
      // command names — the namespace was replaced, not merged. The shim
      // speaks the raw import law: the name's length at +12, its UTF-8
      // bytes inline at +20.
      writeFileSync(
        join(dir, "shim.mjs"),
        [
          "export function midiOpenInputHost(ptr) {",
          "  return 0 - 1;",
          "}",
          "export function midiOpenOutputHost(ptr) {",
          "  return 0 - 1;",
          "}",
          "export const midiCloseHost = () => 0;",
          "export const midiSendHost = () => 0;",
          "export const midiReadHost = () => 0 - 6;",
          "export const midiErrPosHost = () => 0;",
          "export const midiIsOpenHost = () => 0;",
        ].join("\n"),
      );
      const result = rho(
        "run",
        "--midi-transcripts",
        FIXTURES,
        "--extern",
        `rho_midi=${join(dir, "shim.mjs")}`,
        join(dir, "prog.rho"),
      );
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "open refused: no such device\n");
    }));

  it("rho test --midi-transcripts binds the same group: a midi pin suite runs green", () =>
    inScratch((dir) => {
      // A std/test suite over the recorded session: the spontaneous
      // delivery and the SysEx round trip — the checks live in the rho
      // code, the verdict is the exit status.
      const suite = [
        'import "web/midi";',
        'import "std/test";',
        "",
        "fn main() -> i32 {",
        "  let mut checks = test.suite();",
        '  let inp = match midi.openInput("replay-synth") {',
        "    Result.Ok(p) => p,",
        "    Result.Err(_) => return test.exitCode(checks),",
        "  };",
        '  let out = match midi.openOutput("replay-synth") {',
        "    Result.Ok(p) => p,",
        "    Result.Err(_) => return test.exitCode(checks),",
        "  };",
        "  let spont = inp.readAll(64).unwrapOr(Bytes.new());",
        "  checks.eqI32(\"spont len\", spont.len(), 3);",
        "  let mut req = Bytes.new();",
        "  req.push(0xF0);",
        "  req.push(0x7E);",
        "  req.push(0x7F);",
        "  req.push(0x09);",
        "  req.push(0x01);",
        "  req.push(0xF7);",
        "  let sent = out.send(req).unwrapOr(0 - 1);",
        "  checks.eqI32(\"sent\", sent, 6);",
        "  let ack = inp.readAll(64).unwrapOr(Bytes.new());",
        "  checks.eqI32(\"ack len\", ack.len(), 6);",
        "  checks.eqI32(\"f7\", ack[5], 247);",
        "  println(test.report(checks));",
        "  test.exitCode(checks)",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "midi.test.rho"), suite);
      const result = rho("test", "--midi-transcripts", FIXTURES, join(dir, "midi.test.rho"));
      assert.equal(result.status, 0, result.stderr + result.stdout);
    }));
});
