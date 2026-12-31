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
      'The cards compile against the real unit sources — the files behind the reference pages — the way <code>rho</code> resolves <code>import "json";</code> on disk.',
    "std.try.json":
      "A JSON parser, serializer and structural equality with positioned errors and <code>JSON.parse</code>'s number rules. Documents are <code>Bytes</code>, members stay key-sorted, <code>serialize(parse(text))</code> reparses to an equal value.",
    "std.try.sort":
      "A stable merge sort over a caller-supplied <code>less</code>, plus the ordered-array helpers: binary search bounds, dedup, reverse, fill, retain.",
    "std.try.text":
      "String helpers over the language's opaque UTF-8 values: trim, split, join, replace, case mapping, padding, comparisons, and a validating UTF-8 decoder with an incremental feed.",
    "std.try.math":
      "Floating-point functions written in rho with no wasm intrinsics — faithful fdlibm ports, validated against the host libm by seeded grid tests. Carries log1p, cbrt, hypot, erf and sigmoid, plus the <code>mathsimd</code> lane arm: the same algorithms on F32x4/F64x2 lanes, bit-identical to the scalar answers by committed correctly-rounded reference sweeps.",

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

    "std.nofns":
      "This unit exports no functions to a host; its functions serve other units.",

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
      "Tiled image processing over the shared region — the deterministic split and chunk primitives ship with std/parallel; the unit waits for the image program that needs it.",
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
      "Off-thread decode/process/encode with bounded queues — the bounded ring and the pool handshake ship with std/parallel; what waits is the codec host seam.",
    "std.deferred.capture.t": "Camera and screen capture",
    "std.deferred.capture.d":
      "getUserMedia/getDisplayMedia over the async host seam. The async extern tier it needs has not shipped yet; the recorded-transcript replay does not cover live devices.",
    "std.deferred.avsync.t": "Audio alongside video",
    "std.deferred.avsync.d":
      "A muxing/demuxing seam over webcodecs' frames and chunks. Waits for a program that produces finished files rather than streams.",

    "std.unit.base64": "RFC 4648 base64 encoding and decoding, written in rho.",
    "std.unit.bench":
      "a tiny benchmarking harness on the host clock: run a closure in batches, time each batch with std/clock's monotonic reading, and answer the batch statistics (min, lower median, total) plus the ns-per-op forms.",
    "std.unit.bigint":
      "arbitrary-precision non-negative integers as 30-bit limbs, written in rho.",
    "std.unit.bits":
      "bit-level readers and writers over `Bytes`, written in rho.",
    "std.unit.bytesio":
      "little- and big-endian binary readers and writers over `Bytes`, written in rho.",
    "std.unit.checked":
      'Option-returning, wrapping and saturating integer arithmetic for i32 and i64, the "explicit overflow forms" of the language plan.',
    "std.unit.arrays":
      "array construction and combination helpers, written in rho.",
    "std.unit.atomic":
      "the threads tier's coordination surface: typed operations over raw words in the shared memory region, one wasm atomic instruction each.",
    "std.unit.clock":
      "the host clock, read through externs: monotonic instants for measuring spans, the wall epoch for stamping moments, and the RFC 3339 stamp of now, plugged in above std/time exactly as its header promised.",
    "std.unit.env":
      "the program's arguments and environment, read through externs: the argv a command line carries, the name/value pairs the host's environment supplies, and the lookups a twelve-factor program builds on them.",
    "std.unit.process":
      "the program's own end and its host's stop: exit hands a status to the host, cancelled reads the host's interruption flag, and onInterrupt is the registration every host refuses by name.",
    "std.unit.error":
      "the error context: `Context[E]` wraps one crossing's error with the message naming what the call site was doing, and the chain prints.",
    "std.unit.fmt":
      "the formatting facility: width, precision, alignment, sign control, radix and zero padding, written in rho.",
    "std.unit.hash":
      "FNV-1a (32/64 bit), CRC-32, Adler-32 and XXH64, written in rho.",
    "std.unit.future":
      "the async face over the clock and the net: the awaited sleep, the timeout race, and the Timed outcome, spelled as library functions over the host groups exactly as std/clock spells the blocking reads.",
    "std.unit.hex":
      "hexadecimal encoding and decoding for `Bytes`, written in rho.",
    "std.unit.case":
      "the full simple case mappings of Unicode, written in rho.",
    "std.unit.io":
      "the traits every source and sink is programmed against: `Reader`, `Writer`, `Closer` and `Seek`, the positioned `IoError` they answer, the free functions generic over them, and the in-memory adapters.",
    "std.unit.stream":
      "the fd 0/1/2 host seam (the manifest's `streams` wasi tier): `stdin()` a buffered `Reader` over fd 0, `stdout()` and `stderr()` the fd 1 and fd 2 sinks.",
    "std.unit.fs":
      "the file-system host seam (the manifest's `fs` wasi tier): `File` (a `Reader`, `Writer`, `Closer` and `Seek` over one descriptor), `open` and the one-call helpers.",
    "std.unit.iter":
      "eager combinators over Array[T] plus the lazy view (the per-element zero-allocation fused pipeline), written in rho.",
    "std.unit.json":
      "a JSON parser, serializer and structural equality, written in rho.",
    "std.unit.log":
      "levels and a pluggable sink: the small logging surface every long-running host program needs, written in rho with the sink behind an interface the caller chooses.",
    "std.unit.math":
      "floating-point functions, written in rho with no soft-float emulation of what the ISA provides: the arithmetic rides f64 +, -, *, /, comparisons and the integer/float casts, and `sqrt` rides the ISA's own correctly rounded f64.sqrt (the one float function of the classic set the wasm instruction set carries; the retired software walk answered identical bits at three orders of magnitude more cost on the kernel census's transcendental rows).",
    "std.unit.mathsimd":
      "the lane arm of std/math: the unit the numeric surface's design record names for the float functions' SIMD transcription (the scalar names stay std/math's own; the lane arm lives here, one function per scalar function per float lane family).",
    "std.unit.complex":
      "the complex value structs: `Complex128` (two f64 words) and `Complex64` (two f32 words), the numeric stack's complex rows' scalar surface (the design record's dtype table, rows 14 and 15).",
    "std.unit.memory":
      "the heap's statistics: what the allocator has counted since the module started, answered through the same specification exports the hosts read.",
    "std.unit.net":
      "the socket seam: a `Socket` is a `Reader`, a `Writer` and a `Closer` over one connection the host carries, and the connection comes from the `rho_net` extern namespace — the fourth face of the host seam, beside std/stream's fd 0/1/2, std/fs's files and std/clock's blocking wait.",
    "std.unit.omap":
      "an ordered map: a key-to-value table kept in key order, written in rho on top of std/sort's binary searches.",
    "std.unit.parallel":
      "the threads tier's data-parallel surface over the shared region: the deterministic split, the chunk handshake, the fold's worker-id order, and the bounded SPSC ring.",
    "std.unit.parse": "string to number conversions, written in rho.",
    "std.unit.props":
      "property-based testing support, written in rho on top of the seeded generators of std/random.",
    "std.unit.random":
      "seeded pseudo-random number generators, written in rho.",
    "std.unit.securerandom":
      "the host's secure byte source, read through one extern, written in rho as the thin wrapper the boundary needs.",
    "std.unit.regex":
      "a regular-expression engine in pure rho: Thompson NFA construction plus simulation, the honest engineering answer for a wasm language whose whole program is one linear-memory module.",
    "std.unit.sort":
      "stable merge sort and ordered-array helpers, written in rho.",
    "std.unit.simd":
      "the 128-bit SIMD family's map: the three modules the family lives in, typed faces above the raw escape hatch.",
    "std.unit.test": "a recording test suite for rho programs, written in rho.",
    "std.unit.text":
      "string helpers, written in rho on top of the language's built-in string access (`len`, `chars`, `charAt`, `charsCount`).",
    "std.unit.time":
      "durations, civil wall-clock date/time conversion and RFC 3339 formatting and parsing, written in rho with no host clock.",
    "std.unit.toml":
      "a TOML 1.0.0 parser, writer and structural equality, written in rho.",
    "std.unit.trap":
      "the library trap entry: the sanctioned entry a library raises a trap through, with a located record naming the kind, the operands and the call site.",
    "std.unit.unicode": "Unicode text forms and measures, written in rho.",
    "std.unit.wasm":
      "what a rho program itself needs about the wasm world: the module's `rho_abi` section, read back in rho.",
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
      '这些卡片对着真实的单元源码编译——即参考页背后的文件，解析 <code>import "json";</code> 的方式也和磁盘上的 <code>rho</code> 一致。',
    "std.try.json":
      "JSON 解析器、序列化器与结构化相等判断，错误带位置，数字规则与 <code>JSON.parse</code> 一致。文档是 <code>Bytes</code>，成员按键排序，<code>serialize(parse(text))</code> 会重新解析出相等的值。",
    "std.try.sort":
      "稳定的归并排序，比较函数 <code>less</code> 由调用方提供；另有有序数组帮手：二分查找边界、去重、逆序、fill、retain。",
    "std.try.text":
      "架在语言不透明 UTF-8 值之上的字符串帮手：trim、split、join、replace、大小写、补位、比较，还有一个带增量输入的校验型 UTF-8 解码器。",
    "std.try.math":
      "完全不依赖 wasm 内建指令、用 rho 写成的浮点函数——对经典 fdlibm 算法的忠实移植，由种子网格测试对着宿主 libm 验证。新增 log1p、cbrt、hypot、erf 与 sigmoid，以及 <code>mathsimd</code> 通道分支：同样的算法跑在 F32x4/F64x2 通道上，由已提交的正确舍入参照扫描逐位对齐。",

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
      "共享区之上的分块图像处理——确定性切分与分块原语已随 std/parallel 提供；该单元等的是需要它的图像程序。",
    "std.deferred.skinning.t": "蒙皮",
    "std.deferred.skinning.d":
      "矩阵调色板顶点蒙皮，与网格生成器并列。等一个动画角色程序；它落点在 GPU 通路。",
    "std.deferred.voices.t": "语音管理",
    "std.deferred.voices.d":
      "架在 audio/blocks 包络生成器之上的复音语音分配与窃取。等一个合成器程序。",
    "std.deferred.glitch.t": "毛刺检测",
    "std.deferred.glitch.d": "块流上的丢帧与不连续检测。等一个采集/监控程序。",
    "std.deferred.workers.t": "带背压的 worker 管线",
    "std.deferred.workers.d":
      "离线程的解码/处理/编码，配有界队列——有界环与线程池握手已随 std/parallel 提供；等待的是编解码器宿主缝。",
    "std.deferred.capture.t": "摄像头与屏幕捕获",
    "std.deferred.capture.d":
      "经异步宿主缝的 getUserMedia/getDisplayMedia。它需要的实时设备宿主缝尚未提供；录制回放不覆盖实时设备。",
    "std.deferred.avsync.t": "音画同轨",
    "std.deferred.avsync.d":
      "架在 webcodecs 帧与块之上的复用/解复用缝。等一个产出成品文件而非流的程序。",

    "std.unit.base64": "RFC 4648 base64 编码与解码，用 rho 写成。",
    "std.unit.bigint":
      "以 30 位肢体（limb）表示的任意精度非负整数，用 rho 写成。",
    "std.unit.bits": "架在 `Bytes` 之上的位级读取器与写入器，用 rho 写成。",
    "std.unit.bytesio":
      "架在 `Bytes` 上的小端/大端二进制读取器与写入器，用 rho 写成。",
    "std.unit.checked":
      "为 i32 与 i64 提供 Option 返回、回绕与饱和的整数算术——语言计划中的“显式溢出形式”。",
    "std.unit.arrays": "数组构造与组合辅助函数，用 rho 写成。",
    "std.unit.atomic":
      "threads 层的协调面：共享内存区中原始字的类型化操作，每个操作就是一条 wasm 原子指令。",
    "std.unit.bench":
      "架在宿主时钟之上的迷你基准测试台：按批次运行闭包，用 std/clock 的单调时钟给每批计时，给出各批次统计（最小、下位中位数、总计）与 ns/op 形式。",
    "std.unit.clock":
      "经 extern 读取的宿主时钟：测量时长的单调即时点、标记时刻的墙上纪元，以及“现在”的 RFC 3339 戳记——恰以 std/time 头注预言的方式插到它上面，用 rho 写成。",
    "std.unit.env":
      "经 extern 读取的程序参数与环境：宿主 argv 以程序自身名打头，环境名值对按宿主给出的顺序排列，外加命令行工具赖以构建的查找函数。",
    "std.unit.process":
      "程序自身的终点与宿主的停止信号：exit 把状态码交给宿主，cancelled 读取宿主的中断标志，而 onInterrupt 是每个宿主都按名拒绝的注册入口。",
    "std.unit.error":
      "错误上下文：`Context[E]` 用一条注明调用点当时在做什么的消息包住一次穿越的错误，且链条可以打印。",
    "std.unit.fmt":
      "格式化设施：宽度、精度、对齐、符号控制、进制与补零，用 rho 写成。",
    "std.unit.hash":
      "FNV-1a（32/64 位）、CRC-32、Adler-32 与 XXH64，用 rho 写成。",
    "std.unit.future":
      "面向时钟与网络的异步门面：可等待的睡眠、超时竞赛与 Timed 结果，以库函数的形式拼在宿主组之上——正是 std/clock 拼写阻塞读取的同一方式。",
    "std.unit.hex": "面向 `Bytes` 的十六进制编码与解码，用 rho 写成。",
    "std.unit.case": "Unicode 的完整一对一大小写映射，用 rho 写成。",
    "std.unit.io":
      "一切源与汇所面向的特性：`Reader`、`Writer`、`Closer` 与 `Seek`，它们回答的定位 `IoError`，泛型自由函数，以及内存适配器。",
    "std.unit.stream":
      "fd 0/1/2 的宿主接缝（清单的 `streams` wasi 层）：`stdin()` 是带缓冲的 `Reader`（fd 0），`stdout()` 与 `stderr()` 是 fd 1 与 fd 2 的汇。",
    "std.unit.fs":
      "文件系统的宿主接缝（清单的 `fs` wasi 层）：`File`（一个描述符上的 `Reader`、`Writer`、`Closer` 与 `Seek`）、`open` 与一次性辅助函数。",
    "std.unit.iter":
      "Array[T] 之上的急切组合子与惰性视图（每元素零分配的熔合管线），用 rho 写成。",
    "std.unit.json": "JSON 解析器、序列化器与结构化相等判断，用 rho 写成。",
    "std.unit.log":
      "级别与可插拔 sink：每个长时运行的宿主程序都需要的小日志表面，以 rho 写成，sink 藏在调用方可选择的接口之后。",
    "std.unit.math":
      "浮点函数，用 rho 写成、不为 ISA 已提供的运算做任何软浮点模拟：算术直接用 f64 的 +、-、*、/、比较与整数/浮点转换，`sqrt` 用 ISA 自带的正确舍入 f64.sqrt（经典函数集中唯一由 wasm 指令集携带的浮点函数；已退役的软件实现曾以三个数量级的代价给出逐位相同的答案）。",
    "std.unit.mathsimd":
      "std/math 的通道分支：浮点函数的 SIMD 转写单元——每个标量函数在每个浮点通道家族各有一个对应，逐位对齐标量答案。",
    "std.unit.complex":
      "数值表面设计记录钦定的复数值结构体：<code>Complex128</code> 与 <code>Complex64</code>——两个浮点字段的 value struct，四乘积乘法、Smith 除法、共轭、hypot 模与 atan2 辐角、相等判断与极坐标一对；依定律无序。",
    "std.unit.memory":
      "堆的统计：分配与回收次数、存活字节与对象数、高水位与分配器自带的按大小类直方图，经宿主可读的同一批规范导出作答——不依赖任何宿主组，标量读取本身零分配。",
    "std.unit.net":
      "套接字接缝：一个 `Socket` 是 `Reader`、`Writer` 与 `Closer`，连接来自 `rho_net` extern 命名空间——宿主接缝的第四张脸，与 std/stream 的 fd 0/1/2、std/fs 的文件和 std/clock 的阻塞等待并列。",
    "std.unit.omap":
      "有序 Map：按键序维护的键值表，架在 std/sort 的二分查找上，用 rho 写成。",
    "std.unit.parallel":
      "threads 层数据并行面，架在共享区上：确定性切分、分块握手、按 worker 序的折叠与有界 SPSC 环。",
    "std.unit.parse": "字符串到数字的转换，用 rho 写成。",
    "std.unit.props":
      "属性测试（property-based testing）支持，架在 std/random 的种子生成器之上，用 rho 写成。",
    "std.unit.random": "带种子的伪随机数生成器，用 rho 写成。",
    "std.unit.securerandom":
      "宿主的安全字节源，经一个 extern 读取——rho 写成的薄封装，即边界本身。",
    "std.unit.regex":
      "用纯 rho 写成的正则表达式引擎：Thompson NFA 构造加模拟——对一个整个程序就是单个线性内存模块的 wasm 语言来说，这是诚实的工程答案。",
    "std.unit.sort": "稳定的归并排序与有序数组帮手，用 rho 写成。",
    "std.unit.simd": "128 位 SIMD 家族的正门：家族所在的三个模块的地图。",
    "std.unit.test": "面向 rho 程序的记录式测试套件，用 rho 写成。",
    "std.unit.text":
      "字符串帮手，架在语言内建的字符串访问（`len`、`chars`、`charAt`、`charsCount`）之上，用 rho 写成。",
    "std.unit.time":
      "时长、民用挂钟日期时间转换与 RFC 3339 格式化解析，用 rho 写成、不依赖任何宿主时钟。",
    "std.unit.toml": "TOML 1.0.0 解析器、写出器与结构化相等判断，用 rho 写成。",
    "std.unit.trap": "库的 trap 入口：库经它抛出 trap 的受认可入口，记录带位置，命名种类、操作数与调用点。",
    "std.unit.unicode": "Unicode 文本形式与度量，用 rho 写成。",
    "std.unit.wasm":
      "编译产物自身的记录，用 rho 读回来：`rho_abi` 节的语法——版本、特性、能力、导出、导入与导出类型——是对模块字节的纯读取器。",
  },
};
