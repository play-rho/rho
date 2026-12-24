/**
 * Black-box tests of `rho run`'s built-in host video frames and encoders:
 * the `rho_webcodecs` group std/webcodecs wraps, bound on every run — the
 * empty recorded farm by default (every encoder create refuses with the
 * no-such-encoder condition, frames and pools unaffected, and the module
 * still instantiates), `--webcodecs-transcripts <dir>` naming the fixture
 * directory the group replays (the encode round trip runs through the
 * real CLI with recorded chunk bytes decoded back through the real
 * codec), `--extern rho_webcodecs=<module.mjs>` replacing the group
 * wholesale like any other namespace, a broken fixture a clean exit-1
 * error naming the file, and `--wasmtime` refusing a webcodecs module up
 * front. The lifetime law rides the compiler API here: a mid-encode drop
 * releases the frame and the encoder leak-free under `__rho_live_objects()`,
 * and the group's own counts answer created N / released N.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { declareWorkspace } from "./std-fixture.mjs";
import {
  instantiateRho,
  parseWebcodecsTranscript,
  rhoWebcodecsGroupFor,
  replayEncoderMaker,
  RHO_WEBCODECS_NAMESPACE,
} from "@play-rho/compiler";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const FIXTURES = join(ROOT, "packages", "std", "tests", "fixtures", "webcodecs");

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-webcodecs-"));
  declareWorkspace(dir, ["binary", "web"]);
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The fixture directory's transcripts, parsed (the counting farm). */
function loadTranscripts() {
  return readdirSync(FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseWebcodecsTranscript(readFileSync(join(FIXTURES, name), "utf8"));
      assert.equal(parsed.ok, true, `fixture ${name} must parse`);
      return parsed.transcript;
    });
}

/**
 * The counting group: every issued object (a frame, a pool, an encoder)
 * counted at its create, every release counted at its close — the drop
 * hooks' wholesale closes included (a pool drop releases the frames its
 * count still held). The ns table's keys are the declared import names —
 * the qualified spellings the wasm section carries — so every wrap
 * matches by the plain name's suffix.
 */
function countingWebcodecsGroup(wasm, transcripts) {
  let created = 0;
  let released = 0;
  const binding = rhoWebcodecsGroupFor(wasm, replayEncoderMaker(transcripts));
  const ns = binding.imports[RHO_WEBCODECS_NAMESPACE];
  // The ns table's keys are the DECLARED import names — and a built module
  // declares only its reachable externs (dead externs are eliminated like
  // dead code), so every wrap skips the names this module does not carry,
  // and the pool's outstanding counts live in a map of our own (the drop
  // hook's wholesale close cannot read the group's counter — the module
  // may not declare the count call at all).
  const held = new Map();
  const keyOf = (name) => Object.keys(ns).find((k) => k === name || k.endsWith(`.${name}`));
  const wrapCount = (name) => {
    const key = keyOf(name);
    if (key === undefined) return;
    const inner = ns[key];
    ns[key] = (...args) => {
      const answer = inner(...args);
      if (answer > 0) {
        created += 1;
        if (name === "webcodecsPoolAcquireHost") held.set(args[0], (held.get(args[0]) ?? 0) + 1);
      }
      return answer;
    };
  };
  const wrapOnZero = (name) => {
    const key = keyOf(name);
    if (key === undefined) return;
    const inner = ns[key];
    ns[key] = (...args) => {
      const answer = inner(...args);
      if (answer === 0) {
        if (name === "webcodecsPoolCloseHost") held.delete(args[0]);
        released += 1;
      }
      return answer;
    };
  };
  wrapCount("webcodecsFrameCreateHost");
  wrapCount("webcodecsPoolCreateHost");
  wrapCount("webcodecsPoolAcquireHost");
  wrapCount("webcodecsEncoderCreateHost");
  wrapOnZero("webcodecsFrameCloseHost");
  {
    const key = keyOf("webcodecsPoolReleaseHost");
    if (key !== undefined) {
      const inner = ns[key];
      ns[key] = (pool, frame) => {
        const before = inner(pool, frame);
        if (before >= 0) {
          held.set(pool, (held.get(pool) ?? 1) - 1);
          released += 1;
        }
        return before;
      };
    }
  }
  wrapOnZero("webcodecsPoolCloseHost");
  wrapOnZero("webcodecsEncoderCloseHost");
  {
    // A pool drop releases the pool and every frame it still held.
    const key = keyOf("webcodecsPoolDropHost");
    if (key !== undefined) {
      const inner = ns[key];
      ns[key] = (pool) => {
        const answer = inner(pool);
        if (answer === 0) {
          released += 1 + (held.get(pool) ?? 0);
          held.delete(pool);
        }
        return answer;
      };
    }
  }
  return { binding, counts: () => ({ created, released }) };
}

/** The encoder round trip: two frames through the recorded baseline, the chunks decoded. */
const ROUNDTRIP = [
  'import "binary/codec";',
  'import "binary/io";',
  'import "web/webcodecs";',
  "",
  "fn main() -> i32 {",
  '  let mut enc = match webcodecs.newEncoder("/replay/avc-baseline", 64, 48) {',
  "    Result.Err(e) => {",
  '      println("create refused: ${webcodecs.errMsg(e)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(e) => e,",
  "  };",
  "  let data = Bytes.new(64 * 48 * 4, 7);",
  "  let f1 = match webcodecs.makeFrame(data, webcodecs.layoutRgba(64, 48, 64 * 4)) {",
  "    Result.Err(_) => return 1,",
  "    Result.Ok(frame) => frame,",
  "  };",
  "  let f2data = Bytes.new(64 * 48 * 4, 9);",
  "  let f2 = match webcodecs.makeFrame(f2data, webcodecs.layoutRgba(64, 48, 64 * 4)) {",
  "    Result.Err(_) => return 1,",
  "    Result.Ok(frame) => frame,",
  "  };",
  "  match enc.encode(f1, webcodecs.encodeOpts(true)) {",
  "    Result.Err(e) => {",
  '      println("encode refused: ${webcodecs.errMsg(e)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(_) => {},",
  "  }",
  "  match enc.encode(f2, webcodecs.encodeOpts(false)) {",
  "    Result.Err(e) => {",
  '      println("encode refused: ${webcodecs.errMsg(e)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(_) => {},",
  "  }",
  "  let chunks = match enc.flush() {",
  "    Result.Err(e) => {",
  '      println("flush refused: ${webcodecs.errMsg(e)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(cs) => cs,",
  "  };",
  "  let mut seqs = \"\";",
  "  let mut i = 0;",
  "  while i < chunks.len() {",
  "    match codec.unframeCrc32(chunks[i].data) {",
  "      Result.Err(_) => {",
  '        println("chunk frame bad");',
  "        return 1;",
  "      },",
  "      Result.Ok(pl) => {",
  "        let mut r = io.overBytes(pl);",
  "        let mut d = codec.decoder(r);",
  "        match d.uvarintField(1) {",
  "          Result.Ok(v) => {",
  '            seqs += "${v}";',
  "          },",
  "          Result.Err(_) => {",
  '            println("chunk field bad");',
  "            return 1;",
  "          },",
  "        }",
  "      },",
  "    }",
  "    i += 1;",
  "  }",
  '  println("chunks ${chunks.len()} seqs ${seqs} key0 ${chunks[0].key}");',
  "  0",
  "}",
].join("\n");

/**
 * The mid-encode drop: a pool acquired, a frame painted, an encoder
 * created, one chunk encoded — and every binding dies at return, the
 * drop hooks releasing the whole mid-stream session.
 */
const MIDDROP = [
  'import "web/webcodecs";',
  "",
  "fn midEncodeDrop() -> i32 {",
  '  let mut pool = match webcodecs.newPool(32, 24, webcodecs.PixelFormat.Rgba) {',
  "    Result.Err(_) => return 1,",
  "    Result.Ok(p) => p,",
  "  };",
  "  let f = match pool.acquire() {",
  "    Result.Err(_) => return 1,",
  "    Result.Ok(frame) => frame,",
  "  };",
  '  let mut enc = match webcodecs.newEncoder("/replay/avc-main", 32, 24) {',
  "    Result.Err(_) => return 1,",
  "    Result.Ok(e) => e,",
  "  };",
  "  // A canvas the encoder does not carry: the mismatch refusal must",
  "  // leave nothing behind, and the release still answers after it.",
  "  let odd = match webcodecs.makeFrame(Bytes.new(8 * 8 * 4, 0), webcodecs.layoutRgba(8, 8, 32)) {",
  "    Result.Err(_) => return 1,",
  "    Result.Ok(frame) => frame,",
  "  };",
  "  match enc.encode(odd, webcodecs.encodeOpts(true)) {",
  "    Result.Err(_) => {},",
  "    Result.Ok(_) => return 1,",
  "  }",
  "  match enc.encode(f, webcodecs.encodeOpts(true)) {",
  "    Result.Err(_) => return 1,",
  "    Result.Ok(_) => {},",
  "  }",
  "  // The hold law: the pool lives while its frame is out — the count",
  "  // is the reference that keeps it alive past the acquire.",
  "  match pool.outstanding() {",
  "    1 => {},",
  "    _ => return 1,",
  "  }",
  "  0",
  "}",
  "",
  "fn main() -> i32 {",
  "  midEncodeDrop();",
  '  println("dropped");',
  "  0",
  "}",
].join("\n");

describe("rho run: the built-in host webcodecs frames and encoders", () => {
  it("the encode round trip runs through the recorded fixtures: the chunks decode through the real codec", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--webcodecs-transcripts", FIXTURES, join(dir, "prog.rho"));
      assert.equal(result.status, 0, result.stderr);
      // The recorded exchange: two frames in, the recorded chunk list
      // out, its sequence fields decoded back through the field walker.
      assert.equal(result.stdout, "chunks 2 seqs 01 key0 true\n");
    }));

  it("without --webcodecs-transcripts the farm is empty: the create refuses with no-such-encoder and the module still runs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", join(dir, "prog.rho"));
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "create refused: no such encoder\n");
    }));

  it("a module that never touches the surface carries no rho_webcodecs import (the plain run is untouched)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "plain.rho"), 'fn main() -> i32 {\n  println("plain");\n  0\n}\n');
      const result = rho("run", join(dir, "plain.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "plain\n");
      const built = rho("build", join(dir, "plain.rho"), "-o", join(dir, "plain.wasm"));
      assert.equal(built.status, 0, built.stderr);
      const mod = new WebAssembly.Module(readFileSync(join(dir, "plain.wasm")));
      const names = WebAssembly.Module.imports(mod).map((imp) => `${imp.module}.${imp.name}`);
      assert.ok(!names.some((name) => name.startsWith("rho_webcodecs.")), `got ${names.join(", ")}`);
    }));

  it("the mid-encode drop releases leak-free: the group's counts answer created N / released N", () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "prog.rho"), MIDDROP);
      // The module builds through the real CLI; the counting group binds
      // it at instantiate, exactly the host shape a CI embedder runs.
      const built = rho("build", join(dir, "prog.rho"), "-o", join(dir, "prog.wasm"));
      assert.equal(built.status, 0, built.stderr);
      const { binding, counts } = countingWebcodecsGroup(readFileSync(join(dir, "prog.wasm")), loadTranscripts());
      const stdout = { text: "" };
      const instance = await instantiateRho(
        readFileSync(join(dir, "prog.wasm")),
        (chunk, fd) => {
          if (fd === 1) stdout.text += chunk;
        },
        undefined,
        { imports: binding.imports },
      );
      binding.attach(instance);
      const ret = instance.exports.main();
      assert.equal(ret, 0, "the mid-encode drop must run clean");
      assert.equal(stdout.text, "dropped\n");
      // The lifetime law: everything the mid-stream session issued — the
      // pool, its acquired frame, the mismatched odd frame, the encoder —
      // released by the drop hooks, the run ending leak-free with the
      // group's counts answering created and released equal.
      assert.equal(instance.exports.__rho_live_objects(), 0);
      assert.equal(counts().created, counts().released);
      assert.ok(counts().created >= 4, `the session issued ${counts().created} objects`);
      // The CLI's own run of the same program agrees.
      const cliRun = rho("run", "--webcodecs-transcripts", FIXTURES, join(dir, "prog.rho"));
      assert.equal(cliRun.status, 0, cliRun.stderr);
      assert.equal(cliRun.stdout, "dropped\n");
    }));

  it("a broken fixture is a clean usage refusal naming the file, before anything runs", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "fixtures"), { recursive: true });
      writeFileSync(
        join(dir, "fixtures", "bad.json"),
        '{"name": "/x", "codec": "avc1", "width": 64, "height": 48}',
      );
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--webcodecs-transcripts", join(dir, "fixtures"), join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: .*bad\.json: 'chunks' must be an array/);
      assert.equal(result.stdout, "");
    }));

  it("a transcript directory that does not exist is the same clean error", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--webcodecs-transcripts", join(dir, "absent"), join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: --webcodecs-transcripts cannot read/);
    }));

  it("--extern rho_webcodecs replaces the built-in group wholesale (a shim with no devices refuses every create)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      // The shim's whole law: every create refuses, whatever transcripts
      // the command names — the namespace was replaced, not merged.
      const shim = [
        "// The shim's whole law: no recorded encoder ever exists.",
        "const ENOENT = -2;",
        "const EBADF = -1;",
        "export function webcodecsFrameCreateHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsFrameCloseHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsFrameCopyHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsPoolCreateHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsPoolAcquireHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsPoolReleaseHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsPoolCountHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsPoolCloseHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsPoolDropHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsEncoderCreateHost() {",
        "  return ENOENT;",
        "}",
        "export function webcodecsEncoderEncodeHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsEncoderFlushHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsEncoderChunkTimeHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsEncoderChunkLenHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsEncoderChunkCopyHost() {",
        "  return EBADF;",
        "}",
        "export function webcodecsEncoderCloseHost() {",
        "  return EBADF;",
        "}",
      ].join("\n");
      writeFileSync(join(dir, "shim.mjs"), shim);
      const result = rho(
        "run",
        "--webcodecs-transcripts",
        FIXTURES,
        "--extern",
        `rho_webcodecs=${join(dir, "shim.mjs")}`,
        join(dir, "prog.rho"),
      );
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "create refused: no such encoder\n");
    }));

  it("rho test --webcodecs-transcripts binds the same group: an encoder pin suite runs green", () =>
    inScratch((dir) => {
      // A std/test suite pinning the round trip's shape, run by `rho test`.
      writeFileSync(
        join(dir, "webcodecs.test.rho"),
        [
          'import "web/webcodecs";',
          'import "std/test";',
          "",
          "fn main() -> i32 {",
          "  let mut s = test.suiteNew();",
          '  let mut enc = match webcodecs.newEncoder("/replay/avc-main", 32, 24) {',
          "    Result.Ok(e) => e,",
          "    Result.Err(e) => {",
          '      println("refused ${webcodecs.errMsg(e)}");',
          "      return 1;",
          "    },",
          "  };",
          "  let data = Bytes.new(32 * 24 * 4, 3);",
          "  let f = match webcodecs.makeFrame(data, webcodecs.layoutRgba(32, 24, 32 * 4)) {",
          "    Result.Ok(frame) => frame,",
          "    Result.Err(_) => return 1,",
          "  };",
          "  s = test.eqI32(s, \"encode index\", enc.encode(f, webcodecs.encodeOpts(true)).unwrapOr(0 - 1), 0);",
          "  let chunks = match enc.flush() {",
          "    Result.Ok(cs) => cs.len(),",
          "    Result.Err(_) => 0 - 1,",
          "  };",
          "  s = test.eqI32(s, \"flushed chunks\", chunks, 1);",
          "  println(s.report());",
          "  test.exitCode(s)",
          "}",
        ].join("\n"),
      );
      const result = rho("test", "--webcodecs-transcripts", FIXTURES, "-q", join(dir, "webcodecs.test.rho"));
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /1 passed, 0 failed/);
    }));

  it("--wasmtime refuses a webcodecs-reading module up front, naming the pairs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--wasmtime", join(dir, "prog.rho"));
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /error: module '.*' imports the host webcodecs frames and encoders \(rho_webcodecs\.webcodecs\.webcodecsFrameCreateHost/,
      );
      assert.match(result.stderr, /drop --wasmtime to run with the built-in webcodecs frames and encoders/);
    }));

  it("--webcodecs-transcripts beside --wasmtime is the flag refusal, the --serial-transcripts precedent", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--wasmtime", "--webcodecs-transcripts", FIXTURES, join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(
        result.stderr,
        /error: --webcodecs-transcripts applies to the in-process engine only/,
      );
    }));
});
