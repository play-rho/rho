/**
 * `rho_fmt_f64` and `rho_fmt_f32`: the text of a floating-point number.
 *
 * The digits are the shortest decimal that reads back as the same number,
 * which is what Rust's `{}` Display writes: `0.1` is written `0.1`, not
 * `0.10000000000000001`. The layout never uses an exponent: a magnitude is
 * spelled out in full (`1e10` as `10000000000`, `1e-10` as `0.0000000001`),
 * a whole number has no fractional part (`2.0` as `2`, `-0.0` as `-0`), and
 * the specials are `inf`, `-inf` and `nan`. `test/shortest-digits.ts` is the
 * same algorithm written with BigInt; the tests check the two against each
 * other and against a JavaScript oracle.
 *
 * Algorithm: Dragon4 in its shortest form (Steele & White; Burger & Dybvig).
 * A number is `f * 2^e` with `f` one above the mantissa width (53 bits for a
 * double, 24 for a float). The digits come one at a time from the fraction
 * `R / S`, which starts as the value itself. Two margins, `MP` and `MM`, say
 * how far the digits written so far are from the midpoints to the neighbours
 * above and below; the digits stop as soon as they lie between the margins.
 * Both widths run through the same body: only the way the raw bits are read
 * and the mantissa and exponent constants differ.
 *
 * The numbers do not fit in 64 bits (`S` reaches 2^1076), so they are small
 * bignums: at most `LIMBS` little-endian 32-bit limbs in the runtime's
 * scratch memory, kept without leading zero limbs. Every helper here is put
 * into a module only when something in the module calls it.
 */
/** Resolves a runtime function name to its index in the module. */
export type IndexOf = (name: string) => number;
/**
 * The helpers behind `rho_fmt_f64` and `rho_fmt_f32`, in call order. `calls`
 * names the runtime functions each one calls, so that a module that uses one
 * gets the others.
 */
export declare function floatHelpers(): {
    name: string;
    params: number[];
    results: number[];
    calls: string[];
    body: (indexOf: IndexOf) => Uint8Array;
}[];
//# sourceMappingURL=fmt_float.d.ts.map