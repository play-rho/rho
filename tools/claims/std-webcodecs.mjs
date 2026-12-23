// The recorded-encoder unit's laws: webcodecs. Each probe is a STDDEP
// program the claimcheck host runs against the replay group's probe
// transcripts — two recorded encoders (/replay/claim-baseline 64x48 with
// three chunks, /replay/claim-main 32x24 with one), the same chunk bytes
// std/tests/fixtures/webcodecs carry — and pins the whole law leak-free:
// the stated-layout laws (strides, plane geometry, the needed-vs-given
// numbers, the copyTo read-back), the pool's strict ownership (released
// twice, the wrong pool, the close naming the count, the drop hook's
// wholesale close), and the encoder's replay law (the transcript consumed
// in order under its key flags, a mismatching encode refusing and moving
// nothing, the flushed chunks byte-equal against the real codec's own
// framing, the mid-encode drop re-arming the transcript).
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// The probe transcripts, in the fixture format the group's header spells
// (raw JSON text — the claimcheck host parses it through the compiler's
// parseWebcodecsTranscript). The chunks are the recorded session's bytes,
// generated through the real codec: each chunk is codec.frameCrc32 of
// (field 1 varint = the sequence, field 2 text = key|delta, field 3
// fixed32 = the canvas width, field 4 fixed32 = the canvas height).
export const webcodecsProbeTranscripts = [
  '{"name": "/replay/claim-baseline", "codec": "avc1.42001e", "width": 64, "height": 48, "chunks": [{"hex": "02080812036b65791d4001010325300101053ff6169600", "key": true}, {"hex": "0c0801120564656c74611d4001010325300101053fb6649200", "key": false}, {"hex": "0c0802120564656c74611d4001010325300101055d6be27800", "key": false}]}',
  '{"name": "/replay/claim-main", "codec": "avc1.4d401f", "width": 32, "height": 24, "chunks": [{"hex": "02080812036b65791d2001010325180101054af0f3af00", "key": true}]}',
];

// webcodecs/frame-laws — the stated-layout law through the real pipeline,
// leak free: an rgba frame built over a stride-padded buffer reads back
// PACKED (the padding gone, the pattern byte-equal), an i420 frame's
// three planes each copy their own logical size, and every stated-law
// refusal carries the numbers (a buffer under the layout, a stride under
// its row bytes, a copyTo view under the plane).
export const webcodecsFrameLaws = [
  "webcodecs/frame-laws",
  "STDDEP " + `import "web/webcodecs";

fn main() -> i32 {
  // rgba over a stride-padded buffer: the padding row bytes are the
  // frame's to skip, the copyTo answer is the plane's logical bytes.
  let stride = 8 * 4 + 1;
  let mut data = Bytes.new(stride * 4, 0);
  let mut y = 0;
  while y < 4 {
    let mut x = 0;
    while x < 8 * 4 {
      data[y * stride + x] = (y * 32 + x) % 251;
      x += 1;
    }
    y += 1;
  }
  let f = match webcodecs.makeFrame(data, webcodecs.layoutRgba(8, 4, stride)) {
    Result.Err(_) => return 1,
    Result.Ok(frame) => frame,
  };
  let mut packed = Bytes.new(8 * 4 * 4, 0);
  match f.copyTo(packed, 0) {
    Result.Err(_) => return 2,
    Result.Ok(n) => {
      if n != 128 { return 3; }
    },
  }
  // The read-back is the pattern with the padding gone: row 1's first
  // byte sits at 32 (the padding byte skipped), not at the stride.
  if packed[0] != 0 { return 4; }
  if packed[32] != 32 % 251 { return 5; }
  if packed[127] != 127 % 251 { return 6; }
  // i420: three planes, each its own logical size, the luma stride read
  // applied per row.
  let mut i420 = Bytes.new(8 * 4 + 2 * 16, 0);
  let mut i = 0;
  while i < 32 {
    i420[i] = i;
    i += 1;
  }
  let mut c = 0;
  while c < 32 {
    i420[32 + c] = 200;
    c += 1;
  }
  let yf = match webcodecs.makeFrame(i420, webcodecs.layoutI420(8, 4, 8, 4, 4)) {
    Result.Err(_) => return 7,
    Result.Ok(frame) => frame,
  };
  let y = Bytes.new(32, 0);
  let u = Bytes.new(8, 0);
  let v = Bytes.new(8, 0);
  match yf.copyTo(y, 0) {
    Result.Ok(32) => {},
    Result.Err(_) => return 8,
    Result.Ok(_) => return 9,
  }
  match yf.copyTo(u, 1) {
    Result.Ok(8) => {},
    Result.Err(_) => return 10,
    Result.Ok(_) => return 11,
  }
  match yf.copyTo(v, 2) {
    Result.Ok(8) => {},
    Result.Err(_) => return 12,
    Result.Ok(_) => return 13,
  }
  if y[31] != 31 { return 14; }
  if u[0] != 200 { return 15; }
  // The stated law's numbers: a buffer under the layout, a stride under
  // its row bytes, a view under the plane.
  match webcodecs.makeFrame(Bytes.new(47, 0), webcodecs.layoutI420(8, 4, 8, 4, 4)) {
    Result.Err(e) => {
      if webcodecs.errNeeded(e) != 48 { return 16; }
      if webcodecs.errGiven(e) != 47 { return 17; }
    },
    Result.Ok(_) => return 18,
  }
  match webcodecs.makeFrame(Bytes.new(64, 0), webcodecs.layoutRgba(4, 4, 12)) {
    Result.Err(e) => {
      if webcodecs.errNeeded(e) != 16 { return 19; }
      if webcodecs.errGiven(e) != 12 { return 20; }
    },
    Result.Ok(_) => return 21,
  }
  let tiny = Bytes.new(127, 0);
  match f.copyTo(tiny, 0) {
    Result.Err(e) => {
      if webcodecs.errNeeded(e) != 128 { return 22; }
      if webcodecs.errGiven(e) != 127 { return 23; }
    },
    Result.Ok(_) => return 24,
  }
  0
}
`,
  "",
  0,
];

// webcodecs/encode-lifetime-law — the replay law and the lifetime law
// through the real pipeline, leak free: the recorded canvas answered only
// at its recording (the create and the encode both refuse the mismatch),
// the transcript consumed in order under its key flags (a mismatching
// encode refuses positioned and moves nothing — the matching encode after
// it succeeds), the flushed chunks byte-equal against the real codec's own
// framing of the recorded payload, the pool's strict ownership (released
// twice refuses, the close names the count, the drop hook takes its held
// frame), and the mid-encode drop releasing the encoder leak-free, the
// fresh create re-arming the transcript from its first chunk.
export const webcodecsEncodeLifetime = [
  "webcodecs/encode-lifetime-law",
  "STDDEP " + `import "binary/codec";
import "binary/io";
import "web/webcodecs";

fn expectedChunk(seq: i64, key: bool, w: i32, h: i32) -> Bytes {
  let mut e = codec.encoder();
  let _ = e.varint(1, seq);
  let _ = e.text(2, if key { "key" } else { "delta" });
  let _ = e.fixed32(3, w);
  let _ = e.fixed32(4, h);
  codec.frameCrc32(e.intoBytes())
}

fn frameOf(w: i32, h: i32) -> webcodecs.VideoFrame {
  let data = Bytes.new(w * h * 4, 7);
  match webcodecs.makeFrame(data, webcodecs.layoutRgba(w, h, w * 4)) {
    Result.Ok(frame) => frame,
    Result.Err(_) => webcodecs.VideoFrame { h: 0, width: 0, height: 0, format: webcodecs.PixelFormat.Rgba, strideY: 0, strideU: 0, strideV: 0, pool: 0, ts: 0i64 },
  }
}

// The mid-encode drop: an encoder created, one chunk encoded, everything
// dies at return — the drop hook releases the host encoder mid-stream,
// the name free for a fresh create (the re-arm law's reset).
fn encodeAndDrop() {
  let mut enc = match webcodecs.newEncoder("/replay/claim-main", 32, 24) {
    Result.Ok(e) => e,
    Result.Err(_) => return,
  };
  let f = frameOf(32, 24);
  let _ = enc.encode(f, webcodecs.encodeOpts(true));
}

// The pool's strict ownership, held: the frame released twice refuses,
// the strict close names the outstanding count, and the pool dropped
// WHILE HOLDING releases the frame with it.
fn poolLaws() -> i32 {
  let mut pool = match webcodecs.newPool(8, 8, webcodecs.PixelFormat.Rgba) {
    Result.Ok(p) => p,
    Result.Err(_) => return 1,
  };
  let f = match pool.acquire() {
    Result.Ok(frame) => frame,
    Result.Err(_) => return 2,
  };
  match pool.release(f) {
    Result.Err(_) => return 3,
    Result.Ok(0) => {},
    Result.Ok(_) => return 4,
  }
  match pool.release(f) {
    Result.Err(webcodecs.CodecErr.Dead) => {},
    Result.Err(_) => return 5,
    Result.Ok(_) => return 6,
  }
  let g = match pool.acquire() {
    Result.Ok(frame) => frame,
    Result.Err(_) => return 7,
  };
  match pool.close() {
    Result.Err(webcodecs.CodecErr.InUse(n)) => {
      if n != 1 { return 8; }
    },
    Result.Err(_) => return 9,
    Result.Ok(_) => return 10,
  }
  let _ = pool.release(g);
  match pool.close() {
    Result.Err(_) => return 11,
    Result.Ok(_) => {},
  }
  // The drop law: a pool dropped WHILE HOLDING takes its frame — the
  // helper's copy answers dead afterwards.
  let orphan = dropHolding();
  match orphan.copyTo(Bytes.new(8 * 8 * 4, 0), 0) {
    Result.Err(webcodecs.CodecErr.Dead) => {},
    Result.Err(_) => return 12,
    Result.Ok(_) => return 13,
  }
  0
}

fn dropHolding() -> webcodecs.VideoFrame {
  let mut pool = match webcodecs.newPool(8, 8, webcodecs.PixelFormat.Rgba) {
    Result.Ok(p) => p,
    Result.Err(_) => webcodecs.Pool { h: 0, width: 0, height: 0, format: webcodecs.PixelFormat.Rgba },
  };
  match pool.acquire() {
    Result.Ok(frame) => frame,
    Result.Err(_) => webcodecs.VideoFrame { h: 0, width: 0, height: 0, format: webcodecs.PixelFormat.Rgba, strideY: 0, strideU: 0, strideV: 0, pool: 0, ts: 0i64 },
  }
}

fn main() -> i32 {
  // The canvas law: the recorded device answers only its recorded canvas,
  // at the create and at the encode.
  match poolLaws() {
    0 => {},
    _ => return 1,
  }
  match webcodecs.newEncoder("/replay/claim-absent", 64, 48) {
    Result.Err(webcodecs.CodecErr.NotFound) => {},
    Result.Err(_) => return 2,
    Result.Ok(_) => return 3,
  }
  match webcodecs.newEncoder("/replay/claim-baseline", 32, 24) {
    Result.Err(webcodecs.CodecErr.CanvasMismatch(w, h)) => {
      if w != 32 { return 4; }
      if h != 24 { return 5; }
    },
    Result.Err(_) => return 6,
    Result.Ok(_) => return 7,
  }
  let mut enc = match webcodecs.newEncoder("/replay/claim-baseline", 64, 48) {
    Result.Err(_) => return 8,
    Result.Ok(e) => e,
  };
  let f = frameOf(64, 48);
  match enc.encode(f, webcodecs.encodeOpts(true)) {
    Result.Err(_) => return 9,
    Result.Ok(0) => {},
    Result.Ok(_) => return 10,
  }
  // The key law: the recorded chunk is a delta — the key request refuses
  // positioned and moves nothing, the delta request after it succeeds.
  match enc.encode(f, webcodecs.encodeOpts(true)) {
    Result.Err(webcodecs.CodecErr.KeyMismatch(at)) => {
      if at != 1 { return 11; }
    },
    Result.Err(_) => return 12,
    Result.Ok(_) => return 13,
  }
  match enc.encode(f, webcodecs.encodeOpts(false)) {
    Result.Err(_) => return 14,
    Result.Ok(1) => {},
    Result.Ok(_) => return 15,
  }
  // The flushed chunks are the recording's own bytes, byte-equal against
  // the real codec's framing of the recorded payload.
  let chunks = match enc.flush() {
    Result.Err(_) => return 16,
    Result.Ok(cs) => cs,
  };
  if chunks.len() != 2 { return 17; }
  if chunks[0].data != expectedChunk(0, true, 64, 48) { return 18; }
  if chunks[1].data != expectedChunk(1, false, 64, 48) { return 19; }
  // The flush re-arms: nothing pending answers the empty list.
  match enc.flush() {
    Result.Err(_) => return 20,
    Result.Ok(cs) => {
      if cs.len() != 0 { return 21; }
    },
  }
  // The pool encodes: a pool frame of the recorded canvas rides the
  // same transcript law.
  let mut pool = match webcodecs.newPool(64, 48, webcodecs.PixelFormat.Rgba) {
    Result.Err(_) => return 22,
    Result.Ok(p) => p,
  };
  let pf = match pool.acquire() {
    Result.Err(_) => return 23,
    Result.Ok(frame) => frame,
  };
  // The hold law: the pool lives while its frames are out — the count
  // here is also the reference that keeps it alive past the acquire.
  match pool.outstanding() {
    1 => {},
    _ => return 39,
  }
  match enc.encode(pf, webcodecs.encodeOpts(false)) {
    Result.Err(_) => return 24,
    Result.Ok(2) => {},
    Result.Ok(_) => return 25,
  }
  // The transcript's end refuses positioned.
  match enc.encode(pf, webcodecs.encodeOpts(false)) {
    Result.Err(webcodecs.CodecErr.TranscriptEnd(at)) => {
      if at != 3 { return 26; }
    },
    Result.Err(_) => return 27,
    Result.Ok(_) => return 28,
  }
  let last = match enc.flush() {
    Result.Err(_) => return 29,
    Result.Ok(cs) => cs,
  };
  if last.len() != 1 { return 30; }
  if last[0].data != expectedChunk(2, false, 64, 48) { return 31; }
  // The mid-encode drop freed the name: a fresh create re-arms the
  // transcript from its first chunk.
  encodeAndDrop();
  let mut rearm = match webcodecs.newEncoder("/replay/claim-main", 32, 24) {
    Result.Err(_) => return 32,
    Result.Ok(e) => e,
  };
  let rf = frameOf(32, 24);
  match rearm.encode(rf, webcodecs.encodeOpts(true)) {
    Result.Err(_) => return 33,
    Result.Ok(0) => {},
    Result.Ok(_) => return 34,
  }
  let rearmed = match rearm.flush() {
    Result.Err(_) => return 35,
    Result.Ok(cs) => cs,
  };
  if rearmed.len() != 1 { return 36; }
  if rearmed[0].data != expectedChunk(0, true, 32, 24) { return 37; }
  0
}
`,
  "",
  0,
];

export const stdWebcodecs = [webcodecsFrameLaws, webcodecsEncodeLifetime];
