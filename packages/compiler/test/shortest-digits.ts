/**
 * Reference for the runtime's float formatter.
 *
 * The shortest decimal digits that read back as the same double, written with
 * BigInt so that the algorithm can be read as it is described in
 * `src/wasm/fmt_float.ts`. The layout is the runtime's Debug law: a whole
 * number keeps a `.0`, a magnitude whose decimal exponent sits below -4 or
 * at 16 and up goes scientific (`d[.ddd]e[-]exp`, no `+`, no zero padding),
 * and everything else is the plain decimal. The tests check the digits
 * against JavaScript's `toPrecision` round-trip and the runtime's output
 * against both.
 */

/** digits d1..dn and k, such that |x| = 0.d1...dn × 10^k. `x` must be finite and not zero. */
export function shortestDigits(x: number): { digits: number[]; k: number } {
  const buffer = new ArrayBuffer(8);
  new Float64Array(buffer)[0] = x;
  const bits = new BigUint64Array(buffer)[0]!;
  const expField = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & 0xfffffffffffffn;
  // |x| = f * 2^e
  let f: bigint;
  let e: number;
  if (expField === 0) {
    f = fraction;
    e = -1074;
  } else {
    f = fraction | (1n << 52n);
    e = expField - 1075;
  }
  const lowestMantissa = f === 1n << 52n;

  // r / s is |x|. The margins say where the midpoints to the neighbouring doubles are.
  let r: bigint;
  let s: bigint;
  let mp: bigint;
  let mm: bigint;
  if (e >= 0) {
    const be = 1n << BigInt(e);
    if (!lowestMantissa) {
      r = f * be * 2n;
      s = 2n;
      mp = be;
      mm = be;
    } else {
      // The double below is only half as far away.
      r = f * be * 4n;
      s = 4n;
      mp = be * 2n;
      mm = be;
    }
  } else {
    const be = 1n << BigInt(-e);
    if (expField === 0 || !lowestMantissa) {
      r = f * 2n;
      s = be * 2n;
      mp = 1n;
      mm = 1n;
    } else {
      r = f * 4n;
      s = be * 4n;
      mp = 2n;
      mm = 1n;
    }
  }

  // k = number of digits in front of the decimal point: floor(log10(|x|)) + 1.
  // With f in [2^top, 2^(top + 1)), log10(|x|) is near (top + e) * log10(2).
  const top = f.toString(2).length - 1;
  let k = Math.floor((top + e) * 0.30102999566398114) + 1;
  // Scale so that r / s is in [0.1, 1).
  if (k >= 0) {
    s *= 10n ** BigInt(k);
  } else {
    const scale = 10n ** BigInt(-k);
    r *= scale;
    mp *= scale;
    mm *= scale;
  }
  if (r >= s) {
    // The estimate was one too small: |x| is not below 10^k.
    k += 1;
    s *= 10n;
  }

  // A decimal exactly on a midpoint reads back as this double only when its
  // mantissa is even (ties round to even), so for an even mantissa the
  // margins count at equality too.
  const strict = (f & 1n) === 1n;
  const digits: number[] = [];
  for (;;) {
    r *= 10n;
    mp *= 10n;
    mm *= 10n;
    const d = r / s;
    r %= s;
    const low = strict ? r < mm : r <= mm;
    const high = strict ? r + mp > s : r + mp >= s;
    if (!low && !high) {
      digits.push(Number(d));
      continue;
    }
    if (low && !high) {
      digits.push(Number(d));
    } else if (!low && high) {
      digits.push(Number(d) + 1);
    } else {
      // Equidistant: take the one with an even last digit, as the others do.
      const twice = 2n * r;
      digits.push(twice < s || (twice === s && (d & 1n) === 0n) ? Number(d) : Number(d) + 1);
    }
    break;
  }
  return { digits, k };
}

/** Carry a rounded-up 10, then drop digits that became zero. */
export function normalizeDigits(digits: number[], k: number): { digits: number[]; k: number } {
  const out = [...digits];
  for (let i = out.length - 1; i >= 0 && out[i]! === 10; i--) {
    out[i] = 0;
    if (i === 0) {
      out[0] = 1;
      k += 1;
    } else {
      out[i - 1]! += 1;
    }
  }
  while (out.length > 1 && out[out.length - 1] === 0) out.pop();
  return { digits: out, k };
}

/**
 * Lay the digits out the way the runtime's Debug law does: scientific below
 * -4 and from 16 up (always, when `forceSci`), a whole number keeping its
 * `.0`, and the plain decimal between.
 */
export function layoutDigits(digits: number[], k: number, negative: boolean, forceSci = false): string {
  const n = digits.length;
  const exp = k - 1;
  let text: string;
  if (forceSci || exp < -4 || exp >= 16) {
    text =
      String(digits[0]) +
      (n > 1 ? "." + digits.slice(1).join("") : "") +
      "e" +
      (exp < 0 ? "-" : "") +
      String(Math.abs(exp));
  } else if (k >= n) {
    // Digits, then zeros up to the decimal point, then the float shape.
    text = digits.join("") + "0".repeat(k - n) + ".0";
  } else if (k > 0) {
    // The point is inside the digits.
    text = digits.slice(0, k).join("") + "." + digits.slice(k).join("");
  } else {
    text = "0." + "0".repeat(-k) + digits.join("");
  }
  return (negative ? "-" : "") + text;
}

/** The text of a double as the runtime writes it. */
export function referenceFormat(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  const negative = 1 / x < 0;
  if (x === 0) return negative ? "-0.0" : "0.0";
  const shortest = shortestDigits(x);
  const normalized = normalizeDigits(shortest.digits, shortest.k);
  return layoutDigits(normalized.digits, normalized.k, negative);
}

/** The scientific layout of the same shortest digits (the `e` type's twin). */
export function referenceFormatSci(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  const negative = 1 / x < 0;
  if (x === 0) return negative ? "-0e0" : "0e0";
  const shortest = shortestDigits(x);
  const normalized = normalizeDigits(shortest.digits, shortest.k);
  return layoutDigits(normalized.digits, normalized.k, negative, true);
}

/** What JavaScript writes for the same double, in the runtime's words for nan and infinity. */
export function javascriptFormat(x: number): string {
  return String(x).replace("NaN", "nan").replace("Infinity", "inf");
}
