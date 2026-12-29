#!/usr/bin/env python3
"""The tensor container's outside cross-check generator.

Writes the committed NumPy `.npy` version 1.0 little-endian fixtures under
tests/tensors/fixtures/npy — one file per dtype row NumPy shares, each
holding the same six-cell [2, 3] tensor the container's committed golden
files hold. The suite (tests/tensors/golden.test.rho) pins the container's
payload for each row against the `.npy` data segment byte for byte and
never regenerates anything; the recorded hashes live in the directory's
SHA256SUMS, verified by tools/tensors-tests.test.mjs.

Outside the tree: this script is the one implementation allowed to write
these files, and it is deliberately not part of any package. When real
NumPy is importable it writes through `numpy.save` itself (the gold
standard — the bytes then come from NumPy's own writer); otherwise it
falls back to a pure-stdlib writer that spells `numpy.lib.format`'s
version 1.0 header byte for byte (the `\x93NUMPY` magic, the (1, 0)
version, the `{'descr': ..., 'fortran_order': False, 'shape': ...}`
header padded with spaces to a 64-byte multiple and terminated with a
newline). `--verify` rewrites every already-committed file in memory and
fails loudly if a single byte differs — run it before regenerating so a
writer drift can never silently replace the outside files with
in-forest spellings. The 2026-12-29 run verified the twelve committed
rows byte for byte under the stdlib writer (NumPy unavailable for
Python 3.15 on the lane machine) before the two complex rows were added
by the same code path.

The cell values are pinned here once — the same logical tensors the
golden files under tests/tensors/fixtures/golden hold, so the suite's
byte-equality pin (container payload vs `.npy` segment) is against one
shared source. The rows NumPy does not carry (bf16, the 8-bit floats,
the quantization schemes) are absent here by design; the record
(spec/internals/numeric-surface.md, section 22) pins those by their
golden round trips.

Run: python3 -I lab/tensors-npy-gen.py            # write the fixtures + manifest
     python3 -I lab/tensors-npy-gen.py --verify   # check the committed bytes only
"""

import hashlib
import os
import struct
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
NPY_DIR = os.path.join(ROOT, "tests", "tensors", "fixtures", "npy")

# The pinned cross-check rows: name, NumPy descr, and the six cells of the
# [2, 3] tensor — the same values the committed golden files hold. The
# float rows go out through Python's own float64/float32 bit forms; f16 is
# spelled by its IEEE-754 half bits (NumPy's `<f2` little-endian form).
ROWS = [
    ("f64", "<f8", [1.0, -2.5, 3.25, -0.5, 100.0, 0.125]),
    ("f32", "<f4", [1.5, -2.0, 3.25, -0.5, 100.0, 0.125]),
    ("f16", "<f2", [0.5, -1.0, 2.0, 0.25, 6.0, -3.5]),
    ("i64", "<i8", [-5000000000, 1, 2, 3, 4, 5000000000]),
    ("i32", "<i4", [-2000000000, 1, 2, 3, 4, 2000000000]),
    ("i16", "<i2", [-30000, 1, 2, 3, 4, 30000]),
    ("i8", "|i1", [-128, -1, 0, 1, 127, 42]),
    ("u64", "<u8", [0, 1, 2, 18446744073709551615, 4, 12345678901234]),
    ("u32", "<u4", [0, 1, 4294967295, 3, 4, 42]),
    ("u16", "<u2", [0, 1, 65535, 3, 4, 42]),
    ("byte", "|u1", [0, 1, 255, 3, 4, 42]),
    ("bool", "|b1", [1, 0, 1, 1, 0, 1]),
    ("complex64", "<c8", [(1.5, -1.5), (-2.0, 0.5), (3.25, -0.125), (-0.5, 2.0), (100.0, -100.0), (0.125, 0.25)]),
    ("complex128", "<c16", [(1.0, -1.0), (-2.5, 0.5), (3.25, -0.125), (-0.5, 2.0), (100.0, -100.0), (0.125, 0.25)]),
]

ELEMENT_CODES = {
    "<f8": "d", "<f4": "f",
    "<i8": "q", "<i4": "i", "<i2": "h", "<i1": "b",
    "<u8": "Q", "<u4": "I", "<u2": "H", "<u1": "B",
    "|i1": "b", "|u1": "B", "|b1": "B",
    "<c8": "f", "<c16": "d",
}


def f32_bits(v: float) -> int:
    """The IEEE-754 binary32 bits of a Python float."""
    return struct.unpack("<I", struct.pack("<f", v))[0]


def f16_bits(v: float) -> int:
    """The IEEE-754 binary16 bits of a Python float, rounded to nearest
    even — the encoding NumPy's `<f2` carries for exactly representable
    values (every pinned f16 cell is one)."""
    sign = 0x8000 if v < 0 or (v == 0 and struct.pack("<f", v)[3] & 0x80) else 0
    v = abs(float(v))
    if v == 0.0:
        return sign
    if v != v:  # NaN
        return sign | 0x7E00
    if v == float("inf"):
        return sign | 0x7C00
    mantissa, exponent = struct.unpack("<I", struct.pack("<f", v))[0], 0
    exponent = ((mantissa >> 23) & 0xFF) - 127 + 15
    frac = mantissa & 0x7FFFFF
    if exponent >= 0x1F:
        return sign | 0x7C00  # overflows half range; no pinned cell does
    if exponent <= 0:
        # Subnormal half: shift the implicit-1 fraction into place.
        if exponent < -10:
            return sign
        frac |= 0x800000
        shift = -exponent + 14
        bits = frac >> shift
        rest = frac & ((1 << shift) - 1)
        half = 1 << shift
        if rest > half // 2 or (rest == half // 2 and bits & 1):
            bits += 1
        return sign | bits
    bits = (exponent << 10) | (frac >> 13)
    rest = frac & 0x1FFF
    if rest > 0x1000 or (rest == 0x1000 and bits & 1):
        bits += 1
        if bits >= 0x7C00:
            bits = 0x7C00
    return sign | bits


def payload_bytes(descr: str, cells) -> bytes:
    """The C-order data segment exactly as NumPy writes it: little-endian
    cells, complex rows interleaving real then imaginary."""
    out = bytearray()
    if descr.startswith("<c"):
        code = ELEMENT_CODES[descr]
        for re_part, im_part in cells:
            out += struct.pack("<" + code, re_part)
            out += struct.pack("<" + code, im_part)
        return bytes(out)
    for v in cells:
        if descr == "<f2":
            out += struct.pack("<H", f16_bits(v))
        elif descr == "<f4":
            out += struct.pack("<I", f32_bits(v))
        else:
            out += struct.pack("<" + ELEMENT_CODES[descr], v)
    return bytes(out)


def shape_text(shape) -> str:
    """NumPy's own shape repr: `(2, 3)` for rank 2, `(3,)` for rank 1."""
    inner = ", ".join(str(n) for n in shape)
    return "(" + inner + ("," if len(shape) == 1 else "") + ")"


def header_text(descr: str, shape) -> str:
    """The exact dict spelling `numpy.lib.format` emits for version 1.0."""
    return "{'descr': '" + descr + "', 'fortran_order': False, 'shape': " + shape_text(shape) + ", }"


def npy_bytes(descr: str, shape, cells) -> bytes:
    """One `.npy` version 1.0 file: magic, (1, 0), the u16 header length,
    the header padded with spaces to a 64-byte multiple and newline
    terminated, then the data segment."""
    text = header_text(descr, shape)
    # +1 for the terminating newline; the data start (magic 6 + version 2 +
    # the u16 length field 2 + the header itself) pads to the 64-byte
    # multiple NumPy aligns to.
    total = 10 + len(text) + 1
    padded = total + (-total % 64)
    hlen = padded - 10
    header = text + " " * (hlen - len(text) - 1) + "\n"
    return b"\x93NUMPY" + struct.pack("<BB", 1, 0) + struct.pack("<H", hlen) + header.encode("ascii") + payload_bytes(descr, cells)


def numpy_bytes(descr: str, cells) -> bytes:
    """The same file through NumPy's own writer when it is importable."""
    import io

    import numpy
    if descr.startswith("<c"):
        arr = numpy.array([complex(r, i) for r, i in cells], dtype=descr)
    else:
        arr = numpy.array(cells, dtype=descr)
    buf = io.BytesIO()
    numpy.save(buf, arr, allow_pickle=False)
    return buf.getvalue()


def build(name: str, descr: str, cells) -> bytes:
    """The row's bytes: NumPy's writer when available, else the stdlib
    writer — the two are byte-identical for these files (`--verify` pins
    that against whatever is already committed)."""
    try:
        return numpy_bytes(descr, cells)
    except ImportError:
        return npy_bytes(descr, (2, 3), cells)


def main() -> int:
    verify_only = "--verify" in sys.argv[1:]
    manifest = []
    for name, descr, cells in ROWS:
        data = build(name, descr, cells)
        path = os.path.join(NPY_DIR, name + ".npy")
        if os.path.exists(path):
            committed = open(path, "rb").read()
            if committed != data:
                print("VERIFY FAIL: " + name + ".npy — the writer's bytes differ from the committed file", file=sys.stderr)
                return 1
            print("ok  " + name + ".npy  (" + str(len(committed)) + " bytes, matches the committed file)")
        elif verify_only:
            print("VERIFY FAIL: " + name + ".npy — expected committed, found nothing", file=sys.stderr)
            return 1
        else:
            with open(path, "wb") as f:
                f.write(data)
            print("wrote " + path + "  (" + str(len(data)) + " bytes)")
        manifest.append((hashlib.sha256(data).hexdigest(), name + ".npy"))
    if verify_only:
        print("verify: every row's bytes match the committed files")
        return 0
    sums_path = os.path.join(NPY_DIR, "SHA256SUMS")
    with open(sums_path, "w") as f:
        for digest, fname in manifest:
            f.write(digest + "  " + fname + "\n")
    print("wrote " + sums_path + "  (" + str(len(manifest)) + " rows)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
