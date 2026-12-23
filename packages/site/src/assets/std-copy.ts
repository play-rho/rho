/**
 * The standard-library index page's own copy (English + Simplified
 * Chinese). The units' signatures and doc comments are generated from
 * `std/*.rho` at build time (on the /std/<unit> pages, by `rho doc`) and
 * stay English (they sit beside signatures, like code documentation); the
 * page chrome and the per-unit taglines are bilingual — `std.unit.<name>`
 * must match the tagline the build parses out of the unit's header, which
 * the site tests pin.
 */

import type { Copy } from "./i18n.js";

export const STD_COPY: Copy = {
  en: {
    "std.title": "rho — the standard library",
    "std.meta":
      "The rho standard library: production units under std/, from json and csv to math, sort, text and hash — included only when a program uses them.",
    "std.eyebrow": "The standard library",
    "std.head": "The standard library, <em>in rho itself</em>",
    "std.lede":
      "The production units under <code>std/</code> — parsing, codecs, numbers, text, containers, testing — written in rho, compiled through the same pipeline your programs take, each with its own generated reference page.",
    "std.try.cta": "Run a few units ↓",
    "std.reference.cta": "The units ↓",

    "std.try.eyebrow": "Try them",
    "std.try.title": "Four units, running here",
    "std.try.lede":
      "The cards compile against the real unit sources — the files behind the reference pages — the way <code>rho</code> resolves <code>import \"json\";</code> on disk.",
    "std.try.json":
      "A JSON parser, serializer and structural equality with positioned errors and <code>JSON.parse</code>'s number law. Documents are <code>Bytes</code>, members stay key-sorted, <code>serialize(parse(text))</code> reparses to an equal value.",
    "std.try.sort":
      "A stable merge sort over a caller-supplied <code>less</code>, plus the ordered-array helpers: binary search bounds, dedup, reverse, fill, retain.",
    "std.try.text":
      "String helpers over the language's opaque UTF-8 values: trim, split, join, replace, case mapping, padding, comparisons, and a validating UTF-8 decoder with an incremental feed.",
    "std.try.math":
      "Floating-point functions written in rho with no wasm intrinsics — faithful fdlibm ports, validated against the host libm by seeded grid tests.",

    "std.reference.eyebrow": "The units",
    "std.reference.title": "One page per unit",
    "std.reference.lede":
      "One generated page per unit, built by <code>rho doc</code> from its source: signatures with named parameters, doc comments, types, impl blocks, the version, the full source. A unit joins a compiled module only when a program imports it — unused units contribute nothing.",

    "std.index.fns": "pub fns",
    "std.index.types": "types",

    "std.group.numbers": "Numbers & math",
    "std.group.text": "Text & formats",
    "std.group.codecs": "Codecs & hashing",
    "std.group.data": "Data structures",
    "std.group.media": "Graphics & media",
    "std.group.host": "Host services",
    "std.group.time": "Time",
    "std.group.tools": "Tools & testing",
    "std.group.more": "More",

    "std.nofns": "This unit exports no functions to a host; its functions serve other units.",

    "std.deferred.eyebrow": "Deferred, and why",
    "std.deferred.title": "What the media libraries do not ship yet",
    "std.deferred.lede":
      "The first release's media cut ships what every program asks for first — the blur and resampling family, tone, premultiplied compositing, the color spaces, the DSP rack, the streaming block path, the codec pipeline, the CPU side of the GPU pipeline. Each entry below returns as its own item when a program asks for it.",
    "std.deferred.morphology.t": "Morphology beyond 3x3",
    "std.deferred.morphology.d":
      "The separable and arbitrary-radius erosion/dilation (the 3x3 forms and their composites exist today). Waits for a program that needs big structuring elements fast.",
    "std.deferred.dithering.t": "Dithering",
    "std.deferred.dithering.d":
      "Ordered and error-diffusion dithering for low-color targets. Waits for a program that quantizes to palettes.",
    "std.deferred.raster.t": "Anti-aliased shape rasterization",
    "std.deferred.raster.d":
      "Analytic-coverage polygon rasterization beside graphics/geom's scanline fill and design's strokes. Waits for a program that needs free shape AA off the host canvas.",
    "std.deferred.widegamut.t": "Wide gamut and HDR",
    "std.deferred.widegamut.d":
      "Display-P3/Rec-2020 transfer and gamut mapping, scene-referred float frames. The OKLab bridge exists; the encodings wait for a display that asks.",
    "std.deferred.tiles.t": "Parallel tiles",
    "std.deferred.tiles.d":
      "Tiled image processing over the shared region, after the threads tier's phase 3 lands the scheduling it needs.",
    "std.deferred.skinning.t": "Skinning",
    "std.deferred.skinning.d":
      "Matrix-palette vertex skinning beside the mesh generators. Waits for an animated character program; the GPU path is where it lands.",
    "std.deferred.voices.t": "Voice management",
    "std.deferred.voices.d":
      "Polyphonic voice allocation and stealing over audio/blocks' envelope generator. Waits for a synthesizer program.",
    "std.deferred.glitch.t": "Glitch detection",
    "std.deferred.glitch.d":
      "Dropout and discontinuity detection over the block stream. Waits for a capture/monitoring program.",
    "std.deferred.workers.t": "Worker pipelines with backpressure",
    "std.deferred.workers.d":
      "Off-thread decode/process/encode with bounded queues. Waits for the threads tier's worker story and a program long enough to need it.",
    "std.deferred.capture.t": "Camera and screen capture",
    "std.deferred.capture.d":
      "getUserMedia/getDisplayMedia over the async host seam. The async extern tier it needs is item 83's; the recorded-transcript replay does not cover live devices.",
    "std.deferred.avsync.t": "Audio alongside video",
    "std.deferred.avsync.d":
      "A muxing/demuxing seam over webcodecs' frames and chunks. Waits for a program that produces finished files rather than streams.",

    "std.unit.blocks":
      "the streaming block interface: fixed-size processing blocks over arbitrary input chunks, the stateful processors (gain, the streaming biquad) whose state crosses the block boundary bit for bit, and the ADSR envelope generator, written in rho on top of audio/dsp.",
    "std.unit.mesh":
      "the procedural content generation the CPU side of a WebGL/WebGPU scene runs at content time: the grid, box and UV-sphere generators as interleaved scalar runs in the layout the upload paths consume, written in rho.",

    "std.unit.base64": "RFC 4648 base64 encoding and decoding, written in rho.",
    "std.unit.bench":
      "a tiny benchmarking harness on the host clock: run a closure in batches, time each batch with std/clock's monotonic reading, and answer the batch statistics (min, lower median, total) plus the ns-per-op forms.",
    "std.unit.bigint":
      "arbitrary-precision non-negative integers as 30-bit limbs, written in rho. This is the engine std/fmt's exact fixed-point float rounding runs on (and the same shape std/parse's float parser carries).",
    "std.unit.bits": "bit-level readers and writers over `Bytes`, written in rho.",
    "std.unit.bitset": "a set of non-negative i32 bit indices over i64 words, written in rho.",
    "std.unit.bytesio": "little- and big-endian binary readers and writers over `Bytes`, written in rho.",
    "std.unit.canvas":
      "the host's 2D drawing surface: open an offscreen canvas, fill and stroke rectangles, and move ImageData in and out as plain `Bytes`.",
    "std.unit.checked":
      "Option-returning and wrapping integer arithmetic for i32 and i64, the \"explicit overflow forms\" of the language plan.",
    "std.unit.codec":
      "the wire-format kit: LEB128 varints signed and unsigned, tagged fields, COBS byte stuffing and CRC-32 checksum framing, decoding through std/io's `Reader`.",
    "std.unit.arrays": "array construction and combination helpers, written in rho.",
    "std.unit.atomic":
      "the threads tier's coordination surface: typed operations over raw words in the shared memory region, one wasm atomic instruction each.",
    "std.unit.audio":
      "mixing, gain, metering, resampling, structure, tone generation (naive and the PolyBLEP band-limited saw/square/triangle), and the effects (the modulated chorus, the convolution reverb, the compressor/limiter) over f32 clips, written in rho on top of audio/wav and audio/dsp.",
    "std.unit.clock":
      "the host clock, read through externs: monotonic instants for measuring spans, the wall epoch for stamping moments, and the RFC 3339 stamp of now, plugged in above std/time exactly as its header promised.",
    "std.unit.env":
      "the program's arguments and environment, read through externs: the argv a command line carries, the name/value pairs the host's environment supplies, and the lookups a twelve-factor program builds on them.",
    "std.unit.process":
      "the program's own end and its host's stop: exit hands a status to the host, cancelled reads the host's interruption flag, and onInterrupt is the registration every host refuses by name today.",
    "std.unit.error":
      "the error context: `Context[E]` wraps one crossing's error with the message naming what the call site was doing, and the chain prints.",
    "std.unit.color":
      "RGB8 colors: the named constructor and the CSS named set, hex parse and format with exact refusals, integer HSL, fixed-point mixing, the WCAG contrast ratio and the terminal palettes, written in rho.",
    "std.unit.csv": "an RFC 4180-shaped CSV parser and writers, written in rho.",
    "std.unit.decimal":
      "a fixed-point decimal for money: an unscaled i128 magnitude carried at a scale of 0..=18 decimal places, written in rho.",
    "std.unit.crypto": "SHA-256 and SHA-512, their HMACs, and the constant-time byte compare, written in rho.",
    "std.unit.deque": "double-ended queue as a ring buffer over an Array, written in rho.",
    "std.unit.design": "the image-design toolkit: the layer stack with the separable blend modes, the affine image transform, the multi-stop gradients, the anti-aliased strokes and fills, and text set from a TrueType face,",
    "std.unit.dsp":
      "audio analysis and processing over Array[f64]: the FFT, windowing, the direct and FFT convolutions, the STFT analysis/inverse pair, and the RBJ biquad cookbook in full (low/high-pass, band-pass both gains, notch, all-pass, peaking, the shelves), written in rho on top of std/math's trigonometry.",
    "std.unit.fmt": "the formatting facility: width, precision, alignment, sign control, radix and zero padding, written in rho.",
        "std.unit.font": "TrueType (sfnt) outline fonts: the table walk, the character map, the quadratic glyph outlines, the metrics and the pair kerning, written in rho on top of std/bytesio's big-endian reads.",
    "std.unit.hyphen":
      "Liang's English hyphenation patterns: TeX's own en-US pattern set as ONE bucketed string with the exact tex.web matcher, the answer graphics/tex builds its discretionary breaks from.",
    "std.unit.tex":
      "the typesetting kernel: TeX's node model, kerning-aware horizontal assembly, the Knuth-Plass line breaker (the real 1981 dynamic program), and SVG ink that draws real glyph outlines.",
    "std.unit.geom": "2D vector geometry over f64: affine transforms, bezier curves and boxes, adaptive flattening, a scanline polygon fill and polyline stroking onto a graphics/image Image, written in rho.",
    "std.unit.linalg": "3D math over one generic set of value structs: the vectors, column-major matrices, quaternions, transforms and bounding volumes every WebGL/WebGPU scene speaks, written in rho.",
    "std.unit.svg": "SVG path data's fill and stroke halves: the `d` attribute subset walked into graphics/geom rings and outlines, rasterized onto a graphics/image Image, written in rho.",
    "std.unit.hash": "FNV-1a (32/64 bit), CRC-32, Adler-32 and XXH64, written in rho.",
    "std.unit.hex": "hexadecimal encoding and decoding for `Bytes`, written in rho.",
    "std.unit.image":
      "PNG (decode + encode, opaque and alpha-preserving), PPM (P6) reading, the RGB8 pixel operations, the RGBA + coverage-mask compositing surface with the premultiplied Porter-Duff family, the tone tools (levels, curves), the separable Gaussian blur, Lanczos-3 and area resampling, the host canvas decode/encode seam, and the media fill-ins (blur, morphology, histograms, YUV, bicubic).",
    "std.unit.inflate": "the complete DEFLATE codec, written in rho.",
    "std.unit.case": "the full simple case mappings of Unicode, written in rho.",
    "std.unit.ini": "an INI parser and writers (JSON document, normalized INI), written in rho. The engine demo/tools/initool pinned, promoted unchanged.",
    "std.unit.io": "the traits every source and sink is programmed against: `Reader`, `Writer`, `Closer` and `Seek`, the positioned `IoError` they answer, the free functions generic over them, and the in-memory adapters.",
    "std.unit.stream": "the fd 0/1/2 host seam (the manifest's `streams` wasi tier): `stdin()` a buffered `Reader` over fd 0, `stdout()` and `stderr()` the fd 1 and fd 2 sinks.",
    "std.unit.fs": "the file-system host seam (the manifest's `fs` wasi tier): `File` (a `Reader`, `Writer`, `Closer` and `Seek` over one descriptor), `open` and the one-call helpers.",
    "std.unit.iter": "eager combinators over Array[T] plus the lazy view (the per-element zero-allocation fused pipeline), written in rho.",
    "std.unit.json": "a JSON parser, serializer and structural equality, written in rho.",
    "std.unit.log":
      "levels and a pluggable sink: the small logging surface every long-running host program needs, written in rho with the sink behind an interface the caller chooses.",
    "std.unit.lru":
      "LRU and LFU caches over the builtin Map: the bounded key-to-value tables a web program reaches for when a computation is worth remembering but not worth keeping forever.",
    "std.unit.xml":
      "a lenient XML/HTML tokenizer in rholex's recovery style: a flat character scan that never traps and never stops, and a positioned recovery note for everything the input got wrong.",
    "std.unit.math": "floating-point functions, written in rho with NO wasm intrinsics: only f64 +, -, *, /, comparisons, and the integer/float casts.",
    "std.unit.memory":
      "the heap's statistics: what the allocator has counted since the module started, answered through the same specification exports the hosts read.",
    "std.unit.net":
      "the socket seam: a `Socket` is a `Reader`, a `Writer` and a `Closer` over one connection the host carries, and the connection comes from the `rho_net` extern namespace — the fourth face of the host seam,",
    "std.unit.nn": "neural-network operators over f32 matrices, written in rho on top of std/math's transcendentals.",
    "std.unit.omap": "an ordered map: a key-to-value table kept in key order, written in rho on top of std/sort's binary searches.",
    "std.unit.parallel":
      "the threads tier's data-parallel surface over the shared region: the deterministic split, the chunk handshake, the fold's worker-id order, and the bounded SPSC ring.",
    "std.unit.parse": "string to number conversions, written in rho.",
    "std.unit.pdf":
      "PDF 1.4 document writing: pages, vector-path content streams, base-14 quick text, embedded-glyph honest text and the xref'd object table, written in rho on top of graphics/font, graphics/geom and std/fmt.",
    "std.unit.pqueue": "a binary min-heap priority queue over an Array, written in rho.",
    "std.unit.props": "property-based testing support, written in rho on top of the seeded generators of std/random.",
    "std.unit.random": "seeded pseudo-random number generators, written in rho.",
    "std.unit.serial": "the host's serial ports: open a port with its line settings, write request frames, read the answers back, and drive the signal lines.",
    "std.unit.webcodecs":
      "video frames in and out: build a frame from rho memory with its sizes, strides, pixel format and 64-bit microsecond timestamp stated, read its planes back, view an i420 frame's YUV planes, recycle frames through a strictly-owned pool, run the sequential decode -> process -> encode pipeline, and encode through a recorded encoder whose chunks carry their recorded timestamps.",
    "std.unit.webgl": "the host's WebGL contexts: open a recorded context, build the shader/program/buffer pipeline, upload vertices and textures as plain bytes, draw, and read the pinned pixels and state back.",
    "std.unit.webgpu": "the host's WebGPU devices: open a recorded session, read the recorded adapter's facts, state buffers and textures, encode copies and compute passes under the stated layout law, and read the mapped ranges back.",
    "std.unit.securerandom": "the host's secure byte source, read through one extern, written in rho as the thin wrapper the boundary needs.",
    "std.unit.regex":
      "a regular-expression engine in pure rho: Thompson NFA construction plus simulation, the honest engineering answer for a wasm language whose whole program is one linear-memory module.",
    "std.unit.sort": "stable merge sort and ordered-array helpers, written in rho.",
    "std.unit.simd": "explicit 128-bit SIMD over the wasm vector instructions, written as the language's total std surface.",
    "std.unit.test": "a recording test suite for rho programs, written in rho.",
    "std.unit.text": "string helpers, written in rho on top of the language's built-in string access (`len`, `chars`, `charAt`, `charsCount`).",
    "std.unit.time": "durations, civil wall-clock date/time conversion and RFC 3339 formatting and parsing, written in rho with no host clock.",
    "std.unit.toml": "a TOML 1.0.0 parser, writer and structural equality, written in rho.",
    "std.unit.unicode": "Unicode text forms and measures, written in rho.",
    "std.unit.wasm": "what a rho program itself needs about the wasm world: the module's `rho_abi` section, read back in rho.",
    "std.unit.video": "the y4m raw-video container, read and written in rho.",
    "std.unit.wav": "PCM WAVE (RIFF) reading and writing, written in rho.",
    "std.unit.webaudio": "the host's offline audio graph: open a context, wire oscillators, noise and gains into it, and render the destination mix out as plain f32 samples in `Bytes`.",
  },

  zh: {
    "std.title": "rho — 标准库",
    "std.meta":
      "rho 标准库：std/ 之下用 rho 写成的生产级单元，从 json、csv 到 math、sort、text、hash——只被用到时才会进入模块。",
    "std.eyebrow": "标准库",
    "std.head": "标准库，<em>用 rho 自己写成</em>",
    "std.lede":
      "<code>std/</code> 之下的生产级 rho 单元——解析、编解码、数值、文本、容器、测试——用 rho 写成，经与你的程序相同的流水线编译，每个单元都有自动生成的参考页。",
    "std.try.cta": "先运行几个单元 ↓",
    "std.reference.cta": "单元一览 ↓",

    "std.try.eyebrow": "试一试",
    "std.try.title": "四个单元，就在这里运行",
    "std.try.lede":
      "这些卡片对着真实的单元源码编译——即参考页背后的文件，解析 <code>import \"json\";</code> 的方式也和磁盘上的 <code>rho</code> 一致。",
    "std.try.json":
      "JSON 解析器、序列化器与结构化相等判断，错误带位置，数字法则与 <code>JSON.parse</code> 一致。文档是 <code>Bytes</code>，成员按键排序，<code>serialize(parse(text))</code> 会重新解析出相等的值。",
    "std.try.sort":
      "稳定的归并排序，比较函数 <code>less</code> 由调用方提供；另有有序数组帮手：二分查找边界、去重、逆序、fill、retain。",
    "std.try.text":
      "架在语言不透明 UTF-8 值之上的字符串帮手：trim、split、join、replace、大小写、补位、比较，还有一个带增量输入的校验型 UTF-8 解码器。",
    "std.try.math":
      "完全不依赖 wasm 内建指令、用 rho 写成的浮点函数——对经典 fdlibm 算法的忠实移植，由种子网格测试对着宿主 libm 验证。",

    "std.reference.eyebrow": "单元",
    "std.reference.title": "每个单元一页",
    "std.reference.lede":
      "每个单元一页，由 <code>rho doc</code> 从源码生成：带参数名的签名、文档注释、类型、impl 块、版本、完整源码。单元只有被程序 import 才会进入编译产物——没被用到的分文不占。",

    "std.index.fns": "个 pub 函数",
    "std.index.types": "个类型",

    "std.group.numbers": "数值与数学",
    "std.group.text": "文本与格式",
    "std.group.codecs": "编解码与哈希",
    "std.group.data": "数据结构",
    "std.group.media": "图形与媒体",
    "std.group.host": "宿主服务",
    "std.group.time": "时间",
    "std.group.tools": "工具与测试",
    "std.group.more": "更多",

    "std.nofns": "这个单元没有可被宿主调用的导出；它的函数服务于其它单元。",

    "std.deferred.eyebrow": "暂缓，并说明理由",
    "std.deferred.title": "媒体库暂不发布的能力",
    "std.deferred.lede":
      "首发版的媒体面交付每个程序最先要问的东西——模糊与重采样家族、色调、预乘合成、色彩空间、DSP 机架、流式分块通路、编解码管线、GPU 管线的 CPU 侧。下面每一项都会在程序真正需要时以独立的条目回归。",
    "std.deferred.morphology.t": "3x3 以外的形态学",
    "std.deferred.morphology.d":
      "可分离与任意半径的腐蚀/膨胀（3x3 形式及其复合已在库中）。等一个需要快速大结构元素的程序。",
    "std.deferred.dithering.t": "抖动",
    "std.deferred.dithering.d":
      "面向低色数目标的有序抖动与误差扩散。等一个需要量化到调色板的程序。",
    "std.deferred.raster.t": "抗锯齿形状光栅化",
    "std.deferred.raster.d":
      "解析覆盖的多边形光栅化，与 graphics/geom 的扫描线填充、design 的描边并列。等一个需要脱离宿主画布做自由形状 AA 的程序。",
    "std.deferred.widegamut.t": "广色域与 HDR",
    "std.deferred.widegamut.d":
      "Display-P3/Rec-2020 传递函数与色域映射，场景参照的浮点帧。OKLab 桥已在；编码等一块开口要的屏幕。",
    "std.deferred.tiles.t": "并行分块",
    "std.deferred.tiles.d":
      "共享区之上的分块图像处理——等 threads 层的 phase 3 先落地它需要的调度。",
    "std.deferred.skinning.t": "蒙皮",
    "std.deferred.skinning.d":
      "矩阵调色板顶点蒙皮，与网格生成器并列。等一个动画角色程序；它落点在 GPU 通路。",
    "std.deferred.voices.t": "语音管理",
    "std.deferred.voices.d":
      "架在 audio/blocks 包络生成器之上的复音语音分配与窃取。等一个合成器程序。",
    "std.deferred.glitch.t": "毛刺检测",
    "std.deferred.glitch.d":
      "块流上的丢帧与不连续检测。等一个采集/监控程序。",
    "std.deferred.workers.t": "带背压的 worker 管线",
    "std.deferred.workers.d":
      "离线程的解码/处理/编码，配有界队列。等 threads 层的 worker 故事与一个长到需要它的程序。",
    "std.deferred.capture.t": "摄像头与屏幕捕获",
    "std.deferred.capture.d":
      "经异步宿主缝的 getUserMedia/getDisplayMedia。它需要的异步 extern 层是 83 号条目；录制回放不覆盖实时设备。",
    "std.deferred.avsync.t": "音画同轨",
    "std.deferred.avsync.d":
      "架在 webcodecs 帧与块之上的复用/解复用缝。等一个产出成品文件而非流的程序。",

    "std.unit.blocks":
      "流式分块接口：以固定尺寸的处理块适配任意大小的输入块，状态跨块边界逐位一致的有状态处理器（增益、流式 biquad），以及 ADSR 包络生成器，架在 audio/dsp 之上，用 rho 写成。",
    "std.unit.mesh":
      "WebGL/WebGPU 场景的 CPU 侧在内容期运行的过程化内容生成：grid、box、UV 球生成器，按上传通路消费的交错标量布局写出，用 rho 写成。",

    "std.unit.base64": "RFC 4648 base64 编码与解码，用 rho 写成。",
    "std.unit.bigint":
      "以 30 位肢体（limb）表示的任意精度非负整数，用 rho 写成。std/fmt 精确的定点浮点舍入就跑在这台引擎上（std/parse 的浮点解析器也用同一形状）。",
    "std.unit.bits": "架在 `Bytes` 之上的位级读取器与写入器，用 rho 写成。",
    "std.unit.bitset": "以 i64 字词存放非负 i32 位索引的集合，用 rho 写成。",
    "std.unit.bytesio": "架在 `Bytes` 上的小端/大端二进制读取器与写入器，用 rho 写成。",
    "std.unit.canvas":
      "经 rho_canvas extern 打开的宿主二维画布：开一块离屏画布，填充与描边矩形，并在所述生命周期规则下把 ImageData 作为普通 `Bytes` 双向搬运——`rho run` 上是确定性软件画布，worker 里是真正的 OffscreenCanvas。",
    "std.unit.codec": "线格式工具箱：带符号与无符号的 LEB128 varint、带标签字段、COBS 字节填充与 CRC-32 校验和成帧，解码骑在 std/io 的 `Reader` 上。",
    "std.unit.checked":
      "为 i32 与 i64 提供 Option 返回与回绕的整数算术——语言计划中的“显式溢出形式”。",
    "std.unit.arrays": "数组构造与组合辅助函数，用 rho 写成。",
    "std.unit.atomic":
      "threads 层的协调面：共享内存区中原始字的类型化操作，每个操作就是一条 wasm 原子指令。",
    "std.unit.audio": "架在 audio/wav 与 audio/dsp 之上的 f32 音频片段混音、增益、电平、重采样、结构、音色生成与效果器，用 rho 写成。",
    "std.unit.bench":
      "架在宿主时钟之上的迷你基准测试台：按批次运行闭包，用 std/clock 的单调时钟给每批计时，给出各批次统计（最小、下位中位数、总计）与 ns/op 形式。",
    "std.unit.clock":
      "经 extern 读取的宿主时钟：测量时长的单调即时点、标记时刻的墙上纪元，以及“现在”的 RFC 3339 戳记——恰以 std/time 头注预言的方式插到它上面，用 rho 写成。",
    "std.unit.env":
      "经 extern 读取的程序参数与环境：宿主 argv 以程序自身名打头，环境名值对按宿主给出的顺序排列，外加命令行工具赖以构建的查找函数。",
    "std.unit.process":
      "程序自身的终点与宿主的停止信号：exit 把状态码交给宿主，cancelled 读取宿主的中断标志，而 onInterrupt 是如今每个宿主都按名拒绝的注册入口。",
    "std.unit.error":
      "错误上下文：`Context[E]` 用一条注明调用点当时在做什么的消息包住一次穿越的错误，且链条可以打印。",
    "std.unit.color":
      "RGB8 颜色：具名构造器与 CSS 命名色集、带精确定点拒绝声部的十六进制解析与写出、整数 HSL、定点混色、WCAG 对比度与终端色板，用 rho 写成。",
    "std.unit.csv": "RFC 4180 形状的 CSV 解析器与写出器，用 rho 写成。",
    "std.unit.decimal":
      "面向金额的定点小数：以 0..=18 位小数标度承载无标度 i128 量级，用 rho 写成。",
    "std.unit.crypto": "SHA-256 与 SHA-512、它们的 HMAC，以及常数时间字节比较，用 rho 写成。",
    "std.unit.deque": "以 Array 上的环形缓冲实现的双端队列，用 rho 写成。",
    "std.unit.design": "图像设计工具箱：带可分离混合模式的图层栈、仿射图像变换、多站点渐变、抗锯齿描边与填充，以及来自 TrueType 字面的文字，",
    "std.unit.dsp": "架在 std/math 三角函数之上的音频分析与处理，用 rho 写成。",
    "std.unit.fmt": "格式化设施：宽度、精度、对齐、符号控制、进制与补零，用 rho 写成。",
        "std.unit.font": "TrueType（sfnt）轮廓字体：表目录遍历、字符映射、二次曲线字形轮廓、度量与成对字距，架在 std/bytesio 的大端读取之上，用 rho 写成。",
    "std.unit.hyphen": "Liang 英文断字模式集：TeX 自己的 en-US 全集以一个分桶字符串承载，配上 tex.web 的精确匹配器——graphics/tex 构建软连字符断点所依据的正是这份答案。",
    "std.unit.tex": "排版内核：TeX 的节点模型、感知字距的水平组装、Knuth-Plass 断行器（真实的 1981 年动态规划），以及绘制真实字形轮廓的 SVG 墨水，用 rho 写成。",
    "std.unit.geom": "f64 之上的二维矢量几何：仿射变换、贝塞尔曲线与包围盒、自适应展平、扫描线多边形填充以及折线描边到 graphics/image 图像上，用 rho 写成。",
    "std.unit.linalg": "架在一组泛型值结构体之上的三维数学：向量、列主序矩阵、四元数、变换与包围体，每个 WebGL/WebGPU 场景都说的那门语言，用 rho 写成。",
    "std.unit.svg": "SVG 路径数据的填充与描边两半：`d` 属性子集走进 graphics/geom 的环与轮廓，再光栅化到 graphics/image 图像上，用 rho 写成。",
    "std.unit.hash": "FNV-1a（32/64 位）、CRC-32、Adler-32 与 XXH64，用 rho 写成。",
    "std.unit.hex": "面向 `Bytes` 的十六进制编码与解码，用 rho 写成。",
    "std.unit.image":
      "PNG（解码 + 编码，不透明与保 alpha）、PPM（P6）读取、RGB8 像素操作、带预乘 Porter-Duff 家族的 RGBA + 覆盖掩码合成面、色调工具（levels、curves）、可分离高斯模糊、Lanczos-3 与 area 重采样、宿主画布的解码/编码缝，以及媒体内核补全（模糊、形态学、直方图、YUV、双三次重采样）。",
    "std.unit.inflate": "完整的 DEFLATE 编解码器，用 rho 写成。",
    "std.unit.case": "Unicode 的完整一对一大小写映射，用 rho 写成。",
    "std.unit.ini": "INI 解析器与多种写出器（JSON 文档、规范化 INI），用 rho 写成。引擎由 demo/tools/initool 钉住后原样晋升。",
    "std.unit.io": "一切源与汇所面向的特性：`Reader`、`Writer`、`Closer` 与 `Seek`，它们回答的定位 `IoError`，泛型自由函数，以及内存适配器。",
    "std.unit.stream": "fd 0/1/2 的宿主接缝（清单的 `streams` wasi 层）：`stdin()` 是带缓冲的 `Reader`（fd 0），`stdout()` 与 `stderr()` 是 fd 1 与 fd 2 的汇。",
    "std.unit.fs": "文件系统的宿主接缝（清单的 `fs` wasi 层）：`File`（一个描述符上的 `Reader`、`Writer`、`Closer` 与 `Seek`）、`open` 与一次性辅助函数。",
    "std.unit.iter": "Array[T] 之上的急切组合子与惰性视图（每元素零分配的熔合管线），用 rho 写成。",
    "std.unit.json": "JSON 解析器、序列化器与结构化相等判断，用 rho 写成。",
    "std.unit.log":
      "级别与可插拔 sink：每个长时运行的宿主程序都需要的小日志表面，以 rho 写成，sink 藏在调用方可选择的接口之后。",
    "std.unit.lru":
      "内建 Map 之上的 LRU 与 LFU 缓存：当一次计算值得记住却不值得永远保留时，网络程序会伸手的那个有界键值表。",
    "std.unit.xml":
      "rholex 恢复风格的宽大 XML/HTML 词法分析器：绝不陷阱、绝不停下的平面字符扫描，输入错在哪里都有一份带位置的恢复记录。",
    "std.unit.math": "浮点函数，用 rho 写成、不含任何 wasm 内建指令：只有 f64 的加减乘除、比较，以及整数/浮点转换。",
    "std.unit.memory":
      "堆的统计：分配与回收次数、存活字节与对象数、高水位与分配器自带的按大小类直方图，经宿主可读的同一批规范导出作答——不依赖任何宿主组，标量读取本身零分配。",
    "std.unit.net": "套接字接缝：Socket 在主机承载的一条连接上实现 Reader、Writer 与 Closer，连接来自 rho_net extern 命名空间——主机接缝的第四张面孔，",
    "std.unit.nn": "架在 std/math 超越函数之上的 f32 矩阵神经网络算子，用 rho 写成。",
    "std.unit.omap": "有序 Map：按键序维护的键值表，架在 std/sort 的二分查找上，用 rho 写成。",
    "std.unit.parallel":
      "threads 层数据并行面，架在共享区上：确定性切分、分块握手、按 worker 序的折叠与有界 SPSC 环。",
    "std.unit.parse": "字符串到数字的转换，用 rho 写成。",
    "std.unit.pdf":
      "PDF 1.4 文档写出：页面、矢量路径内容流、base-14 快速文本、嵌入轮廓的诚实文本与带 xref 的对象表，架在 graphics/font、graphics/geom 与 std/fmt 之上，用 rho 写成。",
    "std.unit.pqueue": "以 Array 实现的二叉最小堆优先队列，用 rho 写成。",
    "std.unit.props": "属性测试（property-based testing）支持，架在 std/random 的种子生成器之上，用 rho 写成。",
    "std.unit.random": "带种子的伪随机数生成器，用 rho 写成。",
    "std.unit.serial": "宿主的串行端口：按线路设置打开端口，写请求帧，读回答，驱动 DTR/RTS/break 信号线。",
    "std.unit.webcodecs":
      "视频帧的进出：用 rho 内存构建帧——尺寸、步长、像素格式与 64 位微秒时间戳在构造时声明，读回平面字节，查看 i420 帧的 YUV 平面，经严格持有权的池回收帧，运行顺序的解码 -> 处理 -> 编码管线，通过录制好的编码器编码——块带着自己的录制时间戳。",
    "std.unit.webgl": "宿主的 WebGL 上下文：打开录制的上下文，搭建着色器/程序/缓冲管线，以普通字节上传顶点与纹理，绘制并读回钉住的像素与状态。",
    "std.unit.webgpu": "宿主的 WebGPU 设备：打开录制的会话，读回录制适配器的事实，声明缓冲与纹理，在声明布局法则下编码拷贝与计算通道，并读回映射区间。",
    "std.unit.securerandom": "宿主的安全字节源，经一个 extern 读取——rho 写成的薄封装，即边界本身。",
    "std.unit.regex":
      "用纯 rho 写成的正则表达式引擎：Thompson NFA 构造加模拟——对一个整个程序就是单个线性内存模块的 wasm 语言来说，这是诚实的工程答案。",
    "std.unit.sort": "稳定的归并排序与有序数组帮手，用 rho 写成。",
    "std.unit.simd": "基于 wasm 向量指令的显式 128 位 SIMD，以语言自身编写。",
    "std.unit.test": "面向 rho 程序的记录式测试套件，用 rho 写成。",
    "std.unit.text": "字符串帮手，架在语言内建的字符串访问（`len`、`chars`、`charAt`、`charsCount`）之上，用 rho 写成。",
    "std.unit.time": "时长、民用挂钟日期时间转换与 RFC 3339 格式化解析，用 rho 写成、不依赖任何宿主时钟。",
    "std.unit.toml": "TOML 1.0.0 解析器、写出器与结构化相等判断，用 rho 写成。",
    "std.unit.unicode": "Unicode 文本形式与度量，用 rho 写成。",
    "std.unit.wasm": "编译产物自身的记录，用 rho 读回来：`rho_abi` 节的语法——版本、特性、能力、导出、导入与导出类型——是对模块字节的纯读取器。",
    "std.unit.video": "用 rho 读写的 y4m 原始视频容器。",
    "std.unit.wav": "PCM WAVE（RIFF）的读取与写出，用 rho 写成。",
    "std.unit.webaudio": "宿主的离线音频图——源、增益与渲染出的目标混音，用 rho 包成。",
  },
};
