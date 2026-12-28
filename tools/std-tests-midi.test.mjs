// web/midi: the recorded-device unit — the rho_midi replay group and its
// transcript format, the message law's decode answers, the lifetime law
// (the shared session, the tombstoned counter, the drop hook), the SMF
// byte-exact round trip over a running-status recording, and the host
// laws: the extern pairs, the empty farm's no-such-device answer, the
// transcript parser's refusals. Split from the other std tests because
// the group binds recorded data (the fixtures under
// std/tests/fixtures/midi), the one thing the canvas/audio groups need
// no directory for.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import {
  compileProject,
  instantiateRho,
  parseMidiTranscript,
  rhoMidiGroupFor,
  replayDeviceMakerForMidi,
} from "../packages/compiler/dist/src/index.js";
import { gatedDescribe, testsDir } from "./std-test-shared.mjs";

const FIXTURES = join(testsDir, "fixtures", "midi");

/** The fixture directory's transcripts, parsed (the driver's own farm). */
function loadTranscripts() {
  return readdirSync(FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseMidiTranscript(readFileSync(join(FIXTURES, name), "utf8"));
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

/** The counting device maker: the replay farm, reporting releases like the serial leg's ports. */
function countingMidiGroup(wasm, transcripts) {
  let created = 0;
  let released = 0;
  const inner = replayDeviceMakerForMidi(transcripts);
  const binding = rhoMidiGroupFor(wasm, (name) => {
    const device = inner(name);
    if (device === undefined) return undefined;
    created += 1;
    const bareClose = device.close.bind(device);
    device.close = () => {
      released += 1;
      bareClose();
    };
    return device;
  });
  return { binding, counts: () => ({ created, released }) };
}

gatedDescribe("web/midi", () => {
  it("runs the session, message and SMF laws under the built-in replay group, leak-free, with every built device released", async () => {
    const wasm = compileDriver("midi_api.rho");
    const { binding, counts } = countingMidiGroup(wasm, loadTranscripts());
    assert.ok(binding !== undefined, "the midi driver declares the rho_midi imports");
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
      // The shared session: two handles, one device; the spontaneous
      // delivery decodes off the input.
      "open input true output true",
      "spont cc 7 = 100 on 0",
      // The reset exchange: the SysEx request out, the recorded reply
      // in, decoded.
      "reset sent 6",
      "ack sysex 7e7f0902",
      // The prefix law: the first byte keeps the exchange pending, the
      // rest completes it; the recorded note-off decodes.
      "head sent 1",
      "tail sent 2",
      "note note off ch 0 note 60 vel 64",
      // The refusals: a read with nothing queued and a send matching no
      // exchange, both positioned at the exchange counter the refused
      // call did not move.
      "empty read would block at 21",
      "stray input/output error at 21",
      // The lifetime law: the output's close leaves the device under
      // the input; the re-close and the after-close calls name the
      // state at the tombstoned counter; the input's close releases
      // the device.
      "out closed, in still true",
      "out re-close port not open at 21",
      "after-close send port not open at 21",
      "in closed",
      "closed read port not open at 21",
      // The empty farm's answer for a name no transcript records.
      "absent no such device at 0",
      // The re-armed session: a fresh open replays the transcript from
      // the start.
      "rearmed cc 7 = 100 on 0",
      // The SMF: the running-status recording, its typed view, its
      // as-spelled bodies (the running note's body is two bytes, the
      // full note's three) and the byte-exact re-write.
      "file 100 bytes",
      "format 1 division 480 tracks 2",
      "conductor 3 events, music 8 events",
      "tempo meta 81 = 500000",
      "music sysex 7e7f0901",
      "running note on ch 0 note 60 vel 0 body 2",
      "full note on ch 0 note 60 vel 64 body 3",
      "round trip true",
      // The builder path: the constructor half re-spells channel voices
      // at full status (the recording's two running-status bodies grow a
      // byte each), and the built file reads back to the same container.
      "builtGrows=true",
      "builtRead=true",
      // The meta constructors' body spellings, the push bound at the
      // 28-bit varint, and the from-scratch container's byte-exact
      // framing.
      "tempo ff510307a120",
      "name ff03026162 eot ff2f00",
      "pushBound=err pushEdge=ok",
      "solo=true",
      "",
    ]);
    // The lifetime law from the host side: two devices built (the
    // input and output opens JOIN one recorded device; the re-armed
    // open builds the second) and two released — the first at the
    // input's explicit close, the second at the drop hook that closed
    // the handle main left open.
    assert.deepEqual(counts(), { created: 2, released: 2 });
  });

  it("a midi module declares the seven externs under the qualified field spellings", async () => {
    const wasm = compileDriver("midi_api.rho");
    const mod = await WebAssembly.compile(wasm);
    const midiPairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_midi")
      .map((imp) => imp.name)
      .sort();
    assert.deepEqual(midiPairs, [
      "midi.midiCloseHost",
      "midi.midiErrPosHost",
      "midi.midiIsOpenHost",
      "midi.midiOpenInputHost",
      "midi.midiOpenOutputHost",
      "midi.midiReadHost",
      "midi.midiSendHost",
    ]);
  });

  it("rhoMidiGroupFor answers undefined for a module that declares no rho_midi import", async () => {
    const project = compileProject('fn main() -> i32 { println("plain"); 0 }', {
      path: join(testsDir, "plain.rho"),
    });
    assert.equal(project.result.ok, true);
    assert.equal(rhoMidiGroupFor(project.result.wasm), undefined);
  });

  it("the empty farm answers every open with the no-such-device condition, leak-free", async () => {
    const source = [
      'import "web/midi";',
      "",
      "fn main() -> i32 {",
      '  match midi.openOutput("any.device") {',
      "    Err(e) => {",
      '    println("refused ${midi.errMsg(e)} at ${midi.errPos(e)}");',
      "    },",
      "    Ok(_) => {",
      '    println("opened");',
      "    },",
      "  }",
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(source, {
      path: join(testsDir, "midi_empty.rho"),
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
    const binding = rhoMidiGroupFor(project.result.wasm);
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
    assert.equal(stdout.text, "refused no such device at 0\n");
  });

  it("the transcript parser refuses the broken fixtures, naming the file's own reason", () => {
    const refusals = [
      ["not json at all", "not JSON"],
      ["{}", "'name' must be a non-empty string"],
      ['{"name": ""}', "'name' must be a non-empty string"],
      ['{"name": "x", "manufacturer": 3}', "'manufacturer' must be a string"],
      ['{"name": "x", "state": []}', "'state' must be a string"],
      ['{"name": "x"}', "'exchanges' must be an array"],
      ['{"name": "x", "exchanges": [{}]}', "exchange 0 'reply' must be hexadecimal bytes"],
      ['{"name": "x", "exchanges": [{"reply": "0"}]}', "exchange 0 'reply' must be hexadecimal bytes"],
      ['{"name": "x", "exchanges": [{"reply": ""}]}', "exchange 0 'reply' must not be empty"],
      ['{"name": "x", "exchanges": [{"sent": "0g", "reply": "00"}]}', "exchange 0 'sent' must be hexadecimal bytes"],
      ['{"name": "x", "exchanges": [{"sent": "", "reply": "00"}]}', "exchange 0 'sent' must not be empty"],
    ];
    for (const [text, needle] of refusals) {
      const parsed = parseMidiTranscript(text);
      assert.equal(parsed.ok, false, `expected a refusal for ${text}`);
      if (!parsed.ok) {
        assert.ok(
          parsed.error.includes(needle),
          `the refusal for ${text} names '${parsed.error}', want it to carry '${needle}'`,
        );
      }
    }
    // The honest shapes: whitespace between hex pairs, defaults implied,
    // the spontaneous delivery carried through.
    const parsed = parseMidiTranscript(
      '{"name": "replay-x", "exchanges": [{"sent": "90 3c 40", "reply": "80 3c 40"}, {"reply": "fe"}]}',
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.transcript.name, "replay-x");
      assert.equal(parsed.transcript.exchanges.length, 2);
      assert.deepEqual([...parsed.transcript.exchanges[0].sent], [0x90, 0x3c, 0x40]);
      assert.deepEqual([...parsed.transcript.exchanges[0].reply], [0x80, 0x3c, 0x40]);
      assert.equal(parsed.transcript.exchanges[1].sent, undefined);
      assert.deepEqual([...parsed.transcript.exchanges[1].reply], [0xfe]);
    }
  });

  it("the recorded exchanges replay through a re-armed device per session, leak-free", async () => {
    // The replay law's determinism: the same program shape twice — two
    // sequential sessions over one name, the same spontaneous delivery
    // each time (the drop hook releases each session's device between
    // the two).
    const source = [
      'import "web/midi";',
      "",
      "fn readOnce() -> i32 {",
      '  let p = match midi.openInput("replay-synth") {',
      "    Ok(port) => port,",
      "    Err(_) => return 1,",
      "  };",
      "  match p.readAll(64) {",
      "    Ok(b) => b.len(),",
      "    Err(_) => 0 - 1,",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let first = readOnce();",
      "  let second = readOnce();",
      '  println("${first} ${second}");',
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(source, {
      path: join(testsDir, "midi_twice.rho"),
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
    const binding = rhoMidiGroupFor(project.result.wasm, replayDeviceMakerForMidi(loadTranscripts()));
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
    // Two opens, one re-armed device each, the same three-byte recorded
    // delivery both times — the drop hooks released both between.
    assert.equal(stdout.text, "3 3\n");
  });

});
