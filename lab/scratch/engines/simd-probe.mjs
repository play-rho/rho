// The EXACT simdSupported() probe from packages/compiler/src/host.ts
// (verbatim bytes), runnable under any JS engine. Prints the feature answer
// plus the engine's self-description where available.
//
//   (func (param v128 v128) (result v128) local.get 0; local.get 1; f32x4.add)

function makeProbe() {
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic + version
    0x01, 0x07, 0x01, 0x60, 0x02, 0x7b, 0x7b, 0x01, 0x7b, // type: (v128, v128) -> v128
    0x03, 0x02, 0x01, 0x00, // func section: one function, type 0
    0x07, 0x05, 0x01, 0x01, 0x61, 0x00, 0x00, // export "a" -> func 0
    0x0a, 0x0b, 0x01, 0x09, 0x00, // code section: body size 9, 0 locals
    0x20, 0x00, // local.get 0
    0x20, 0x01, // local.get 1
    0xfd, 0xe4, 0x01, // f32x4.add
    0x0b, // end
  ]);
}

export { makeProbe };
