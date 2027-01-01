/**
 * The landing page's own copy (English + Simplified Chinese): the page
 * title/meta, the landing top-bar anchors, and every landing section. The
 * shared vocabulary lives in `i18n.ts`; this layer registers alongside it,
 * so the landing bundle carries these strings alone.
 */

import type { Copy } from "./i18n.js";

export const LANDING_COPY: Copy = {
  en: {
    "landing.title": "rho — a small, statically typed language for WebAssembly",
    "landing.meta":
      "rho compiles to plain WebAssembly with reference-counted memory: no garbage collector, no pauses, modules of a few kilobytes. Try it in your browser.",

    // The landing keeps four sections (hero, tour, numbers,
    // install) — the site nav's groups (SHARED_COPY) carry every
    // page uniformly.

    "hero.eyebrow": "A small language for WebAssembly",
    "hero.title": "Small programs. <em>Deterministic</em> memory. WebAssembly.",
    "hero.lede":
      "rho is a statically typed language that compiles to plain WebAssembly. Objects are reference-counted and freed the moment their last owner goes away: no garbage collector, no pauses.",
    "hero.cta.playground": "Open the playground",
    "hero.cta.install": "Get started",
    "hero.fact.gc": "No GC runtime",
    "hero.fact.size": "Modules of a few KB",
    "hero.fact.compile": "Compiles in milliseconds",
    "hero.fact.where": "Runs on wasmtime, Node.js and in the browser",

    "tour.eyebrow": "A guided tour",
    "tour.title": "A tour in four programs",
    "tour.lede":
      "Every program is a real file in the repository, checked by the test suite. Press Run to compile and execute it.",
    // The language-ideas grid lives on the spec page; its signpost stays
    // here, pointing the tour's reader on.
    "tour.spec": "Read the language overview →",
    "tour.stop1": "Stop 1",
    "tour.stop2": "Stop 2",
    "tour.stop3": "Stop 3",
    "tour.stop4": "Stop 4",
    "tour.traits.title": "Structs and traits",
    "tour.traits.body":
      "A <code>trait</code> lists the methods a type must provide; an <code>impl</code> supplies them. Once the methods exist, <code>order.total()</code> is an ordinary method call. To take any payable value, a parameter is typed <code>dyn Payable</code>: <code>charge(order)</code> passes the order as one. A trait's name alone is not a type.",
    "tour.result.title": "Result and the <code>?</code> operator",
    "tour.result.body":
      "<code>divide</code> returns either a value or an explanation. <code>?</code> leaves the enclosing function early with the error, so the happy path stays flat.",
    "tour.collections.title": "Collections",
    "tour.collections.body":
      "<code>Array[T]</code>, <code>Map[K, V]</code>, <code>Set[T]</code> and <code>Bytes</code> are built in and reference-counted like every other value. <code>Map.get</code> returns an <code>Option</code>, because a key can be missing.",
    "tour.weak.title": "Deterministic lifetimes",
    "tour.weak.body":
      "<code>observer</code> holds a weak reference. Reassigning <code>sensor</code> drops the last strong reference, so the first <code>Sensor</code> dies right there and the weak upgrade returns <code>None</code>.",

    "math.eyebrow": "Showcase",
    "math.title": "Math, laid out by rho",
    "math.lede":
      "The repository also carries a program written in the language: a small math-formula-to-SVG pipeline — a parser for a deliberately tiny LaTeX-math subset, a metrics-driven box model and a hand-built monoline glyph set, a couple of thousand lines of rho. At build time this page runs it and embeds what it drew: every formula below is those stroke paths, never a font. This is a pipeline demo over a tiny subset with hand-drawn glyphs, not a LaTeX-grade typesetter.",
    "math.note":
      "Rendered at build time by <code>showcase/mathpaper</code> — the same driver the test suite pins byte for byte. The source lives in the repository's <a href=\"https://github.com/play-rho/rho/tree/master/showcase/mathpaper\" rel=\"noopener noreferrer\">showcase/mathpaper ↗</a>.",

    "design.eyebrow": "Image design",
    "design.title": "Images, drawn by rho",
    "design.lede":
      "A second showcase program takes the language to image design: <code>showcase/imgkit</code> parses a small scene language, composes layers of shapes through the geometry unit's fill and stroke machinery, and encodes a PNG — plus an SVG twin of the same design. At build time this page runs it and embeds what it drew: the same bytes the test suite pins, checksum for checksum.",
    "design.note":
      "Rendered at build time by <code>showcase/imgkit</code> — deterministically: the same scene always encodes the same PNG bytes. The source lives in the repository's <a href=\"https://github.com/play-rho/rho/tree/master/showcase/imgkit\" rel=\"noopener noreferrer\">showcase/imgkit ↗</a>.",

    "bench.eyebrow": "Benchmarks",
    "bench.title": "By the numbers",
    "bench.lede":
      "Compile the benchmark programs with the compiler behind this page and run them in this browser's WebAssembly engine. Nothing on this table is precomputed.",
    "bench.run": "Run benchmarks",
    "bench.note": "Measures a single cold run: the first execution of freshly compiled code.",
    "bench.th.program": "Program",
    "bench.th.compile": "Compile",
    "bench.th.bytes": "Wasm size",
    "bench.th.run": "Run",
    "bench.th.value": "Returns",
    "bench.th.alive": "Objects alive",
    "bench.caption":
      "“Objects alive” counts heap objects after <code>main()</code> returns. Reference counting frees them deterministically, so a finished program leaves none.",
    "bench.noscript":
      "The benchmarks need JavaScript. The same programs run with <code>node lab/bench-run.mjs</code> in a checkout.",
    "bench.working": "Compiling and running…",
    "bench.measured": "Measured just now in this browser, on this device.",
    "bench.missing": "program missing",

    "bench.lab.title": "Real kernels, measured",
    "bench.lab.lede":
      "The benchmarks above run three showcase programs right here; this table is the performance lab's committed measurement: four real kernels — a Mandelbrot sweep, a 32-tap FIR filter, a luma reduce, FNV-1a hashing — each written three times over the same algorithm, inputs and checksum, measured in one session on the lab's machine. Per-kernel ratios, the machine record and the full method: the <a href=\"./bench/\">benchmarks page</a>.",
    "bench.lab.th.kernel": "Kernel",
    "bench.lab.th.rho": "rho ms",
    "bench.lab.th.rust": "Rust→wasm ms",
    "bench.lab.th.js": "JavaScript ms",
    "bench.lab.th.ratio": "rho ÷ Rust",
    // The measured-at date is data, not copy: prepare.mjs generates the row
    // cells and the date span from lab/results/baseline.json, so the note's
    // prose stays date-free (a hand-written date here is what drifted before).
    "bench.lab.measured": "Measured",
    "bench.lab.note":
      "Min of 9 wall-clock runs after 3 warm-ups (<code>performance.now</code>), churn-guarded (3 re-runs within 1.5x of the min), per implementation; the timed unit includes input generation and the checksum. Walls taken while the machine carried parallel load are upper bounds; the record's load note says which runs those were, and a quiet-window re-take refines them. The machine and the recorded method: the repository's <a href=\"https://github.com/play-rho/rho/tree/master/lab\" rel=\"noopener noreferrer\">lab/ directory ↗</a>.",

    "install.eyebrow": "Get started",
    "install.title": "Install",
    "install.lede":
      "Install the <code>rho</code> command with npm — Node.js 24 or newer is the only requirement. <code>rho init</code> scaffolds a project, and <code>rho run</code> inside it compiles and runs it; the <a href=\"./docs/start/\">getting-started page</a> walks the whole path to a published library.",
    "install.playground":
      "Prefer to skip the terminal? The <a href=\"./playground/\">playground</a> runs the same compiler in your browser.",
  },

  zh: {
    "landing.title": "rho — 面向 WebAssembly 的静态类型小语言",
    "landing.meta":
      "rho 直接编译为标准 WebAssembly，采用引用计数内存：没有垃圾回收器，没有停顿，模块只有几 KB。现在就在浏览器里试一试。",

    "hero.eyebrow": "一门面向 WebAssembly 的小语言",
    "hero.title": "程序小巧。<em>内存确定</em>。编译为 WebAssembly。",
    "hero.lede":
      "rho 是一门静态类型语言，直接编译为标准 WebAssembly。对象按引用计数管理，最后一个所有者离开的那一刻立即释放：没有垃圾回收器，也没有停顿。",
    "hero.cta.playground": "打开 Playground",
    "hero.cta.install": "开始上手",
    "hero.fact.gc": "没有 GC 运行时",
    "hero.fact.size": "模块只有几 KB",
    "hero.fact.compile": "毫秒级编译",
    "hero.fact.where": "可在 wasmtime、Node.js 与浏览器中运行",

    "tour.eyebrow": "代码导览",
    "tour.title": "四个程序，看懂 rho",
    "tour.lede": "每个程序都是仓库中的真实文件，经过测试套件检验。按下 Run，当场编译并运行。",
    "tour.spec": "阅读语言总览 →",
    "tour.stop1": "第 1 站",
    "tour.stop2": "第 2 站",
    "tour.stop3": "第 3 站",
    "tour.stop4": "第 4 站",
    "tour.traits.title": "结构体与 trait",
    "tour.traits.body":
      "<code>trait</code> 列出一个类型必须提供的方法，<code>impl</code> 负责提供实现。方法就位之后，<code>order.total()</code> 就是一次普通的方法调用。要接收任何实现了该 trait 的值，参数写成 <code>dyn Payable</code>，<code>charge(order)</code> 传的就是这样一个值。trait 的名字本身不能当类型用。",
    "tour.result.title": "Result 与 <code>?</code> 运算符",
    "tour.result.body":
      "<code>divide</code> 返回值，或者返回一个解释。<code>?</code> 让函数提前带着错误返回，主流程因此保持平坦。",
    "tour.collections.title": "集合",
    "tour.collections.body":
      "<code>Array[T]</code>、<code>Map[K, V]</code>、<code>Set[T]</code> 和 <code>Bytes</code> 都是内建的，与其它值一样按引用计数管理。<code>Map.get</code> 返回 <code>Option</code>，因为键可能不存在。",
    "tour.weak.title": "确定的生命周期",
    "tour.weak.body":
      "<code>observer</code> 持有的是弱引用。重新赋值 <code>sensor</code> 会丢掉最后一个强引用，第一个 <code>Sensor</code> 就地销毁，弱引用的 upgrade 便返回 <code>None</code>。",

    "math.eyebrow": "实战项目",
    "math.title": "用 rho 排版数学公式",
    "math.lede":
      "仓库里还有一个用这门语言写成的真实程序：一个 LaTeX 数学子集排版器——解析器、基于度量的盒模型、矢量字形集与 SVG 输出，约两三千行 rho。本页在构建时运行它，并把它画出来的结果嵌进页面：下面的每条公式都是排版器计算出的描边路径，不是字体。",
    "math.note":
      "由 <code>showcase/mathpaper</code> 在构建时渲染——与测试套件逐字节固定的是同一份驱动程序。源码见仓库的 <a href=\"https://github.com/play-rho/rho/tree/master/showcase/mathpaper\" rel=\"noopener noreferrer\">showcase/mathpaper ↗</a>。",

    "design.eyebrow": "图像设计",
    "design.title": "用 rho 画图像",
    "design.lede":
      "第二个实战项目把语言带进图像设计：<code>showcase/imgkit</code> 解析一门小型场景语言，经由几何单元的填充与描边机制逐层合成形状，编码出 PNG——同时生成同一设计的 SVG 孪生。本页在构建时运行它，并把画出来的结果嵌进页面：与测试套件按校验和逐一固定的是同一批字节。",
    "design.note":
      "由 <code>showcase/imgkit</code> 在构建时渲染——而且是确定性的：同一场景永远编码出同一批 PNG 字节。源码见仓库的 <a href=\"https://github.com/play-rho/rho/tree/master/showcase/imgkit\" rel=\"noopener noreferrer\">showcase/imgkit ↗</a>。",

    "bench.eyebrow": "基准测试",
    "bench.title": "用数字说话",
    "bench.lede": "用本页背后的编译器编译基准程序，再在当前浏览器的 WebAssembly 引擎中运行。表格里的数字都不是预先算好的。",
    "bench.run": "运行基准测试",
    "bench.note": "测量一次冷启动运行：新编译代码的首次执行。",
    "bench.th.program": "程序",
    "bench.th.compile": "编译",
    "bench.th.bytes": "Wasm 体积",
    "bench.th.run": "运行",
    "bench.th.value": "返回值",
    "bench.th.alive": "存活对象",
    "bench.caption":
      "“存活对象”统计 <code>main()</code> 返回之后堆上的对象。引用计数确定性地释放它们，运行结束的程序一个也不剩。",
    "bench.noscript": "基准测试需要 JavaScript。同样的程序也可以在检出后用 <code>node lab/bench-run.mjs</code> 运行。",
    "bench.working": "编译并运行中…",
    "bench.measured": "刚刚在这台设备、这个浏览器里测得。",
    "bench.missing": "找不到程序",

    "bench.lab.title": "真实内核，实测数据",
    "bench.lab.lede":
      "上方的基准在这个浏览器里编译运行三个展示程序；这张表是性能实验室存档的测量：四个真实内核——Mandelbrot 扫描、32 抽头 FIR 滤波、luma 亮度统计、FNV-1a 哈希——每个都按同一算法、同一输入、同一精确校验和写出三份实现，在同一台机器的同一次测量会话中完成。每个内核的比值、机器记录与完整方法见<a href=\"./bench/\">基准测试页</a>。",
    "bench.lab.th.kernel": "内核",
    "bench.lab.th.rho": "rho (ms)",
    "bench.lab.th.rust": "Rust→wasm (ms)",
    "bench.lab.th.js": "JavaScript (ms)",
    "bench.lab.th.ratio": "rho ÷ Rust",
    // 测量日期来自数据而非文案：prepare.mjs 从 lab/results/baseline.json 生成
    // 单元格与日期，文案不手写日期。
    "bench.lab.measured": "测量于",
    "bench.lab.note":
      "每个实现先预热 3 次，再取 9 次挂钟时间（<code>performance.now</code>）中的最小值，并做抖动复查（3 次复测须落在最小值的 1.5 倍以内）；计时段包含输入生成与校验和。机器承载并行负载时测得的挂钟时间是上界——记录中的负载说明写明了哪些次运行如此——安静窗口的复测会让它们更精确。机器记录与完整方法见仓库的 <a href=\"https://github.com/play-rho/rho/tree/master/lab\" rel=\"noopener noreferrer\">lab/ 目录 ↗</a>。",

    "install.eyebrow": "开始上手",
    "install.title": "安装",
    "install.lede":
      "用 npm 安装 <code>rho</code> 命令——唯一的要求是 Node.js 24 或更新版本。<code>rho init</code> 搭好一个项目，在其中运行 <code>rho run</code> 即可编译并执行它；<a href=\"./docs/start/\">快速上手页</a>会走完到发布库的整条路径。",
    "install.playground": "不想碰终端？<a href=\"./playground/\">Playground</a> 在浏览器里运行同一个编译器。",
  },
};
