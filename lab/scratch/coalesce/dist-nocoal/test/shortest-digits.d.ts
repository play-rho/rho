/**
 * Reference for the runtime's float formatter.
 *
 * The shortest decimal digits that read back as the same double, written with
 * BigInt so that the algorithm can be read as it is described in
 * `src/wasm/fmt_float.ts`. The layout spells magnitudes out in full the way
 * Rust's Display does: no exponent anywhere. The tests check the digits
 * against JavaScript's `toPrecision` round-trip and the runtime's output
 * against both.
 */
/** digits d1..dn and k, such that |x| = 0.d1...dn × 10^k. `x` must be finite and not zero. */
export declare function shortestDigits(x: number): {
    digits: number[];
    k: number;
};
/** Carry a rounded-up 10, then drop digits that became zero. */
export declare function normalizeDigits(digits: number[], k: number): {
    digits: number[];
    k: number;
};
/**
 * Lay the digits out the way Rust's Display does: never an exponent, so a
 * magnitude is spelled out in full in either direction.
 */
export declare function layoutDigits(digits: number[], k: number, negative: boolean): string;
/** The text of a double as the runtime writes it. */
export declare function referenceFormat(x: number): string;
/** What JavaScript writes for the same double, in the runtime's words for nan and infinity. */
export declare function javascriptFormat(x: number): string;
//# sourceMappingURL=shortest-digits.d.ts.map