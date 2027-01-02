# @rho-libs/tensors

The tensor container: one file format for arrays and quantized weights.
The unit reads and writes its own container and nothing else — every
numeric package that persists a buffer or a weight goes through it. The
design record (`spec/internals/numeric-surface.md`, section 22) fixes the
layout byte for byte; this README is the format's user-facing
specification.

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/tensors`.

```sh
rho add @rho-libs/tensors
```

```toml
[dependencies]
tensors = { package = "@rho-libs/tensors", version = "^0.1.0" }
```

A program imports the unit after installing the package:

```rho
import "ndarray/array";
import "tensors/tensors";

fn main() -> i32 {
  let built = array.from[f64]([1.0, -2.0, 3.5, 0.25], [2, 2]);
  let a = match built {
    Ok(h) => h,
    Err(_) => {
      return 1;
    },
  };
  match tensors.writeTensor[f64](a) {
    Ok(data) => match tensors.readTensor[f64](data) {
      Ok(back) => println("${array.len(back)} cells, ${data.len()} bytes"),
      Err(e) => println("read: ${tensors.errMsg(e)}"),
    },
    Err(e) => println("write: ${tensors.errMsg(e)}"),
  }
  0
}
```

Prints `4 cells, 144 bytes`.

## The layout

Little-endian, the wasm memory's own byte order. A file opens with the fixed header,
then one self-describing record per tensor, then the payloads.

| Field | Width | Rule |
| --- | --- | --- |
| magic | 8 bytes | the bytes `R H O T N S R 00` (`52 48 4F 54 4E 53 52 00`) |
| version | 2 + 2 bytes | major, then minor, each `u16`; 0.1.0 writes 1.0 |
| checksum | 4 bytes | the CRC-32 (the reflected `0xEDB88320` form, init and final xor `0xFFFFFFFF`) of everything after this field: the header's remaining bytes, every record, and every payload |
| tensor count | 4 bytes | `u32` |
| records | — | one self-describing record per tensor: a kind byte, a `u64` byte length, then the record's bytes |

A tensor record (kind 1) carries, in order:

| Field | Width | Rule |
| --- | --- | --- |
| dtype tag | 1 byte | the shared tag encoding (`f64` 0, `f32` 1, `f16` 2, `bf16` 3, `f8e4m3` 4, `f8e5m2` 5, `i64` 6, `i32` 7, `i16` 8, `i8` 9, `u64` 10, `u32` 11, `u16` 12, `byte` 13, `complex128` 14, `complex64` 15, `bool` 16) |
| rank | 1 byte | at most the handle's cap of 8 |
| name | 1 + n bytes | a `u8`-prefixed UTF-8 string; `writeTensor` writes the empty name |
| element count | 4 bytes | `u32`; the shape's product must equal it |
| shape | rank × 4 bytes | `u32` per axis, row-major dims, no strides |
| payload offset | 8 bytes | `u64`, absolute in the file |
| payload length | 8 bytes | `u64`; the element count times the cell width (the 4-bit rows: `(count + 1) / 2` bytes) |
| quantization record | 48 bytes | always present; see below |

The quantization record (part of every record, so a record has one fixed
shape a reader can skip whole):

| Field | Width | Rule |
| --- | --- | --- |
| scheme | 1 byte | 0 none, 1 per-tensor, 2 per-channel, 3 packed-int4-signed, 4 packed-int4-unsigned |
| axis | 4 bytes | `i32`, the per-channel axis |
| block size | 4 bytes | `u32`, the 4-bit formats (a multiple of 2 up to the element count) |
| scale dtype tag | 1 byte | the same tag encoding, or 255 absent |
| zero-point dtype tag | 1 byte | the same tag encoding, or 255 absent (absent is the symmetric default) |
| scale payload offset | 8 bytes | `u64`, absolute |
| scale payload length | 8 bytes | `u64`; the scale count times 4 (0.1.0 writes `f32` scales) |
| zero-point payload offset | 8 bytes | `u64`, absolute |
| zero-point payload length | 8 bytes | `u64` |
| scale count | 4 bytes | `u32`: one per tensor, per channel along the axis, or per block |
| rounding rule | 1 byte | 0 = round to nearest, ties to even — the only member at publication; members append |

**Payloads.** Each payload (the tensor's, the scales', the zero points')
begins at an 8-aligned offset — zero padding before it. The payload bytes
are the cells in row-major order, whatever the dtype: a contiguous
handle's cells are copied once; a non-contiguous view is walked in
row-major order and written as it is read — the same one pass, no
intermediate buffer. The 4-bit payloads pack **low nibble first**:
element `2i` is byte `i`'s low nibble, element `2i + 1` its high nibble,
an odd count pads the last byte's high nibble with zero, and the element
count says how many are real. The complex rows carry each cell as the
real word's bit pattern little-endian, then the imaginary word's (eight
plus eight bytes for `complex128`, four plus four for `complex64`),
NaN payload included.

**Zero-sized and rank-0.** A zero-sized tensor (an axis of length zero) is
written with a payload of length zero and reads back with its shape. A
rank-0 tensor is written with a one-element payload. A reader always
answers a contiguous handle.

## The entry points

`writeTensor`/`readTensor` for one array and the builder +
`writeSet`/`readSet` pair for a named collection (a model's layers), each
over `Bytes` or over an open file of `std/fs` (`writeTensorTo`,
`writeSetTo`, `readTensorFrom`, `readSetFrom`). A set keeps its written
order and reads back in it; an empty set is legal; a second tensor of a
name already in the set answers the typed error naming the name, at the
write and at the read. A view with a zero stride (a broadcast view) is not
written — `writeTensor` answers the typed error naming the axis and the
stride, and `copy` is the caller's way to materialize the view first. The
quantized weights round-trip as their packed blocks (`PackedI4`,
`PackedU4`) with their scales; the 8-bit schemes ride the code row's own
handle (`addTensorQ`, `readTensorQ`).

An array whose dtype is known only at run time goes through the erased
handle: `addAnyTensor`/`writeAnyTensor` (and `writeAnyTensorNamed`) take
an `AnyArray` whose tag is checked against the shared encoding's Dtype
rows, the read answers `readAnyTensor` — a contiguous handle over the
payload's bytes — and a set entry decodes through `entryAnyTensor`. The
write walks the handle's window in row-major order, one pass over its
bytes; the read is one copy out of the file; the wrong tag names the tag.
The typed half closes the round trip through the handle's checked
`asArray[T]` when the dtype is known; the mask row (`bool`, tag 16) is a
`Cell` row and not a dtype — a mask tensor rides the typed entry points, and the
erased-handle entry points refuse it naming the tag.

## Untrusted input

A reader treats every byte as hostile. A truncated file, a wrong magic, an
unknown version, an unknown dtype tag, a length or offset that overflows
or leaves the file, a shape whose product disagrees with the element
count, a rank above the handle's cap of 8, and a checksum mismatch each
answer the typed error naming the field, before any allocation sized by
the file's own numbers; a reader never traps on a file. The validation
pass is pure arithmetic over the byte count and the record frames — the
suite's IR pin holds it to zero sized allocations. Anything inside the
checksum's coverage that fails it answers `Checksum` — a truncation below
the checksum's own field answers `Truncated` naming the field the file
ends inside.

## Versions

The version is a major and a minor number. A reader refuses a higher major
with the typed error naming both numbers. A higher minor is read: a minor
version may only append new record kinds after the known ones (each
self-describing with its length, skipped whole) — it may not change,
reorder, renumber or extend any existing record's fields, tags or
meanings — and a new dtype tag is a minor addition whose tensor a reader
of this version refuses with the typed error naming the tag. A writer
never writes a major above its own.

## A byte-level example

The file `writeTensor` answers for the `f64` tensor
`[1.0, -2.5, 3.25, -0.5, 100.0, 0.125]` shaped `[2, 3]` under the empty
name — 160 bytes, byte for byte the committed golden fixture the suite
verifies:

```text
00000000  52 48 4F 54 4E 53 52 00  magic "RHOTNSR\0"
00000008  01 00                    version major 1
0000000A  00 00                    version minor 0
0000000C  A7 6C 00 3D              CRC-32 of bytes 16..160
00000010  01 00 00 00              tensor count 1
00000014  01                       rECord kind 1 (tensor)
00000015  4F 00 00 00 00 00 00 00  rECord body length 79
0000001D  00                       dtype tag 0 (F64)
0000001E  02                       rank 2
0000001F  00                       name length 0 (the empty name)
00000020  06 00 00 00              element count 6
00000024  02 00 00 00 03 00 00 00  shape [2, 3], row-major dims
0000002C  70 00 00 00 00 00 00 00  payloAD oFFset 112 (8-alignED)
00000034  30 00 00 00 00 00 00 00  payloAD length 48 (6 CElls of 8 bytes)
0000003C  00                       scheme 0 (none)
0000003D  00 00 00 00              axis 0 (mEAningless at scheme 0)
00000041  00 00 00 00              block size 0 (mEAningless at scheme 0)
00000045  FF                       sCAle dtype tag 255 (ABsent)
00000046  FF                       zero-point dtype tag 255 (ABsent)
00000047  00 00 00 00 00 00 00 00  sCAle payloAD oFFset 0
0000004F  00 00 00 00 00 00 00 00  sCAle payloAD length 0
00000057  00 00 00 00 00 00 00 00  zero-point payloAD oFFset 0
0000005F  00 00 00 00 00 00 00 00  zero-point payloAD length 0
00000067  00 00 00 00              sCAle count 0
0000006B  00                       rounding law 0 (half to even)
0000006C  00 00 00 00              pADding to the 8-alignED payloAD oFFset
00000070  00 00 00 00 00 00 F0 3F  CEll [0, 0] = 1.0
00000078  00 00 00 00 00 00 04 C0  CEll [0, 1] = -2.5
00000080  00 00 00 00 00 00 0A 40  CEll [0, 2] = 3.25
00000088  00 00 00 00 00 00 E0 BF  CEll [1, 0] = -0.5
00000090  00 00 00 00 00 00 59 40  CEll [1, 1] = 100.0
00000098  00 00 00 00 00 00 C0 3F  CEll [1, 2] = 0.125
```

<!-- BEGIN GENERATED: perf-comparison (regenerate: `node lab/numerics/tables.mjs`; drift guard: `tools/readme-tables.test.mjs` — never hand-edit between the markers) -->

## Measured performance

Generated by `lab/numerics/tables.mjs` from `lab/results/numerics-census.json` — the record's own header carries the measurement's date, machine, method and baselines (the compiler build, the JS engine, wasmtime and the Rust toolchain where a leg ran); never hand-edited, the drift guard regenerates and compares. Ratios are the claims — the arms ride the same process and the same rounds, so a uniformly slower machine moves both sides alike; absolute walls are provisional under their load and stay in the record. The promise floors — scalar parity at most 1.10x of the JS TypedArray twin of the same work, and an accelerated row at least 2.5x over its own SIMD-off twin or, for the memory-bound band, within 1.5x of the memory copy — hold the cut (`spec/internals/numeric-surface.md`, section 18); the other floors are worked to and reported, and an unmet floor appears here as measured, beside its bar, with the compiler gaps the census filed against it. `features=[]` is the SIMD-off scalar build.

### the tensor container's read/write rows

The census record carries no rows for this area — nothing is measured here, so nothing is claimed; the block regenerates with the rows when a census measures them.

<!-- END GENERATED: perf-comparison -->

## Not promised

Refused by absence — no function exists:

- **Interoperability with any outside format** — safetensors, ONNX, GGUF,
  NumPy's `.npy`/`.npz`. The unit reads and writes its own container and
  nothing else. The external cross-check is a one-way test of the plain
  rows' payload encodings (the floats including `f16`, the signed and
  unsigned integers, `bool`, and the two complex rows) against committed
  `.npy` files — written once by the repo's generator
  `lab/tensors-npy-gen.py`, their hashes recorded in the directory's
  `SHA256SUMS` and verified by the suite — not a reader. The rows NumPy
  does not carry (`bf16`, the 8-bit floats, the quantization schemes) are
  verified by their golden round trips.
- **A compressed payload** is not a 0.1.0 record kind; a later minor may
  add it as a new record kind this reader skips by length.
- **The file entry points of the erased-handle pair** — the `AnyArray`
  entry points run
  over `Bytes`; a file goes through `std/fs`'s own read into `Bytes` first
  (the typed entry points carry the direct file spellings). The erased handle's
  own width table (`widthOfTag`) carries the Dtype rows it
  carries; the container's table already spells every row, and the two
  complex rows reach the typed `as[T]` decode when the ndarray package's byte
  entry points adopt them.
