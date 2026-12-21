// The recorded-device unit's laws: webgpu. Each probe is a STDDEP program
// the claimcheck host runs against the replay group's probe transcript —
// one recorded session (webgpu.claim-gauss, the gauss dispatch the
// fixtures carry), the same command stream std/tests/fixtures/webgpu
// carries, its bytes generated through the unit's own encoders — and pins
// the whole law leak-free: the round trip through the real pipeline (the
// recorded adapter's facts read back, the pipeline built, the queue write
// riding the unit's own word encoder, the dispatch answered from the
// fixture's recorded storage bytes, the copy home, the mapped read
// byte-exact per element), and the lifetime law (a mismatching call
// refuses without consuming anything and the recorded call made next
// matches, the mapped range's no-clip law, the pass and map state laws,
// the ownership law's use-after-destroy and double-destroy refusals, the
// positioned close-twice and read-after-close, a device dropped
// mid-session releasing the fixture name for a fresh create that re-arms
// the stream).
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// The probe transcript, in the fixture format the group's header spells
// (raw JSON text — the claimcheck host parses it through the compiler's
// parseWebgpuTranscript). The command stream is the gauss session
// std/tests/fixtures/webgpu carries, its bytes generated through the real
// pipeline (the unit's own word encoder and stageRows).
export const webgpuProbeTranscripts = [
  '{"name": "webgpu.claim-gauss", "adapter": {"vendor": "rho-replay", "architecture": "recorded", "device": "rho-replay-gpu-1", "description": "the recorded adapter — no GPU behind it", "limits": {"maxBufferSize": 268435456, "maxStorageBufferBindingSize": 134217728, "maxComputeWorkgroupsPerDimension": 65535}, "features": ["shader-f16", "timestamp-query"]}, "commands": [{"command": "createBuffer", "args": [32, 136], "ret": 1}, {"command": "queueWriteBuffer", "args": [1, 0], "data": "0100000002000000030000000400000005000000060000000700000008000000"}, {"command": "createShaderModule", "src": "@group(0) @binding(0) var<storage, read> input: array<u32>; @group(0) @binding(1) var<storage, read_write> output: array<u32>; @compute @workgroup_size(8) fn main(@builtin(global_invocation_id) gid: vec3<u32>) { let i = gid.x; output[i] = input[i] * input[i]; }", "ret": 2}, {"command": "createComputePipeline", "args": [2], "ret": 3}, {"command": "createBuffer", "args": [32, 132], "ret": 4}, {"command": "createBuffer", "args": [32, 9], "ret": 5}, {"command": "createEncoder", "ret": 6}, {"command": "beginComputePass"}, {"command": "setPipeline", "args": [3]}, {"command": "dispatchWorkgroups", "args": [1, 1, 1], "outputs": {"4": "0100000004000000090000001000000019000000240000003100000040000000"}}, {"command": "endComputePass"}, {"command": "copyBufferToBuffer", "args": [4, 0, 5, 0, 32]}, {"command": "finish"}, {"command": "submit", "args": [5]}]}',
];

// webgpu/round-trip-law — the recorded dispatch through the real pipeline,
// leak free: the recorded adapter's facts read back (the identity strings,
// the three limits, the feature set), the pipeline built (the module's
// recorded source, the pipeline over it), the input store riding the
// unit's own word encoder (32 bytes committed), the dispatch answered from
// the fixture's recorded storage bytes, the copy home, and the mapped
// read byte-exact per element — every word equal to the rebuilt square and
// the whole block byte-equal against the same encoder's spelling.
export const webgpuRoundTrip = [
  "webgpu/round-trip-law",
  "STDDEP " + `import "std/text";
import "web/webgpu";

fn main() -> i32 {
  let dev = match webgpu.new(webgpu.settings("webgpu.claim-gauss")) {
    Result.Ok(d) => d,
    Result.Err(_) => return 1,
  };
  match dev.adapterVendor() {
    Result.Err(_) => return 2,
    Result.Ok("rho-replay") => {},
    Result.Ok(_) => return 3,
  }
  match dev.adapterDescription() {
    Result.Err(_) => return 4,
    Result.Ok(s) => {
      if text.substring(s, 0, 19) != "the recorded adapte" {
        return 5;
      }
    },
  }
  let maxBuf = match dev.limitMaxBufferSize() {
    Result.Err(_) => return 6,
    Result.Ok(n) => n,
  };
  if maxBuf != 268435456i64 {
    return 7;
  }
  let maxGroups = match dev.limitMaxWorkgroupsPerDimension() {
    Result.Err(_) => return 8,
    Result.Ok(n) => n,
  };
  if maxGroups != 65535i64 {
    return 9;
  }
  match dev.hasFeature(webgpu.Feature.ShaderF16) {
    Result.Err(_) => return 10,
    Result.Ok(false) => return 11,
    Result.Ok(true) => {},
  }
  let mut input = match dev.createBuffer(32i64, webgpu.STORAGE | webgpu.COPY_DST) {
    Result.Ok(b) => b,
    Result.Err(_) => return 12,
  };
  match dev.queueWriteBuffer(input, 0i64, webgpu.u32Bytes([1, 2, 3, 4, 5, 6, 7, 8])) {
    Result.Err(_) => return 13,
    Result.Ok(_) => {},
  }
  let module = match dev.createShaderModule("@group(0) @binding(0) var<storage, read> input: array<u32>; @group(0) @binding(1) var<storage, read_write> output: array<u32>; @compute @workgroup_size(8) fn main(@builtin(global_invocation_id) gid: vec3<u32>) { let i = gid.x; output[i] = input[i] * input[i]; }") {
    Result.Ok(m) => m,
    Result.Err(_) => return 14,
  };
  let pipe = match dev.createComputePipeline(module) {
    Result.Ok(p) => p,
    Result.Err(_) => return 15,
  };
  let mut output = match dev.createBuffer(32i64, webgpu.STORAGE | webgpu.COPY_SRC) {
    Result.Ok(b) => b,
    Result.Err(_) => return 16,
  };
  let staging = match dev.createBuffer(32i64, webgpu.MAP_READ | webgpu.COPY_DST) {
    Result.Ok(b) => b,
    Result.Err(_) => return 17,
  };
  let mut enc = match dev.createCommandEncoder() {
    Result.Ok(e) => e,
    Result.Err(_) => return 18,
  };
  match enc.beginComputePass() {
    Result.Err(_) => return 19,
    Result.Ok(_) => {},
  }
  match enc.setPipeline(pipe) {
    Result.Err(_) => return 20,
    Result.Ok(_) => {},
  }
  match enc.dispatchWorkgroups(1, 1, 1) {
    Result.Err(_) => return 21,
    Result.Ok(_) => {},
  }
  match enc.endComputePass() {
    Result.Err(_) => return 22,
    Result.Ok(_) => {},
  }
  match enc.copyBufferToBuffer(output, 0i64, staging, 0i64, 32i64) {
    Result.Err(_) => return 23,
    Result.Ok(_) => {},
  }
  let cb = match enc.finish() {
    Result.Ok(done) => done,
    Result.Err(_) => return 24,
  };
  if cb.commandCount() != 5 {
    return 25;
  }
  match dev.queueSubmit(cb) {
    Result.Err(_) => return 26,
    Result.Ok(_) => {},
  }
  match staging.map(webgpu.MapMode.Read) {
    Result.Err(_) => return 27,
    Result.Ok(_) => {},
  }
  let mut words = Bytes.new(32, 0);
  match staging.getMappedRange(0i64, words) {
    Result.Err(_) => return 28,
    Result.Ok(32) => {},
    Result.Ok(_) => return 29,
  }
  // The recorded coverage law, rebuilt per element: the squares of the
  // first eight counting words, byte-exact against the same encoder's
  // spelling of the same array.
  let want = webgpu.u32Bytes([1, 4, 9, 16, 25, 36, 49, 64]);
  let mut i = 0;
  while i < 8 {
    if webgpu.u32At(words, i) != (i + 1) * (i + 1) {
      return 30;
    }
    if want.get(i * 4) != words.get(i * 4) || want.get(i * 4 + 1) != words.get(i * 4 + 1) ||
      want.get(i * 4 + 2) != words.get(i * 4 + 2) || want.get(i * 4 + 3) != words.get(i * 4 + 3) {
      return 31;
    }
    i += 1;
  }
  let _ = staging.unmap();
  0
}
`,
  "",
  0,
];

// webgpu/lifetime-law — the device and resource handles' whole lives
// through the real pipeline, leak free: a mismatching call refuses the
// replay mismatch without consuming anything (the recorded call made next
// matches), the mapped range's no-clip law refuses the range that leaves
// the buffer, the pass and map state laws refuse the named states, the
// ownership law releases the stream's own staging buffer (a use after it
// and a second destroy refuse named at the counter), a dispatch naming a
// destroyed output refuses without consuming, the explicit close answers
// once and every later call refuses positioned at the tombstoned counter,
// and a device dropped mid-session releases the fixture name for a fresh
// create that re-arms the stream from its top.
export const webgpuLifetime = [
  "webgpu/lifetime-law",
  "STDDEP " + `import "web/webgpu";

fn droppedMidSession() -> i32 {
  let dev = match webgpu.new(webgpu.settings("webgpu.claim-gauss")) {
    Result.Ok(d) => d,
    Result.Err(_) => return 1,
  };
  let mut input = match dev.createBuffer(32i64, webgpu.STORAGE | webgpu.COPY_DST) {
    Result.Ok(b) => b,
    Result.Err(_) => return 2,
  };
  let _ = dev.queueWriteBuffer(input, 0i64, webgpu.u32Bytes([1, 2, 3, 4, 5, 6, 7, 8]));
  0
}

fn main() -> i32 {
  let mut dev = match webgpu.new(webgpu.settings("webgpu.claim-gauss")) {
    Result.Ok(d) => d,
    Result.Err(_) => return 1,
  };
  // A call the recording does not carry at this position — an encoder
  // create where the stream's next is the input buffer's — refuses the
  // replay mismatch and moves nothing: the recorded call made next
  // matches.
  match dev.createCommandEncoder() {
    Result.Err(e) => {
      if webgpu.errMsg(e) != "replay mismatch" {
        return 2;
      }
      if webgpu.errPos(e) != 0 {
        return 3;
      }
    },
    Result.Ok(_) => return 4,
  }
  let mut input = match dev.createBuffer(32i64, webgpu.STORAGE | webgpu.COPY_DST) {
    Result.Ok(b) => b,
    Result.Err(_) => return 5,
  };
  // The byte law: a write whose bytes differ from the recording is the
  // replay mismatch, and it commits nothing.
  match dev.queueWriteBuffer(input, 0i64, webgpu.u32Bytes([9, 9, 9, 9, 9, 9, 9, 9])) {
    Result.Err(e) => {
      if webgpu.errMsg(e) != "replay mismatch" {
        return 6;
      }
      if webgpu.errPos(e) != 1 {
        return 7;
      }
    },
    Result.Ok(_) => return 8,
  }
  match dev.queueWriteBuffer(input, 0i64, webgpu.u32Bytes([1, 2, 3, 4, 5, 6, 7, 8])) {
    Result.Err(_) => return 9,
    Result.Ok(_) => {},
  }
  let module = match dev.createShaderModule("@group(0) @binding(0) var<storage, read> input: array<u32>; @group(0) @binding(1) var<storage, read_write> output: array<u32>; @compute @workgroup_size(8) fn main(@builtin(global_invocation_id) gid: vec3<u32>) { let i = gid.x; output[i] = input[i] * input[i]; }") {
    Result.Ok(m) => m,
    Result.Err(_) => return 10,
  };
  let pipe = match dev.createComputePipeline(module) {
    Result.Ok(p) => p,
    Result.Err(_) => return 11,
  };
  let mut output = match dev.createBuffer(32i64, webgpu.STORAGE | webgpu.COPY_SRC) {
    Result.Ok(b) => b,
    Result.Err(_) => return 12,
  };
  let mut staging = match dev.createBuffer(32i64, webgpu.MAP_READ | webgpu.COPY_DST) {
    Result.Ok(b) => b,
    Result.Err(_) => return 13,
  };
  let mut enc = match dev.createCommandEncoder() {
    Result.Ok(e) => e,
    Result.Err(_) => return 14,
  };
  match enc.beginComputePass() {
    Result.Err(_) => return 15,
    Result.Ok(_) => {},
  }
  // The state laws: a pass already open, a dispatch with no pipeline
  // current — each refuses the named state at the counter and consumes
  // nothing.
  match enc.beginComputePass() {
    Result.Err(e) => {
      if webgpu.errMsg(e) != "invalid state" {
        return 16;
      }
      if webgpu.errPos(e) != 8 {
        return 17;
      }
    },
    Result.Ok(_) => return 18,
  }
  match enc.dispatchWorkgroups(1, 1, 1) {
    Result.Err(e) => {
      if webgpu.errMsg(e) != "invalid state" {
        return 19;
      }
      if webgpu.errPos(e) != 8 {
        return 20;
      }
    },
    Result.Ok(_) => return 21,
  }
  match enc.setPipeline(pipe) {
    Result.Err(_) => return 22,
    Result.Ok(_) => {},
  }
  match enc.dispatchWorkgroups(1, 1, 1) {
    Result.Err(_) => return 23,
    Result.Ok(_) => {},
  }
  match enc.endComputePass() {
    Result.Err(_) => return 24,
    Result.Ok(_) => {},
  }
  match enc.copyBufferToBuffer(output, 0i64, staging, 0i64, 32i64) {
    Result.Err(_) => return 25,
    Result.Ok(_) => {},
  }
  let cb = match enc.finish() {
    Result.Ok(done) => done,
    Result.Err(_) => return 26,
  };
  match dev.queueSubmit(cb) {
    Result.Err(_) => return 27,
    Result.Ok(_) => {},
  }
  match staging.map(webgpu.MapMode.Read) {
    Result.Err(_) => return 28,
    Result.Ok(_) => {},
  }
  // The no-clip law: a range that leaves the buffer refuses the invalid
  // argument and consumes nothing.
  let mut wide = Bytes.new(32, 0);
  match staging.getMappedRange(16i64, wide) {
    Result.Err(e) => {
      if webgpu.errMsg(e) != "invalid argument" {
        return 29;
      }
      if webgpu.errPos(e) != 14 {
        return 30;
      }
    },
    Result.Ok(_) => return 31,
  }
  let mut words = Bytes.new(32, 0);
  match staging.getMappedRange(0i64, words) {
    Result.Err(_) => return 32,
    Result.Ok(32) => {},
    Result.Ok(_) => return 33,
  }
  if webgpu.u32At(words, 7) != 64 {
    return 34;
  }
  let _ = staging.unmap();
  // The ownership law: the stream's own staging buffer released; a use of
  // it after — a map naming it — refuses named at the counter, and a
  // second destroy is the same state named. The stream had moved 14
  // commands.
  match staging.destroy() {
    Result.Err(_) => return 35,
    Result.Ok(_) => {},
  }
  match staging.map(webgpu.MapMode.Read) {
    Result.Err(e) => {
      if webgpu.errMsg(e) != "handle not live" {
        return 36;
      }
      if webgpu.errPos(e) != 14 {
        return 37;
      }
    },
    Result.Ok(_) => return 38,
  }
  match staging.destroy() {
    Result.Err(e) => {
      if webgpu.errMsg(e) != "handle not live" {
        return 39;
      }
      if webgpu.errPos(e) != 14 {
        return 40;
      }
    },
    Result.Ok(_) => return 41,
  }
  // The lifetime law: the explicit close answers once; the second close
  // and every later call refuse named, positioned at the tombstoned
  // counter.
  match dev.close() {
    Result.Err(_) => return 42,
    Result.Ok(_) => {},
  }
  if dev.isLive() {
    return 43;
  }
  match dev.close() {
    Result.Ok(_) => return 44,
    Result.Err(e) => {
      if webgpu.errMsg(e) != "handle not live" {
        return 45;
      }
      if webgpu.errPos(e) != 14 {
        return 46;
      }
    },
  }
  match dev.createBuffer(8i64, webgpu.STORAGE) {
    Result.Ok(_) => return 47,
    Result.Err(e) => {
      if webgpu.errMsg(e) != "handle not live" {
        return 48;
      }
      if webgpu.errPos(e) != 14 {
        return 49;
      }
    },
  }
  // The drop law, rho side: the helper's device dies at return —
  // mid-session, its input written and never read — and the fixture name
  // is free at once; the fresh create re-arms the stream from its top (the
  // first command matches again).
  droppedMidSession();
  let dev2 = match webgpu.new(webgpu.settings("webgpu.claim-gauss")) {
    Result.Ok(d) => d,
    Result.Err(_) => return 50,
  };
  let mut input2 = match dev2.createBuffer(32i64, webgpu.STORAGE | webgpu.COPY_DST) {
    Result.Ok(b) => b,
    Result.Err(_) => return 51,
  };
  match dev2.queueWriteBuffer(input2, 0i64, webgpu.u32Bytes([1, 2, 3, 4, 5, 6, 7, 8])) {
    Result.Err(_) => return 52,
    Result.Ok(_) => {},
  }
  0
}
`,
  "",
  0,
];

export const stdWebgpu = [webgpuRoundTrip, webgpuLifetime];
