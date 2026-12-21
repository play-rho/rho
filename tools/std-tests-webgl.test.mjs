// the recorded-context unit: std/webgl (the replay group and its
// transcript format) — the driver laws, the import section, the empty
// farm's no-such-context law, the parser's refusals, and the host-side
// lifetime count. Split from the other std tests because the group binds
// recorded data (the fixtures under std/tests/fixtures/webgl), the one
// thing the canvas/audio groups need no directory for — the same split
// std/serial's leg took.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  compileProject,
  instantiateRho,
  parseWebglTranscript,
  rhoWebglGroupFor,
  replayContextMaker,
} from "../packages/compiler/dist/src/index.js";
import { gatedDescribe, root, testsDir } from "./std-test-shared.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { resolverTarget } from "./import-resolver.mjs";

const FIXTURES = join(testsDir, "fixtures", "webgl");

/** The fixture directory's transcripts, parsed (the driver's own farm). */
function loadTranscripts() {
  return readdirSync(FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseWebglTranscript(readFileSync(join(FIXTURES, name), "utf8"));
      assert.equal(parsed.ok, true, `fixture ${name} must parse: ${parsed.ok ? "" : parsed.error}`);
      return parsed.transcript;
    });
}

/** Compile a std driver under the std tests' resolver (extension-less siblings included). */
function compileDriver(name) {
  const source = readFileSync(join(testsDir, name), "utf8");
  const project = compileProject(source, {
    path: join(testsDir, name),
    scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
    resolve: (p, importingFile) => {
      try {
        return readFileSync(resolverTarget(p, importingFile), "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  return project.result.wasm;
}

/**
 * The counting context maker: the replay farm, reporting what the pool
 * built and released — the contexts (the maker's own answer and close) and
 * the resources (each context's creates, its explicit deletes, and the
 * live remainder the close released wholesale).
 */
function countingWebglGroup(wasm, transcripts) {
  let contexts = 0;
  let closedContexts = 0;
  let created = 0;
  let deleted = 0;
  const inner = replayContextMaker(transcripts);
  const binding = rhoWebglGroupFor(wasm, (name) => {
    const context = inner(name);
    if (context === undefined) return undefined;
    contexts += 1;
    const bareCreateShader = context.createShader.bind(context);
    context.createShader = (kind) => {
      const r = bareCreateShader(kind);
      if (r > 0) created += 1;
      return r;
    };
    const bareCreateProgram = context.createProgram.bind(context);
    context.createProgram = () => {
      const r = bareCreateProgram();
      if (r > 0) created += 1;
      return r;
    };
    const bareCreateBuffer = context.createBuffer.bind(context);
    context.createBuffer = () => {
      const r = bareCreateBuffer();
      if (r > 0) created += 1;
      return r;
    };
    const bareCreateTexture = context.createTexture.bind(context);
    context.createTexture = () => {
      const r = bareCreateTexture();
      if (r > 0) created += 1;
      return r;
    };
    const bareDeleteShader = context.deleteShader.bind(context);
    context.deleteShader = (id) => {
      const r = bareDeleteShader(id);
      if (r === 0) deleted += 1;
      return r;
    };
    const bareDeleteProgram = context.deleteProgram.bind(context);
    context.deleteProgram = (id) => {
      const r = bareDeleteProgram(id);
      if (r === 0) deleted += 1;
      return r;
    };
    const bareDeleteBuffer = context.deleteBuffer.bind(context);
    context.deleteBuffer = (id) => {
      const r = bareDeleteBuffer(id);
      if (r === 0) deleted += 1;
      return r;
    };
    const bareDeleteTexture = context.deleteTexture.bind(context);
    context.deleteTexture = (id) => {
      const r = bareDeleteTexture(id);
      if (r === 0) deleted += 1;
      return r;
    };
    const bareClose = context.close.bind(context);
    context.close = () => {
      closedContexts += 1;
      deleted += context.liveResources();
      bareClose();
    };
    return context;
  });
  return {
    binding,
    counts: () => ({ contexts, closedContexts, created, deleted }),
  };
}

gatedDescribe("std/webgl", () => {
  it("runs the driver laws under the built-in replay group, leak-free, with every context and resource released", async () => {
    const wasm = compileDriver("webgl_api.rho");
    const { binding, counts } = countingWebglGroup(wasm, loadTranscripts());
    assert.ok(binding !== undefined, "the webgl driver declares the rho_webgl imports");
    const stdout = { text: "" };
    const instance = await instantiateRho(
      wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      },
      undefined,
      { imports: binding.imports },
    );
    binding.attach(instance);
    instance.exports.main();
    assert.equal(instance.exports.__rho_live_objects(), 0, "the driver must end leak-free");
    assert.deepEqual(stdout.text.split("\n"), [
      "badsize invalid argument at 0",
      "absent no such context at 0",
      "sizemismatch invalid argument at 0",
      "busy context exists already at 0",
      "mismatch replay mismatch at 0",
      "read 256 red 36",
      "clip invalid argument at 27",
      "clear-a 1.0 vp-w 8",
      "deleted",
      "use-after-delete handle not live at 29",
      "re-delete handle not live at 29",
      "closed",
      "isLive false",
      "re-close handle not live at 29",
      "after-close handle not live at 29",
      "reopen read 256 red 36",
      "quad up 32 iup 12 tup 16 read 64 green 16",
      // The byte helpers' edge laws (the stdedge8 round): the word
      // encoder at the sign boundaries (0, -1, i32.MAX, i32.MIN in
      // little-endian), the pixel readers' bytes 2 and 3, and their
      // total answers past the buffer and for a negative index.
      "i32b=00000000ffffffffffffff7f00000080",
      "px b=30,70 a=40,80 past=0,0 neg=0,0",
      "",
    ]);
    // The lifetime law from the host side: five contexts built and five
    // closed, and every resource the pools held released with them. The
    // five: the size-mismatched create (the maker's context the group
    // releases the same instant — the settings-mismatch law serial's pins
    // caught, riding the same close), the tri session's named create, the
    // quad's, the helper's mid-draw drop, and the tri session's re-arm.
    // The fifteen resources: 4 (two shaders, one program, one buffer) per
    // tri pass, 6 (two shaders, one program, two buffers, one texture) for
    // the quad, 1 for the helper's drop; the explicit buffer delete
    // released one, and the closes released the remainders wholesale.
    assert.deepEqual(counts(), { contexts: 5, closedContexts: 5, created: 15, deleted: 15 });
  });

  it("a webgl module declares the thirty-nine externs under the qualified field spellings", async () => {
    const wasm = compileDriver("webgl_api.rho");
    const mod = await WebAssembly.compile(wasm);
    const webglPairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_webgl")
      .map((imp) => imp.name)
      .sort();
    // The driver's whole law table reaches all thirty-nine — the deletes
    // ride the explicit release and the drop hooks, the stream calls the
    // pipeline and the reads.
    assert.equal(webglPairs.length, 39, "the driver reaches all thirty-nine rho_webgl externs");
    assert.deepEqual(webglPairs, [
      "webgl.webglAttachShaderHost",
      "webgl.webglAttribLocationHost",
      "webgl.webglBindBufferHost",
      "webgl.webglBindTextureHost",
      "webgl.webglBufferDataHost",
      "webgl.webglClearColorHost",
      "webgl.webglClearHost",
      "webgl.webglCloseHost",
      "webgl.webglCompileShaderHost",
      "webgl.webglCreateBufferHost",
      "webgl.webglCreateHost",
      "webgl.webglCreateProgramHost",
      "webgl.webglCreateShaderHost",
      "webgl.webglCreateTextureHost",
      "webgl.webglDeleteBufferHost",
      "webgl.webglDeleteProgramHost",
      "webgl.webglDeleteShaderHost",
      "webgl.webglDeleteTextureHost",
      "webgl.webglDrawArraysHost",
      "webgl.webglDrawElementsHost",
      "webgl.webglEnableHost",
      "webgl.webglErrPosHost",
      "webgl.webglGetFloatsHost",
      "webgl.webglGetIntsHost",
      "webgl.webglIsLiveHost",
      "webgl.webglLinkProgramHost",
      "webgl.webglProgramStatusHost",
      "webgl.webglReadPixelsHost",
      "webgl.webglShaderSourceHost",
      "webgl.webglShaderStatusHost",
      "webgl.webglTexImage2DHost",
      "webgl.webglUniform1fHost",
      "webgl.webglUniform2fHost",
      "webgl.webglUniform3fHost",
      "webgl.webglUniform4fHost",
      "webgl.webglUniformLocationHost",
      "webgl.webglUseProgramHost",
      "webgl.webglVertexAttribPointerHost",
      "webgl.webglViewportHost",
    ]);
  });

  it("rhoWebglGroupFor answers undefined for a module that declares no rho_webgl import", async () => {
    const project = compileProject('fn main() -> i32 { println("plain"); 0 }', {
      path: join(testsDir, "plain.rho"),
    });
    assert.equal(project.result.ok, true);
    assert.equal(rhoWebglGroupFor(project.result.wasm), undefined);
  });

  it("the empty farm answers every create with the no-such-context condition, leak-free", async () => {
    // The default binding's law: a host with no recordings still
    // instantiates a webgl module, and the refusal names the condition —
    // never a missing import.
    const source = [
      'import "web/webgl";',
      "",
      "fn main() -> i32 {",
      '  match webgl.new(webgl.settings("webgl.anything", 8, 8)) {',
      "    Result.Err(e) => {",
      '    println("refused ${webgl.errMsg(e)} at ${webgl.errPos(e)}");',
      "    },",
      "    Result.Ok(_) => {",
      '    println("created");',
      "    },",
      "  }",
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(source, {
      path: join(testsDir, "webgl_empty.rho"),
      resolve: (p, importingFile) => {
        const target = p.startsWith("/") ? p : join(dirname(importingFile), p);
        try {
          return readFileSync(target, "utf8");
        } catch {
          return null;
        }
      },
      scopes: [
        {
          dir: testsDir,
          dependencies: repoDependencyTable(),
        },
      ],
    });
    assert.equal(
      project.result.ok,
      true,
      project.result.diagnostics.map((d) => d.message).join("; "),
    );
    const binding = rhoWebglGroupFor(project.result.wasm);
    assert.ok(binding !== undefined);
    const stdout = { text: "" };
    const instance = await instantiateRho(
      project.result.wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      },
      undefined,
      { imports: binding.imports },
    );
    binding.attach(instance);
    instance.exports.main();
    assert.equal(instance.exports.__rho_live_objects(), 0);
    assert.equal(stdout.text, "refused no such context at 0\n");
  });

  it("the transcript parser refuses the broken fixtures, naming the file's own reason", () => {
    const refusals = [
      ["not json at all", "not JSON"],
      ["{}", "'name' must be a non-empty string"],
      ['{"name": ""}', "'name' must be a non-empty string"],
      ['{"name": "x"}', "'width' must be an integer in 1..16384"],
      ['{"name": "x", "width": 0, "height": 8}', "'width' must be an integer in 1..16384"],
      ['{"name": "x", "width": 8}', "'height' must be an integer in 1..16384"],
      ['{"name": "x", "width": 8, "height": 8}', "'calls' must be an array"],
      ['{"name": "x", "width": 8, "height": 8, "calls": [{}]}', "call 0 'call' must be a string"],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "deleteBuffer", "args": [1]}]}',
        "'deleteBuffer' must name a stream command the rho_webgl group answers (releases are ownership, not the stream)",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "createShader"}]}',
        "'args' must carry 1 number for 'createShader'",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "createShader", "args": [true]}]}',
        "args[0] must be a finite number",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "createShader", "args": [0.5]}]}',
        "args[0] must be an integer",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "shaderSource", "args": [1], "src": "v"}]}',
        "args[0] names shader 1, which the recording has not issued",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "shaderSource", "args": [1]}]}',
        "args[0] names shader 1, which the recording has not issued",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "createShader", "args": [35633], "ret": 1}, {"call": "shaderSource", "args": [1]}]}',
        "'src' must be a string",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "attribLocation", "args": [1], "ret": 0}]}',
        "args[0] names program 1, which the recording has not issued",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "createProgram", "ret": 1}, {"call": "attribLocation", "args": [1], "ret": 0}]}',
        "'name' must be a non-empty string",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "createShader", "args": [35633]}]}',
        "'ret' must be a positive resource id",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "createBuffer", "ret": 1}, {"call": "createBuffer", "ret": 1}]}',
        "'ret' answers buffer 1, which the recording has live already",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "shaderStatus", "args": [1], "ret": 2}]}',
        "args[0] names shader 1, which the recording has not issued",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "createShader", "args": [35633], "ret": 1}, {"call": "shaderStatus", "args": [1], "ret": 2}]}',
        "'ret' must be 0 or 1",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "bufferData", "args": [34962]}]}',
        "'data' must be hexadecimal bytes",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "bufferData", "args": [34962], "data": "0"}]}',
        "'data' must be hexadecimal bytes",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "bufferData", "args": [34962], "data": ""}]}',
        "'data' must not be empty",
      ],
      [
        '{"name": "x", "width": 8, "height": 8, "calls": [{"call": "getInts", "args": [2978], "data": "000000"}]}',
        "'data' must carry a whole number of 4-byte words",
      ],
      [
        '{"name": "x", "width": 4, "height": 4, "calls": [{"call": "texImage2D", "args": [3553, 2, 2], "data": "ff00ffff00ff00ff0000ffff"}]}',
        "'data' must carry 16 bytes for the 2x2 region (RGBA8, stride w*4)",
      ],
      [
        '{"name": "x", "width": 4, "height": 4, "calls": [{"call": "readPixels", "args": [0, 0, 2, 2], "data": "ff00ffff"}]}',
        "'data' must carry 16 bytes for the 2x2 region (RGBA8, stride w*4)",
      ],
    ];
    for (const [text, needle] of refusals) {
      const parsed = parseWebglTranscript(text);
      assert.equal(parsed.ok, false, `expected a refusal for ${text}`);
      if (!parsed.ok) {
        assert.ok(
          parsed.error.includes(needle),
          `the refusal for ${text} names '${parsed.error}', want it to carry '${needle}'`,
        );
      }
    }
    // The honest shapes: whitespace between hex pairs, float slots beside
    // integer slots, the unbind's 0 riding a resOrNone slot.
    const parsed = parseWebglTranscript(
      '{"name": "x", "width": 4, "height": 4, "calls": [{"call": "createShader", "args": [35633], "ret": 1}, {"call": "bindBuffer", "args": [34962, 0]}, {"call": "clearColor", "args": [0.0, 0.0, 0.0, 1.0]}, {"call": "uniform1f", "args": [0, 0.5]}]}',
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.transcript.name, "x");
      assert.equal(parsed.transcript.width, 4);
      assert.equal(parsed.transcript.height, 4);
      assert.equal(parsed.transcript.calls.length, 4);
      assert.deepEqual([...parsed.transcript.calls[0].args], [35633]);
      assert.equal(parsed.transcript.calls[0].ret, 1);
      assert.deepEqual([...parsed.transcript.calls[1].args], [34962, 0]);
      assert.equal(parsed.transcript.calls[2].data, undefined);
      assert.deepEqual([...parsed.transcript.calls[3].args], [0, 0.5]);
    }
  });

  it("the fixture recordings replay through a fresh context per create, streams re-armed", async () => {
    // The replay law's determinism: the same program shape twice — two
    // sequential creates of one name, the same pinned frame each time.
    const source = [
      'import "web/webgl";',
      "",
      "fn once() -> i32 {",
      '  let ctx = match webgl.new(webgl.settings("webgl.replay-tri", 8, 8)) {',
      "    Result.Ok(c) => c,",
      "    Result.Err(_) => return 0 - 1,",
      "  };",
      "  let v = match ctx.createShader(webgl.ShaderKind.Vertex) {",
      "    Result.Ok(s) => s,",
      "    Result.Err(_) => return 0 - 2,",
      "  };",
      '  let _ = ctx.shaderSource(v, "attribute vec2 a_pos; void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }");',
      "  let _ = ctx.compileShader(v);",
      "  match ctx.shaderStatus(v) {",
      "    Result.Ok(true) => {},",
      "    Result.Err(_) => return 0 - 3,",
      "    Result.Ok(false) => return 0 - 4,",
      "  }",
      "  let _ = ctx.getInts(webgl.VIEWPORT, 4);",
      "  0",
      "}",
      "",
      "fn main() -> i32 {",
      "  let first = once();",
      "  let second = once();",
      '  println("${first} ${second}");',
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(source, {
      path: join(testsDir, "webgl_twice.rho"),
      resolve: (p, importingFile) => {
        const target = p.startsWith("/") ? p : join(dirname(importingFile), p);
        try {
          return readFileSync(target, "utf8");
        } catch {
          return null;
        }
      },
      scopes: [
        {
          dir: testsDir,
          dependencies: repoDependencyTable(),
        },
      ],
    });
    assert.equal(
      project.result.ok,
      true,
      project.result.diagnostics.map((d) => d.message).join("; "),
    );
    const binding = rhoWebglGroupFor(project.result.wasm, replayContextMaker(loadTranscripts()));
    const stdout = { text: "" };
    const instance = await instantiateRho(
      project.result.wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      },
      undefined,
      { imports: binding.imports },
    );
    binding.attach(instance);
    instance.exports.main();
    assert.equal(instance.exports.__rho_live_objects(), 0);
    // Two creates, one context each, the same recorded answer both times —
    // and the drop hooks released both between the creates.
    assert.equal(stdout.text, "0 0\n");
  });
});
