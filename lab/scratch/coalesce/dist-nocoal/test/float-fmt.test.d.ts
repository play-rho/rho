/**
 * End-to-end tests of float printing: the compiled `rho_fmt_f64` and
 * `rho_fmt_f32` are checked against two independent references, over the
 * classic values and a seeded sweep across the whole double space.
 *
 * The oracle follows the definition, not the algorithm: find the shortest
 * `toPrecision` digits that read back as the same number, then expand them to
 * a plain decimal string with BigInt arithmetic (no exponent, the way Rust's
 * Display prints). `shortest-digits.ts` is the Dragon4 reference the runtime
 * implements; the tests check the two against each other and against the
 * oracle, and the compiled module against all three.
 */
export {};
//# sourceMappingURL=float-fmt.test.d.ts.map