/**
 * Black-box tests of `rho run`'s built-in host WebGL contexts: the
 * `rho_webgl` replay group std/webgl wraps, bound on every run — the empty
 * recorded farm by default (every create refuses with the no-such-context
 * condition, and the module still instantiates), `--webgl-transcripts
 * <dir>` naming the fixture directory the group replays (the round trip
 * runs through the real CLI with recorded bytes and exact
 * timing-independent answers), `--extern rho_webgl=<module.mjs>`
 * replacing the group wholesale like any other namespace, a broken fixture
 * a clean exit-1 error naming the file, and `--wasmtime` refusing a webgl
 * module up front. A module that never creates a context carries no
 * rho_webgl import: its run is untouched.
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
const FIXTURES = join(ROOT, "packages", "std", "tests", "fixtures", "webgl");

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stderr ? proc.stdout : proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-webgl-"));
  declareWorkspace(dir, ["web"]);
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The round-trip program: the pipeline built, the draw made, the pinned frame read back. */
const ROUNDTRIP = [
  'import "web/webgl";',
  "",
  "fn main() -> i32 {",
  '  let ctx = match webgl.new(webgl.settings("webgl.replay-tri", 8, 8)) {',
  "    Result.Err(e) => {",
  '      println("create refused: ${webgl.errMsg(e)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(c) => c,",
  "  };",
  "  let v = match ctx.createShader(webgl.ShaderKind.Vertex) {",
  "    Result.Err(_) => {",
  '      println("shader refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(s) => s,",
  "  };",
  '  let _ = ctx.shaderSource(v, "attribute vec2 a_pos; void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }");',
  "  let _ = ctx.compileShader(v);",
  "  let _ = ctx.shaderStatus(v);",
  "  let f = match ctx.createShader(webgl.ShaderKind.Fragment) {",
  "    Result.Err(_) => {",
  '      println("fragment refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(s) => s,",
  "  };",
  '  let _ = ctx.shaderSource(f, "precision mediump float; uniform float u_tint; void main() { gl_FragColor = vec4(1.0, 0.0, 0.0, u_tint); }");',
  "  let _ = ctx.compileShader(f);",
  "  let _ = ctx.shaderStatus(f);",
  "  let p = match ctx.createProgram() {",
  "    Result.Err(_) => {",
  '      println("program refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(prog) => prog,",
  "  };",
  "  let _ = ctx.attachShader(p, v);",
  "  let _ = ctx.attachShader(p, f);",
  "  let _ = ctx.linkProgram(p);",
  "  let _ = ctx.programStatus(p);",
  "  let _ = ctx.useProgram(p);",
  '  let loc = match ctx.attribLocation(p, "a_pos") {',
  "    Result.Err(_) => {",
  '      println("location refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(l) => l,",
  "  };",
  '  let u = match ctx.uniformLocation(p, "u_tint") {',
  "    Result.Err(_) => {",
  '      println("uniform location refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(l) => l,",
  "  };",
  "  let b = match ctx.createBuffer() {",
  "    Result.Err(_) => {",
  '      println("buffer refused");',
  "      return 1;",
  "    },",
  "    Result.Ok(buf) => buf,",
  "  };",
  "  let _ = ctx.bindBuffer(webgl.ARRAY_BUFFER, b);",
  "  let up = match ctx.bufferData(webgl.ARRAY_BUFFER, webgl.f32Bytes([0.0, 1.0, -1.0, -1.0, 1.0, -1.0])) {",
  "    Result.Err(we) => {",
  '      println("upload refused: ${webgl.errMsg(we)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(n) => n,",
  "  };",
  "  let _ = ctx.enable(webgl.DEPTH_TEST);",
  "  let _ = ctx.vertexAttribPointer(loc, 2, webgl.FLOAT, false, 0, 0);",
  "  let _ = ctx.uniform1f(u, 1.0);",
  "  let _ = ctx.viewport(0, 0, 8, 8);",
  "  let _ = ctx.clearColor(0.0, 0.0, 0.0, 1.0);",
  "  let _ = ctx.clear(webgl.COLOR_BUFFER_BIT);",
  "  let _ = ctx.drawArrays(webgl.TRIANGLES, 0, 3);",
  "  let mut frame = Bytes.new(webgl.pixelsLen(8, 8), 0);",
  "  let read = match ctx.readPixels(0, 0, 8, 8, frame) {",
  "    Result.Err(re) => {",
  '      println("read refused: ${webgl.errMsg(re)}");',
  "      return 1;",
  "    },",
  "    Result.Ok(n) => n,",
  "  };",
  "  let mut red = 0;",
  "  let mut i = 0;",
  "  while i < 64 {",
  "    if webgl.pixelR(frame, i) == 255 {",
  "      red += 1;",
  "    }",
  "    i += 1;",
  "  }",
  '  println("up ${up} read ${read} red ${red}");',
  "  0",
  "}",
].join("\n");

describe("rho run: the built-in host WebGL contexts", () => {
  it("the round trip runs through the recorded fixtures with no debugging output: the replay answers exactly", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--webgl-transcripts", FIXTURES, join(dir, "prog.rho"));
      assert.equal(result.status, 0, result.stderr);
      // The recorded session: the six-float vertex store's 24 bytes out,
      // the whole 8x8 RGBA frame back, the triangle's 36 red pixels.
      assert.equal(result.stdout, "up 24 read 256 red 36\n");
    }));

  it("without --webgl-transcripts the farm is empty: the create refuses with no-such-context and the module still runs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", join(dir, "prog.rho"));
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "create refused: no such context\n");
    }));

  it("a module that never creates a context carries no rho_webgl import (the plain run is untouched)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "plain.rho"), 'fn main() -> i32 {\n  println("plain");\n  0\n}\n');
      const result = rho("run", join(dir, "plain.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "plain\n");
      const built = rho("build", join(dir, "plain.rho"), "-o", join(dir, "plain.wasm"));
      assert.equal(built.status, 0, built.stderr);
      const mod = new WebAssembly.Module(readFileSync(join(dir, "plain.wasm")));
      const names = WebAssembly.Module.imports(mod).map((imp) => `${imp.module}.${imp.name}`);
      assert.ok(!names.some((name) => name.startsWith("rho_webgl.")), `got ${names.join(", ")}`);
    }));

  it("a broken fixture is a clean usage refusal naming the file, before anything runs", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "fixtures"), { recursive: true });
      writeFileSync(join(dir, "fixtures", "bad.json"), '{"name": "x", "width": 8, "height": 8}');
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--webgl-transcripts", join(dir, "fixtures"), join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: .*bad\.json: 'calls' must be an array/);
      assert.equal(result.stdout, "");
    }));

  it("a transcript directory that does not exist is the same clean error", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--webgl-transcripts", join(dir, "absent"), join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: --webgl-transcripts cannot read/);
    }));

  it("--extern rho_webgl replaces the built-in group wholesale (a shim with no contexts refuses every create)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      // The shim's whole law: every create refuses, whatever transcripts
      // the command names — the namespace was replaced, not merged.
      const ENOENT = -1;
      const EBADF = -3;
      const externs = {
        webglCreateHost: ENOENT,
        webglCloseHost: EBADF,
        webglErrPosHost: 0,
        webglIsLiveHost: 0,
        webglCreateShaderHost: EBADF,
        webglDeleteShaderHost: EBADF,
        webglShaderSourceHost: EBADF,
        webglCompileShaderHost: EBADF,
        webglShaderStatusHost: EBADF,
        webglCreateProgramHost: EBADF,
        webglDeleteProgramHost: EBADF,
        webglAttachShaderHost: EBADF,
        webglLinkProgramHost: EBADF,
        webglProgramStatusHost: EBADF,
        webglUseProgramHost: EBADF,
        webglAttribLocationHost: EBADF,
        webglUniformLocationHost: EBADF,
        webglCreateBufferHost: EBADF,
        webglDeleteBufferHost: EBADF,
        webglBindBufferHost: EBADF,
        webglBufferDataHost: EBADF,
        webglEnableHost: EBADF,
        webglVertexAttribPointerHost: EBADF,
        webglViewportHost: EBADF,
        webglClearColorHost: EBADF,
        webglClearHost: EBADF,
        webglDrawArraysHost: EBADF,
        webglDrawElementsHost: EBADF,
        webglUniform1fHost: EBADF,
        webglUniform2fHost: EBADF,
        webglUniform3fHost: EBADF,
        webglUniform4fHost: EBADF,
        webglCreateTextureHost: EBADF,
        webglDeleteTextureHost: EBADF,
        webglBindTextureHost: EBADF,
        webglTexImage2DHost: EBADF,
        webglReadPixelsHost: EBADF,
        webglGetIntsHost: EBADF,
        webglGetFloatsHost: EBADF,
      };
      const shim = Object.entries(externs)
        .map(([name, ret]) => `export function ${name}() {\n  return ${ret};\n}`)
        .join("\n");
      writeFileSync(join(dir, "shim.mjs"), shim);
      const result = rho(
        "run",
        "--webgl-transcripts",
        FIXTURES,
        "--extern",
        `rho_webgl=${join(dir, "shim.mjs")}`,
        join(dir, "prog.rho"),
      );
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "create refused: no such context\n");
    }));

  it("rho test --webgl-transcripts binds the same group: a webgl pin suite runs green", () =>
    inScratch((dir) => {
      // A std/test suite pinning the round trip's shape, run by `rho test`.
      writeFileSync(
        join(dir, "webgl.test.rho"),
        [
          'import "web/webgl";',
          'import "std/test";',
          "",
          "fn main() -> i32 {",
          "  let mut s = test.suiteNew();",
          '  let ctx = match webgl.new(webgl.settings("webgl.replay-tri", 8, 8)) {',
          "    Result.Ok(c) => c,",
          "    Result.Err(e) => {",
          '      println("refused ${webgl.errMsg(e)}");',
          "      return 1;",
          "    },",
          "  };",
          '  s = test.isTrue(s, "create", ctx.isLive());',
          "  let empty = match ctx.getFloats(webgl.COLOR_CLEAR_VALUE, 4) {",
          "    Result.Err(e) => webgl.errMsg(e),",
          "    Result.Ok(_) => \"created\",",
          "  };",
          '  s = test.eqStr(s, "mismatch before its command", empty, "replay mismatch");',
          "  println(s.report());",
          "  test.exitCode(s)",
          "}",
        ].join("\n"),
      );
      const result = rho("test", "--webgl-transcripts", FIXTURES, "-q", join(dir, "webgl.test.rho"));
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /1 passed, 0 failed/);
    }));

  it("--wasmtime refuses a webgl-reading module up front, naming the pairs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--wasmtime", join(dir, "prog.rho"));
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /error: module '.*' imports the host replay contexts \(rho_webgl\.webgl\.webglCreateHost/,
      );
      assert.match(result.stderr, /drop --wasmtime to run with the built-in replay contexts/);
    }));

  it("--webgl-transcripts beside --wasmtime is the flag refusal, the --extern precedent", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), ROUNDTRIP);
      const result = rho("run", "--wasmtime", "--webgl-transcripts", FIXTURES, join(dir, "prog.rho"));
      assert.equal(result.status, 2);
      assert.match(
        result.stderr,
        /error: --webgl-transcripts applies to the in-process engine only/,
      );
    }));
});
