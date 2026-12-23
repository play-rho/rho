// the recorded-encoder unit: std/webcodecs (the frames-and-encoders group
// and its transcript format) — the driver laws, the import section, the
// empty farm's no-such-encoder law, the parser's refusals, and the
// host-side lifetime count. Split from the other std tests because the
// encoders bind recorded data (the fixtures under
// std/tests/fixtures/webcodecs), the one thing the frames and pools need
// no directory for.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  compileProject,
  instantiateRho,
  parseWebcodecsTranscript,
  rhoWebcodecsGroupFor,
  replayEncoderMaker,
  RHO_WEBCODECS_NAMESPACE,
} from "../packages/compiler/dist/src/index.js";
import { gatedDescribe, root, testsDir } from "./std-test-shared.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { diskResolver } from "./import-resolver.mjs";

const FIXTURES = join(testsDir, "fixtures", "webcodecs");

/** The fixture directory's transcripts, parsed (the driver's own farm). */
function loadTranscripts() {
  return readdirSync(FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseWebcodecsTranscript(readFileSync(join(FIXTURES, name), "utf8"));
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
    resolve: diskResolver(),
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
 * The counting group: the replay farm, with every issued object (a frame,
 * a pool, an encoder) counted at its create and every release counted at
 * its close — the drop hooks' wholesale closes included (a pool drop
 * releases the frames the count still held).
 */
function countingWebcodecsGroup(wasm, transcripts) {
  let created = 0;
  let released = 0;
  const binding = rhoWebcodecsGroupFor(wasm, replayEncoderMaker(transcripts));
  const ns = binding.imports[RHO_WEBCODECS_NAMESPACE];
  // The ns table's keys are the DECLARED import names — the qualified
  // spellings (webcodecs.webcodecsFrameCreateHost) the wasm section
  // carries — so every wrap matches by the plain name's suffix.
  const keyOf = (name) => Object.keys(ns).find((k) => k === name || k.endsWith(`.${name}`));
  const wrapOnZero = (name, count) => {
    const key = keyOf(name);
    const inner = ns[key];
    ns[key] = (...args) => {
      const answer = inner(...args);
      if (answer === 0) count();
      return answer;
    };
  };
  const wrapCount = (name) => {
    const key = keyOf(name);
    const inner = ns[key];
    ns[key] = (...args) => {
      const answer = inner(...args);
      if (answer > 0) created += 1;
      return answer;
    };
  };
  const wrapRelease = (name) => {
    const key = keyOf(name);
    const inner = ns[key];
    ns[key] = (pool, frame) => {
      const before = inner(pool, frame);
      if (before >= 0) released += 1;
      return before;
    };
  };
  const wrapDrop = (name, counter) => {
    const key = keyOf(name);
    const inner = ns[key];
    ns[key] = (pool) => {
      const held = ns[counter](pool);
      const answer = inner(pool);
      if (answer === 0) released += 1 + held;
      return answer;
    };
  };
  wrapCount("webcodecsFrameCreateHost");
  wrapCount("webcodecsPoolCreateHost");
  wrapCount("webcodecsPoolAcquireHost");
  wrapCount("webcodecsEncoderCreateHost");
  wrapOnZero("webcodecsFrameCloseHost", () => released++);
  // A release that answers the new outstanding count: the count drops by
  // one — the released frame.
  wrapRelease("webcodecsPoolReleaseHost");
  wrapOnZero("webcodecsPoolCloseHost", () => released++);
  wrapOnZero("webcodecsEncoderCloseHost", () => released++);
  // A pool drop releases the pool and every frame its count still held.
  wrapDrop("webcodecsPoolDropHost", keyOf("webcodecsPoolCountHost"));
  return { binding, counts: () => ({ created, released }) };
}

gatedDescribe("std/webcodecs", () => {
  it("runs the driver laws under the built-in group, leak-free, with every issued object released", async () => {
    const wasm = compileDriver("webcodecs_api.rho");
    const { binding, counts } = countingWebcodecsGroup(wasm, loadTranscripts());
    assert.ok(binding !== undefined, "the webcodecs driver declares the rho_webcodecs imports");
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
      "rgba 64x48 copied 12288 b0 0 b4 4 lastrow 235 padgone 5",
      "i420 8x8 p0 64 p1 16 p2 16 y6 12 u1 201 v1 101 stride0 8 stride1 4",
      // The bgra stated-layout law (the stdedge8 round): the rgba law
      // with the packed byte order the only difference — byte 0 blue,
      // byte 2 red — and layoutBytes' needed counts (bgra needs what
      // rgba needs, a slack stride counts every row but the last, the
      // odd 5x3 i420 rides the rounded-up chroma geometry).
      "bgra 2x2 b0 11 b1 22 b2 33 b3 44 b4 55",
      "bytes rgba 12288 bgra 12288 slack 14356 odd420 27",
      "short not enough bytes need 96 given 95",
      "stride not enough bytes need 16 given 12",
      "packeduv invalid request",
      "viewshort not enough bytes need 12288 given 12287",
      "noplane invalid request",
      "pool held 2 stride 32 cleared 256 byte0 0 dims 8x8",
      "re-release dead handle",
      "wrongpool dead handle",
      "re-close dead handle",
      "released 1 then 0",
      "strict pool in use at 1",
      "orphan copy dead handle",
      "absent no such encoder",
      "canvas 32x24",
      "baddims invalid request",
      "encode0 idx 0",
      "framecanvas 32x24",
      "keyflip at 1",
      "encode1 idx 1",
      "encode2 idx 2",
      "end at 3",
      "flush3 eq truetruetrue c0 0/key/64/true c1 1/delta/64/false c2 2/delta/64/false",
      // The recorded chunk metadata: the fixture's own timestamps read
      // back whole (0 / 33333 / 66666, one 30fps step).
      "chunks ts 0 33333 66666",
      "flush2 0",
      "share idx 0 chunks 1 c0 0/key/32/true",
      "rearm 1 c0 0/key/32/true",
      // THE TIMESTAMP ARITHMETIC: the wrapping halves (2^62 + 2^62 wraps
      // to i64::MIN; i64::MIN - 1 wraps to i64::MAX), and the
      // serial-number order across the wrap point.
      "ts add -9223372036854775808 plain 49999",
      "ts sub 9223372036854775807 plain 16667",
      "ts before true eq false plain true rev false",
      // THE STATED TIMESTAMP and the layout round trip: makeFrameAt's
      // metadata read back, makeFrame's 0, copyAll the canonical buffer
      // (the last row packs — one byte under the driver's full-stride
      // surface), the rebuild byte-stable with the timestamp riding.
      "tsframe 123456789 make 0",
      "copyall len 12335 rt ts 123456789 bytes true",
      // THE YUV VIEW: the pixel-addressed i420 reads, the bounds answers
      // 0, the packed row, and the packed frame's refusal.
      "yuv 8x8 lens 64/16 y6 12 u 201 v 101 oob 0 0 row 8 rowb 112",
      "yuvrgba invalid request",
      // THE PIPELINE: the sequential walk's key cadence matching the
      // recording's flags, the chunks' recorded timestamps riding, the
      // empty run refusing, the incremental steps and flush.
      "run chunks 3 k0 true ts 0 33333 66666",
      "runempty invalid request",
      "steps 0 1 at 2",
      "incflush 2 ts 0 33333",
      "after-close dead handle",
      "re-close-enc dead handle",
      "",
    ]);
    // The lifetime law from the host side, exact: thirty-one objects
    // issued and thirty-one released — the driver's own frames, pools,
    // acquired frames and encoders (the pre-pipeline twenty-one), plus
    // the timestamp round trip's two frames, the three pipeline
    // encoders, and the five processed frames the pipeline steps
    // construct (three in the one-shot run, two in the incremental
    // walk). The explicit closes, the three releases, the orphan pool's
    // wholesale close taking its held frame, the mid-encode drop
    // releasing its encoder, and the run's end taking the rest. The
    // recorded chunks decode through the real codec (the byte-equal pins
    // in the driver) — the recording honest end to end.
    assert.deepEqual(counts(), { created: 31, released: 31 });
  });

  it("a webcodecs module declares the sixteen externs under the qualified field spellings", async () => {
    const wasm = compileDriver("webcodecs_api.rho");
    const mod = await WebAssembly.compile(wasm);
    const wcPairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_webcodecs")
      .map((imp) => imp.name)
      .sort();
    assert.deepEqual(wcPairs, [
      "webcodecs.webcodecsEncoderChunkCopyHost",
      "webcodecs.webcodecsEncoderChunkLenHost",
      "webcodecs.webcodecsEncoderChunkTimeHost",
      "webcodecs.webcodecsEncoderCloseHost",
      "webcodecs.webcodecsEncoderCreateHost",
      "webcodecs.webcodecsEncoderEncodeHost",
      "webcodecs.webcodecsEncoderFlushHost",
      "webcodecs.webcodecsFrameCloseHost",
      "webcodecs.webcodecsFrameCopyHost",
      "webcodecs.webcodecsFrameCreateHost",
      "webcodecs.webcodecsPoolAcquireHost",
      "webcodecs.webcodecsPoolCloseHost",
      "webcodecs.webcodecsPoolCountHost",
      "webcodecs.webcodecsPoolCreateHost",
      "webcodecs.webcodecsPoolDropHost",
      "webcodecs.webcodecsPoolReleaseHost",
    ]);
  });

  it("rhoWebcodecsGroupFor answers undefined for a module that declares no rho_webcodecs import", async () => {
    const project = compileProject('fn main() -> i32 { println("plain"); 0 }', {
      path: join(testsDir, "plain.rho"),
    });
    assert.equal(project.result.ok, true);
    assert.equal(rhoWebcodecsGroupFor(project.result.wasm), undefined);
  });

  it("the empty farm answers every create with the no-such-encoder condition, leak-free; frames and pools are unaffected", async () => {
    // The default binding's law: a host with no recordings still
    // instantiates a webcodecs module, and the refusal names the
    // condition — never a missing import. Frames and pools need no
    // recordings at all.
    const source = [
      'import "web/webcodecs";',
      "",
      "fn main() -> i32 {",
      "  match webcodecs.newEncoder(\"/replay/anything\", 8, 8) {",
      "    Result.Err(e) => {",
      '    println("refused ${webcodecs.errMsg(e)}");',
      "    },",
      "    Result.Ok(_) => {",
      '    println("created");',
      "    },",
      "  }",
      "  let data = Bytes.new(8 * 8 * 4, 1);",
      "  match webcodecs.makeFrame(data, webcodecs.layoutRgba(8, 8, 32)) {",
      "    Result.Err(_) => {",
      '    println("frame BAD");',
      "    return 1;",
      "    },",
      "    Result.Ok(f) => {",
      '    println("frame ${f.width()}x${f.height()}");',
      "    },",
      "  }",
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(source, {
      path: join(testsDir, "webcodecs_empty.rho"),
      resolve: diskResolver(),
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
    const binding = rhoWebcodecsGroupFor(project.result.wasm);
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
    assert.equal(stdout.text, "refused no such encoder\nframe 8x8\n");
  });

  it("the transcript parser refuses the broken fixtures, naming the file's own reason", () => {
    const refusals = [
      ["not json at all", "not JSON"],
      ["{}", "'name' must be a non-empty string"],
      ['{"name": ""}', "'name' must be a non-empty string"],
      ['{"name": "/x"}', "'codec' must be a non-empty string"],
      ['{"name": "/x", "codec": "avc1"}', "'width' must be a positive integer"],
      ['{"name": "/x", "codec": "avc1", "width": 64}', "'height' must be a positive integer"],
      ['{"name": "/x", "codec": "avc1", "width": 0, "height": 48}', "'width' must be a positive integer"],
      ['{"name": "/x", "codec": "avc1", "width": 64, "height": 48}', "'chunks' must be an array"],
      ['{"name": "/x", "codec": "avc1", "width": 64, "height": 48, "chunks": [{}]}', "chunk 0 'hex' must be hexadecimal bytes"],
      [
        '{"name": "/x", "codec": "avc1", "width": 64, "height": 48, "chunks": [{"hex": "00", "key": "yes"}]}',
        "chunk 0 'key' must be a boolean",
      ],
      [
        '{"name": "/x", "codec": "avc1", "width": 64, "height": 48, "chunks": [{"hex": "000"}]}',
        "chunk 0 'hex' must be hexadecimal bytes",
      ],
      [
        '{"name": "/x", "codec": "avc1", "width": 64, "height": 48, "chunks": [{"hex": ""}]}',
        "chunk 0 'hex' must not be empty",
      ],
    ];
    for (const [text, needle] of refusals) {
      const parsed = parseWebcodecsTranscript(text);
      assert.equal(parsed.ok, false, `expected a refusal for ${text}`);
      if (!parsed.ok) {
        assert.ok(
          parsed.error.includes(needle),
          `the refusal for ${text} names '${parsed.error}', want it to carry '${needle}'`,
        );
      }
    }
    // The honest shapes: whitespace between hex pairs, the key flag
    // defaulting false, the canvas carried through.
    const parsed = parseWebcodecsTranscript(
      '{"name": "/replay/x", "codec": "avc1.42001e", "width": 16, "height": 8, "chunks": [{"hex": "00 11 22", "key": true}, {"hex": "33"}]}',
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.transcript.name, "/replay/x");
      assert.equal(parsed.transcript.codec, "avc1.42001e");
      assert.equal(parsed.transcript.width, 16);
      assert.equal(parsed.transcript.height, 8);
      assert.equal(parsed.transcript.chunks.length, 2);
      assert.deepEqual([...parsed.transcript.chunks[0].bytes], [0x00, 0x11, 0x22]);
      assert.equal(parsed.transcript.chunks[0].key, true);
      assert.deepEqual([...parsed.transcript.chunks[1].bytes], [0x33]);
      assert.equal(parsed.transcript.chunks[1].key, false);
    }
  });

  it("the fixture recordings replay through a fresh encoder per create, chunks re-armed", async () => {
    // The replay law's determinism: the same program shape twice — two
    // creates of one name, the same recorded chunk each time.
    const source = [
      'import "web/webcodecs";',
      "",
      "fn oneChunk() -> i32 {",
      '  let mut enc = match webcodecs.newEncoder("/replay/avc-main", 32, 24) {',
      "    Result.Ok(e) => e,",
      "    Result.Err(_) => return 0 - 1,",
      "  };",
      "  let data = Bytes.new(32 * 24 * 4, 2);",
      "  let f = match webcodecs.makeFrame(data, webcodecs.layoutRgba(32, 24, 32 * 4)) {",
      "    Result.Ok(frame) => frame,",
      "    Result.Err(_) => return 0 - 1,",
      "  };",
      "  let _ = enc.encode(f, webcodecs.encodeOpts(true));",
      "  match enc.flush() {",
      "    Result.Ok(cs) => cs.len(),",
      "    Result.Err(_) => 0 - 1,",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let first = oneChunk();",
      "  let second = oneChunk();",
      '  println("${first} ${second}");',
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(source, {
      path: join(testsDir, "webcodecs_twice.rho"),
      resolve: diskResolver(),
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
    const binding = rhoWebcodecsGroupFor(project.result.wasm, replayEncoderMaker(loadTranscripts()));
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
    // Two creates, one recorded chunk each time — and the drop hooks
    // released both encoders between the creates.
    assert.equal(stdout.text, "1 1\n");
  });
});
