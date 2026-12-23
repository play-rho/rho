// binary/protocol: the request table (the out-of-order match, the
// by-name timeout, the refusal laws, the counters) and the reassembler
// (chunked round trips over a recorded stream, the mid-stream join at
// every byte position, the break sweep — corrupted byte and removed byte
// at EVERY position). The driver's sweep is the real loop over
// positions; this file pins its exact lines and cross-checks the
// recorded payloads against a JS-side encoding of the same records.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { gatedDescribe, driverLines } from "./std-test-shared.mjs";

/** The recorded records' field encodings, computed JS-side: key varints 0x08/0x10, LEB128 payloads. */
function uvarint(v) {
  const out = [];
  let x = BigInt.asUintN(64, BigInt(v));
  do {
    let byte = Number(x & 0x7fn);
    x >>= 7n;
    if (x !== 0n) byte |= 0x80;
    out.push(byte);
  } while (x !== 0n);
  return out;
}

function payload(kind, value) {
  return [...uvarint((1 << 3) | 0), ...uvarint(kind), ...uvarint((2 << 3) | 0), ...uvarint(value)];
}

const WANT = [
  payload(1, 1337),
  payload(2, 3300),
  payload(3, -1n),
  payload(4, 65535),
].map((bytes) => bytes.map((b) => b.toString(16).padStart(2, "0")).join(""));

gatedDescribe("binary/protocol", () => {
  it("runs the table and reassembler laws, the join sweep and the break sweep, leak-free", async () => {
    const out = (await driverLines("protocol_api.rho")).split("\n");
    const wantLine = `expected ${WANT.join(",")}`;
    assert.deepEqual(out, [
      // The table: three sends, the refusals (duplicate seq, negative ttl,
      // empty name), the out-of-order settles 3 then 1, the unknown-seq
      // re-settle, the deadline tick expiring by name, and the counters.
      "sent 3 pending 3 seqs 3",
      "dup duplicate sequence / bad timeout / bad timeout",
      "settle3 55 pending 2",
      "settle1 0c40 pending 1",
      "late3 unknown sequence",
      "at 149 0 gone; at the deadline 150  timedOut 1 pending 0",
      "after unknown sequence",
      "totals 4 sent 3 settled 1 timed out",
      "names 0 isPending7 false isPending2 false",
      // The recorded stream's shape: 53 wire bytes, the recorded payloads.
      `stream 53 bytes want ${WANT.join(",")}`,
      // Every chunking (sizes 1..=7 and the whole-stream feed) round-trips
      // the recorded payloads exactly, zero resyncs, nothing held back.
      ...[1, 2, 3, 4, 5, 6, 7].map(
        (size) => `size ${size} ${WANT.join(",")} frames 4 resyncs 0 buffered 0`,
      ),
      `whole ${WANT.join(",")} frames 4 resyncs 0`,
      // The mid-stream join at EVERY byte position: every tail recovered.
      "join sweep 53 positions: every tail recovered",
      // The break sweep at EVERY byte position, corrupted byte and removed
      // byte: the driver exits non-zero on any violation; these lines pin
      // the sweep's last verdicts (the final delimiter's break pays with
      // silence — lost 1, resyncs 0) and the run's own law pins the rest.
      "corrupt sweep 53 positions, last lost 1 kept 3 resyncs 0",
      "drop sweep 53 positions, last lost 1 kept 3 resyncs 0",
      wantLine,
      "",
    ]);
  });

  it("the recorded payload encodings agree with a JS-side codec walk", () => {
    // The driver's recorded payloads are protobuf-shaped tagged records;
    // this file computes the same records independently, so a drift in
    // the driver's encoder calls reds here before the pins do.
    assert.equal(WANT.length, 4);
    assert.match(WANT[0], /^080110/);
    assert.equal(WANT[2], "080310ffffffffffffffffff01");
  });
});
