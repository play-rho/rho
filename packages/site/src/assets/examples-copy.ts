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
      "A function, a loop, the primitive types, and what printing looks like — the shortest tour of the language's daily vocabulary.",

    "examples.group.functions": "Functions and closures",
    "examples.group.functions.lede":
      "Functions are values, closures capture, and a tail call becomes a loop: the shapes that keep a rho program flat.",

    "examples.group.types": "Structs, enums and traits",
    "examples.group.types.lede":
      "Your own types, the methods they provide, the operators they overload, and the dyn objects that dispatch through a vtable.",

    "examples.group.patterns": "Pattern matching",
    "examples.group.patterns.lede":
      "match as the one construct that takes values apart — guards, or-patterns, ranges, struct shapes, even the characters of a string.",

    "examples.group.collections": "Collections",
    "examples.group.collections.lede":
      "Arrays, maps and sets with their memory managed like every other value — snapshots, Options and all.",

    "examples.group.text": "Strings and bytes",
    "examples.group.text.lede":
      "Text and byte strings, the casts between numeric kinds, and the byte rules that keep 8-bit arithmetic honest.",

    "examples.group.errors": "Errors and IO",
    "examples.group.errors.lede":
      "Failure as a value with Result and ?, plus the two standard streams and stdin — what a program says and what it hears.",

    "examples.group.memory": "Memory",
    "examples.group.memory.lede":
      "Deterministic lifetimes with Weak[T], and the bounds story: checks everywhere, elided where the compiler can prove them.",

    "examples.group.stdlib": "The standard library",
    "examples.group.stdlib.lede":
      "Real jobs through std's units — a checksummed payload, a pendulum table, weather readings from CSV to JSON, a sounded wave file and its spectrum, an MLP answering XOR, a PPM picture onto standard output. The imports name the units, and each card compiles as a project over the real sources.",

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
      "一个函数、一个循环、基本类型，还有打印的样子——这门语言日常词汇的最短导览。",

    "examples.group.functions": "函数与闭包",
    "examples.group.functions.lede":
      "函数是值，闭包能捕获，尾调用会变成循环：让 rho 程序保持平坦的几种形状。",

    "examples.group.types": "结构体、enum 与 trait",
    "examples.group.types.lede":
      "自定义类型、它们提供的方法、可以重载的运算符，以及经 vtable 派发的 dyn 对象。",

    "examples.group.patterns": "模式匹配",
    "examples.group.patterns.lede":
      "match 是拆开值的那一个构造——守卫、或模式、范围、struct 形状，连字符串里的字符都能匹配。",

    "examples.group.collections": "集合",
    "examples.group.collections.lede":
      "数组、Map 与 Set，内存管理和其它值一样——快照、Option，一个都不少。",

    "examples.group.text": "字符串与字节",
    "examples.group.text.lede":
      "文本与字节串、数值类型之间的转换，以及让 8 位算术老老实实的 byte 规则。",

    "examples.group.errors": "错误与 IO",
    "examples.group.errors.lede":
      "失败是值：用 Result 和 ? 表达；再加上两条标准流和 stdin——程序说什么、听到什么。",

    "examples.group.memory": "内存",
    "examples.group.memory.lede":
      "Weak[T] 带来的确定生命周期，还有边界检查的完整故事：处处检查，能证明的地方自动省去。",

    "examples.group.stdlib": "标准库",
    "examples.group.stdlib.lede":
      "用 std 的单元做真实的事——带校验和的传输、单摆笔记、从 CSV 到 JSON 的气象读数、被发声的 WAV 文件和从它取出的频谱、回答 XOR 的 MLP、以 PPM 写到标准输出的图片。import 写出单元名，每张卡片都作为工程对着真实源码编译。",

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
