/**
 * The examples gallery's own copy (English + Simplified Chinese). The
 * programs, their titles and their expected results come from `examples/`
 * itself; this layer carries the page chrome and the group headings.
 */

import type { Copy } from "./i18n.js";

export const EXAMPLES_COPY: Copy = {
  en: {
    "examples.title": "rho — the examples",
    "examples.meta":
      "Every rho example program, runnable in your browser: the real files from the repository, compiled and executed by the test suite.",
    "examples.eyebrow": "The examples",
    "examples.head": "The examples, <em>all runnable</em>",
    "examples.lede":
      "Every file in the repository's examples/ directory, on one page, in the catalog's curated order. The badge on each card is what its run writes — the exact output the test suite pins, and the output this browser checks when you press Run.",

    "examples.group.basics": "First steps",
    "examples.group.basics.lede":
      "A function, a loop, the primitive types, what printing looks like, and the first words a program hears — standard input, the arguments on the command line, the standard error stream: the shortest tour of the language's daily vocabulary.",

    "examples.group.functions": "Functions and closures",
    "examples.group.functions.lede":
      "Functions are values, closures capture, and a tail call becomes a loop: the shapes that keep a rho program flat.",

    "examples.group.types": "Structs, enums and traits",
    "examples.group.types.lede":
      "Your own types, the methods they provide, the operators they overload, and the dyn objects that dispatch through a vtable — plus the casts between the numeric kinds, and the byte rules that keep 8-bit arithmetic honest.",

    "examples.group.patterns": "Pattern matching",
    "examples.group.patterns.lede":
      "match as the one construct that takes values apart — guards, or-patterns, ranges, struct shapes, even the characters of a string.",

    "examples.group.collections": "Collections",
    "examples.group.collections.lede":
      "Arrays, maps and sets with their memory managed like every other value — snapshots, Options and all.",

    "examples.group.text": "Strings and text",
    "examples.group.text.lede":
      "Strings walked character by character, lazy views that answer each question in one fused pass, case mapping across scripts, the encodings a string travels in, and log lines parsed with regex.",

    "examples.group.errors": "Errors and cleanup",
    "examples.group.errors.lede":
      "Failure as a value with Result and ?, and defer — the cleanup action a block replays at every exit: how a program reports failure, and how it tidies up no matter which way out it takes.",

    "examples.group.memory": "Memory",
    "examples.group.memory.lede":
      "The whole ownership story in one section: slices borrowing a view of another owner's bytes, walks that re-slice without copying, Weak[T]'s deterministic lifetimes, packed structs read straight out of their bytes, and the bounds story — checks everywhere, elided where the compiler can prove them.",

    "examples.group.data": "Data formats",
    "examples.group.data.lede":
      "Real data through the format units: CSV in and JSON out, a JSON document walked, a TOML config parsed and canonically rewritten, an INI file read back normalized, a tiny binary format written and read back, fields packed narrower than a byte, a checksummed payload, hex encoded and decoded strictly, a corpus through DEFLATE both ways, and a device session that mends its byte stream. The imports name the units, and each card compiles as a project over the real sources.",

    "examples.group.compute": "Numbers and computation",
    "examples.group.compute.lede":
      "Arithmetic that stays honest and jobs that stay quick: overflow becomes a value, counting goes past 64 bits exactly, money math keeps exact in decimal, civil dates compute with no host clock, one sort feeds many binary searches, a leaderboard sorts stably over an ordered map, a queue answers on both ends, a sieve lives in 64-bit words, and one seed draws every shape a simulation asks for.",

    "examples.group.media": "Images, sound and video",
    "examples.group.media.lede":
      "The media units end to end: PNG encode, decode, resize and gray, a PPM picture written straight to stdout, bezier and arc drawings rendered onto a canvas, a sine tone as a WAV file with its spectrum and its chained effects, y4m frames built and analyzed in memory, a Standard MIDI File, and the two loaders that carry your own file in over stdin.",

    "examples.group.science": "Models and tests",
    "examples.group.science.lede":
      "A fixed-weight MLP answering XOR, Adam training a seeded MLP to convergence, property-based testing that shrinks a failure to its smallest case, and the std/test suite that records, reports and exits.",

    "examples.group.interop": "The host boundary",
    "examples.group.interop.lede":
      "The three wasm-boundary lessons: the extern imports a host must supply, an async fetch raced against the clock and delivered on a later turn, and four SIMD lanes computing at once. The example projects carry the multi-file half of the interop story, in the playground.",

    "examples.group.files": "The file seam",
    "examples.group.files.lede":
      "The three file tools over the host seam — <code>cat</code>, <code>wc</code> and <code>grep</code>, the programs std/fs's header tells you to copy. Each card runs against an in-memory root seeded with the same <code>input.txt</code> the page carries in the card (two lines, the first carrying the pattern <code>rho</code>); the same compiled module answers the same bytes under <code>rho run</code> over your own directory — only the shim under preview1's functions differs.",

    "examples.group.threads": "Threads and the shared region",
    "examples.group.threads.lede":
      "The threads tier's three shapes as real jobs: the pool maps a box filter over the shared region and reduces the strips in a fixed order, a bounded ring pipelines readings between main and the pool with backpressure parking on both sides, and a CAS lock guards one balance under 400 racing postings with the ticket-order replay proving every update took effect. Each file is the tier's dual-arm shape — it compiles and runs under every build — and a tier-declared build's <code>rho run --workers N</code> answers the same bytes.",

    "examples.group.capstone": "The capstone",
    "examples.group.capstone.lede":
      "One small program using traits, maps and tuples together — the one to copy when starting your own.",
  },

  zh: {
    "examples.title": "rho — 示例",
    "examples.meta":
      "所有 rho 示例程序都能在浏览器里运行：它们就是仓库中的真实文件，由测试套件编译并执行。",
    "examples.eyebrow": "示例",
    "examples.head": "全部示例，<em>个个能跑</em>",
    "examples.lede":
      "仓库 examples/ 目录里的每个文件都按目录的策展次序收在这一页。每张卡片上的徽标就是它的运行会写出的输出——测试套件钉住的正是这些字节，你按下 Run 之后这个浏览器检查的也是它。",

    "examples.group.basics": "第一步",
    "examples.group.basics.lede":
      "一个函数、一个循环、基本类型，打印的样子，还有程序最先听到的声音——标准输入、命令行参数与标准错误流——这门语言日常词汇的最短导览。",

    "examples.group.functions": "函数与闭包",
    "examples.group.functions.lede":
      "函数是值，闭包能捕获，尾调用会变成循环：让 rho 程序保持平坦的几种形状。",

    "examples.group.types": "结构体、enum 与 trait",
    "examples.group.types.lede":
      "自定义类型、它们提供的方法、可以重载的运算符，以及经 vtable 派发的 dyn 对象——再加上数值类型之间的转换，和让 8 位算术老老实实的 byte 规则。",

    "examples.group.patterns": "模式匹配",
    "examples.group.patterns.lede":
      "match 是拆开值的那一个构造——守卫、或模式、范围、struct 形状，连字符串里的字符都能匹配。",

    "examples.group.collections": "集合",
    "examples.group.collections.lede":
      "数组、Map 与 Set，内存管理和其它值一样——快照、Option，一个都不少。",

    "examples.group.text": "字符串与文本",
    "examples.group.text.lede":
      "逐个字符处理字符串、一次融合遍历回答一个问题的惰性视图、跨文字系统的大小写映射、字符串旅行的各种编码，还有用 regex 解析日志行。",

    "examples.group.errors": "错误与清理",
    "examples.group.errors.lede":
      "失败是值：用 Result 和 ? 表达；再加上 defer——块在每次退出时重放的清理动作：程序如何说出失败，又如何在每一次退出时收拾干净。",

    "examples.group.memory": "内存",
    "examples.group.memory.lede":
      "一节讲完整个所有权的故事：借用他人字节的切片、不复制地再切片的遍历、Weak[T] 的确定生命周期、直接从字节里读出的 packed 结构体，还有边界检查的完整故事：处处检查，能证明的地方自动省去。",

    "examples.group.data": "数据格式",
    "examples.group.data.lede":
      "用格式单元做真实的事：CSV 进 JSON 出、遍历 JSON 文档、解析 TOML 配置并规范化重写、INI 解析后规范化读回、写读一个微型二进制格式、装下比一个字节更窄的字段、带校验和的传输、十六进制的编码与严格解码、一段语料经 DEFLATE 的双向检验，还有会修复字节流的设备会话。import 写出单元名，每张卡片都作为工程对着真实源码编译。",

    "examples.group.compute": "数值与计算",
    "examples.group.compute.lede":
      "算术保持诚实、任务保持迅捷：溢出变成一个值、越过 64 位的精确计数、十进制里始终精确的金额、不碰宿主时钟的日历日期、排序一次喂养多次二分查找、有序 Map 上的稳定排行、两端应答的队列、64 位字里的筛子，还有一颗种子画出模拟要问的各种形状。",

    "examples.group.media": "图像、声音与视频",
    "examples.group.media.lede":
      "媒体单元的端到端：PNG 的编码、解码、缩放与灰度、直接写到标准输出的 PPM、渲染到画布的贝塞尔与圆弧、作成 WAV 文件的正弦音与其频谱和链式效果、在内存里拼出并分析的 y4m 帧、标准 MIDI 文件，还有把你自己的文件经 stdin 送进来的两个加载器。",

    "examples.group.science": "模型与测试",
    "examples.group.science.lede":
      "用固定权重回答 XOR 的 MLP、Adam 把带种子的 MLP 带到收敛、把失败收缩到最小反例的性质测试，以及记录、报告并给出退出码的 std/test 套件。",

    "examples.group.interop": "宿主边界",
    "examples.group.interop.lede":
      "wasm 边界的三课：宿主必须提供的 extern 导入、与时钟赛跑并在下一个回合送达的异步请求、一次计算四条通道的 SIMD；examples/projects/ 下的示例工程承载互操作故事的多文件那一半，在 playground 里。",

    "examples.group.files": "文件接缝",
    "examples.group.files.lede":
      "架在宿主接缝上的三个文件工具——<code>cat</code>、<code>wc</code> 与 <code>grep</code>，正是 std/fs 的页首让你抄的那三个程序。每张卡片都跑在一个内存根目录上，种子就是卡片里带着的那份 <code>input.txt</code>（两行，第一行含模式 <code>rho</code>）；同一份编译产物在 <code>rho run</code> 下对着你自己的目录，打出的字节一字不差——差的只是垫在 preview1 函数下面的那层 shim。",

    "examples.group.threads": "线程与共享区域",
    "examples.group.threads.lede":
      "线程层的三种真实形状：工作线程池在共享区域上映射一帧盒式滤波、按固定次序归约各条的偏和；一条有界环形队列在主线程与线程池之间流水输送读数，两侧都因背压泊车；一把 CAS 锁在 400 笔并发过账下守住同一余额，按票据次序的重放证明每一笔都落了账。每个文件都是线程层的双臂形状——在任何构建下都能编译、运行——声明了线程层的构建用 <code>rho run --workers N</code> 跑池，打出与串行臂相同的字节。",

    "examples.group.capstone": "压轴之作",
    "examples.group.capstone.lede":
      "一个小程序把 trait、Map 和元组用在一起——自己动笔时，从它抄起。",
  },
};
