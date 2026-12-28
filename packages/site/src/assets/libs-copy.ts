/**
 * The extension-library pages' own copy (English + Simplified Chinese) —
 * the @rho-libs packages' surfaces (/libs/, the package pages and the
 * generated module pages). The units' signatures and doc comments are
 * generated from the package sources at build time (by `rho doc`, exactly
 * as the /std pages') and stay English (they sit beside signatures, like
 * code documentation); the page chrome and the per-module taglines are
 * bilingual — `lib.tagline.<pkg>/<module>` must match the tagline the
 * build parses out of the module's own header, which the site tests pin
 * the same way they pin the std index's `std.unit.*` keys.
 *
 * The @rho-libs packages' taglines live here: the std
 * index does not list them, so their copy lives with their pages. A sub-module's
 * tagline (`lib.tagline.<pkg>/<module>/<sub>`) ships the English text on
 * both sides — the sub-modules have no zh translations yet, and the same
 * law that keeps signatures English keeps an untranslated generated
 * tagline honest instead of hiding it.
 */

import type { Copy } from "./i18n.js";

export const LIBS_COPY: Copy = {
  en: {
    "libs.title": "rho — the extension libraries",
    "libs.meta":
      "The @rho-libs packages: the media and platform libraries beyond std — graphics, audio, web, binary and the rest — installed only when a program imports them.",
    "libs.eyebrow": "The extension libraries",
    "libs.head": "The extension libraries, <em>one package each</em>",
    "libs.lede":
      "The <code>@rho-libs/*</code> packages carry what a program installs on purpose: the media stack (graphics, audio), the host bindings (web), the protocol kit (binary) and the rest. Each module has its own generated reference page, built by <code>rho doc</code> from the package's sources.",
    "libs.index.packages": "The packages",
    "libs.index.modules": "modules",
    "libs.pkg.eyebrow": "The extension libraries",
    "libs.pkg.modules": "The modules",
    "libs.pkg.back": "← All packages",
    "libs.pkg.lede.note":
      "A module's page is generated from the package's own sources; a program imports it as <code>import \"<pkg>/<module>\";</code> after installing @rho-libs/<pkg>.",
    "lib-unit.eyebrow": "The extension libraries",
    "lib-unit.back": "← The package",
    "lib-unit.backsub": "← The module",

    "lib.tagline.collections/deque":
      "double-ended queue as a ring buffer over an Array, written in rho.",
    "lib.tagline.collections/pqueue": "a binary min-heap priority queue over an Array, written in rho.",
    "lib.tagline.collections/bitset": "a set of non-negative i32 bit indices over i64 words, written in rho.",
    "lib.tagline.collections/lru":
      "LRU and LFU caches over the builtin Map: the bounded key-to-value tables a web program reaches for when a computation is worth remembering but not worth keeping forever.",
    "lib.tagline.binary/io":
      "the byte-cursor objects: a `Reader` whose source is a `Bytes`, an `Array[byte]` or any pull function, and a `Writer` over a growable `Bytes`.",
    "lib.tagline.binary/codec":
      "the wire-format kit: LEB128 varints signed and unsigned, tagged fields, COBS byte stuffing and CRC-32 checksum framing, decoding through binary/io's `Reader`.",
    "lib.tagline.binary/protocol":
      "the session kit over binary/codec's framing: the pending-request table that matches replies to their requests out of order and times them out by name, and the stream reassembler that rebuilds a framed stream from arbitrary chunks and resynchronizes past damage to its next boundary.",
    "lib.tagline.binary/inflate": "the complete DEFLATE codec, written in rho.",
    "lib.tagline.crypto/crypto": "SHA-256 and SHA-512, their HMACs, and the constant-time byte compare, written in rho.",
    "lib.tagline.decimal/decimal":
      "a fixed-point decimal for money: an unscaled i128 magnitude carried at a scale of 0..=18 decimal places, written in rho.",
    "lib.tagline.csv/csv": "an RFC 4180-shaped CSV parser and writers, written in rho.",
    "lib.tagline.ini/ini": "an INI parser and writers (JSON document, normalized INI), written in rho.",
    "lib.tagline.xml/xml":
      "a lenient XML/HTML tokenizer in rholex's recovery style: a flat character scan that never traps and never stops, and a positioned recovery note for everything the input got wrong.",
    "lib.tagline.graphics/image":
      "PNG (decode + encode, opaque and alpha-preserving), PPM (P6) reading, the RGB8 pixel operations, the RGBA + coverage-mask compositing surface, the premultiplied Porter-Duff family, the tone tools (levels and curves), the canvas bridge, and the media fill-ins (blur, Gaussian blur, morphology, histograms, YUV, bicubic, Lanczos-3, area).",
    "lib.tagline.graphics/geom":
      "2D vector geometry over f64: affine transforms, bezier curves and boxes, adaptive flattening, a scanline polygon fill and polyline stroking onto a graphics/image Image, written in rho.",
    "lib.tagline.graphics/linalg":
      "3D math over one generic set of value structs: the vectors, column-major matrices, quaternions, transforms and bounding volumes every WebGL/WebGPU scene speaks, written in rho.",
    "lib.tagline.graphics/color":
      "RGB8 colors: the named constructor and the CSS named set, hex parse and format with exact refusals, integer HSL, fixed-point mixing, the WCAG contrast ratio and the terminal palettes, written in rho.",
    "lib.tagline.graphics/font":
      "TrueType (sfnt) outline fonts: the table walk, the character map, the quadratic glyph outlines, the metrics and the pair kerning, written in rho on top of std/bytesio's big-endian reads.",
    "lib.tagline.graphics/svg":
      "SVG path data's fill and stroke halves: the `d` attribute subset walked into graphics/geom rings and outlines, rasterized onto a graphics/image Image, written in rho.",
    "lib.tagline.graphics/design":
      "the image-design toolkit: the layer stack with the separable blend modes, the affine image transform, the multi-stop gradients, the anti-aliased strokes and fills, and text set from a TrueType face, written in rho on top of the units that state the rules (graphics/image's RGBA surface and alpha behavior, graphics/geom's Mat2d and coverage machinery, graphics/color's pixel, graphics/font's outlines).",
    "lib.tagline.graphics/hyphen":
      "Liang's English hyphenation patterns: TeX's own en-US pattern set as ONE bucketed string with the exact tex.web matcher, the answer graphics/tex builds its discretionary breaks from.",
    "lib.tagline.graphics/tex":
      "the typesetting kernel: TeX's node model, kerning-aware horizontal assembly, the Knuth-Plass line breaker (the real 1981 dynamic program), and SVG ink that draws real glyph outlines.",
    "lib.tagline.graphics/pdf":
      "PDF 1.4 document writing: pages, vector-path content streams, base-14 quick text, embedded-glyph honest text and the xref'd object table, written in rho on top of graphics/font, graphics/geom and std/fmt.",
    "lib.tagline.graphics/mesh":
      "the content generation the CPU side of a WebGL/WebGPU scene needs: the procedural meshes (grid, box, UV sphere) as interleaved scalar runs in the layout the GPU upload paths consume, written in rho.",
    "lib.tagline.audio/audio":
      "mixing, gain, metering, resampling, structure, tone generation and effects over f32 clips, written in rho on top of audio/wav and audio/dsp.",
    "lib.tagline.audio/dsp": "audio analysis and processing over Array[f64], written in rho on top of std/math's trigonometry.",
    "lib.tagline.audio/wav": "PCM WAVE (RIFF) reading and writing, written in rho.",
    "lib.tagline.audio/video": "the y4m raw-video container, read and written in rho.",
    "lib.tagline.audio/blocks":
      "the streaming block interface: fixed-size processing blocks over arbitrary input chunk sizes, the stateful processors the block path runs (gain, the biquad's f32 streaming form), and the envelope generator, written in rho on top of audio/dsp's filters.",
    "lib.tagline.web/canvas":
      "the host's 2D drawing surface: open an offscreen canvas, fill and stroke rectangles, and move ImageData in and out as plain `Bytes`.",
    "lib.tagline.web/webaudio":
      "the host's offline audio graph: open a context, wire oscillators, noise and gains into it, and render the destination mix out as plain f32 samples in `Bytes`.",
    "lib.tagline.web/serial":
      "the host's serial ports: open a port with its line settings, write request frames, read the answers back, and drive the signal lines.",
    "lib.tagline.web/midi":
      "the host's MIDI devices: open the recorded device session, send messages to its output side, read its recorded answers off the input side, and speak the message format — the channel voice messages and the SysEx envelope, their byte spellings and their range checks — that the Standard MIDI File (web/midi/smf) rides.",
    "lib.tagline.web/webgl":
      "the host's WebGL contexts: open a recorded context, build the shader/program/buffer pipeline, upload vertices and textures as plain bytes, draw, and read the drawn pixels and state back.",
    "lib.tagline.web/webcodecs":
      "video frames in and out: build a frame from rho memory with its sizes, strides, pixel format and 64-bit microsecond timestamp stated, read its planes back, view an i420 frame's YUV planes, recycle frames through a strictly-owned pool, run the sequential decode -> process -> encode pipeline, and encode through a recorded encoder.",
    "lib.tagline.web/webgpu":
      "the host's WebGPU devices: open the recorded device session, read the recorded adapter's facts, state buffers and textures with their sizes and usages, write and copy bytes under the stated layout rules, run compute passes over a recorded WGSL pipeline's outputs, and read the mapped ranges back.",
    "lib.tagline.nn/nn": "neural-network operators over f32 matrices, written in rho on top of std/math's transcendentals.",
    "lib.tagline.kernels/vector":
      "the one-dimensional numeric kernels over `Array[f64]`, written in rho.",
    "lib.tagline.kernels/vectorf32":
      "the one-dimensional numeric kernels over `Array[f32]`, written in rho; `kernels/vector`'s f32 twin.",
    "lib.tagline.kernels/intvector":
      "the exact one-dimensional integer kernels over `Array[i32]`, written in rho; `kernels/vector`'s integer twin.",
    "lib.tagline.kernels/gemm":
      "dense matrix multiply over flat row-major arrays, written in rho.",
    "lib.tagline.kernels/bytes":
      "the byte-string window kernels over `Bytes` and `Slice[byte]`, written in rho.",
    "lib.tagline.kernels/conv":
      "the convolution kernels: the 2-D valid and same convolutions over f32 matrices and the FIR full convolution over f64, written in rho.",
    "lib.tagline.kernels/shared":
      "the shared numeric buffers: bulk data resident in the threads build's shared memory region, allocated by the arena, read and written in place by workers and the host with no copy anywhere.",
    "lib.tagline.kernels/protocol":
      "the numeric protocol: the five traits every dense row implements (`Cell`, `Numeric`, `Integer`, `Real`, `Dtype`) and the checked division's error (`DivErr`).",
    "lib.tagline.kernels/markers":
      "the numeric stack's marker types: the two 8-bit float rows (`F8e4m3`, `F8e5m2`) and the two packed 4-bit weight blocks (`PackedI4`, `PackedU4`).",
    "lib.tagline.kernels/convert":
      "the storage-dtype conversions: the 8-bit float codecs (`decodeF8e4m3`, `encodeF8e4m3`, `decodeF8e5m2`, `encodeF8e5m2`), the SIMD lane arms for the stored-only float rows (`f16`, `bf16`, `f8e4m3`, `f8e5m2` — a stored lane group to `F32x4` and back), the half-float and bfloat buffers to and from `f32`, the 8-bit float buffers to and from `f32`, and the 4-bit nibble pack and unpack.",
    "lib.tagline.kernels/ops":
      "the generic one-dimensional kernels over the dtype protocol: the row dispatch helpers every other unit shares (the storage stride, the per-row comparisons, min/max and value functions), fill and copy, scale and axpy, the elementwise arithmetic family with its scalar-operand forms, and the unary/math family over `Slice[T.Store]` inputs and preallocated `*Into` outputs.",
    "lib.tagline.kernels/reduce":
      "the generic reductions over `Slice[T.Store]`: sum, product, min, max, argmin, argmax, count, any, all, mean, dot and the norms, with the fixed blocked reduction order and the sequential spellings.",
    "lib.tagline.kernels/mask":
      "the comparisons that produce a byte mask, the selection over a mask, and the mask reductions.",
    "lib.tagline.kernels/broadcast":
      "the broadcast-aware binary kernels: apply an elementwise binary operation over two strided operand views and a contiguous output, with fast paths for the contiguous, scalar, row and column stride patterns and a general strided fallback.",
    "lib.tagline.kernels/smallint":
      "the small-integer families over packed byte storage: the wrapping and saturating add/sub/mul, the widening to `i32` and the saturating narrowing back, the rounding average, the Q15 multiply and the ordering comparisons.",
    "lib.tagline.kernels/matmul":
      "the generic dense matrix multiply over the dtype protocol (every row of the dtype table) with leading dimensions, transpose flags and batched walks, plus the int8 and int16 dot products in their declared `i32` accumulation chains.",
    "lib.tagline.kernels/convolve":
      "the generic convolution kernels over the dtype protocol: the 2-D valid and same convolutions with documented stride and padding, and the FIR full convolution, over `Slice[T.Store]` inputs and preallocated outputs.",
    "lib.tagline.kernels/quant":
      "the quantization family: `f32`/`f16` (and the float compute rows) to int8, uint8, the 8-bit floats and the 4-bit blocks, with per-tensor and per-channel scales and zero points, symmetric and asymmetric, the stated round-to-nearest-ties-to-even rounding, and the dequantize kernels back.",
    "lib.tagline.kernels/mixed":
      "the mixed-precision matrix multiply and convolution over the narrow storage formats: `f16`, `bf16`, `f8e4m3`, `f8e5m2`, `i8` and `i16` storage with the wider accumulator and the input format stored back.",
    "lib.tagline.kernels/cmath":
      "the complex rows' dedicated kernels over `Array[Complex128]` and `Array[Complex64]`: conjugate, the real scale, the four-product multiply, the multiply-accumulate, and the magnitude/angle pair.",
    "lib.tagline.ndarray/fft":
      "the mixed-radix FFT: forward and inverse, complex and real, over the plain arrays the dense array's package serves (`Array[Complex128]`, `Array[Complex64]`, `Array[f64]`, `Array[f32]`), the numeric surface record's FFT contracts carried whole.",
    "lib.tagline.ndarray/core":
      "the ndarray package's shared spine: the shape rules, the flat index gates and the row-major walks, written once over shapes and generic cells.",
    "lib.tagline.ndarray/dense":
      "the dense row-major ndarray over `Array[f64]`, written in rho on the kernels package's copies.",
    "lib.tagline.ndarray/densef32":
      "the dense row-major ndarray over `Array[f32]`, written in rho on the kernels package's copies — `kernels/vectorf32`'s shape twin.",
    "lib.tagline.ndarray/densei32":
      "the dense row-major ndarray over `Array[i32]`, written in rho on the kernels package's copies — the exact-integer twin.",
    "lib.tagline.ndarray/densei64":
      "the dense row-major ndarray over `Array[i64]`, written in rho — the wide-integer twin (its copy walks an ordinary loop: the kernels package ships no i64 copy kernel).",
    "lib.tagline.ndarray/storage":
      "the ndarray package's storage slot: the error vocabulary the typed errors name, the owning buffer, and the two-case storage enum the handle holds its cells through.",
    "lib.tagline.ndarray/array":
      "the ndarray package's handle: one struct over the storage slot with an element offset and the inline shape and stride tables, the view names that share the buffer in O(1), the borrowing accessors, the equality and clone rules, and the pin entry point.",
    "lib.tagline.ndarray/numeric":
      "the ndarray package's numeric half: arithmetic, the unary math and activation families, the comparison masks, the axis-aware reductions and statistics, the linear algebra and the sort/search surface, one implementation for every row of the dtype table. The module is generic over the kernels protocol's `Dtype` row; the mask row (`bool`) carries no compute type, so every name below refuses over it by the missing bound, named — the structural half in `array.rho` serves the mask whole.",
    "lib.tagline.ndarray/anyarray":
      "the erased handle: one byte buffer with a shape and a dtype tag and no type parameter, for data whose dtype is known only at run time (a file's header, a host's message). The name, the tag encoding and the byte width each tag names are the kernels' protocol table's (the same encoding the tensor container writes; the handle implies no file format of its own). The cells ride the row's own little-endian byte encoding — the same encoding `toBytes`/`fromBytes` spell on the typed half — so `as[T]`'s checked-tag decode is the typed half's own `fromBytes`: one copy out of the erased buffer into the typed handle's",
    "lib.tagline.ndarray/linrow":
      "the linear algebra rows: the one trait whose members carry the per-row pieces a generic dense linear-algebra body needs, and one impl per served row of the dtype table. The served rows are the float rows (`f64`, `f32`) and — beside them, the Hermitian convention — the complex rows (`complex128`, `complex64`); the rows without an impl refuse by the missing bound, named, the same refusal shape the numeric half spells over the mask.",
    "lib.tagline.ndarray/linalggeneric":
      "dense linear algebra over the generic `NdArray[T]` handle, one implementation instantiated per served row of the dtype table: the float rows (`f64`, `f32`) and — beside them, the Hermitian convention — the complex rows (`complex128`, `complex64`). The surface is the record's: the factorizations answer objects reused for many right-hand sides (`lu`, `cholesky`, `qr`, `qrPivot`), the solvers and functions ride them (`luSolve`, `solve`, `choSolve`, `qrSolve`, the triangular solves, `lstSq`, `inv`, `det`, `rank`, `cond`, `matrixPower`, `isPositiveDefinite`), and the `*Into` forms factor a buffer in place",

    "lib.tagline.tensors/tensors":
      "the tensor container: one file format for arrays and quantized weights, owned by this unit and nothing else.",

    "lib.tagline.graphics/image/histogram":
      "the image histograms: the 256-bin gray count and the per-channel RGB count.",
    "lib.tagline.graphics/image/png":
      "the PNG codec: the chunk walk, the defilter and the decoders (RGB8 and alpha-preserving RGBA), over the stored and Huffman blocks binary/inflate already decodes.",
    "lib.tagline.graphics/image/resample":
      "the geometry and filtering half of image: grayscale, bilinear, bicubic, Lanczos-3 and area resizing, cropping, the flips and the 3x3 convolution, with the box blur, the fixed-point Gaussian blur and the morphology beside it.",
    "lib.tagline.graphics/image/yuv":
      "the YUV color conversions: the studio-swing RGB round trip the video paths speak, per pixel (`yuvFromRgb` / `rgbFromYuv`) and over a whole image (`yuvFromRgbImage` / `rgbFromYuvImage`, whose accelerated arms compose kernels/bytes' byte-window stages around graphics' own fixed-point chain core — the bit-exactness rule each twin's own doc states).",
    "lib.tagline.graphics/linalg/vec":
      "the vectors: Vec2, Vec3 and Vec4 over one generic float, with their operators, methods and free functions.",
    "lib.tagline.graphics/linalg/mat":
      "the matrices: the column-major Mat3 and Mat4 and their algebra, composed by the `*` operator and applied from the vector's right.",
    "lib.tagline.graphics/linalg/quat":
      "the quaternion: the rotation carrier that never gimbal-locks, its operators, and the identity and axis-angle constructors.",
    "lib.tagline.graphics/linalg/transform":
      "the transform constructors: translate, scale, the three rotation axes, the euler and axis-angle builders, lookAt, perspective, ortho, and the quaternion and Mat3 conversions.",

    "libs.deferred.title": "Deferred, recorded with the reason",
    "libs.deferred.lede":
      "The host APIs and codec shapes the first release did not take. Each is recorded here with its reason; each returns as its own entry when a program asks for it.",
    "libs.deferred.reason.schema-codecs":
      "a schema producing the rho encoder/decoder and the TypeScript types is a code generator, not a library unit — it wants its own design pass.",
    "libs.deferred.reason.web-hosts":
      "the Bluetooth attribute layouts and the HID report descriptors are recorded device grammars of their own — each host returns over its own extern group with the replay discipline where a recording exists.",
    "libs.deferred.reason.binary-hosts":
      "binary WebSocket/WebTransport frames ride the transport's own handshake and lifecycle — the replay discipline needs a recording shape of its own first.",
    "libs.deferred.reason.fs-access": "streaming files from the File System Access API wants the fs seam's WASI tiers, not a web module alone.",
    "libs.deferred.reason.compression":
      "the browser's compression streams over the recorded replay engine — binary/inflate already decodes the byte-exact formats; the host seam returns when a program asks for it.",
    "libs.deferred.reason.web-crypto":
      "Web Crypto where the host is faster — the pure-rho crypto unit answers byte-exactly, and the host group returns as its own item.",
    "libs.deferred.reason.structured-clone":
      "structured clone for IndexedDB rides the host's own value grammar — it returns over its own extern group.",
  },

  zh: {
    "libs.title": "rho — 扩展库",
    "libs.meta":
      "@rho-libs 包：std 之外的媒体与平台库——graphics、audio、web、binary 等——只在程序 import 时才安装。",
    "libs.eyebrow": "扩展库",
    "libs.head": "扩展库，<em>一包一面</em>",
    "libs.lede":
      "<code>@rho-libs/*</code> 包承载程序有意安装的东西：媒体栈（graphics、audio）、宿主绑定（web）、协议工具箱（binary）以及其余各包。每个模块都有自己的自动生成参考页，由 <code>rho doc</code> 从包源码构建。",
    "libs.index.packages": "包一览",
    "libs.index.modules": "个模块",
    "libs.pkg.eyebrow": "扩展库",
    "libs.pkg.modules": "模块",
    "libs.pkg.back": "← 返回包列表",
    "libs.pkg.lede.note":
      "模块的页面由包自身的源码生成；安装 @rho-libs/<pkg> 之后，程序以 <code>import \"<pkg>/<module>\";</code> 导入模块。",
    "lib-unit.eyebrow": "扩展库",
    "lib-unit.back": "← 返回包页",
    "lib-unit.backsub": "← 返回模块页",

    "lib.tagline.collections/deque": "以 Array 上的环形缓冲实现的双端队列，用 rho 写成。",
    "lib.tagline.collections/pqueue": "以 Array 实现的二叉最小堆优先队列，用 rho 写成。",
    "lib.tagline.collections/bitset": "以 i64 字词存放非负 i32 位索引的集合，用 rho 写成。",
    "lib.tagline.collections/lru":
      "内建 Map 之上的 LRU 与 LFU 缓存：当一次计算值得记住却不值得永远保留时，网络程序会伸手的那个有界键值表。用 rho 写成。",
    "lib.tagline.binary/io":
      "字节游标对象：源为 `Bytes`、`Array[byte]` 或任意拉取函数的 `Reader`，以及架在可增长 `Bytes` 之上的 `Writer`。",
    "lib.tagline.binary/codec":
      "线格式工具箱：带符号与无符号的 LEB128 varint、带标签字段、COBS 字节填充与 CRC-32 校验和成帧，解码骑在 binary/io 的 `Reader` 上。用 rho 写成。",
    "lib.tagline.binary/protocol":
      "架在 binary/codec 成帧之上的会话工具箱：把回复按序号错序匹配、按名字超时的待决请求表，以及从任意分块重建帧流、在损坏之后重新同步到下一边界的流重组器。",
    "lib.tagline.binary/inflate": "完整的 DEFLATE 编解码器，用 rho 写成。",
    "lib.tagline.crypto/crypto": "SHA-256 与 SHA-512、它们的 HMAC，以及常数时间字节比较，用 rho 写成。",
    "lib.tagline.decimal/decimal":
      "面向金额的定点小数：以 0..=18 位小数标度承载无标度 i128 量级，用 rho 写成。",
    "lib.tagline.csv/csv": "RFC 4180 形状的 CSV 解析器与写出器，用 rho 写成。",
    "lib.tagline.ini/ini": "INI 解析器与多种写出器（JSON 文档、规范化 INI），用 rho 写成。",
    "lib.tagline.xml/xml":
      "rholex 恢复风格的宽大 XML/HTML 词法分析器：绝不陷阱、绝不停下的平面字符扫描，输入错在哪里都有一份带位置的恢复记录。用 rho 写成。",
    "lib.tagline.graphics/image":
      "PNG（解码 + 编码，不透明与保 alpha）、PPM（P6）读取、RGB8 像素操作、RGBA + 覆盖掩码合成面、预乘 Porter-Duff 家族、色调工具（levels 与 curves）、画布桥，以及媒体内核补全（模糊、高斯模糊、形态学、直方图、YUV、双三次、Lanczos-3、area）。",
    "lib.tagline.graphics/geom":
      "f64 之上的二维矢量几何：仿射变换、贝塞尔曲线与包围盒、自适应展平、扫描线多边形填充以及折线描边到 graphics/image 图像上，用 rho 写成。",
    "lib.tagline.graphics/linalg":
      "架在一组泛型值结构体之上的三维数学：向量、列主序矩阵、四元数、变换与包围体，每个 WebGL/WebGPU 场景都说的那门语言，用 rho 写成。",
    "lib.tagline.graphics/color":
      "RGB8 颜色：具名构造器与 CSS 命名色集、带精确定点拒绝声部的十六进制解析与写出、整数 HSL、定点混色、WCAG 对比度与终端色板，用 rho 写成。",
    "lib.tagline.graphics/font":
      "TrueType（sfnt）轮廓字体：表目录遍历、字符映射、二次曲线字形轮廓、度量与成对字距，架在 std/bytesio 的大端读取之上，用 rho 写成。",
    "lib.tagline.graphics/svg":
      "SVG 路径数据的填充与描边两半：`d` 属性子集走进 graphics/geom 的环与轮廓，再光栅化到 graphics/image 图像上，用 rho 写成。",
    "lib.tagline.graphics/design":
      "图像设计工具箱：带可分离混合模式的图层栈、仿射图像变换、多站点渐变、抗锯齿描边与填充，以及来自 TrueType 字面的文字——架在陈述法则的单元之上用 rho 写成（graphics/image 的 RGBA 面与 alpha 行为、graphics/geom 的 Mat2d 与覆盖机制、graphics/color 的像素、graphics/font 的轮廓）。",
    "lib.tagline.graphics/hyphen":
      "Liang 英文断字模式集：TeX 自己的 en-US 全集以一个分桶字符串承载，配上 tex.web 的精确匹配器——graphics/tex 构建软连字符断点所依据的正是这份答案。",
    "lib.tagline.graphics/tex": "排版内核：TeX 的节点模型、感知字距的水平组装、Knuth-Plass 断行器（真实的 1981 年动态规划），以及绘制真实字形轮廓的 SVG 墨水，用 rho 写成。",
    "lib.tagline.graphics/pdf":
      "PDF 1.4 文档写出：页面、矢量路径内容流、base-14 快速文本、嵌入轮廓的诚实文本与带 xref 的对象表，架在 graphics/font、graphics/geom 与 std/fmt 之上，用 rho 写成。",
    "lib.tagline.graphics/mesh":
      "WebGL/WebGPU 场景的 CPU 侧需要的内容生成：过程化网格（grid、box、UV 球）按 GPU 上传通路消费的交错标量布局写出，用 rho 写成。",
    "lib.tagline.audio/audio": "架在 audio/wav 与 audio/dsp 之上的 f32 音频片段混音、增益、电平、重采样、结构、音色生成与效果器，用 rho 写成。",
    "lib.tagline.audio/dsp": "架在 std/math 三角函数之上的 Array[f64] 音频分析与处理，用 rho 写成。",
    "lib.tagline.audio/wav": "PCM WAVE（RIFF）的读取与写出，用 rho 写成。",
    "lib.tagline.audio/video": "用 rho 读写的 y4m 原始视频容器。",
    "lib.tagline.audio/blocks":
      "流式分块接口：以固定尺寸的处理块适配任意大小的输入块，分块通路运行的有状态处理器（增益、biquad 的 f32 流式形态），以及包络生成器，架在 audio/dsp 的滤波器之上，用 rho 写成。",
    "lib.tagline.web/canvas":
      "经 rho_canvas extern 打开的宿主二维画布：开一块离屏画布，填充与描边矩形，并在所述生命周期规则下把 ImageData 作为普通 `Bytes` 双向搬运——`rho run` 上是确定性软件画布，worker 里是真正的 OffscreenCanvas。",
    "lib.tagline.web/webaudio": "宿主的离线音频图——源、增益与渲染出的目标混音，用 rho 包成。",
    "lib.tagline.web/serial": "宿主的串行端口：按线路设置打开端口，写请求帧，读回答，驱动 DTR/RTS/break 信号线。",
    "lib.tagline.web/midi":
      "宿主的 MIDI 设备：打开录制的设备会话，向输出侧发送消息，从输入侧读回答，并说出消息格式——通道语音消息与 SysEx 包络、它们的字节拼写与范围规则——标准 MIDI 文件骑在其上。",
    "lib.tagline.web/webgl": "宿主的 WebGL 上下文：打开录制的上下文，搭建着色器/程序/缓冲管线，以普通字节上传顶点与纹理，绘制并按所绘读回像素与状态。",
    "lib.tagline.web/webcodecs":
      "视频帧的进出：用 rho 内存构建帧——尺寸、步长、像素格式与 64 位微秒时间戳在构造时声明，读回平面字节，查看 i420 帧的 YUV 平面，经严格持有权的池回收帧，运行顺序的解码 -> 处理 -> 编码管线，通过录制好的编码器编码。",
    "lib.tagline.web/webgpu":
      "宿主的 WebGPU 设备：打开录制的设备会话，读回录制适配器的事实，按尺寸与用途声明缓冲与纹理，在声明布局法则下写入与拷贝字节，在录制 WGSL 管线的输出上运行计算通道，并读回映射区间。",
    "lib.tagline.nn/nn": "架在 std/math 超越函数之上的 f32 矩阵神经网络算子，用 rho 写成。",
    "lib.tagline.kernels/vector":
      "`Array[f64]` 上的一维数值内核，用 rho 写成。",
    "lib.tagline.kernels/vectorf32":
      "`Array[f32]` 上的一维数值内核，用 rho 写成；`kernels/vector` 的 f32 孪生。",
    "lib.tagline.kernels/intvector":
      "`Array[i32]` 上的精确一维整数内核，用 rho 写成；`kernels/vector` 的整数孪生。",
    "lib.tagline.kernels/gemm":
      "平坦行主数组上的稠密矩阵乘，用 rho 写成。",
    "lib.tagline.kernels/bytes":
      "`Bytes` 与 `Slice[byte]` 上的字节串窗口内核，用 rho 写成。",
    "lib.tagline.kernels/conv":
      "卷积内核：f32 矩阵上的二维 valid 与 same 卷积及 f64 的 FIR 全卷积，用 rho 写成。",
    "lib.tagline.kernels/shared":
      "共享数值缓冲：批量数据驻留在线程构建的共享内存区上，由竞技场分配，worker 与宿主就地读写，任何地方都不拷贝。",
    "lib.tagline.kernels/protocol":
      "数值协议：每个稠密行都实现的五个特征（`Cell`、`Numeric`、`Integer`、`Real`、`Dtype`），以及受检除法的错误（`DivErr`）。",
    "lib.tagline.kernels/markers":
      "数值栈的标记类型：两个 8 位浮点行（`F8e4m3`、`F8e5m2`）与两个打包的 4 位权重块（`PackedI4`、`PackedU4`）。",
    "lib.tagline.kernels/convert":
      "存储类型转换：8 位浮点编解码器、仅存储浮点行（f16、bf16、f8e4m3、f8e5m2 — 一个存储 lane 组与 `F32x4` 互转）的 SIMD lane 通路、f16/bf16/f8 与 f32 之间的缓冲转换，以及 4 位半字节的打包与解包。",
    "lib.tagline.kernels/ops":
      "泛型一维内核：填充/复制、缩放/axpy、逐元素算术与标量形式、一元数学函数、激活函数、最小值/最大值与截断。",
    "lib.tagline.kernels/reduce":
      "泛型归约：分块固定顺序的求和/乘积/点积/范数/均值、顺序拼写，以及最小值/最大值/argmin/argmax/计数/any/all。",
    "lib.tagline.kernels/mask":
      "生成字节掩码的比较内核、标量比较形式、掩码选择以及掩码计数。",
    "lib.tagline.kernels/broadcast":
      "面向跨步操作数视图的广播二元内核：连续、标量、行/列及通用跨步行走。",
    "lib.tagline.kernels/smallint":
      "打包字节上的小整数族：回绕与饱和算术、扩宽与饱和收窄、平均值、Q15 乘法与排序。",
    "lib.tagline.kernels/matmul":
      "带主维、转置标志与批处理的泛型稠密矩阵乘法，以及 int8 与 int16 点积。",
    "lib.tagline.kernels/convolve":
      "泛型二维 valid、same 与跨步卷积以及 FIR 全卷积。",
    "lib.tagline.kernels/quant":
      "量化族：逐张量与逐通道的 int8/uint8 与 8 位浮点量化、4 位分块打包与解包，以及反量化内核。",
    "lib.tagline.kernels/mixed":
      "窄存储格式的混合精度矩阵乘法与卷积，宽累加并把输入格式存回。",
    "lib.tagline.kernels/cmath":
      "复数行的专属内核：共轭、取负、实数缩放、四乘积复数乘法与乘加、模与辐角——标量与通道分支逐位一致。",
    "lib.tagline.ndarray/fft":
      "混合基 FFT：正/逆变换、复数与实数，作用于稠密数组包所服务的普通数组（`Array[Complex128]`、`Array[Complex64]`、`Array[f64]`、`Array[f32]`），数值表面记录的 FFT 契约整体落地。",
    "lib.tagline.ndarray/core":
      "ndarray 包的共享主干：形状规则、平坦索引门与行主遍历，以形状与泛型单元各写一次。",
    "lib.tagline.ndarray/dense":
      "`Array[f64]` 上的稠密行主多维数组，架在 kernels 包的拷贝之上用 rho 写成。",
    "lib.tagline.ndarray/densef32":
      "`Array[f32]` 上的稠密行主多维数组，架在 kernels 包的拷贝之上用 rho 写成——`kernels/vectorf32` 的形状孪生。",
    "lib.tagline.ndarray/densei32":
      "`Array[i32]` 上的稠密行主多维数组，架在 kernels 包的拷贝之上用 rho 写成——精确整数孪生。",
    "lib.tagline.ndarray/densei64":
      "`Array[i64]` 上的稠密行主多维数组，用 rho 写成——宽整数孪生（其拷贝走普通循环：kernels 包不附带 i64 拷贝内核）。",
    "lib.tagline.ndarray/storage":
      "ndarray 包的存储槽：类型化错误命名的错误词汇、持有缓冲，以及句柄借以保存其单元的两种情形的存储枚举。",
    "lib.tagline.ndarray/array":
      "ndarray 包的句柄：架在存储槽之上的一个结构体，带元素偏移与内联形状、步长表，以 O(1) 共享缓冲的视图名，借用访问器，相等与克隆规则，以及固定入口。",
    "lib.tagline.ndarray/numeric":
      "ndarray 包的数值半面：算术、一元数学与激活函数族、比较掩码、感知轴的归约与统计、线性代数与排序/搜索表面，dtype 表的每一行各一份实现。模块以协议的 `Dtype` 行界定；掩码行（`bool`）不带计算类型，下面的每个名字都以缺失界定、指名道姓地拒绝——`array.rho` 中的结构半面完整服务掩码。",
    "lib.tagline.ndarray/anyarray":
      "擦除句柄：一个字节缓冲、一个形状与一个 dtype 标签，无类型参数，服务于运行时才知道 dtype 的数据（文件的头部、宿主的消息）。名字、标签编码与各标签命名的字节宽度皆承自 kernels 的协议表（张量容器写下的同一编码；句柄自身不意味着任何文件格式）。单元走各行自己的小端字节法则——与类型半面 `toBytes`/`fromBytes` 拼写的同一编码——因此 `as[T]` 的按标签检查解码就是类型半面自己的 `fromBytes`：从擦除缓冲到类型句柄的一次拷贝。",
    "lib.tagline.ndarray/linrow":
      "线性代数行：一个特征，其成员携带泛型稠密线性代数主体所需的各行片段，dtype 表的每个被服务行各一个 impl。被服务的行是浮点两行（`f64`、`f32`）与——并肩的，厄米特法则——复数两行（`complex128`、`complex64`）；没有 impl 的行以缺失界定、指名道姓地拒绝，与数值半面在掩码上拼写的拒绝形状相同。",
    "lib.tagline.ndarray/linalggeneric":
      "泛型 `NdArray[T]` 句柄之上的稠密线性代数，dtype 表的每个被服务行各实例化一份实现：浮点两行（`f64`、`f32`）与——并肩的，厄米特法则——复数两行（`complex128`、`complex64`）。表面是记录的：分解回答可复用于多个右端项的对象（`lu`、`cholesky`、`qr`、`qrPivot`），求解器与函数骑在其上（`luSolve`、`solve`、`choSolve`、`qrSolve`、三角求解、`lstSq`、`inv`、`det`、`rank`、`cond`、`matrixPower`、`isPositiveDefinite`），`*Into` 形态就地分解缓冲。",

    "lib.tagline.tensors/tensors":
      "张量容器：一种服务于数组与量化权重的文件格式，仅此单元所有。",

    "lib.tagline.graphics/image/histogram":
      "the image histograms: the 256-bin gray count and the per-channel RGB count.",
    "lib.tagline.graphics/image/png":
      "the PNG codec: the chunk walk, the defilter and the decoders (RGB8 and alpha-preserving RGBA), over the stored and Huffman blocks binary/inflate already decodes.",
    "lib.tagline.graphics/image/resample":
      "the geometry and filtering half of image: grayscale, bilinear, bicubic, Lanczos-3 and area resizing, cropping, the flips and the 3x3 convolution, with the box blur, the fixed-point Gaussian blur and the morphology beside it.",
    "lib.tagline.graphics/image/yuv":
      "the YUV color conversions: the studio-swing RGB round trip the video paths speak, per pixel (`yuvFromRgb` / `rgbFromYuv`) and over a whole image (`yuvFromRgbImage` / `rgbFromYuvImage`, whose accelerated arms compose kernels/bytes' byte-window stages around graphics' own fixed-point chain core — the bit-exactness rule each twin's own doc states).",
    "lib.tagline.graphics/linalg/vec":
      "the vectors: Vec2, Vec3 and Vec4 over one generic float, with their operators, methods and free functions.",
    "lib.tagline.graphics/linalg/mat":
      "the matrices: the column-major Mat3 and Mat4 and their algebra, composed by the `*` operator and applied from the vector's right.",
    "lib.tagline.graphics/linalg/quat":
      "the quaternion: the rotation carrier that never gimbal-locks, its operators, and the identity and axis-angle constructors.",
    "lib.tagline.graphics/linalg/transform":
      "the transform constructors: translate, scale, the three rotation axes, the euler and axis-angle builders, lookAt, perspective, ortho, and the quaternion and Mat3 conversions.",

    "libs.deferred.title": "已延期，连同原因一并记录",
    "libs.deferred.lede":
      "路线图第 108 项点名、但首个版本未收下的宿主 API 与编解码形态。每一项连同原因记录在此；当有程序需要时，各自作为独立条目回归。",
    "libs.deferred.reason.schema-codecs":
      "由 schema 生成 rho 编解码器与 TypeScript 类型的是代码生成器，不是库单元——它需要自己的一次设计。",
    "libs.deferred.reason.web-hosts":
      "Bluetooth 属性布局与 HID 报告描述符各自是一门录制的设备语法——每个宿主带着自己的 extern 组回归，存在录制的地方遵循重放纪律。",
    "libs.deferred.reason.binary-hosts":
      "二进制 WebSocket/WebTransport 帧骑在传输自身的握手与生命周期上——重放纪律需要先有自己的录制形态。",
    "libs.deferred.reason.fs-access": "从 File System Access API 流式读文件需要 fs 缝隙的 WASI 层级，而不只是一个 web 模块。",
    "libs.deferred.reason.compression":
      "浏览器压缩流骑在录制的重放引擎上——字节法则 binary/inflate 已经解码；有程序需要时宿主缝隙回归。",
    "libs.deferred.reason.web-crypto":
      "宿主更快的 Web Crypto——纯 rho 的 crypto 单元今天承载字节法则；宿主组作为独立条目回归。",
    "libs.deferred.reason.structured-clone":
      "面向 IndexedDB 的 structured clone 骑在宿主自身的值语法上——它带着自己的 extern 组回归。",
  },
};
