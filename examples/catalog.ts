/**
 * The example catalog: the ONE curated list of the showcased programs under
 * `examples/` — their stable slugs, their gallery group and their English
 * and Chinese titles, in the order the surfaces present them.
 *
 * This file is the single source for everything that names or orders the
 * examples:
 *
 * - the examples gallery's group sections and card order (prepare.mjs
 *   generates each group's cards from these entries);
 * - the bilingual titles (example-titles-data.ts is GENERATED from this
 *   list — hand edits there fail the drift test);
 * - the playground dropdown's example order (the payload rides the same
 *   curated order);
 * - the recorded run each card advertises (example-expects.ts records the
 *   expected stdout and exit status these programs answer, and the drift
 *   test re-derives both generated files from this catalog);
 * - every guide card that shows an example names a file from this list,
 *   and the drift test refuses a name the catalog does not carry.
 *
 * The `en` title must equal the example file's own `// title:` header —
 * the drift test holds the two together, so the catalog never paraphrases
 * a program it names. The curated order is presentation order: the numeric
 * filename prefixes are gone, and nothing about an example's placement
 * lives in its file name any more.
 */

export interface CatalogEntry {
  /** The example's file name under `examples/` (the slug + `.rho`). */
  file: string;
  /** The gallery group the example sits in (an id from GROUP_ORDER). */
  group: string;
  /** The curated title in both languages; `en` equals the file's own
   * `// title:` header. */
  title: { en: string; zh: string };
}

/** The gallery's groups in presentation order. The group headings and
 * ledes are page copy (examples-copy.ts, keyed `examples.group.<id>`);
 * this list fixes only the order and the membership. */
export const GROUP_ORDER: readonly string[] = [
  "basics",
  "functions",
  "types",
  "patterns",
  "collections",
  "text",
  "errors",
  "memory",
  "data",
  "compute",
  "media",
  "science",
  "files",
  "threads",
  "interop",
  "capstone",
];

/** The catalog itself: every `examples/*.rho` exactly once, in curated
 * order (group by group, each group's cards in their presentation order). */
export const EXAMPLE_CATALOG: readonly CatalogEntry[] = [
  // basics
  {
    file: "printing.rho",
    group: "basics",
    title: { en: "Printing and string interpolation", zh: "打印与字符串插值" },
  },
  {
    file: "fibonacci.rho",
    group: "basics",
    title: { en: "Fibonacci", zh: "斐波那契" },
  },
  {
    file: "loops.rho",
    group: "basics",
    title: { en: "Loops", zh: "循环" },
  },
  {
    file: "numbers.rho",
    group: "basics",
    title: { en: "Numbers, characters and strings", zh: "数字、字符与字符串" },
  },
  {
    file: "primitive-methods.rho",
    group: "basics",
    title: { en: "Method sugar on the primitives", zh: "原始类型上的方法调用" },
  },
  {
    file: "read-line.rho",
    group: "basics",
    title: { en: "Reading standard input", zh: "读取标准输入" },
  },
  {
    file: "stderr.rho",
    group: "basics",
    title: { en: "Writing to standard error", zh: "写入标准错误" },
  },
  {
    file: "greet.rho",
    group: "basics",
    title: { en: "Greeting the command line", zh: "向命令行问好" },
  },
  {
    file: "deferred-init.rho",
    group: "basics",
    title: { en: "Deferred initialization", zh: "延迟初始化" },
  },
  {
    file: "loop-consts.rho",
    group: "basics",
    title: {
      en: "Loops, constants and early exits",
      zh: "循环、常量与提前退出",
    },
  },
  {
    file: "loop-labels.rho",
    group: "basics",
    title: { en: "Labeled loops", zh: "带标签的循环" },
  },
  {
    file: "format-specs.rho",
    group: "basics",
    title: {
      en: "Format specs in string interpolation",
      zh: "字符串插值的格式说明符",
    },
  },
  // functions
  {
    file: "closures.rho",
    group: "functions",
    title: { en: "Closures and function values", zh: "闭包与函数值" },
  },
  {
    file: "shared-captures.rho",
    group: "functions",
    title: { en: "Shared captures and method values", zh: "共享捕获与方法值" },
  },
  {
    file: "tail-recursion.rho",
    group: "functions",
    title: { en: "Deep tail recursion", zh: "深层尾递归" },
  },
  {
    file: "function-overloads.rho",
    group: "functions",
    title: { en: "Function overloads and variadics", zh: "函数重载与变长参数" },
  },
  // types
  {
    file: "structs-and-traits.rho",
    group: "types",
    title: { en: "Structs and traits", zh: "结构体与 trait" },
  },
  {
    file: "generics.rho",
    group: "types",
    title: { en: "Generics", zh: "泛型" },
  },
  {
    file: "trait-bounds.rho",
    group: "types",
    title: { en: "Trait bounds on generics", zh: "泛型上的 trait 约束" },
  },
  {
    file: "projection-params.rho",
    group: "types",
    title: {
      en: "Projection parameters and phantom parameters",
      zh: "投影参数与 phantom 参数",
    },
  },
  {
    file: "dynamic-dispatch.rho",
    group: "types",
    title: { en: "Dynamic dispatch with dyn Trait", zh: "dyn Trait 动态派发" },
  },
  {
    file: "value-structs.rho",
    group: "types",
    title: {
      en: "Value structs: small values stored inline",
      zh: "值结构体：内联存储的小值",
    },
  },
  {
    file: "fixed-arrays.rho",
    group: "types",
    title: {
      en: "Fixed arrays: counted sequences stored inline",
      zh: "固定数组：内联存储的定长序列",
    },
  },
  {
    file: "const-generics.rho",
    group: "types",
    title: {
      en: "Const generics: dimensions in the type",
      zh: "常量泛型：类型中的维度",
    },
  },
  {
    file: "tuples-and-operators.rho",
    group: "types",
    title: { en: "Tuples and operators", zh: "元组与运算符" },
  },
  {
    file: "eq-cmp.rho",
    group: "types",
    title: { en: "Synthesized Eq and Cmp", zh: "合成 Eq 与 Cmp" },
  },
  {
    file: "show-trait.rho",
    group: "types",
    title: { en: "Show: printing user types", zh: "Show：打印用户类型" },
  },
  {
    file: "struct-punning.rho",
    group: "types",
    title: { en: "Field punning", zh: "字段双关" },
  },
  {
    file: "mutating-methods.rho",
    group: "types",
    title: {
      en: "Mutating methods: fn bump(mut self)",
      zh: "可变方法：fn bump(mut self)",
    },
  },
  {
    file: "ext-methods.rho",
    group: "types",
    title: {
      en: "Methods on types you don't own — ext blocks add them from any module",
      zh: "不属于你的类型上的方法 —— ext 块从任意模块添加",
    },
  },
  {
    file: "typed-args.rho",
    group: "types",
    title: {
      en: "Explicit type arguments",
      zh: "显式类型实参：零样本构造器的钥匙",
    },
  },
  {
    file: "index-and-conversions.rho",
    group: "types",
    title: {
      en: "Index and conversions — t[i] through impl Index, s as T and s as? T",
      zh: "索引与转换 —— 通过 impl Index 的 t[i]，以及 s as T 和 s as? T",
    },
  },
  {
    file: "casts-and-bytes.rho",
    group: "types",
    title: { en: "Casts and the byte rules", zh: "类型转换与 byte 规则" },
  },
  // patterns
  {
    file: "for-and-patterns.rho",
    group: "patterns",
    title: {
      en: "For loops, match patterns and let-else",
      zh: "for 循环、match 模式与 let-else",
    },
  },
  {
    file: "match-guards.rho",
    group: "patterns",
    title: {
      en: "Match guards, or, range and at patterns",
      zh: "match 守卫、或模式、范围模式与 at 绑定",
    },
  },
  {
    file: "struct-patterns.rho",
    group: "patterns",
    title: { en: "Struct and slice patterns", zh: "结构体模式与切片模式" },
  },
  {
    file: "season-scan.rho",
    group: "patterns",
    title: {
      en: "Reading the season — shorthand patterns, indexed for-ins, one view over the table",
      zh: "读赛季：简写模式、索引 for-in 与同一张表上的一个视图",
    },
  },
  {
    file: "patterns-strings.rho",
    group: "patterns",
    title: {
      en: "Matching strings and character ranges",
      zh: "匹配字符串与字符范围",
    },
  },
  // collections
  {
    file: "collections.rho",
    group: "collections",
    title: { en: "Collections", zh: "集合" },
  },
  {
    file: "collection-literals.rho",
    group: "collections",
    title: { en: "Collection literals", zh: "集合字面量" },
  },
  {
    file: "sets-bytes-maps.rho",
    group: "collections",
    title: { en: "Sets, bytes and map snapshots", zh: "集合、字节与 Map 快照" },
  },
  {
    file: "route-ledger.rho",
    group: "collections",
    title: {
      en: "The route ledger — counting reads in one call",
      zh: "路由台账：一次调用完成的计数读取",
    },
  },
  {
    file: "undo-journal.rho",
    group: "collections",
    title: {
      en: "The undo journal — a history replayed newest first",
      zh: "撤销日志：从新到旧回放的历史",
    },
  },
  // text
  {
    file: "strings.rho",
    group: "text",
    title: { en: "Strings, character by character", zh: "逐个字符处理字符串" },
  },
  {
    file: "lazy-views.rho",
    group: "text",
    title: {
      en: "Lazy views — one pass per question",
      zh: "惰性视图：每个问题一次遍历",
    },
  },
  {
    file: "case-map.rho",
    group: "text",
    title: {
      en: "Case mapping — one sentence from Latin-1 accents to Cyrillic",
      zh: "大小写映射：一句话从拉丁文重音到西里尔字母",
    },
  },
  {
    file: "text-encodings.rho",
    group: "text",
    title: {
      en: "One string, three encodings — UTF-8 streamed, UTF-16 pairs, Latin-1",
      zh: "一个字符串，三种编码：UTF-8 流、UTF-16 代理对、Latin-1",
    },
  },
  {
    file: "regex-log.rho",
    group: "text",
    title: {
      en: "Log lines — parsing text with std/regex",
      zh: "日志解析：用 std/regex 解析文本",
    },
  },
  // errors
  {
    file: "result.rho",
    group: "errors",
    title: { en: "Result and the ? operator", zh: "Result 与 ? 运算符" },
  },
  {
    file: "defer-cleanup.rho",
    group: "errors",
    title: {
      en: "Cleanup with defer — and the Drop hook the type carries",
      zh: "用 defer 清理，以及类型自带的 Drop 钩子",
    },
  },
  // memory
  {
    file: "slices.rho",
    group: "memory",
    title: {
      en: "Slices: borrowing views at no allocation",
      zh: "切片：零分配的借用视图",
    },
  },
  {
    file: "slice-walks.rho",
    group: "memory",
    title: {
      en: "Slice walks: sectors over one owner",
      zh: "切片遍历 —— 单一属主上的扇区",
    },
  },
  {
    file: "weak.rho",
    group: "memory",
    title: {
      en: "Deterministic lifetimes with Weak[T]",
      zh: "Weak[T] 与确定的生命周期",
    },
  },
  {
    file: "inline-particles.rho",
    group: "memory",
    title: {
      en: "The struct array — every element rides the buffer inline",
      zh: "结构体数组：每个元素都内联在缓冲区里",
    },
  },
  {
    file: "clone.rho",
    group: "memory",
    title: {
      en: "Deep copies with clone — the retain and the rebuilt copy",
      zh: "clone 深拷贝 —— 保留与重建的副本",
    },
  },
  {
    file: "bounds-and-unchecked.rho",
    group: "memory",
    title: {
      en: "Bounds checks and the unchecked hatch",
      zh: "边界检查与 unchecked 逃生门",
    },
  },
  {
    file: "packed-frames.rho",
    group: "memory",
    title: {
      en: "Packed structs — layout as a promise, zero-copy views over bytes",
      zh: "packed 结构体 —— 布局即承诺，字节上的零拷贝视图",
    },
  },
  // data
  {
    file: "csv-to-json.rho",
    group: "data",
    title: {
      en: "Weather table — CSV in, JSON out",
      zh: "气象读数：CSV 进，JSON 出",
    },
  },
  {
    file: "json-walk.rho",
    group: "data",
    title: {
      en: "The other half of JSON — parse a document, walk it, compare it",
      zh: "JSON 的另一半：解析文档、遍历与比较",
    },
  },
  {
    file: "toml-config.rho",
    group: "data",
    title: {
      en: "TOML — a config file parsed, read and canonically rewritten",
      zh: "TOML —— 配置文件的解析、读取与规范化重写",
    },
  },
  {
    file: "ini.rho",
    group: "data",
    title: {
      en: "INI — parse a config, read it back normalized",
      zh: "INI：解析配置，规范化读回",
    },
  },
  {
    file: "bytesio-format.rho",
    group: "data",
    title: {
      en: "A tiny binary format — bytesio's append-only writer, checked cursor",
      zh: "一个微型二进制格式：bytesio 的只增写入器与受检游标",
    },
  },
  {
    file: "bit-writers.rho",
    group: "data",
    title: {
      en: "Bit-level writers — fields narrower than a byte",
      zh: "位级写入：装下比一个字节更窄的字段",
    },
  },
  {
    file: "transport-checksum.rho",
    group: "data",
    title: {
      en: "Transport checksum — base64 and CRC-32 together",
      zh: "传输校验和：base64 与 CRC-32",
    },
  },
  {
    file: "crypto-sign.rho",
    group: "data",
    title: {
      en: "The signed payload — HMAC-SHA256 and the constant-time compare",
      zh: "签名载荷：HMAC-SHA256 与常数时间比较",
    },
  },
  {
    file: "hex-codec.rho",
    group: "data",
    title: {
      en: "Hex — encode bytes, decode strictly",
      zh: "十六进制：编码字节，严格解码",
    },
  },
  {
    file: "compress.rho",
    group: "data",
    title: {
      en: "Compression — one corpus through binary/inflate's DEFLATE, both ways",
      zh: "压缩：一段语料经 binary/inflate 的 DEFLATE 双向检验",
    },
  },
  {
    file: "device-session.rho",
    group: "data",
    title: {
      en: "A device session — replies matched, timeouts named, streams mended",
      zh: "设备会话 —— 按序号匹配应答、点名超时、修复字节流",
    },
  },
  // compute
  {
    file: "checked-arith.rho",
    group: "compute",
    title: {
      en: "Checked arithmetic — overflow becomes a value",
      zh: "受检算术：溢出变成一个值",
    },
  },
  {
    file: "bigint-counting.rho",
    group: "compute",
    title: {
      en: "Numbers past 64 bits — exact counting in std/bigint",
      zh: "越过 64 位的数字：std/bigint 的精确计数",
    },
  },
  {
    file: "decimal-money.rho",
    group: "compute",
    title: {
      en: "Decimal — money math that stays exact",
      zh: "Decimal —— 始终精确的金额计算",
    },
  },
  {
    file: "pendulum-table.rho",
    group: "compute",
    title: {
      en: "A pendulum notebook — math and fmt together",
      zh: "单摆笔记：math 与 fmt",
    },
  },
  {
    file: "civil-time.rho",
    group: "compute",
    title: {
      en: "std/time — civil dates and durations with no host clock",
      zh: "std/time：不碰宿主时钟的日期与时长",
    },
  },
  {
    file: "sort-once.rho",
    group: "compute",
    title: {
      en: "Sort once, search many times — the sorted array as an index",
      zh: "排序一次，查找多次：把有序数组当索引用",
    },
  },
  {
    file: "leaderboard.rho",
    group: "compute",
    title: {
      en: "The club leaderboard — stable sort over an ordered map",
      zh: "俱乐部排行榜：有序 Map 上的稳定排序",
    },
  },
  {
    file: "print-queue.rho",
    group: "compute",
    title: {
      en: "The print queue — pqueue and deque together",
      zh: "打印队列：pqueue 与 deque",
    },
  },
  {
    file: "bitset.rho",
    group: "compute",
    title: {
      en: "Bitset — a presence map in 64-bit words, sieved at run time and at compile time",
      zh: "位图：64 位字内的存在表，运行时与编译时各筛一遍",
    },
  },
  {
    file: "seeded-darts.rho",
    group: "compute",
    title: {
      en: "Seeded darts — a Monte Carlo estimate that repeats forever",
      zh: "带种子的飞镖：永远可复现的蒙特卡洛",
    },
  },
  {
    file: "random-shapes.rho",
    group: "compute",
    title: {
      en: "Beyond uniform — one seed, the shapes a simulation asks for",
      zh: "不止均匀分布：一颗种子，模拟要问的各种形状",
    },
  },
  {
    file: "clock-bench.rho",
    group: "compute",
    title: {
      en: "Bench a busy loop — clock and bench together",
      zh: "给热循环计时：clock 与 bench 同行",
    },
  },
  // media
  {
    file: "image-pipeline.rho",
    group: "media",
    title: {
      en: "Image pipeline — PNG encode, decode, resize, gray",
      zh: "图像流水线：PNG 编码、解码、缩放、灰度",
    },
  },
  {
    file: "picture-ppm.rho",
    group: "media",
    title: {
      en: "A picture for the canvas — a PPM written straight to stdout",
      zh: "给画布的图片：直接写到标准输出的 PPM",
    },
  },
  {
    file: "heart-svg.rho",
    group: "media",
    title: {
      en: "A heart from path data — graphics/svg renders a bezier heart onto a canvas",
      zh: "路径数据画出的心形：graphics/svg 把一颗贝塞尔心形渲染到画布上",
    },
  },
  {
    file: "arc-dial.rho",
    group: "media",
    title: {
      en: "A dial from arcs — graphics/svg strokes the ring, the ticks and the sweep",
      zh: "圆弧拼出的表盘：graphics/svg 描出圆环、刻度与扫弧",
    },
  },
  {
    file: "sine-tone.rho",
    group: "media",
    title: {
      en: "A sine tone as a WAV file — the real-time render, wav and bytesio together",
      zh: "正弦波 WAV：实时渲染与 wav、bytesio",
    },
  },
  {
    file: "audio-spectrum.rho",
    group: "media",
    title: {
      en: "An audio spectrum — wav and dsp together",
      zh: "音频频谱：wav 与 dsp 协作",
    },
  },
  {
    file: "audio-chain.rho",
    group: "media",
    title: {
      en: "An audio chain — from one sine to a level, in audio/audio calls",
      zh: "音频链路：从一声正弦到一段电平的 audio/audio 调用",
    },
  },
  {
    file: "video-write.rho",
    group: "media",
    title: {
      en: "Video write — a generated animation into a y4m stream",
      zh: "视频写入：把生成的动画装进 y4m 流",
    },
  },
  {
    file: "video-motion.rho",
    group: "media",
    title: {
      en: "Video motion — a y4m stream built and analyzed in memory",
      zh: "视频运动：在内存里拼出并分析 y4m 流",
    },
  },
  {
    file: "midi-scale.rho",
    group: "media",
    title: {
      en: "MIDI — the message format and a Standard MIDI File",
      zh: "MIDI —— 消息格式与标准 MIDI 文件",
    },
  },
  {
    file: "image-from-stdin.rho",
    group: "media",
    title: {
      en: "A picture from your file — load one, gray it, show it",
      zh: "来自你文件的图片：载入、灰度、显示",
    },
  },
  {
    file: "audio-from-stdin.rho",
    group: "media",
    title: {
      en: "A sound from your file — load one, gain it, play it",
      zh: "来自你文件的声音：载入、增益、播放",
    },
  },
  // science
  {
    file: "mlp-xor.rho",
    group: "science",
    title: {
      en: "A fixed-weight MLP — the XOR gate through nn/nn",
      zh: "固定权重的 MLP：跑在 nn/nn 上的 XOR 门",
    },
  },
  {
    file: "nn-train.rho",
    group: "science",
    title: {
      en: "Training XOR — Adam drives a seeded MLP to convergence",
      zh: "训练出 XOR：Adam 把带种子的 MLP 带到收敛",
    },
  },
  {
    file: "heat-plate.rho",
    group: "science",
    title: {
      en: "A cooling plate — the Laplace stencil through ndarray",
      zh: "散热钢板：跑在 ndarray 上的拉普拉斯模板",
    },
  },
  {
    file: "grain-filter.rho",
    group: "science",
    title: {
      en: "A grain filter — the median stencil through ndarray",
      zh: "颗粒滤波：跑在 ndarray 上的中值模板",
    },
  },
  {
    file: "fft-spectrum.rho",
    group: "science",
    title: {
      en: "A mixed-tone spectrum — the real FFT through ndarray",
      zh: "混合正弦频谱：跑在 ndarray 上的实数 FFT",
    },
  },
  {
    file: "property-testing.rho",
    group: "science",
    title: {
      en: "Property-based testing — seeded draws, shrinking to the case",
      zh: "性质测试：种子抽样，收缩到最小反例",
    },
  },
  {
    file: "test-suite.rho",
    group: "science",
    title: {
      en: "std/test — a suite that records, reports and exits",
      zh: "std/test：记录、报告并给出退出码的套件",
    },
  },
  // files
  {
    file: "cat.rho",
    group: "files",
    title: {
      en: "cat — print a file's bytes to stdout",
      zh: "cat —— 把文件的字节打到标准输出",
    },
  },
  {
    file: "wc.rho",
    group: "files",
    title: {
      en: "wc — count lines, words and bytes of a file",
      zh: "wc —— 统计文件的行数、词数与字节数",
    },
  },
  {
    file: "grep.rho",
    group: "files",
    title: {
      en: "grep — print the lines of a file that carry the pattern",
      zh: "grep —— 打印文件里含模式的行",
    },
  },
  // threads
  {
    file: "parallel-filter.rho",
    group: "threads",
    title: {
      en: "Parallel filter — the pool maps the frame",
      zh: "并行滤波 —— 工作线程池映射整帧",
    },
  },
  {
    file: "ring-pipeline.rho",
    group: "threads",
    title: {
      en: "Ring pipeline — a bounded queue between the threads",
      zh: "环形队列流水线 —— 线程间的有界队列",
    },
  },
  {
    file: "atomic-ledger.rho",
    group: "threads",
    title: {
      en: "The CAS lock — a guarded balance over the shared region",
      zh: "CAS 账本 —— 共享区域上受保护的余额",
    },
  },
  // interop
  {
    file: "extern-clock.rho",
    group: "interop",
    title: {
      en: "Externs — the imports a host must supply",
      zh: "extern：宿主必须提供的导入",
    },
  },
  {
    file: "async-timeout.rho",
    group: "interop",
    title: {
      en: "Async — the timeout race and the awaited fetch",
      zh: "异步 —— 超时赛跑与 await 请求",
    },
  },
  {
    file: "simd-lanes.rho",
    group: "interop",
    title: { en: "SIMD — four lanes at once", zh: "SIMD：四条通道一起算" },
  },
  // capstone
  {
    file: "word-frequency.rho",
    group: "capstone",
    title: {
      en: "Word frequency — traits, maps and tuples together",
      zh: "词频统计：trait、Map 与元组",
    },
  },
];
