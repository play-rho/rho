# std test drivers

The drivers in this directory compile and run through the real toolchain
with `@play-rho/std` and the `@rho-libs` packages registered as project
dependencies. Each `_api` driver exercises a unit's surface and prints its
checks through `std/test`; the hostile and scale drivers hold the edge
classes beside them. The documented examples' exact output is checked by
the `tests/std-docs` suite, and the `kernels`, `ndarray` and `tensors`
packages have their own driver trees under `tests/kernels`, `tests/ndarray`
and `tests/tensors`.

## Library driver map

Every `@rho-libs` unit maps to the driver files that exercise it. The last
column names the doc-example suite that holds the unit's rendered fences.
A driver marked indirect reaches the unit through the importing library
unit named beside it. Every path named below is a file in the tree.

| Unit | Driver files | Doc-fence pins |
| --- | --- | --- |
| `collections/deque` | `packages/std/tests/deque_api.rho` | `tests/std-docs/collections.test.rho` |
| `collections/pqueue` | `packages/std/tests/pqueue_api.rho` | `tests/std-docs/collections.test.rho` |
| `collections/bitset` | `packages/std/tests/bitset_api.rho` | `tests/std-docs/collections.test.rho` |
| `collections/lru` | `packages/std/tests/lru_api.rho` | `tests/std-docs/services.test.rho` |
| `binary/io` | `packages/std/tests/codec_hostile.rho`, `packages/std/tests/codec_wire.rho`, `packages/std/tests/io_api.rho`, `packages/std/tests/protocol_api.rho`, `packages/std/tests/serial_api.rho`, `packages/std/tests/serial_frame.rho`, `packages/std/tests/webcodecs_api.rho` | `tests/std-docs/codec.test.rho`, `tests/std-docs/media.test.rho` |
| `binary/codec` | `packages/std/tests/codec_hostile.rho`, `packages/std/tests/codec_wire.rho`, `packages/std/tests/protocol_api.rho`, `packages/std/tests/serial_api.rho`, `packages/std/tests/serial_frame.rho`, `packages/std/tests/webcodecs_api.rho` | `tests/std-docs/codec.test.rho`, `tests/std-docs/media.test.rho` |
| `binary/protocol` | `packages/std/tests/protocol_api.rho` | — |
| `binary/inflate` | `packages/std/tests/deflate_api.rho`, `packages/std/tests/deflate_scale.rho`, `packages/std/tests/image_api.rho`, `packages/std/tests/inflate_api.rho`, `packages/std/tests/inflate_big.rho`, `packages/std/tests/inflate_dynerr.rho`, `packages/std/tests/inflate_stored.rho`, `packages/std/tests/props_inflate.rho` | `tests/std-docs/codec.test.rho` |
| `crypto/crypto` | `packages/std/tests/crypto_vectors.rho` | `tests/std-docs/crypto.test.rho` |
| `decimal/decimal` | `packages/std/tests/decimal.rho` | `tests/std-docs/numeric.test.rho` |
| `csv/csv` | `packages/std/tests/csv_api.rho`, `packages/std/tests/malformed_api.rho` | `tests/std-docs/codec.test.rho` |
| `ini/ini` | `packages/std/tests/ini_api.rho`, `packages/std/tests/malformed_api.rho` | `tests/std-docs/codec.test.rho` |
| `xml/xml` | `packages/std/tests/xml_api.rho`, `packages/std/tests/xml_hostile.rho` | `tests/std-docs/services.test.rho` |
| `graphics/image` | `packages/std/tests/design_api.rho`, `packages/std/tests/font_api.rho`, `packages/std/tests/geom_api.rho`, `packages/std/tests/image_api.rho`, `packages/std/tests/image_resample_api.rho`, `packages/std/tests/image_scale_api.rho`, `packages/std/tests/image_tone_api.rho`, `packages/std/tests/svg_api.rho`, `packages/std/tests/yuv_simd_api.rho` | `tests/std-docs/media.test.rho` |
| `graphics/geom` | `packages/std/tests/design_api.rho`, `packages/std/tests/font_api.rho`, `packages/std/tests/geom_api.rho`, `packages/std/tests/svg_api.rho`, `packages/std/tests/tex_api.rho` | `tests/std-docs/graphics.test.rho`, `tests/std-docs/media.test.rho` |
| `graphics/linalg` | `packages/std/tests/gfx_cpu_api.rho`, `packages/std/tests/linalg.rho` | `tests/std-docs/numeric.test.rho` |
| `graphics/color` | `packages/std/tests/color_api.rho`, `packages/std/tests/color_hostile.rho`, `packages/std/tests/color_space_api.rho`, `packages/std/tests/design_api.rho`, `packages/std/tests/pdf_api.rho` | `tests/std-docs/graphics.test.rho`, `tests/std-docs/media.test.rho` |
| `graphics/font` | `packages/std/tests/design_api.rho`, `packages/std/tests/font_api.rho`, `packages/std/tests/pdf_api.rho`, `packages/std/tests/tex_api.rho` | `tests/std-docs/graphics.test.rho` |
| `graphics/svg` | `packages/std/tests/svg_api.rho`, `packages/std/tests/tex_api.rho` | `tests/std-docs/media.test.rho` |
| `graphics/design` | `packages/std/tests/design_api.rho` | `tests/std-docs/media.test.rho` |
| `graphics/hyphen` | `packages/std/tests/hyphen_api.rho`, `packages/std/tests/tex_api.rho` | `tests/std-docs/text.test.rho` |
| `graphics/tex` | `packages/std/tests/tex_api.rho` | `tests/std-docs/graphics.test.rho` |
| `graphics/pdf` | `packages/std/tests/pdf_api.rho` | `tests/std-docs/graphics.test.rho` |
| `graphics/mesh` | `packages/std/tests/gfx_cpu_api.rho` | — |
| `audio/audio` | `packages/std/tests/audio_api.rho`, `packages/std/tests/audio_blocks_api.rho`, `packages/std/tests/audio_fx_api.rho`, `packages/std/tests/audio_scale_api.rho`, `packages/std/tests/audio_simd_api.rho` | `tests/std-docs/media.test.rho` |
| `audio/dsp` | `packages/std/tests/audio_blocks_api.rho`, `packages/std/tests/dsp_api.rho`, `packages/std/tests/dsp_filters_api.rho`, `packages/std/tests/dsp_scale_api.rho`, `packages/std/tests/dsp_simd_api.rho` | `tests/std-docs/media.test.rho` |
| `audio/wav` | `packages/std/tests/audio_api.rho`, `packages/std/tests/malformed_api.rho`, `packages/std/tests/wav_api.rho` | `tests/std-docs/media.test.rho` |
| `audio/video` | `packages/std/tests/video_api.rho`, `packages/std/tests/video_scale_api.rho` | `tests/std-docs/media.test.rho` |
| `audio/blocks` | `packages/std/tests/audio_blocks_api.rho` | — |
| `web/canvas` | `packages/std/tests/canvas_api.rho` | — |
| `web/webaudio` | `packages/std/tests/webaudio_api.rho` | — |
| `web/serial` | `packages/std/tests/serial_api.rho` | `tests/std-docs/codec.test.rho` |
| `web/midi` | `packages/std/tests/midi_api.rho` | — |
| `web/webgl` | `packages/std/tests/webgl_api.rho` | `tests/std-docs/graphics.test.rho` |
| `web/webcodecs` | `packages/std/tests/webcodecs_api.rho` | `tests/std-docs/media.test.rho` |
| `web/webgpu` | `packages/std/tests/webgpu_api.rho` | `tests/std-docs/graphics.test.rho` |
| `nn/nn` | `packages/std/tests/nn_api.rho`, `packages/std/tests/nn_scale_api.rho`, `packages/std/tests/nn_train.rho` | `tests/std-docs/numeric.test.rho` |
| `kernels/vector` | `tests/kernels/api.test.rho`, `tests/kernels/bytes.test.rho`, `tests/kernels/conv.test.rho`, `tests/kernels/gemm.test.rho`, `tests/kernels/widths.test.rho` | — |
| `kernels/vectorf32` | `tests/kernels/widths.test.rho` | — |
| `kernels/intvector` | `tests/kernels/widths.test.rho` | — |
| `kernels/bytes` | `tests/kernels/bytes.test.rho` | — |
| `kernels/gemm` | `tests/kernels/gemm.test.rho` | — |
| `kernels/conv` | `tests/kernels/conv.test.rho` | — |
| `kernels/shared` | `tests/ndarray/handle.test.rho` (through the array handle) | — |
| `kernels/protocol` | `tests/kernels/protocol.test.rho` | — |
| `kernels/markers` | `tests/kernels/protocol.test.rho` | — |
| `kernels/convert` | `tests/kernels/surface.test.rho` | — |
| `kernels/ops` | `tests/kernels/surface.test.rho` | — |
| `kernels/reduce` | `tests/kernels/surface.test.rho` | — |
| `kernels/mask` | `tests/kernels/surface.test.rho` | — |
| `kernels/broadcast` | `tests/kernels/surface.test.rho` | — |
| `kernels/smallint` | `tests/kernels/surface.test.rho` | — |
| `kernels/matmul` | `tests/kernels/surface.test.rho` | — |
| `kernels/convolve` | `tests/kernels/surface.test.rho` | — |
| `kernels/quant` | `tests/kernels/surface.test.rho` | — |
| `kernels/mixed` | `tests/kernels/surface.test.rho` | — |
| `kernels/cmath` | `tests/kernels/cmath.test.rho` | — |
| `ndarray/core` | `tests/ndarray/core.test.rho` (through the dense faces) | — |
| `ndarray/dense` | `tests/ndarray/broadcast.test.rho`, `tests/ndarray/core.test.rho`, `tests/ndarray/errors.test.rho`, `tests/ndarray/into.test.rho`, `tests/ndarray/linalg.test.rho`, `tests/ndarray/ops.test.rho`, `tests/ndarray/reduce.test.rho`, `tests/ndarray/views.test.rho` | — |
| `ndarray/densef32` | `tests/ndarray/broadcast.test.rho`, `tests/ndarray/core.test.rho`, `tests/ndarray/errors.test.rho`, `tests/ndarray/into.test.rho`, `tests/ndarray/linalg.test.rho`, `tests/ndarray/ops.test.rho`, `tests/ndarray/reduce.test.rho`, `tests/ndarray/views.test.rho` | — |
| `ndarray/densei32` | `tests/ndarray/broadcast.test.rho`, `tests/ndarray/core.test.rho`, `tests/ndarray/errors.test.rho`, `tests/ndarray/into.test.rho`, `tests/ndarray/linalg.test.rho`, `tests/ndarray/ops.test.rho`, `tests/ndarray/reduce.test.rho`, `tests/ndarray/views.test.rho` | — |
| `ndarray/densei64` | `tests/ndarray/broadcast.test.rho`, `tests/ndarray/core.test.rho`, `tests/ndarray/errors.test.rho`, `tests/ndarray/into.test.rho`, `tests/ndarray/linalg.test.rho`, `tests/ndarray/ops.test.rho`, `tests/ndarray/reduce.test.rho`, `tests/ndarray/views.test.rho` | — |
| `ndarray/storage` | `tests/ndarray/handle.test.rho` | — |
| `ndarray/array` | `tests/ndarray/handle.test.rho` | — |
| `ndarray/numeric` | `tests/ndarray/broadcast.test.rho`, `tests/ndarray/complex.test.rho`, `tests/ndarray/into.test.rho`, `tests/ndarray/masks.test.rho`, `tests/ndarray/numeric.test.rho`, `tests/ndarray/ops.test.rho`, `tests/ndarray/reduce.test.rho`, `tests/ndarray/sort-axis.test.rho` | — |
| `ndarray/anyarray` | `tests/ndarray/anyarray.test.rho`, `tests/ndarray/complex.test.rho`, `tests/ndarray/numeric.test.rho` | — |
| `ndarray/fft` | `tests/ndarray/fft.test.rho` | — |
| `ndarray/linrow` | `tests/ndarray/linalg-solve.test.rho`, `tests/ndarray/linalg-factor.test.rho`, `tests/ndarray/linalg-derived.test.rho`, `tests/ndarray/linalg-complex.test.rho` (the rows ride the generic bodies) | — |
| `ndarray/linalggeneric` | `tests/ndarray/linalg-solve.test.rho`, `tests/ndarray/linalg-factor.test.rho`, `tests/ndarray/linalg-derived.test.rho`, `tests/ndarray/linalg-complex.test.rho`, `tests/ndarray/linalg-engines.test.rho` | — |
| `tensors/tensors` | `tests/tensors/doors.test.rho`, `tests/tensors/hostile.test.rho`, `tests/tensors/versions.test.rho` | — |
