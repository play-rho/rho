// the recorded-port unit: web/serial (the replay group and its
// transcript format) — the driver laws, the import section, the empty
// farm's no-such-device law, the parser's refusals, and the host-side
// lifetime count. Split from the other std tests because the group binds
// recorded data (the fixtures under std/tests/fixtures/serial), the one
// thing the canvas/audio groups need no directory for.

import { describe, it } from "node:test";
import { resolverTarget } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  compileProject,
  instantiateRho,
  parseSerialTranscript,
  rhoSerialGroupFor,
  replayDeviceMaker,
} from "../packages/compiler/dist/src/index.js";
import { gatedDescribe, root, testsDir } from "./std-test-shared.mjs";

const FIXTURES = join(testsDir, "fixtures", "serial");

/** The fixture directory's transcripts, parsed (the driver's own farm). */
function loadTranscripts() {
  return readdirSync(FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = parseSerialTranscript(readFileSync(join(FIXTURES, name), "utf8"));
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

/** The counting device maker: the replay farm, reporting closes like the canvas leg's surfaces. */
function countingSerialGroup(wasm, transcripts) {
  let created = 0;
  let closed = 0;
  const inner = replayDeviceMaker(transcripts);
  const binding = rhoSerialGroupFor(wasm, (path) => {
    const device = inner(path);
    if (device === undefined) return undefined;
    created += 1;
    const bareClose = device.close.bind(device);
    device.close = () => {
      closed += 1;
      bareClose();
    };
    return device;
  });
  return { binding, counts: () => ({ created, closed }) };
}

gatedDescribe("web/serial", () => {
  it("runs the driver laws under the built-in replay group, leak-free, with every built device closed", async () => {
    const wasm = compileDriver("serial_api.rho");
    const { binding, counts } = countingSerialGroup(wasm, loadTranscripts());
    assert.ok(binding !== undefined, "the serial driver declares the rho_serial imports");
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
      "clip invalid argument at 8",
      "roundtrip true",
      "sent 8 wire 20 status 0 mv 3300",
      "gate input/output error at 28",
      "gate-up 8",
      "sleep status 0",
      "lines true/false/false",
      "absent no such device at 0",
      "mismatch invalid argument at 0",
      "badbaud invalid argument at 0",
      "busy device or resource busy at 0",
      "gps 0 1234567890123 fix",
      "gps lines false/false/false",
      "closed true",
      "isOpen false",
      "re-close port not open at 44",
      "after-close port not open at 44",
      "after-close-write port not open at 44",
      "rearm would block at 0",
      "",
    ]);
    // The lifetime law from the host side: five devices built (the
    // driver's four named opens plus the helper's mid-exchange drop) and
    // five closed — the settings-refused open released the device it
    // probed the same instant, the drop hook released the port the
    // helper dropped mid-exchange, and the run's end took the last two.
    assert.deepEqual(counts(), { created: 5, closed: 5 });
  });

  it("a serial module declares the eight externs under the qualified field spellings", async () => {
    const wasm = compileDriver("serial_api.rho");
    const mod = await WebAssembly.compile(wasm);
    const serialPairs = WebAssembly.Module.imports(mod)
      .filter((imp) => imp.kind === "function" && imp.module === "rho_serial")
      .map((imp) => imp.name)
      .sort();
    assert.deepEqual(serialPairs, [
      "serial.serialCloseHost",
      "serial.serialErrPosHost",
      "serial.serialIsOpenHost",
      "serial.serialOpenHost",
      "serial.serialReadHost",
      "serial.serialSetSignalsHost",
      "serial.serialSignalsHost",
      "serial.serialWriteHost",
    ]);
  });

  it("rhoSerialGroupFor answers undefined for a module that declares no rho_serial import", async () => {
    const project = compileProject('fn main() -> i32 { println("plain"); 0 }', {
      path: join(testsDir, "plain.rho"),
    });
    assert.equal(project.result.ok, true);
    assert.equal(rhoSerialGroupFor(project.result.wasm), undefined);
  });

  it("the empty farm answers every open with the no-such-device condition, leak-free", async () => {
    // The default binding's law: a host with no recordings still
    // instantiates a serial module, and the refusal names the OS
    // condition — never a missing import.
    const source = [
      'import "web/serial";',
      "",
      "fn main() -> i32 {",
      '  match serial.open("/dev/tty.anything", serial.settings(9600)) {',
      "    Result.Err(e) => {",
      '    println("refused ${serial.errMsg(e)} at ${serial.errPos(e)}");',
      "    },",
      "    Result.Ok(_) => {",
      '    println("opened");',
      "    },",
      "  }",
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(source, {
      path: join(testsDir, "serial_empty.rho"),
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
    const binding = rhoSerialGroupFor(project.result.wasm);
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
      ["{}", "'path' must be a non-empty string"],
      ['{"path": ""}', "'path' must be a non-empty string"],
      ['{"path": "/dev/x"}', "'baud' must be a positive integer"],
      ['{"path": "/dev/x", "baud": 0}', "'baud' must be a positive integer"],
      ['{"path": "/dev/x", "baud": 9600, "dataBits": 9}', "'dataBits' must be 7 or 8"],
      ['{"path": "/dev/x", "baud": 9600, "stopBits": 3}', "'stopBits' must be 1 or 2"],
      ['{"path": "/dev/x", "baud": 9600, "parity": "mark"}', "'parity' must be none, even or odd"],
      ['{"path": "/dev/x", "baud": 9600, "flowControl": "xon"}', "'flowControl' must be none or hardware"],
      ['{"path": "/dev/x", "baud": 9600}', "'exchanges' must be an array"],
      ['{"path": "/dev/x", "baud": 9600, "exchanges": [{}]}', "exchange 0 'request' must be hexadecimal bytes"],
      [
        '{"path": "/dev/x", "baud": 9600, "exchanges": [{"request": "07", "response": "0"}]}',
        "exchange 0 'response' must be hexadecimal bytes",
      ],
      [
        '{"path": "/dev/x", "baud": 9600, "exchanges": [{"request": "070", "response": "00"}]}',
        "exchange 0 'request' must be hexadecimal bytes",
      ],
      [
        '{"path": "/dev/x", "baud": 9600, "exchanges": [{"request": "", "response": "00"}]}',
        "exchange 0 'request' must not be empty",
      ],
      [
        '{"path": "/dev/x", "baud": 9600, "exchanges": [{"request": "07", "response": "00", "dtr": "yes"}]}',
        "exchange 0 'dtr' must be a boolean",
      ],
    ];
    for (const [text, needle] of refusals) {
      const parsed = parseSerialTranscript(text);
      assert.equal(parsed.ok, false, `expected a refusal for ${text}`);
      if (!parsed.ok) {
        assert.ok(
          parsed.error.includes(needle),
          `the refusal for ${text} names '${parsed.error}', want it to carry '${needle}'`,
        );
      }
    }
    // The honest shapes: whitespace between hex pairs, defaults implied,
    // the line-gated exchange carried through.
    const parsed = parseSerialTranscript(
      '{"path": "/dev/tty.x", "baud": 115200, "exchanges": [{"request": "07 08 04", "response": "00 11", "brk": true}]}',
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.transcript.path, "/dev/tty.x");
      assert.equal(parsed.transcript.baud, 115200);
      assert.equal(parsed.transcript.dataBits, 8);
      assert.equal(parsed.transcript.stopBits, 1);
      assert.equal(parsed.transcript.parity, 0);
      assert.equal(parsed.transcript.flow, 0);
      assert.equal(parsed.transcript.exchanges.length, 1);
      assert.deepEqual(
        [...parsed.transcript.exchanges[0].request],
        [0x07, 0x08, 0x04],
      );
      assert.deepEqual([...parsed.transcript.exchanges[0].response], [0x00, 0x11]);
      assert.equal(parsed.transcript.exchanges[0].brk, true);
      assert.equal(parsed.transcript.exchanges[0].dtr, undefined);
    }
  });

  it("the fixture recordings replay through a fresh device per open, exchanges re-armed", async () => {
    // The replay law's determinism: the same program shape twice — two
    // sequential opens of one path, the same exchange each time.
    const source = [
      'import "binary/codec";',
      'import "web/serial";',
      "",
      "fn readRequest() -> Bytes {",
      "  let mut e = codec.encoder();",
      "  let _ = e.varint(1, 4);",
      "  codec.frameCrc32(e.intoBytes())",
      "}",
      "",
      "fn measureOnce() -> i32 {",
      "  let p = match serial.open(\"/dev/tty.replay-sensor\", serial.settings(9600)) {",
      "    Result.Ok(port) => port,",
      "    Result.Err(_) => return 1,",
      "  };",
      "  let _ = p.write(readRequest());",
      "  match p.readAll(64) {",
      "    Result.Ok(f) => f.len(),",
      "    Result.Err(_) => 0 - 1,",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let first = measureOnce();",
      "  let second = measureOnce();",
      '  println("${first} ${second}");',
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(source, {
      path: join(testsDir, "serial_twice.rho"),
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
    const binding = rhoSerialGroupFor(project.result.wasm, replayDeviceMaker(loadTranscripts()));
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
    // Two opens, one device each, the same 20-byte recorded answer both
    // times — and the drop hooks released both between the opens.
    assert.equal(stdout.text, "20 20\n");
  });
});
