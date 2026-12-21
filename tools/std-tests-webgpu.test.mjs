// the recorded-device unit: web/webgpu (the replay group and its
// transcript format) — the driver laws, the import section, the empty
// farm's no-such-adapter law, the parser's refusals, the fixture
// generator's freshness, and the host-side lifetime count. Split from the
// other std tests because the group binds recorded data (the fixtures
// under std/tests/fixtures/webgpu), the one thing the canvas/audio groups
// need no directory for — the same split std/serial's leg took.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  compileProject,
  instantiateRho,
  parseWebgpuTranscript,
  rhoWebgpuGroupFor,
  replayDeviceMakerForWebgpu,
} from "../packages/compiler/dist/src/index.js";
import { gatedDescribe, root, testsDir } from "./std-test-shared.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { resolverTarget } from "./import-resolver.mjs";
import { generateFixtures } from "./generators/webgpu-fixtures.mjs";

const FIXTURES = join(root, "std", "tests", "fixtures", "webgpu");

/** The fixture directory's transcripts, parsed (the driver's own farm). */
function loadTranscripts() {
  return readdirSync(FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseWebgpuTranscript(readFileSync(join(FIXTURES, name), "utf8"));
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
 * The counting device maker: the replay farm, reporting what the pools
 * built and released — the devices (the maker's own answer and close) and
 * the resources (each device's creates, its explicit destroys, its
 * submitted encodings, and the live remainder the close released
 * wholesale).
 */
function countingWebgpuGroup(wasm, transcripts) {
  let devices = 0;
  let closedDevices = 0;
  let created = 0;
  let destroyed = 0;
  let submitted = 0;
  let releasedAtClose = 0;
  const inner = replayDeviceMakerForWebgpu(transcripts);
  const binding = rhoWebgpuGroupFor(wasm, (name) => {
    const device = inner(name);
    if (device === undefined) return undefined;
    devices += 1;
    for (const method of ["createBuffer", "createTexture", "createShaderModule", "createComputePipeline", "createEncoder"]) {
      const bare = device[method].bind(device);
      device[method] = (...args) => {
        const r = bare(...args);
        if (r > 0) created += 1;
        return r;
      };
    }
    for (const method of ["destroyBuffer", "destroyTexture"]) {
      const bare = device[method].bind(device);
      device[method] = (id) => {
        const r = bare(id);
        if (r === 0) destroyed += 1;
        return r;
      };
    }
    const bareSubmit = device.queueSubmit.bind(device);
    device.queueSubmit = (cb) => {
      const r = bareSubmit(cb);
      if (r === 0) submitted += 1;
      return r;
    };
    const bareClose = device.close.bind(device);
    device.close = () => {
      closedDevices += 1;
      releasedAtClose += device.liveResources();
      bareClose();
    };
    return device;
  });
  return {
    binding,
    counts: () => ({ devices, closedDevices, created, destroyed, submitted, releasedAtClose }),
  };
}

gatedDescribe("std/webgpu", () => {
  it("runs the driver laws under the built-in replay group, leak-free, with every device and resource released", async () => {
    const wasm = compileDriver("webgpu_api.rho");
    const { binding, counts } = countingWebgpuGroup(wasm, loadTranscripts());
    assert.ok(binding !== undefined, "the webgpu driver declares the rho_webgpu imports");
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
      "absent no such adapter at 0",
      "facts vendor rho-replay arch recorded device rho-replay-gpu-1 desc the recorded adapter — no GPU behind it",
      "limits 268435456 134217728 65535",
      "features true true",
      "busy device exists already at 0",
      "mismatch replay mismatch at 0",
      "wrongbytes replay mismatch at 1",
      "re-begin invalid state at 8",
      "nopipeline invalid state at 8",
      "bigdispatch invalid argument at 9",
      "finish-open invalid state at 10",
      "re-end invalid state at 11",
      "re-map invalid state at 14",
      "mapusage invalid argument at 14",
      "read 32 squares 1 4 9 16 25 36 49 64",
      "clip invalid argument at 14",
      "range-unmapped invalid state at 14",
      "re-unmap invalid state at 14",
      "bigbuf invalid argument at 14",
      "zerobuf invalid argument at 14",
      "badusage invalid argument at 14",
      "writeleave invalid argument at 14",
      "resubmit handle not live at 14",
      "destroyed",
      "use-after-destroy handle not live at 14",
      "re-destroy handle not live at 14",
      "closed",
      "isLive false",
      "re-close handle not live at 14",
      "after-close handle not live at 14",
      "dead-out handle not live at 9",
      "extent invalid argument at 5",
      "align invalid argument at 5",
      "bpr invalid argument at 5",
      "rpi invalid argument at 5",
      "offset invalid argument at 5",
      "copy read 552 first 3 5 11 255 last 206 68 132 255 pad 0",
      "copy closed",
      "reopen read 32 squares 1 4 9 16 25 36 49 64",
      "",
    ]);
    // The lifetime law from the host side: four devices built and four
    // closed, and every resource the pools held released with them. The
    // four: the gauss session's named create, the copy session's, the
    // helper's mid-session drop, and the gauss session's re-arm. The
    // twenty-two resources: 6 (three buffers, one module, one pipeline,
    // one encoder) per gauss pass and the helper's, 4 (two buffers, one
    // texture, one encoder) for the copy session — and the balance closes
    // exactly, whichever order a value's drop hook and its device's close
    // release in: explicit destroys, submitted encodings retired at their
    // submits, and the closes' wholesale remainders sum to the created.
    assert.deepEqual(counts(), { devices: 4, closedDevices: 4, created: 22, destroyed: 7, submitted: 3, releasedAtClose: 12 });
    const { created, destroyed, submitted, releasedAtClose } = counts();
    assert.equal(created, destroyed + submitted + releasedAtClose, "the resource balance must close");
  });

  it("a webgpu module declares the twenty-seven externs under the qualified field spellings", async () => {
    const wasm = compileDriver("webgpu_api.rho");
    const mod = await WebAssembly.compile(wasm);
    const webgpuPairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_webgpu")
      .map((imp) => imp.name)
      .sort();
    // The driver's whole law table reaches all twenty-seven — the destroys
    // ride the explicit release and the drop hooks, the stream calls the
    // session's commands, the map calls the state beside it.
    assert.equal(webgpuPairs.length, 27, "the driver reaches all twenty-seven rho_webgpu externs");
    assert.deepEqual(webgpuPairs, [
      "webgpu.webgpuAdapterFieldHost",
      "webgpu.webgpuAdapterHasFeatureHost",
      "webgpu.webgpuAdapterLimitHost",
      "webgpu.webgpuBeginComputePassHost",
      "webgpu.webgpuCloseHost",
      "webgpu.webgpuCopyBufferToBufferHost",
      "webgpu.webgpuCopyBufferToTextureHost",
      "webgpu.webgpuCopyTextureToBufferHost",
      "webgpu.webgpuCreateBufferHost",
      "webgpu.webgpuCreateComputePipelineHost",
      "webgpu.webgpuCreateEncoderHost",
      "webgpu.webgpuCreateHost",
      "webgpu.webgpuCreateShaderModuleHost",
      "webgpu.webgpuCreateTextureHost",
      "webgpu.webgpuDestroyBufferHost",
      "webgpu.webgpuDestroyTextureHost",
      "webgpu.webgpuDispatchWorkgroupsHost",
      "webgpu.webgpuEndComputePassHost",
      "webgpu.webgpuErrPosHost",
      "webgpu.webgpuFinishEncoderHost",
      "webgpu.webgpuGetMappedRangeHost",
      "webgpu.webgpuIsLiveHost",
      "webgpu.webgpuMapBufferHost",
      "webgpu.webgpuQueueSubmitHost",
      "webgpu.webgpuQueueWriteBufferHost",
      "webgpu.webgpuSetPipelineHost",
      "webgpu.webgpuUnmapHost",
    ]);
  });

  it("rhoWebgpuGroupFor answers undefined for a module that declares no rho_webgpu import", async () => {
    const project = compileProject('fn main() -> i32 { println("plain"); 0 }', {
      path: join(testsDir, "plain.rho"),
    });
    assert.equal(project.result.ok, true);
    assert.equal(rhoWebgpuGroupFor(project.result.wasm), undefined);
  });

  it("the empty farm answers every create with the no-such-adapter condition, leak-free", async () => {
    // The default binding's law: a host with no recordings still
    // instantiates a webgpu module, and the refusal names the condition —
    // never a missing import.
    const source = [
      'import "web/webgpu";',
      "",
      "fn main() -> i32 {",
      '  match webgpu.new(webgpu.settings("webgpu.anything")) {',
      "    Result.Err(e) => {",
      '    println("refused ${webgpu.errMsg(e)} at ${webgpu.errPos(e)}");',
      "    },",
      "    Result.Ok(_) => {",
      '    println("created");',
      "    },",
      "  }",
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(source, {
      path: join(testsDir, "webgpu_empty.rho"),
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
    const binding = rhoWebgpuGroupFor(project.result.wasm);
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
    assert.equal(stdout.text, "refused no such adapter at 0\n");
  });

  it("the transcript parser refuses the broken fixtures, naming the file's own reason", () => {
    const refusals = [
      ["not json at all", "not JSON"],
      ["{}", "'name' must be a non-empty string"],
      ['{"name": ""}', "'name' must be a non-empty string"],
      ['{"name": "x"}', "'adapter' must be an object"],
      ['{"name": "x", "adapter": {}}', "'adapter.vendor' must be a non-empty string"],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s"}}',
        "'adapter.limits' must be an object",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}}}',
        "'adapter.features' must be an array",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": ["no-such-feature"]}}',
        "must name a feature the group answers",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}}',
        "'commands' must be an array",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{}]}',
        "command 0 'command' must be a string",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "destroyBuffer", "args": [1]}]}',
        "'destroyBuffer' must name a stream command the rho_webgpu group answers (destroys and mapped reads are ownership and state, not the stream)",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer"}]}',
        "'args' must carry 2 numbers for 'createBuffer'",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [true, 1]}]}',
        "args[0] must be a finite number",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [4.5, 1]}]}',
        "args[0] must be an integer",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [101, 1]}]}',
        "args[0] must be an integer in 1..100 (the recorded adapter's own limit)",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [8, 1]}]}',
        "'ret' must be a positive resource id",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [8, 1], "ret": 1}, {"command": "createBuffer", "args": [8, 1], "ret": 1}]}',
        "'ret' answers buffer 1, which the recording has live already",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [8, 1], "ret": 1}, {"command": "queueWriteBuffer", "args": [1, 0], "data": "0"}]}',
        "'data' must be hexadecimal bytes",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [8, 1], "ret": 1}, {"command": "queueWriteBuffer", "args": [1, 0], "data": ""}]}',
        "'data' must not be empty",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [8, 1], "ret": 1}, {"command": "queueWriteBuffer", "args": [1, 4], "data": "000000000000000000"}]}',
        "past buffer 1's recorded size 8",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createShaderModule", "src": "@x", "ret": 1}, {"command": "createComputePipeline", "args": [2], "ret": 2}]}',
        "args[0] names module 2, which the recording has not issued",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [8, 1], "ret": 1}, {"command": "dispatchWorkgroups", "args": [1, 1, 1], "outputs": {}}]}',
        "'outputs' must name at least one buffer",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [8, 1], "ret": 1}, {"command": "dispatchWorkgroups", "args": [1, 1, 1], "outputs": {"9": "00000000"}}]}',
        "'outputs' names buffer 9, which the recording has not issued",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [8, 129], "ret": 1}, {"command": "dispatchWorkgroups", "args": [1, 1, 1], "outputs": {"1": "000000000000000000000000"}}]}',
        "'outputs[1]' carries 12 bytes, past the buffer's recorded size 8",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [8, 129], "ret": 1}, {"command": "dispatchWorkgroups", "args": [1, 1, 1], "outputs": {"1": "0000"}}]}',
        "'outputs[1]' must carry a whole number of 4-byte words",
      ],
      [
        '{"name": "x", "adapter": {"vendor": "v", "architecture": "a", "device": "d", "description": "s", "limits": {"maxBufferSize": 100, "maxStorageBufferBindingSize": 50, "maxComputeWorkgroupsPerDimension": 10}, "features": []}, "commands": [{"command": "createBuffer", "args": [8, 1], "ret": 1}, {"command": "dispatchWorkgroups", "args": [1, 1, 1], "outputs": {"1": "00000000"}}]}',
        "'outputs' names buffer 1, whose recorded usage carries no storage bit",
      ],
    ];
    for (const [text, needle] of refusals) {
      const parsed = parseWebgpuTranscript(text);
      assert.equal(parsed.ok, false, `expected a refusal for ${text}`);
      if (!parsed.ok) {
        assert.ok(
          parsed.error.includes(needle),
          `the refusal for ${text} names '${parsed.error}', want it to carry '${needle}'`,
        );
      }
    }
    // The honest shapes: whitespace between hex pairs, the empty feature
    // set, a submit marker whose count the session carried.
    const adapter = {
      vendor: "v",
      architecture: "a",
      device: "d",
      description: "s",
      limits: { maxBufferSize: 100, maxStorageBufferBindingSize: 50, maxComputeWorkgroupsPerDimension: 10 },
    };
    const parsed = parseWebgpuTranscript(
      JSON.stringify({
        name: "x",
        adapter: { ...adapter, features: [] },
        commands: [
          { command: "createBuffer", args: [8, 129], ret: 1 },
          { command: "dispatchWorkgroups", args: [1, 1, 1], outputs: { 1: "00 00 00 00" } },
          { command: "createEncoder", ret: 2 },
          { command: "finish" },
          { command: "submit", args: [0] },
        ],
      }),
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.transcript.name, "x");
      assert.equal(parsed.transcript.maxBufferSize, 100);
      assert.deepEqual([...parsed.transcript.features], []);
      assert.equal(parsed.transcript.commands.length, 5);
      assert.equal(parsed.transcript.commands[0].ret, 1);
      assert.equal(parsed.transcript.commands[1].outputs.get(1).length, 4);
    }
  });

  it("the fixture generator's committed output is fresh: the fixtures equal its bytes", async () => {
    // The freshness law: the committed fixtures under std/tests/fixtures/
    // webgpu are this generator's output byte for byte — the bytes built
    // through the unit's own encoders, never drifted from them.
    const scratch = mkdtempSync(join(tmpdir(), "webgpu-fresh-"));
    try {
      const written = await generateFixtures(scratch);
      assert.deepEqual(
        written.map((p) => p.split("/").pop()),
        ["replay-gauss.json", "replay-copy.json"],
      );
      for (const name of ["replay-gauss.json", "replay-copy.json"]) {
        assert.equal(
          readFileSync(join(scratch, name), "utf8"),
          readFileSync(join(FIXTURES, name), "utf8"),
          `the committed ${name} drifted from its generator`,
        );
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
