// std malformed-input tests: the failure modes of std/json, std/csv,
// std/ini and std/wav (truncated documents, BOM handling, raw CRLF,
// duplicate keys, huge fields, hand-corrupted binary) driven through the
// REAL compiler and wasm, with every stdout line pinned exactly from the
// Node side. Complements tools/std.test.mjs's happy-path drivers; the
// contracts pinned here are the module headers' laws:
//   - every unit reports a positioned Result::Err instead of trapping,
//   - csv/ini skip a UTF-8 BOM (json does NOT — the BOM byte is a syntax
//     error there), and raw CRLF in csv keeps the \r as field data
//     (normalization is the caller's job),
//   - ini duplicate keys keep the last value, json's keep the first
//     position with the last value.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";

const root = fileURLToPath(new URL("../", import.meta.url));

async function runDriver(source, entryPath) {
  const project = compileProject(source, {
    path: entryPath,
    resolve: (p, importingFile) => {
      try {
        return readFileSync(join(dirname(importingFile), p), "utf8");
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
  const stdout = { text: "" };
  const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
  return stdout.text;
}

describe("std malformed inputs (json/csv/ini/wav failure modes)", () => {
  let lines;
  it("the driver compiles, runs and leaks nothing", async () => {
    const driverPath = join(root, "std", "tests", "malformed_api.rho");
    const out = await runDriver(readFileSync(driverPath, "utf8"), driverPath);
    lines = Object.fromEntries(
      out.split("\n").filter((l) => l !== "").map((l) => {
        const eq = l.indexOf("=");
        return [l.slice(0, eq), l.slice(eq + 1)];
      }),
    );
  });

  // --- json: truncation, BOM, escapes, number overflow, depth ----------
  it("json reports positioned errors on truncated documents", () => {
    assert.equal(lines.j1, "ERR unexpected character@5");
    assert.equal(lines.j2, "ERR unterminated array@4");
    assert.equal(lines.j3, "ERR unexpected character@3");
  });

  it("json rejects a UTF-8 BOM (no BOM law in the grammar)", () => {
    assert.equal(lines.j5, "ERR unexpected character@0");
  });

  it("json rejects unterminated strings, bad escapes, lone surrogates", () => {
    assert.equal(lines.j6, "ERR unterminated string@3");
    assert.equal(lines.j7, "ERR invalid escape sequence@1");
    assert.equal(lines.j8, "ERR high surrogate not followed by low surrogate@1");
  });

  it("json keeps the first position with the last value for duplicate keys", () => {
    assert.equal(lines.j4, 'ok {"a":3,"b":1}');
  });

  it("json rounds a non-finite exponent through the 1e999 spelling", () => {
    assert.equal(lines.j9, "ok 1e999");
  });

  it("json rejects a misspelled literal and empty input", () => {
    assert.equal(lines.j10, "ERR invalid literal@0");
    assert.equal(lines.j12, "ERR unexpected end of input@0");
  });

  it("json parses 600-deep nesting on the explicit stack", () => {
    assert.ok(lines.j11.startsWith("ok [[[["));
    assert.ok(lines.j11.endsWith("]]]]"));
  });

  it("json reports every number-grammar refusal at its own offset", () => {
    assert.equal(lines.j13, "ERR expected a digit in number@1");
    assert.equal(lines.j14, "ERR leading zero in number@1");
    assert.equal(lines.j15, "ERR expected a digit after '.'@2");
    assert.equal(lines.j16, "ERR expected a digit in exponent@3");
  });

  it("json rejects a non-low second escape, a lone low surrogate, and a raw control byte", () => {
    // `\ud800` followed by `\u0041` (a normal escape, not a low surrogate)
    // points at the SECOND escape (i+6), unlike the not-an-escape case at i.
    assert.equal(lines.j17, "ERR high surrogate not followed by low surrogate@7");
    assert.equal(lines.j18, "ERR lone low surrogate escape@1");
    assert.equal(lines.j19, "ERR unescaped control character in string@2");
  });

  it("json rejects trailing characters, a non-string key, and a key missing its colon", () => {
    assert.equal(lines.j20, "ERR trailing characters after value@2");
    assert.equal(lines.j21, "ERR expected object key string@1");
    assert.equal(lines.j22, "ERR expected ':' after object key@5");
  });

  // --- csv: BOM skipped, raw CRLF keeps \r as data, strictness ----------
  it("csv skips a UTF-8 BOM", () => {
    assert.equal(lines.c1, "ok r=2 [a,b] [1,2]");
  });

  it("csv keeps a raw CR as field data (CRLF is the caller's job)", () => {
    assert.equal(lines.c2, "ok r=2 [a,b\\x0d] [1,2\\x0d]");
  });

  it("csv rejects a quote inside an unquoted field", () => {
    assert.equal(lines.c3, 'ERR 1:2: unexpected \'"\' in unquoted field');
  });

  it("csv names the row of a record that deviates from the header count", () => {
    assert.equal(lines.c4, "ERR 2:1: row 2 has 1 fields, header has 2");
  });

  it("csv points an unterminated quoted field at its opening quote", () => {
    assert.equal(lines.c5, "ERR 1:3: unterminated quoted field");
  });

  it("csv parses empty input to zero records and trailing comma to an empty field", () => {
    assert.equal(lines.c6, "ok r=0");
    assert.equal(lines.c7, "ok r=1 [a,]");
  });

  it("csv treats a blank line as a record with one empty field when it matches the count", () => {
    assert.equal(lines.c8, "ok r=3 [a] [] [1]");
  });

  it("csv handles a 3000-byte field", () => {
    assert.match(lines.c9, /^ok r=1 \[x,y{3000}\]$/);
  });

  it("csv rejects text after a quoted field's closing quote", () => {
    // `a,"b"x`: the x after `"b"` closed is the error, at its own column.
    assert.equal(lines.c10, "ERR 1:6: unexpected text after closing quote");
  });

  // --- ini: CRLF accepted, duplicate keys last-wins, quote discipline ---
  it("ini accepts raw CRLF lines", () => {
    assert.equal(lines.i1, 'ok {"s":{"k":"v"}}\\n');
  });

  it("ini duplicate keys keep the last value", () => {
    assert.equal(lines.i2, 'ok {"s":{"k":"2"}}\\n');
  });

  it("ini rejects a line with no '=' and text after a closing quote", () => {
    assert.equal(lines.i3, "ERR 2:2: expected '='");
    assert.equal(lines.i4, "ERR 1:7: unexpected text after value");
  });

  it("ini puts keys before any section under the empty section", () => {
    assert.equal(lines.i5, 'ok {"":{"k":"v"},"s":{"a":"b"}}\\n');
  });

  it("ini skips a UTF-8 BOM and merges a reopened section with the last value", () => {
    assert.equal(lines.i6, 'ok {"s":{"k":"v"}}\\n');
    assert.equal(lines.i7, 'ok {"s":{"k":"3"},"t":{"x":"1"}}\\n');
  });

  it("ini handles a 3000-byte value", () => {
    assert.ok(lines.i8.startsWith("ok {"));
    assert.ok(lines.i8.endsWith('"}}\\n'));
  });

  // --- wav: every documented refusal on a canonical file ---------------
  it("wav reads the canonical file and reports every truncation/magic refusal", () => {
    assert.match(lines.wlen, /^[0-9]+$/);
    assert.equal(lines.w1, "ok ch=1 rate=8000 bits=8 frames=2");
    assert.equal(lines.w2, "ERR not a riff file@0");
    assert.equal(lines.w3, "ERR not a riff file@0");
    assert.equal(lines.w4, "ERR not a riff file@0");
    assert.equal(lines.w5, "ERR not a wave file@8");
    assert.equal(lines.w6, "ERR riff size overruns the file@4");
    assert.equal(lines.w7, "ERR riff size too small@4");
  });

  it("wav refuses chunk overruns and every bad fmt field, each at its own offset", () => {
    assert.equal(lines.w8, "ERR chunk overruns the file@40");
    assert.equal(lines.w9, "ERR short format chunk@12");
    assert.equal(lines.w10, "ERR unsupported format code@20");
    assert.equal(lines.w11, "ERR bad channel count@22");
    assert.equal(lines.w12, "ERR bad channel count@22");
    assert.equal(lines.w13, "ERR bad sample rate@24");
    assert.equal(lines.w14, "ERR bad block align@32");
    assert.equal(lines.w15, "ERR bad byte rate@28");
    assert.equal(lines.w16, "ERR unsupported bit width@34");
    assert.equal(lines.w17, "ERR trailing data after the riff file@" + lines.wlen);
  });

  it("wav refuses truncated sample data and a missing data chunk", () => {
    assert.equal(lines.w18, "ERR truncated sample data@40");
    assert.equal(lines.w19, "ERR missing data chunk@36");
  });
});
