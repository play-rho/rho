// The recorded-port unit's laws: serial. Each probe is a STDDEP program
// the claimcheck host runs against the replay group's probe transcript —
// one recorded device (/dev/tty.claim-sensor, 9600 8N1), the same exchange
// std/tests/fixtures/serial carries — and pins the whole law leak-free:
// the round trip through binary/codec's CRC framing (the request written, the
// recorded answer byte-equal against the codec's own framing of the
// recorded payload, the fields decoded through binary/io's reader), and the
// lifetime law (closing twice names the state, a read after close refuses
// positioned, a port dropped mid-exchange releases the path and the fresh
// open re-arms the transcript).
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// The probe transcript, in the fixture format the group's header spells
// (raw JSON text — the claimcheck host parses it through the compiler's
// parseSerialTranscript). The frames are the sensor exchange std/tests'
// fixtures carry, generated through the real codec.
export const serialProbeTranscripts = [
  '{"path": "/dev/tty.claim-sensor", "baud": 9600, "dataBits": 8, "stopBits": 1, "parity": "none", "flowControl": "none", "exchanges": [{"request": "070804ee5c6d8e00", "response": "02080415e40c010c1a0532352e3443c7f4d21200"}]}',
];

// serial/round-trip-law — the exchange through the real pipeline, leak
// free: the codec-framed request writes whole (8 wire bytes), the recorded
// answer reads back (20), the answer is byte-equal against the codec's own
// framing of the recorded payload (the recording honest through the real
// codec), and the field walk decodes the recorded status and millivolts.
export const serialRoundTrip = [
  "serial/round-trip-law",
  "STDDEP " + `import "binary/codec";
import "binary/io";
import "web/serial";

fn main() -> i32 {
  let p = match serial.open("/dev/tty.claim-sensor", serial.settings(9600)) {
    Result.Ok(port) => port,
    Result.Err(_) => return 1,
  };
  let mut e = codec.encoder();
  let _ = e.varint(1, 4);
  match p.write(codec.frameCrc32(e.intoBytes())) {
    Result.Ok(8) => {},
    Result.Ok(_) => return 2,
    Result.Err(_) => return 3,
  }
  let frame = match p.readAll(64) {
    Result.Ok(f) => f,
    Result.Err(_) => return 4,
  };
  // The recorded answer, rebuilt through the real codec: byte-equal.
  let mut pe = codec.encoder();
  let _ = pe.varint(1, 0);
  let _ = pe.fixed32(2, 3300);
  let _ = pe.text(3, "25.4C");
  if frame != codec.frameCrc32(pe.intoBytes()) { return 5; }
  match codec.unframeCrc32(frame) {
    Result.Err(_) => return 6,
    Result.Ok(pl) => {
      let mut r = io.overBytes(pl);
      let mut d = codec.decoder(r);
      match d.uvarintField(1) {
        Result.Err(_) => return 7,
        Result.Ok(status) => {
          if status != 0 { return 8; }
        },
      }
      match d.fixed32Field(2) {
        Result.Err(_) => return 9,
        Result.Ok(mv) => {
          if mv != 3300 { return 10; }
        },
      }
    },
  }
  0
}
`,
  "",
  0,
];

// serial/lifetime-law — the port handle's whole life through the real
// pipeline, leak free: the explicit close answers once and the second
// close names the state at the tombstoned counter, a read after close
// refuses positioned, a port dropped mid-exchange (its request written,
// unanswered) releases the path for a fresh open, and the fresh device
// starts re-armed at counter 0 — would-block with nothing written, never
// a stale answer.
export const serialLifetime = [
  "serial/lifetime-law",
  "STDDEP " + `import "binary/codec";
import "web/serial";

fn dropped() {
  let p = match serial.open("/dev/tty.claim-sensor", serial.settings(9600)) {
    Result.Ok(port) => port,
    Result.Err(_) => return,
  };
  let mut e = codec.encoder();
  let _ = e.varint(1, 4);
  let _ = p.write(codec.frameCrc32(e.intoBytes()));
}

fn main() -> i32 {
  let mut p = match serial.open("/dev/tty.claim-sensor", serial.settings(9600)) {
    Result.Ok(port) => port,
    Result.Err(_) => return 1,
  };
  // The explicit close answers once; the second close names the state,
  // positioned at the tombstoned counter (nothing had moved yet: 0).
  match p.close() {
    Result.Err(_) => return 2,
    Result.Ok(_) => {},
  }
  match p.close() {
    Result.Ok(_) => return 3,
    Result.Err(e) => {
      if serial.errMsg(e) != "port not open" { return 4; }
      if serial.errPos(e) != 0 { return 5; }
    },
  }
  // A read after close refuses with the positioned error.
  let scratch = Bytes.new(4, 0);
  match p.read(scratch, 4) {
    Result.Ok(_) => return 6,
    Result.Err(e) => {
      if serial.errMsg(e) != "port not open" { return 7; }
      if serial.errPos(e) != 0 { return 8; }
    },
  }
  // A dropped port releases the path: the fresh open answers, and the
  // fresh device is the transcript's start, not the dropped one's wake.
  dropped();
  let p2 = match serial.open("/dev/tty.claim-sensor", serial.settings(9600)) {
    Result.Ok(port) => port,
    Result.Err(_) => return 9,
  };
  match p2.readAll(16) {
    Result.Ok(_) => return 10,
    Result.Err(e) => {
      if serial.errMsg(e) != "would block" { return 11; }
      if serial.errPos(e) != 0 { return 12; }
    },
  }
  0
}
`,
  "",
  0,
];

export const stdSerial = [serialRoundTrip, serialLifetime];
