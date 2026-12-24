/**
 * Black-box tests of `rho run`'s built-in host WebGPU devices: the
 * `rho_webgpu` replay group web/webgpu wraps, bound on every run — the
 * empty recorded farm by default (every create refuses with the
 * no-such-adapter condition, and the module still instantiates),
 * `--webgpu-transcripts <dir>` naming the fixture directory the group
 * replays (the round trip runs through the real CLI with recorded bytes
 * and exact timing-independent answers), `--extern rho_webgpu=<module.mjs>`
 * replacing the group wholesale like any other namespace, a broken fixture
 * a clean exit-1 error naming the file, and `--wasmtime` refusing a webgpu
 * module up front. A module that never creates a device carries no
 * rho_webgpu import: its run is untouched.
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
const FIXTURES = join(ROOT, "packages", "std", "tests", "fixtures", "webgpu");

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-webgpu-"));
  declareWorkspace(dir, ["web"]);
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The round-trip program: the pipeline built, the dispatch answered, the mapped read back. */
const ROUNDTRIP = [
  'import "web/webgpu";',
  "",
  "fn main() -> i32 {",
  '  let dev = match webgpu.new(webgpu.settings("webgpu.replay-gauss")) {',
  "    Result.Err(e) => {",
  '      println("create refused: ${webgpu.errMsg(e)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(d) => d,",
  "  };",
  "  let mut input = match dev.createBuffer(32i64, webgpu.STORAGE | webgpu.COPY_DST) {",
  "    Result.Err(_) => {",
  '      println("input refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(b) => b,",
  "  };",
  "  let _ = dev.queueWriteBuffer(input, 0i64, webgpu.u32Bytes([1, 2, 3, 4, 5, 6, 7, 8]));",
  "  let module = match dev.createShaderModule(\"@group(0) @binding(0) var<storage, read> input: array<u32>; @group(0) @binding(1) var<storage, read_write> output: array<u32>; @compute @workgroup_size(8) fn main(@builtin(global_invocation_id) gid: vec3<u32>) { let i = gid.x; output[i] = input[i] * input[i]; }\") {",
  "    Result.Err(_) => {",
  '      println("module refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(m) => m,",
  "  };",
  "  let pipe = match dev.createComputePipeline(module) {",
  "    Result.Err(_) => {",
  '      println("pipeline refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(p) => p,",
  "  };",
  "  let mut output = match dev.createBuffer(32i64, webgpu.STORAGE | webgpu.COPY_SRC) {",
  "    Result.Err(_) => {",
  '      println("output refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(b) => b,",
  "  };",
  "  let staging = match dev.createBuffer(32i64, webgpu.MAP_READ | webgpu.COPY_DST) {",
  "    Result.Err(_) => {",
  '      println("staging refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(b) => b,",
  "  };",
  "  let mut enc = match dev.createCommandEncoder() {",
  "    Result.Err(_) => {",
  '      println("encoder refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(e) => e,",
  "  };",
  "  let _ = enc.beginComputePass();",
  "  let _ = enc.setPipeline(pipe);",
  "  let _ = enc.dispatchWorkgroups(1, 1, 1);",
  "  let _ = enc.endComputePass();",
  "  let _ = enc.copyBufferToBuffer(output, 0i64, staging, 0i64, 32i64);",
  "  let cb = match enc.finish() {",
  "    Result.Err(_) => {",
  '      println("finish refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(done) => done,",
  "  };",
  "  let _ = dev.queueSubmit(cb);",
  "  let _ = staging.map(webgpu.MapMode.Read);",
  "  let mut words = Bytes.new(32, 0);",
  "  let read = match staging.getMappedRange(0i64, words) {",
  "    Result.Err(re) => {",
  '      println("read refused: ${webgpu.errMsg(re)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(n) => n,",
  "  };",
  "  let mut squares = 0i64;",
  "  let mut i = 0;",
  "  while i < 8 {",
  "    squares += webgpu.u32At(words, i) as i64;",
  "    i += 1;",
  "  }",
  '  println("up 32 read ${read} sum ${squares}");',
  "  0",
  "}",
].join("\n");

describe("rho run: the built-in host WebGPU devices", () => {
  it("the round trip runs through the recorded fixtures with no debugging output: the replay answers exactly", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--webgpu-transcripts", FIXTURES, join(dir, "prog.rho"));
      assert.equal(result.status, 0, result.stderr);
      // The recorded session: the eight-word write out, the whole 32-byte
      // mapped read back, the squares summing to 204 — the recorded
      // dispatch's bytes, byte-exact per element.
      assert.equal(result.stdout, "up 32 read 32 sum 204\n");
    }));

  it("without --webgpu-transcripts the farm is empty: the create refuses with no-such-adapter and the module still runs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", join(dir, "prog.rho"));
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "create refused: no such adapter\n");
    }));

  it("a module that never creates a device carries no rho_webgpu import (the plain run is untouched)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "plain.rho"), 'fn main() -> i32 {\n  println("plain");\n  0\n}\n');
      const result = rho("run", join(dir, "plain.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "plain\n");
      const built = rho("build", join(dir, "plain.rho"), "-o", join(dir, "plain.wasm"));
      assert.equal(built.status, 0, built.stderr);
      const mod = new WebAssembly.Module(readFileSync(join(dir, "plain.wasm")));
      const names = WebAssembly.Module.imports(mod).map((imp) => `${imp.module}.${imp.name}`);
      assert.ok(!names.some((name) => name.startsWith("rho_webgpu.")), `got ${names.join(", ")}`);
    }));

  it("a broken fixture is a clean usage refusal naming the file, before anything runs", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "fixtures"), { recursive: true });
      writeFileSync(join(dir, "fixtures", "bad.json"), '{"name": "x", "adapter": {}}');
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--webgpu-transcripts", join(dir, "fixtures"), join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: .*bad\.json: 'adapter\.vendor' must be a non-empty string/);
      assert.equal(result.stdout, "");
    }));

  it("a transcript directory that does not exist is the same clean error", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--webgpu-transcripts", join(dir, "absent"), join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: --webgpu-transcripts cannot read/);
    }));

  it("--extern rho_webgpu replaces the built-in group wholesale (a shim with no devices refuses every create)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      // The shim's whole law: every create refuses, whatever transcripts
      // the command names — the namespace was replaced, not merged.
      const ENOENT = -1;
      const EBADF = -3;
      const externs = {
        webgpuCreateHost: ENOENT,
        webgpuCloseHost: EBADF,
        webgpuErrPosHost: 0,
        webgpuIsLiveHost: 0,
        webgpuAdapterFieldHost: EBADF,
        webgpuAdapterLimitHost: EBADF,
        webgpuAdapterHasFeatureHost: EBADF,
        webgpuCreateBufferHost: EBADF,
        webgpuDestroyBufferHost: EBADF,
        webgpuCreateTextureHost: EBADF,
        webgpuDestroyTextureHost: EBADF,
        webgpuCreateShaderModuleHost: EBADF,
        webgpuCreateComputePipelineHost: EBADF,
        webgpuQueueWriteBufferHost: EBADF,
        webgpuCreateEncoderHost: EBADF,
        webgpuCopyBufferToBufferHost: EBADF,
        webgpuCopyBufferToTextureHost: EBADF,
        webgpuCopyTextureToBufferHost: EBADF,
        webgpuBeginComputePassHost: EBADF,
        webgpuSetPipelineHost: EBADF,
        webgpuDispatchWorkgroupsHost: EBADF,
        webgpuEndComputePassHost: EBADF,
        webgpuFinishEncoderHost: EBADF,
        webgpuQueueSubmitHost: EBADF,
        webgpuMapBufferHost: EBADF,
        webgpuGetMappedRangeHost: EBADF,
        webgpuUnmapHost: EBADF,
      };
      const shim = Object.entries(externs)
        .map(([name, ret]) => `export function ${name}() {\n  return ${ret};\n}`)
        .join("\n");
      writeFileSync(join(dir, "shim.mjs"), shim);
      const result = rho(
        "run",
        "--webgpu-transcripts",
        FIXTURES,
        "--extern",
        `rho_webgpu=${join(dir, "shim.mjs")}`,
        join(dir, "prog.rho"),
      );
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "create refused: no such adapter\n");
    }));

  it("rho test --webgpu-transcripts binds the same group: a webgpu pin suite runs green", () =>
    inScratch((dir) => {
      // A std/test suite pinning the round trip's shape, run by `rho test`.
      writeFileSync(
        join(dir, "webgpu.test.rho"),
        [
          'import "web/webgpu";',
          'import "std/test";',
          "",
          "fn main() -> i32 {",
          "  let mut s = test.suiteNew();",
          '  let dev = match webgpu.new(webgpu.settings("webgpu.replay-gauss")) {',
          "    Result.Ok(d) => d,",
          "    Result.Err(e) => {",
          '      println("refused ${webgpu.errMsg(e)}");',
          "      return 1;",
          "    },",
          "  };",
          '  s = test.isTrue(s, "create", dev.isLive());',
          "  let empty = match dev.createBuffer(8i64, webgpu.STORAGE) {",
          "    Result.Err(e) => webgpu.errMsg(e),",
          '    Result.Ok(_) => "created",',
          "  };",
          '  s = test.eqStr(s, "mismatch before its command", empty, "replay mismatch");',
          "  println(s.report());",
          "  test.exitCode(s)",
          "}",
        ].join("\n"),
      );
      const result = rho("test", "--webgpu-transcripts", FIXTURES, "-q", join(dir, "webgpu.test.rho"));
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /1 passed, 0 failed/);
    }));

  it("--wasmtime refuses a webgpu-reading module up front, naming the pairs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--wasmtime", join(dir, "prog.rho"));
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /error: module '.*' imports the host WebGPU devices \(rho_webgpu\.webgpu\.webgpuCreateHost/,
      );
      assert.match(result.stderr, /drop --wasmtime to run with the built-in WebGPU devices/);
    }));

  it("--webgpu-transcripts beside --wasmtime is the flag refusal, the --extern precedent", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--wasmtime", "--webgpu-transcripts", FIXTURES, join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(
        result.stderr,
        /error: --webgpu-transcripts applies to the in-process engine only/,
      );
    }));
});
