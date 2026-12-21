// The recorded-context unit's laws: webgl. Each probe is a STDDEP program
// the claimcheck host runs against the replay group's probe transcript —
// one recorded session (webgl.claim-tri, an 8x8 triangle draw), the same
// command stream std/tests/fixtures/webgl carries — and pins the whole law
// leak-free: the round trip through the real pipeline (the pipeline built,
// the vertex store riding the unit's own f32 encoder, the pinned frame
// byte-equal against the coverage law the recording carried, the pinned
// state reads back), and the lifetime law (a mismatching call refuses
// without consuming anything and the recorded call made next matches, the
// reads' no-clip law, the ownership law's use-after-delete and
// double-delete refusals, the positioned close-twice and read-after-close,
// a context dropped mid-draw releasing the fixture name for a fresh
// create that re-arms the stream).
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// The probe transcript, in the fixture format the group's header spells
// (raw JSON text — the claimcheck host parses it through the compiler's
// parseWebglTranscript). The command stream is the triangle session
// std/tests/fixtures/webgl carries, its bytes generated through the real
// pipeline (the unit's own f32 encoder and the RGBA8 coverage law).
export const webglProbeTranscripts = [
  '{"name": "webgl.claim-tri", "width": 8, "height": 8, "calls": [{"call": "createShader", "args": [35633], "ret": 1}, {"call": "shaderSource", "args": [1], "src": "attribute vec2 a_pos; void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }"}, {"call": "compileShader", "args": [1]}, {"call": "shaderStatus", "args": [1], "ret": 1}, {"call": "createShader", "args": [35632], "ret": 2}, {"call": "shaderSource", "args": [2], "src": "precision mediump float; uniform float u_tint; void main() { gl_FragColor = vec4(1.0, 0.0, 0.0, u_tint); }"}, {"call": "compileShader", "args": [2]}, {"call": "shaderStatus", "args": [2], "ret": 1}, {"call": "createProgram", "ret": 3}, {"call": "attachShader", "args": [3, 1]}, {"call": "attachShader", "args": [3, 2]}, {"call": "linkProgram", "args": [3]}, {"call": "programStatus", "args": [3], "ret": 1}, {"call": "useProgram", "args": [3]}, {"call": "attribLocation", "args": [3], "name": "a_pos", "ret": 0}, {"call": "uniformLocation", "args": [3], "name": "u_tint", "ret": 0}, {"call": "createBuffer", "ret": 4}, {"call": "bindBuffer", "args": [34962, 4]}, {"call": "bufferData", "args": [34962], "data": "000000000000803f000080bf000080bf0000803f000080bf"}, {"call": "enable", "args": [2929]}, {"call": "vertexAttribPointer", "args": [0, 2, 5126, 0, 0, 0]}, {"call": "uniform1f", "args": [0, 1.0]}, {"call": "viewport", "args": [0, 0, 8, 8]}, {"call": "clearColor", "args": [0.0, 0.0, 0.0, 1.0]}, {"call": "clear", "args": [16384]}, {"call": "drawArrays", "args": [4, 0, 3]}, {"call": "readPixels", "args": [0, 0, 8, 8], "data": "000000ff000000ff000000ff000000ff000000ff000000ff000000ffff0000ff000000ff000000ff000000ff000000ff000000ff000000ffff0000ffff0000ff000000ff000000ff000000ff000000ff000000ffff0000ffff0000ffff0000ff000000ff000000ff000000ff000000ffff0000ffff0000ffff0000ffff0000ff000000ff000000ff000000ffff0000ffff0000ffff0000ffff0000ffff0000ff000000ff000000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ff000000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ff"}, {"call": "getFloats", "args": [3106], "data": "0000000000000000000000000000803f"}, {"call": "getInts", "args": [2978], "data": "00000000000000000800000008000000"}]}',
];

// webgl/round-trip-law — the recorded draw through the real pipeline, leak
// free: the pipeline built (two shaders sourced, compiled, their pinned
// statuses true; the program attached, linked, used; the locations the
// recording answers), the vertex store riding the unit's own f32 encoder
// (24 bytes committed), the draw made, the whole 8x8 RGBA frame read back
// (256 bytes) and byte-equal against the coverage law the recording
// carried — the triangle's 36 red pixels over the opaque black clear —
// and the pinned state reads decoding the recorded clear color and
// viewport.
export const webglRoundTrip = [
  "webgl/round-trip-law",
  "STDDEP " + `import "web/webgl";

fn redCount(frame: Bytes) -> i32 {
  let mut red = 0;
  let mut i = 0;
  while i < 64 {
    if webgl.pixelR(frame, i) == 255 {
      red += 1;
    }
    i += 1;
  }
  red
}

fn main() -> i32 {
  let ctx = match webgl.new(webgl.settings("webgl.claim-tri", 8, 8)) {
    Result.Ok(c) => c,
    Result.Err(_) => return 1,
  };
  let v = match ctx.createShader(webgl.ShaderKind.Vertex) {
    Result.Ok(s) => s,
    Result.Err(_) => return 2,
  };
  let _ = ctx.shaderSource(v, "attribute vec2 a_pos; void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }");
  let _ = ctx.compileShader(v);
  match ctx.shaderStatus(v) {
    Result.Err(_) => return 3,
    Result.Ok(false) => return 4,
    Result.Ok(true) => {},
  }
  let f = match ctx.createShader(webgl.ShaderKind.Fragment) {
    Result.Ok(s) => s,
    Result.Err(_) => return 5,
  };
  let _ = ctx.shaderSource(f, "precision mediump float; uniform float u_tint; void main() { gl_FragColor = vec4(1.0, 0.0, 0.0, u_tint); }");
  let _ = ctx.compileShader(f);
  match ctx.shaderStatus(f) {
    Result.Err(_) => return 6,
    Result.Ok(false) => return 7,
    Result.Ok(true) => {},
  }
  let p = match ctx.createProgram() {
    Result.Ok(prog) => prog,
    Result.Err(_) => return 8,
  };
  let _ = ctx.attachShader(p, v);
  let _ = ctx.attachShader(p, f);
  let _ = ctx.linkProgram(p);
  match ctx.programStatus(p) {
    Result.Err(_) => return 9,
    Result.Ok(false) => return 10,
    Result.Ok(true) => {},
  }
  let _ = ctx.useProgram(p);
  let loc = match ctx.attribLocation(p, "a_pos") {
    Result.Ok(l) => l,
    Result.Err(_) => return 11,
  };
  if loc != 0 {
    return 12;
  }
  let u = match ctx.uniformLocation(p, "u_tint") {
    Result.Ok(l) => l,
    Result.Err(_) => return 13,
  };
  if u != 0 {
    return 14;
  }
  let b = match ctx.createBuffer() {
    Result.Ok(buf) => buf,
    Result.Err(_) => return 15,
  };
  let _ = ctx.bindBuffer(webgl.ARRAY_BUFFER, b);
  let verts: Array[f32] = [0.0, 1.0, -1.0, -1.0, 1.0, -1.0];
  match ctx.bufferData(webgl.ARRAY_BUFFER, webgl.f32Bytes(verts)) {
    Result.Err(_) => return 16,
    Result.Ok(24) => {},
    Result.Ok(_) => return 17,
  }
  let _ = ctx.enable(webgl.DEPTH_TEST);
  let _ = ctx.vertexAttribPointer(loc, 2, webgl.FLOAT, false, 0, 0);
  let _ = ctx.uniform1f(u, 1.0);
  let _ = ctx.viewport(0, 0, 8, 8);
  let _ = ctx.clearColor(0.0, 0.0, 0.0, 1.0);
  let _ = ctx.clear(webgl.COLOR_BUFFER_BIT);
  let _ = ctx.drawArrays(webgl.TRIANGLES, 0, 3);
  let mut frame = Bytes.new(webgl.pixelsLen(8, 8), 0);
  match ctx.readPixels(0, 0, 8, 8, frame) {
    Result.Err(_) => return 18,
    Result.Ok(256) => {},
    Result.Ok(_) => return 19,
  }
  // The recorded coverage law, rebuilt per pixel: red over the opaque
  // black clear exactly where x + y >= 7 (36 red pixels), the alpha a
  // full 255 everywhere.
  let mut red = 0;
  let mut i = 0;
  while i < 64 {
    let x = i % 8;
    let y = i / 8;
    if webgl.pixelA(frame, i) != 255 {
      return 20;
    }
    if x + y >= 7 {
      if webgl.pixelR(frame, i) != 255 || webgl.pixelG(frame, i) != 0 || webgl.pixelB(frame, i) != 0 {
        return 21;
      }
      red += 1;
    } else {
      if webgl.pixelR(frame, i) != 0 || webgl.pixelG(frame, i) != 0 || webgl.pixelB(frame, i) != 0 {
        return 22;
      }
    }
    i += 1;
  }
  if red != 36 {
    return 23;
  }
  if red != redCount(frame) {
    return 24;
  }
  // The pinned state reads: the clear color's alpha and the viewport's
  // width, decoded from the recording's little-endian words.
  match ctx.getFloats(webgl.COLOR_CLEAR_VALUE, 4) {
    Result.Err(_) => return 25,
    Result.Ok(a) => {
      if a[0] != 0.0 || a[1] != 0.0 || a[2] != 0.0 || a[3] != 1.0 {
        return 26;
      }
    },
  }
  match ctx.getInts(webgl.VIEWPORT, 4) {
    Result.Err(_) => return 27,
    Result.Ok(xs) => {
      if xs[0] != 0 || xs[1] != 0 || xs[2] != 8 || xs[3] != 8 {
        return 28;
      }
    },
  }
  0
}
`,
  "",
  0,
];

// webgl/lifetime-law — the context and resource handles' whole lives
// through the real pipeline, leak free: a mismatching call refuses the
// replay mismatch without consuming anything (the recorded call made next
// matches), the reads' no-clip law refuses the small ask and the wider ask
// made next matches the same recorded command, the ownership law releases
// the stream's own buffer (a use after it and a second delete refuse named
// at the counter), the explicit close answers once and every later call
// refuses positioned at the tombstoned counter, and a context dropped
// mid-draw releases the fixture name for a fresh create that re-arms the
// stream from its top.
export const webglLifetime = [
  "webgl/lifetime-law",
  "STDDEP " + `import "web/webgl";

fn droppedMidDraw() -> i32 {
  let ctx = match webgl.new(webgl.settings("webgl.claim-tri", 8, 8)) {
    Result.Ok(c) => c,
    Result.Err(_) => return 1,
  };
  let v = match ctx.createShader(webgl.ShaderKind.Vertex) {
    Result.Ok(s) => s,
    Result.Err(_) => return 2,
  };
  let _ = ctx.shaderSource(v, "attribute vec2 a_pos; void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }");
  let _ = ctx.compileShader(v);
  let _ = ctx.shaderStatus(v);
  0
}

fn main() -> i32 {
  let mut ctx = match webgl.new(webgl.settings("webgl.claim-tri", 8, 8)) {
    Result.Ok(c) => c,
    Result.Err(_) => return 1,
  };
  // A call the recording does not carry at this position — a state read
  // where the stream's next is createShader — refuses the replay mismatch
  // and moves nothing: the recorded call made next matches.
  match ctx.getFloats(webgl.COLOR_CLEAR_VALUE, 4) {
    Result.Err(e) => {
      if webgl.errMsg(e) != "replay mismatch" {
        return 2;
      }
      if webgl.errPos(e) != 0 {
        return 3;
      }
    },
    Result.Ok(_) => return 4,
  }
  let v = match ctx.createShader(webgl.ShaderKind.Vertex) {
    Result.Ok(s) => s,
    Result.Err(_) => return 5,
  };
  let _ = ctx.shaderSource(v, "attribute vec2 a_pos; void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }");
  let _ = ctx.compileShader(v);
  let _ = ctx.shaderStatus(v);
  let f = match ctx.createShader(webgl.ShaderKind.Fragment) {
    Result.Ok(s) => s,
    Result.Err(_) => return 6,
  };
  let _ = ctx.shaderSource(f, "precision mediump float; uniform float u_tint; void main() { gl_FragColor = vec4(1.0, 0.0, 0.0, u_tint); }");
  let _ = ctx.compileShader(f);
  let _ = ctx.shaderStatus(f);
  let p = match ctx.createProgram() {
    Result.Ok(prog) => prog,
    Result.Err(_) => return 7,
  };
  let _ = ctx.attachShader(p, v);
  let _ = ctx.attachShader(p, f);
  let _ = ctx.linkProgram(p);
  let _ = ctx.programStatus(p);
  let _ = ctx.useProgram(p);
  let loc = match ctx.attribLocation(p, "a_pos") {
    Result.Ok(l) => l,
    Result.Err(_) => return 8,
  };
  let u = match ctx.uniformLocation(p, "u_tint") {
    Result.Ok(l) => l,
    Result.Err(_) => return 9,
  };
  let mut b = match ctx.createBuffer() {
    Result.Ok(buf) => buf,
    Result.Err(_) => return 10,
  };
  let _ = ctx.bindBuffer(webgl.ARRAY_BUFFER, b);
  let verts: Array[f32] = [0.0, 1.0, -1.0, -1.0, 1.0, -1.0];
  let _ = ctx.bufferData(webgl.ARRAY_BUFFER, webgl.f32Bytes(verts));
  let _ = ctx.enable(webgl.DEPTH_TEST);
  let _ = ctx.vertexAttribPointer(loc, 2, webgl.FLOAT, false, 0, 0);
  let _ = ctx.uniform1f(u, 1.0);
  let _ = ctx.viewport(0, 0, 8, 8);
  let _ = ctx.clearColor(0.0, 0.0, 0.0, 1.0);
  let _ = ctx.clear(webgl.COLOR_BUFFER_BIT);
  let _ = ctx.drawArrays(webgl.TRIANGLES, 0, 3);
  let mut frame = Bytes.new(webgl.pixelsLen(8, 8), 0);
  match ctx.readPixels(0, 0, 8, 8, frame) {
    Result.Err(_) => return 11,
    Result.Ok(256) => {},
    Result.Ok(_) => return 12,
  }
  // The no-clip law: an ask smaller than the recorded state refuses the
  // invalid argument, consumes nothing, and the wider ask made next
  // matches the same recorded command.
  match ctx.getFloats(webgl.COLOR_CLEAR_VALUE, 2) {
    Result.Err(e) => {
      if webgl.errMsg(e) != "invalid argument" {
        return 13;
      }
      if webgl.errPos(e) != 27 {
        return 14;
      }
    },
    Result.Ok(_) => return 15,
  }
  match ctx.getFloats(webgl.COLOR_CLEAR_VALUE, 4) {
    Result.Err(_) => return 16,
    Result.Ok(a) => {
      if a[3] != 1.0 {
        return 17;
      }
    },
  }
  let _ = ctx.getInts(webgl.VIEWPORT, 4);
  // The ownership law: the stream's own buffer released; a use of it
  // after — a bind naming it — refuses named at the counter, and a second
  // delete is the same state named. The stream had moved 29 commands.
  match b.delete() {
    Result.Err(_) => return 18,
    Result.Ok(_) => {},
  }
  match ctx.bindBuffer(webgl.ARRAY_BUFFER, b) {
    Result.Err(e) => {
      if webgl.errMsg(e) != "handle not live" {
        return 19;
      }
      if webgl.errPos(e) != 29 {
        return 20;
      }
    },
    Result.Ok(_) => return 21,
  }
  match b.delete() {
    Result.Err(e) => {
      if webgl.errMsg(e) != "handle not live" {
        return 22;
      }
      if webgl.errPos(e) != 29 {
        return 23;
      }
    },
    Result.Ok(_) => return 24,
  }
  // The lifetime law: the explicit close answers once; the second close
  // and every later call refuse named, positioned at the tombstoned
  // counter.
  match ctx.close() {
    Result.Err(_) => return 25,
    Result.Ok(_) => {},
  }
  if ctx.isLive() {
    return 26;
  }
  match ctx.close() {
    Result.Ok(_) => return 27,
    Result.Err(e) => {
      if webgl.errMsg(e) != "handle not live" {
        return 28;
      }
      if webgl.errPos(e) != 29 {
        return 29;
      }
    },
  }
  match ctx.readPixels(0, 0, 8, 8, frame) {
    Result.Ok(_) => return 30,
    Result.Err(e) => {
      if webgl.errMsg(e) != "handle not live" {
        return 31;
      }
      if webgl.errPos(e) != 29 {
        return 32;
      }
    },
  }
  // The drop law, rho side: the helper's context dies at return —
  // mid-draw, its shader built and never drawn — and the fixture name is
  // free at once; the fresh create re-arms the stream from its top (the
  // first command matches again).
  droppedMidDraw();
  let ctx2 = match webgl.new(webgl.settings("webgl.claim-tri", 8, 8)) {
    Result.Ok(c) => c,
    Result.Err(_) => return 33,
  };
  let v2 = match ctx2.createShader(webgl.ShaderKind.Vertex) {
    Result.Ok(s) => s,
    Result.Err(_) => return 34,
  };
  let _ = ctx2.shaderSource(v2, "attribute vec2 a_pos; void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }");
  let _ = ctx2.compileShader(v2);
  let _ = ctx2.shaderStatus(v2);
  0
}
`,
  "",
  0,
];

export const stdWebgl = [webglRoundTrip, webglLifetime];
