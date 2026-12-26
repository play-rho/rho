// The SIMD-off build's claims: a build whose features list is the EXACT
// empty list ([] — simdSurfaceEnabled's spelled-default law) rejects every
// SIMD spelling the typed and raw surfaces own through the E0300 gate at
// the use site, and a scalar program compiles to a module whose rho_abi
// section records NO feature — the recording is per byte, so an empty
// record is the claim that no v128 byte slipped into the module.
//
// "SIMDOFF <source>" selects the runner's SIMDOFF pass (tools/
// claimcheck.mjs): wantOut "DIAG" pins the refusal naming wantRet.message,
// any other wantOut runs the scalar law (compile clean, abi records
// nothing, main() answers wantRet, leak-free).
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const simdoff = [
  // The scalar law: an ordinary arithmetic program compiles clean under
  // features=[] — and the module it produces carries no recorded feature
  // (the pass reads the rho_abi section; a recorded tier would mean the
  // build asked off but the bytes still need simd). 0+1+4+9+...+81 = 285.
  ["simdoff/scalar-baseline-abi-empty", "SIMDOFF " + `fn main() -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < 10 {
    s += i * i;
    i += 1;
  }
  return s;
}
`, "", 285],

  // The typed surface's splat refuses by name — the message names the
  // spelling (F32x4.splat) and the feature flag.
  ["simdoff/e0213-typed-splat-reject", "SIMDOFF " + `fn main() -> i32 {
  let v = F32x4.splat(1.0);
  return v.lane(0) as i32;
}
`, "DIAG", { message: "SIMD method 'F32x4.splat' is disabled" }],

  // The typed operators refuse through their operands' gate: the splat that
  // builds the receiver is the first SIMD spelling the checker meets, and
  // the operator itself never type-checks past it.
  ["simdoff/e0213-typed-operator-reject", "SIMDOFF " + `fn main() -> i32 {
  let a = I32x4.splat(1);
  let b = I32x4.splat(2);
  return (a + b).lane(0);
}
`, "DIAG", { message: "SIMD method 'I32x4.splat' is disabled" }],

  // The array window load refuses at its own name — the vectorizer's
  // vocabulary is gated with the builtin surface.
  ["simdoff/e0213-typed-window-load-reject", "SIMDOFF " + `fn main() -> i32 {
  let mut xs: Array[f32] = Array.new();
  xs.push(1.0);
  let w = xs.loadF32x4(0);
  return 0;
}
`, "DIAG", { message: "SIMD method 'loadF32x4' is disabled" }],

  // The window store the same way (the value argument's splat gates beside
  // the store's own name).
  ["simdoff/e0213-typed-window-store-reject", "SIMDOFF " + `fn main() -> i32 {
  let mut xs: Array[f32] = Array.new();
  xs.push(1.0);
  xs.storeF32x4(0, F32x4.splat(2.0));
  return 0;
}
`, "DIAG", { message: "SIMD method 'storeF32x4' is disabled" }],

  // The conversions are associated functions — the gate names the full
  // qualified spelling (F32x4.convertI32x4S).
  ["simdoff/e0213-typed-conversion-reject", "SIMDOFF " + `fn main() -> i32 {
  let iv = I32x4.splat(7);
  let fv = F32x4.convertI32x4S(iv);
  return 0;
}
`, "DIAG", { message: "SIMD method 'F32x4.convertI32x4S' is disabled" }],

  // The raw surface's TYPE spelling refuses in a type position through its
  // own gate voice — no annotation can slip a v128 slot into a module whose
  // abi must record nothing.
  ["simdoff/e0213-raw-type-reject", "SIMDOFF " + `fn main() -> i32 {
  let v: V128 = (1).i32x4Splat();
  return 0;
}
`, "DIAG", { message: "the SIMD vector type 'V128' is disabled" }],

  // The raw surface's method spelling refuses at its family-prefixed name.
  ["simdoff/e0213-raw-method-reject", "SIMDOFF " + `fn main() -> i32 {
  let v = (1).i32x4Splat();
  return 0;
}
`, "DIAG", { message: "SIMD method 'i32x4Splat' is disabled" }],
];
