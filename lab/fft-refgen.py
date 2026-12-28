#!/usr/bin/env python3
"""The FFT's arbitrary-precision reference generator.

Writes the committed fixture set under tests/ndarray/fixtures/fft —
one inputs file and one arbitrary-precision reference file per
(kind, width) table. The algorithm-exact outputs and the manifest (the
SHA-256 census the suite verifies) are written once by the companion
lab/fft-gen.mjs driver, which runs the rho implementation through the
real pipeline and hashes what this script laid down; the suite never
regenerates anything.

The evaluator: Python stdlib decimal at 60 significant digits. The
twiddle roots are built once per length by a Taylor cos/sin at the
reduced argument, then powers accumulate by decimal complex
multiplication; the DFT is the direct O(n^2) sum in that arithmetic —
error orders of magnitude under the contracts' bounds (1e-12 f64,
1e-5 f32).

Inputs: one seeded deterministic sequence per length, defined here once
(the single source the exact tables and the references share — the rho
driver embeds the same bit patterns from the inputs file). f64 inputs
are the nearest doubles of the decimal values; f32 inputs are the f32
rounding of the same generator, spelled by bit pattern.

Run: python3 -I lab/fft-refgen.py
"""

import hashlib
import json
import os
from decimal import Decimal, getcontext

getcontext().prec = 60

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
FIXTURES = os.path.join(ROOT, "tests", "ndarray", "fixtures", "fft")

# The supported lengths the tables pin (every 3/5-smooth length up to
# 300 for the wide row; a subset for the narrow row's files). The real
# tables take the even lengths.
ALL_SMOOTH = [
    1, 2, 3, 4, 5, 6, 8, 9, 10, 12, 15, 16, 18, 20, 24, 25, 27, 30, 32, 36,
    40, 45, 48, 50, 54, 60, 64, 72, 75, 80, 81, 90, 96, 100, 108, 120, 125,
    128, 135, 144, 150, 160, 162, 180, 192, 200, 216, 225, 240, 243, 250,
    256, 270, 288, 300,
]
NARROW_SMOOTH = [1, 2, 3, 4, 5, 6, 9, 10, 12, 16, 25, 27, 32, 60, 125, 128, 300]
REAL_LENS = [2, 4, 6, 8, 10, 12, 16, 18, 20, 24, 30, 32, 36, 48, 60, 72, 96,
             120, 128, 150, 180, 240, 256, 300]
NARROW_REAL_LENS = [2, 6, 10, 16, 32, 64, 128, 300]
INVERSE_SUBSET = [4, 6, 12, 32, 60, 128, 300]


def d_cos(x):
    """cos(x) in Decimal: reduce mod 2*pi, Taylor to the context precision."""
    two_pi = 2 * pi_dec()
    x = x % two_pi
    term = Decimal(1)
    acc = Decimal(1)
    x2 = x * x
    k = 1
    while True:
        term = -term * x2 / ((2 * k - 1) * (2 * k))
        acc += term
        if abs(term) < Decimal(10) ** (-getcontext().prec + 2):
            break
        k += 1
    return acc


def d_sin(x):
    two_pi = 2 * pi_dec()
    x = x % two_pi
    term = x
    acc = x
    x2 = x * x
    k = 1
    while True:
        term = -term * x2 / ((2 * k) * (2 * k + 1))
        acc += term
        if abs(term) < Decimal(10) ** (-getcontext().prec + 2):
            break
        k += 1
    return acc


_PI = None


def pi_dec():
    """Chudnovsky-free pi: the Machin formula in Decimal, cached."""
    global _PI
    if _PI is not None:
        return _PI
    # pi = 16*atan(1/5) - 4*atan(1/239), Taylor on small arguments.
    def atan_inv(v, terms=90):
        vv = Decimal(v)
        acc = Decimal(0)
        sign = 1
        power = Decimal(1) / vv
        for k in range(terms):
            acc += sign * power / (2 * k + 1)
            sign = -sign
            power = power / (vv * vv)
        return acc

    _PI = 16 * atan_inv(5) - 4 * atan_inv(239)
    return _PI


def root_of_unity(n):
    """exp(-2*pi*i/n) as (re, im) Decimals."""
    ang = 2 * pi_dec() / n
    return (d_cos(ang), -d_sin(ang))


def pow_root(w, k):
    """w^k by repeated decimal complex multiplication (exact enough)."""
    re, im = Decimal(1), Decimal(0)
    for _ in range(k):
        re, im = re * w[0] - im * w[1], re * w[1] + im * w[0]
    return (re, im)


def dft(seq, n):
    """The direct DFT in decimal complex arithmetic."""
    w = root_of_unity(n)
    out = []
    for k in range(n):
        acc_re, acc_im = Decimal(0), Decimal(0)
        for j in range(n):
            wr, wi = pow_root(w, (j * k) % n)
            acc_re += seq[j][0] * wr - seq[j][1] * wi
            acc_im += seq[j][0] * wi + seq[j][1] * wr
        out.append((acc_re, acc_im))
    return out


def complex_inputs(n):
    """The seeded complex sequence for the length: the same numbers every
    consumer spells, bounded so no bin can overflow either width."""
    out = []
    for i in range(n):
        re = Decimal(1) + Decimal((i * 7) % 17) + Decimal(i % 3) / Decimal(4)
        im = Decimal(((i * 5) % 11) - 5) + Decimal(i % 5) / Decimal(8)
        out.append((re, im))
    return out


def real_inputs(n):
    out = []
    for i in range(n):
        re = Decimal(1) / Decimal(2) + Decimal((i * 7) % 17) / Decimal(4)
        out.append(re)
    return out


def bits64(x):
    """The f64 bit pattern as a signed decimal (the driver embedding's
    spelling, the mathsimd fixtures' own)."""
    v = float(x)
    i = int.from_bytes(struct_pack_d(v), "little", signed=True)
    return str(i)


def bits32(x):
    v = float(np_f32(x))
    i = int.from_bytes(struct_pack_f(v), "little", signed=True)
    return str(i)


import struct as _struct


def struct_pack_d(v):
    return _struct.pack("<d", v)


def struct_pack_f(v):
    return _struct.pack("<f", v)


def np_f32(x):
    """Round a Decimal to the nearest f32 without numpy: through the f64
    nearest, then the f32 rounding of that double (double rounding is
    safe here — the generator's values sit far from any f32 tie)."""
    d = float(x)
    b = _struct.pack("<d", d)
    hi = _struct.unpack("<Q", b)[0]
    sign = hi >> 63
    exp = (hi >> 52) & 0x7FF
    frac = hi & ((1 << 52) - 1)
    if exp == 0x7FF:
        return d
    # Round the 52-bit fraction to 23 bits, ties to even.
    drop = 52 - 23
    low = frac & ((1 << drop) - 1)
    high = frac >> drop
    half = 1 << (drop - 1)
    if low > half or (low == half and (high & 1)):
        high += 1
    if high == (1 << 24):
        high >>= 1
        exp += 1
    newfrac = high << drop
    bits = (sign << 63) | (exp << 52) | newfrac
    return _struct.unpack("<d", _struct.pack("<Q", bits))[0]


def fmt_dec(x):
    """A fixed-point decimal spelling the drivers parse exactly."""
    s = format(x, "f")
    if "." not in s:
        s += ".0"
    # Truncate to 40 fractional digits (the references' own precision).
    head, _, tail = s.partition(".")
    return head + "." + tail[:40] if tail else head + ".0"


def write(path, text):
    with open(path, "w") as f:
        f.write(text)


def sha256_of(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def main():
    os.makedirs(FIXTURES, exist_ok=True)
    manifest = {
        "evaluator": "python3 stdlib decimal at 60 digits (Taylor trig, direct O(n^2) DFT)",
        "quick": False,
        "bounds": {"f64": 1e-12, "f32": 1e-5},
        "norm": "max_k |got_k - ref_k| / max_k |ref_k|, the largest reference bin magnitude",
        "tables": {},
        "exact": {},
        "notes": [
            "inputs: one seeded sequence per length, defined in lab/fft-refgen.py, embedded by bit pattern",
            "*.exact.txt carry the chosen algorithm's own outputs, written once by lab/fft-gen.mjs through the real pipeline, never regenerated",
            "*.ref.txt carry the arbitrary-precision references rounded for spelling, the bounds' authority",
        ],
    }
    tables = []
    del manifest

    for width, lens, bits, real in (("f64", ALL_SMOOTH, bits64, False),):
        name = "complex_f64"
        inp, ref = [], []
        for n in lens:
            seq = complex_inputs(n)
            inp.append(" ".join(["%d" % n] + [bits(v[0]) + " " + bits(v[1]) for v in seq]))
            out = dft(seq, n)
            ref.append(" ".join([fmt_dec(v[0]) + " " + fmt_dec(v[1]) for v in out]))
        write(os.path.join(FIXTURES, name + ".inputs.txt"), "\n".join(inp) + "\n")
        write(os.path.join(FIXTURES, name + ".ref.txt"), "\n".join(ref) + "\n")
        tables.append(name)

    for width, lens in (("f32", NARROW_SMOOTH),):
        name = "complex_f32"
        inp, ref = [], []
        for n in lens:
            seq = complex_inputs(n)
            inp.append(" ".join(["%d" % n] + [bits32(v[0]) + " " + bits32(v[1]) for v in seq]))
            out = dft(seq, n)
            ref.append(" ".join([fmt_dec(v[0]) + " " + fmt_dec(v[1]) for v in out]))
        write(os.path.join(FIXTURES, name + ".inputs.txt"), "\n".join(inp) + "\n")
        write(os.path.join(FIXTURES, name + ".ref.txt"), "\n".join(ref) + "\n")
        tables.append(name)

    for width, lens, bits in (("f64", REAL_LENS, bits64), ("f32", NARROW_REAL_LENS, bits32)):
        name = "real_" + width
        inp, ref = [], []
        for n in lens:
            seq = real_inputs(n)
            inp.append(" ".join(["%d" % n] + [bits(v) for v in seq]))
            # The real DFT: the complex DFT of (x, 0).
            cseq = [(v, Decimal(0)) for v in seq]
            out = dft(cseq, n)[: n // 2 + 1]
            ref.append(" ".join([fmt_dec(v[0]) + " " + fmt_dec(v[1]) for v in out]))
        write(os.path.join(FIXTURES, name + ".inputs.txt"), "\n".join(inp) + "\n")
        write(os.path.join(FIXTURES, name + ".ref.txt"), "\n".join(ref) + "\n")
        tables.append(name)

    print("wrote %d tables' inputs and references under %s" % (len(tables), FIXTURES))
    print("run lab/fft-gen.mjs next: it writes the exact tables and the hash manifest")


if __name__ == "__main__":
    main()
