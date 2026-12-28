// The ndarray package's claims through a real consumer: the merged
// slices-a+b surface — construction from flat cells and a checked shape,
// the contiguous reshape, the multi-dimensional get/set, the no-temporary
// family's alias idiom (mulAddInto with out == c, the exact c = a * b + c
// single pass), and the DivZero refusal payload naming the first zero
// divisor's flat cell — imported the way any consumer spells it
// (`import "ndarray/densei32";`), compiled and run through the real
// multi-file pipeline over the repo's package roots (the STDDEP pass).
//
// Every pin is hand-computed and stated in the probe's comment; the probe
// ends at zero live objects (every Result temp drops with its frame).
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const ndarrayProbes = [
  ["ndarray/consumer-surface", "STDDEP " + `import "ndarray/densei32";
import "ndarray/densef32";

fn main() -> i32 {
  let made = densei32.from([9, 2, 7, 4, 5, 6], [2, 3]);
  let arr = match made {
    Ok(a) => a,
    Err(_) => return 1,
  };
  let reshaped = match arr.reshape([3, 2]) {
    Ok(r) => r,
    Err(_) => return 2,
  };
  let g = match reshaped.get([1, 0]) {
    Ok(v) => v,
    Err(_) => return 3,
  };
  let mut m = reshaped;
  match m.set([2, 1], 60) {
    Ok(_) => {},
    Err(_) => return 4,
  };
  let after = match m.get([2, 1]) {
    Ok(v) => v,
    Err(_) => return 5,
  };

  let a = match densei32.from([1, 2, 3, 4], [4]) {
    Ok(x) => x,
    Err(_) => return 6,
  };
  let b = match densei32.from([10, 20, 30, 40], [4]) {
    Ok(x) => x,
    Err(_) => return 7,
  };
  let cc = match densei32.from([100, 100, 100, 100], [4]) {
    Ok(x) => x,
    Err(_) => return 8,
  };
  match densei32.mulAddInto(cc, a, b, cc) {
    Ok(_) => {},
    Err(_) => return 9,
  };
  let f0 = match cc.get([0]) {
    Ok(v) => v,
    Err(_) => return 10,
  };
  let f3 = match cc.get([3]) {
    Ok(v) => v,
    Err(_) => return 11,
  };

  let num = match densei32.from([5, 9, 3], [3]) {
    Ok(x) => x,
    Err(_) => return 12,
  };
  let den = match densei32.from([1, 0, 2], [3]) {
    Ok(x) => x,
    Err(_) => return 13,
  };
  let mut divCell = -7;
  match densei32.div(num, den) {
    Ok(_) => { return 14; }
    Err(e) => {
      match e {
        densei32.NdErr.DivZero(cell) => { divCell = cell; }
        _ => { return 15; }
      }
    }
  }

  let fa = match densef32.from([1.0, 2.0], [2]) {
    Ok(x) => x,
    Err(_) => return 16,
  };
  let fb = match densef32.from([0.5, 10.0], [2]) {
    Ok(x) => x,
    Err(_) => return 17,
  };
  let fc = match densef32.from([8.0, 8.0], [2]) {
    Ok(x) => x,
    Err(_) => return 18,
  };
  match densef32.mulAddInto(fc, fa, fb, fc) {
    Ok(_) => {},
    Err(_) => { return 19; }
  }
  let ff0 = match fc.get([0]) {
    Ok(v) => v,
    Err(_) => return 20,
  };
  let ff1 = match fc.get([1]) {
    Ok(v) => v,
    Err(_) => return 21,
  };

  let ff0i = ff0 * 2.0;
  let ff1h = ff1 / 4.0;
  return g * 1000000 + after * 10000 + divCell * 100 + f0 / 10 + f3 / 100 + (ff0i as i32) + (ff1h as i32);
}
`, "", 7600137],
  ["ndarray/linalg-generic", "STDDEP " + `import "ndarray/array";
import "ndarray/linalgGeneric";
import "std/complex";

// The generic linalg surface through a real consumer: the solve of the
// exact 2x2 (x = [1, 3], det = 5), the Hermitian Cholesky of
// [[4, 2+2i],[2-2i, 6]] = L·Lᴴ with L = [[2,0],[1-i,2]] and its
// choSolve answering [1+i, 2], the compact QR of [[3],[4i]] pinning the
// phase law's R = -5 and the stored tail i/2, the dyadic inverse of
// [[1, i],[i, 1]], and the rank door — every cell exact, checked in
// code before the fold.
fn main() -> i32 {
  let a = match array.fromElements[f64]([2.0, 1.0, 1.0, 3.0], [2, 2]) {
    Ok(v) => v,
    Err(_) => return 1,
  };
  let b = match array.fromElements[f64]([5.0, 10.0], [2, 1]) {
    Ok(v) => v,
    Err(_) => return 2,
  };
  let x = match linalgGeneric.solve(a, b) {
    Ok(v) => v,
    Err(_) => return 3,
  };
  let xf = match array.toArray(x) {
    Ok(v) => v,
    Err(_) => return 4,
  };
  let x0 = xf[0];
  let x1 = xf[1];
  let d = match linalgGeneric.det(a) {
    Ok(v) => v,
    Err(_) => return 6,
  };
  let spd = match array.fromElements[complex.Complex128](
    [complex.Complex128 { re: 4.0, im: 0.0 }, complex.Complex128 { re: 2.0, im: 2.0 },
     complex.Complex128 { re: 2.0, im: -2.0 }, complex.Complex128 { re: 6.0, im: 0.0 }], [2, 2]) {
    Ok(v) => v,
    Err(_) => return 7,
  };
  let f = match linalgGeneric.cholesky(spd, linalgGeneric.Uplo.Lower) {
    Ok(v) => v,
    Err(_) => return 8,
  };
  let lf = match array.toArray(f.t) {
    Ok(v) => v,
    Err(_) => return 9,
  };
  let l10 = lf[2];
  let bb = match array.fromElements[complex.Complex128](
    [complex.Complex128 { re: 8.0, im: 8.0 }, complex.Complex128 { re: 16.0, im: 0.0 }], [2, 1]) {
    Ok(v) => v,
    Err(_) => return 10,
  };
  let cx = match linalgGeneric.choSolve(f, bb) {
    Ok(v) => v,
    Err(_) => return 11,
  };
  let cf = match array.toArray(cx) {
    Ok(v) => v,
    Err(_) => return 12,
  };
  let c0 = cf[0];
  let c1 = cf[1];
  let qra = match array.fromElements[complex.Complex128](
    [complex.Complex128 { re: 3.0, im: 0.0 }, complex.Complex128 { re: 0.0, im: 4.0 }], [2, 1]) {
    Ok(v) => v,
    Err(_) => return 14,
  };
  let qf = match linalgGeneric.qr(qra) {
    Ok(v) => v,
    Err(_) => return 15,
  };
  let rf = match array.toArray(qf.qr) {
    Ok(v) => v,
    Err(_) => return 16,
  };
  let r00 = rf[0];
  let v10 = rf[1];
  let unit = match array.fromElements[complex.Complex128](
    [complex.Complex128 { re: 1.0, im: 0.0 }, complex.Complex128 { re: 0.0, im: 1.0 },
     complex.Complex128 { re: 0.0, im: 1.0 }, complex.Complex128 { re: 1.0, im: 0.0 }], [2, 2]) {
    Ok(v) => v,
    Err(_) => return 18,
  };
  let ai = match linalgGeneric.inv(unit) {
    Ok(v) => v,
    Err(_) => return 19,
  };
  let af = match array.toArray(ai) {
    Ok(v) => v,
    Err(_) => return 20,
  };
  let i00 = af[0];
  let i01 = af[1];
  let rk = match linalgGeneric.rank(a) {
    Ok(v) => v,
    Err(_) => return 22,
  };
  if !(x0 == 1.0 && x1 == 3.0 && d == 5.0) { return 30; }
  if !(l10.re == 1.0 && l10.im == -1.0) { return 31; }
  if !(c0.re == 1.0 && c0.im == 1.0 && c1.re == 2.0 && c1.im == 0.0) { return 32; }
  if !(r00.re == -5.0 && r00.im == 0.0 && v10.re == 0.0 && v10.im == 0.5) { return 33; }
  if !(i00.re == 0.5 && i00.im == 0.0 && i01.re == 0.0 && i01.im == -0.5) { return 34; }
  if rk != 2 { return 35; }
  return x0 as i32 * 10000 + x1 as i32 * 1000 + rk * 100 + (0 - r00.re as i32) * 10 + c1.re as i32;
}
`, "", 13252],
];
