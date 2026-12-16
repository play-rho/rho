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

    "nav.language": "Language",
    "nav.tour": "Tour",
    "nav.numbers": "Benchmarks",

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

    "langspec.eyebrow": "The language",
    "langspec.title": "Small, strict, predictable",
    "langspec.lede":
      "Six ideas cover most of the language, and the compiler enforces every one of them. The spec spells out each rule in full.",
    "langspec.spec": "Read the language overview →",

    "langspec.types.title": "Types you can trust",
    "langspec.types.body":
      "<code>i32</code>, <code>i64</code>, <code>f32</code> and <code>f64</code>, plus <code>byte</code>, <code>bool</code>, <code>char</code> and <code>string</code>, and structs and enums of your own — generics included. Nothing converts on its own: when two types meet, the compiler says so.",
    "langspec.errors.title": "Errors are values",
    "langspec.errors.body":
      "Absence is <code>Option[T]</code>, failure is <code>Result[T, E]</code>, and <code>?</code> hands an error straight back to the caller. A program that forgets a case does not compile.",
    "langspec.match.title": "Matching, exhaustively",
    "langspec.match.body":
      "<code>match</code> takes a value apart: every variant must be covered and every arm must return the same type. Guards, or-patterns, struct patterns, ranges and literal arms keep each check as sharp as the data it inspects.",
    "langspec.traits.title": "Traits and generics",
    "langspec.traits.body":
      "A <code>trait</code> declares a method, an <code>impl</code> provides it for a type, and bounds like <code>fn draw[T: Shape](x: T)</code> put contracts on generic functions. A missing impl is a compile error, not a runtime surprise.",
    "langspec.collections.title": "Collections with their own memory",
    "langspec.collections.body":
      "<code>Array[T]</code>, <code>Map[K, V]</code>, <code>Set[T]</code> and <code>Bytes</code> are built in and reference-counted like every other value. <code>Map.get</code> returns an <code>Option</code>, because a key can be missing; interpolation <code>\"${expr}\"</code> builds text without a builder API.",
    "langspec.memory.title": "Memory with no collector",
    "langspec.memory.body":
      "Objects are reference-counted and freed the moment their last owner goes away — no collector pass, no pauses, no tracing. <code>weak[T]</code> watches an object without keeping it alive, and a finished program leaves zero live objects behind.",

    "tour.eyebrow": "A guided tour",
    "tour.title": "A tour in four programs",
    "tour.lede":
      "Every program on this page is a real file in the repository, checked by the test suite. Press Run to compile and execute it here.",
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
      "The benchmarks need JavaScript. The same programs run with <code>node bench/run.mjs</code> in a checkout.",
    "bench.working": "Compiling and running…",
    "bench.measured": "Measured just now in this browser, on this device.",
    "bench.missing": "program missing",

    "bench.lab.title": "Real kernels, measured",
    "bench.lab.lede":
      "The live benchmark above runs toy programs in this browser. This table is the performance lab's committed measurement: four real kernels — a Mandelbrot sweep, a 32-tap FIR filter, a luma reduce, FNV-1a hashing — each written three times over the same algorithm, the same inputs and the same exact checksum, on one quiet machine. The per-kernel ratios, the machine record and the full method live on the <a href=\"./bench/\">benchmarks page</a>.",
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
      "3 warm-up runs, then best of 5 wall-clock (<code>performance.now</code>) per implementation; the timed unit includes input generation and the checksum. Per-kernel detail, machine and the recorded method: the <a href=\"./bench/\">benchmarks page</a> and the repository's <a href=\"https://github.com/play-rho/rho/tree/master/lab\" rel=\"noopener noreferrer\">lab/ directory ↗</a>.",

    "teaser.eyebrow": "JavaScript interop",
    "teaser.title": "A library surface a host can call",
    "teaser.lede":
      "A top-level <code>pub fn</code> becomes a wasm export, and its signature travels in the module's <code>rho_abi</code> section — so the host sees the true surface even without the sources. <code>rho build --web</code> turns that section into typed ES-module glue and TypeScript declarations beside the module. This pair is real: the declarations are what the build generates for the module on the left.",
    "teaser.link": "The typed boundary, live — edit a module and call it from JavaScript →",

    "tooling.eyebrow": "Tooling",
    "tooling.title": "Tooling built on the same compiler",
    "tooling.lede":
      "Each tool is a small package that calls <code>@play-rho/compiler</code>; none of them re-implements the language.",
    "tooling.cli.title": "Command line",
    "tooling.cli.body":
      "<code>rho build</code>, <code>rho check</code>, <code>rho run</code>, <code>rho test</code> and <code>rho fmt</code>. The formatter never drops a comment: when it cannot place one it leaves the file alone and says so.",
    "tooling.lsp.title": "Language server",
    "tooling.lsp.body":
      "Diagnostics as you type, hover, go to definition, completion and document symbols. It speaks JSON-RPC over stdio and has no runtime dependencies.",
    "tooling.recover.title": "A parser that recovers",
    "tooling.recover.body":
      "One syntax error does not hide the next. The compiler reports everything it can find in a single pass, each error with its line and a caret under the source.",
    "tooling.pg.title": "Playground",
    "tooling.pg.body":
      "Edit, run and share programs in the browser. The highlighting comes from the compiler's own lexer, and a share link carries the whole program in the URL.",
    "tooling.std.title": "The standard library",
    "tooling.std.body":
      "Thirty-four units of production rho — <code>json</code>, <code>csv</code>, <code>math</code>, <code>sort</code>, <code>text</code> and more — every function tested through the real compiler. A unit joins the module only when a program imports it. The <a href=\"./std/\">reference page</a> is generated from the sources.",
    "tooling.vscode":
      "A VS Code extension with syntax highlighting and a language-server client lives in the repository.",

    "install.eyebrow": "Get started",
    "install.title": "Install",
    "install.lede":
      "Install the <code>rho</code> command from npm — Node.js 24 or later is the only requirement. <code>rho init</code> scaffolds a project, and <code>rho run</code> inside it compiles and runs it.",
    "install.playground":
      "Prefer to skip the terminal? The <a href=\"./playground/\">playground</a> runs the same compiler in your browser.",
  },

  zh: {
    "landing.title": "rho — 面向 WebAssembly 的静态类型小语言",
    "landing.meta":
      "rho 直接编译为标准 WebAssembly，采用引用计数内存：没有垃圾回收器，没有停顿，模块只有几 KB。现在就在浏览器里试一试。",

    "nav.language": "语言特性",
    "nav.tour": "代码导览",
    "nav.numbers": "基准测试",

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

    "langspec.eyebrow": "语言特性",
    "langspec.title": "小巧、严格、可预期",
    "langspec.lede": "下面六条几乎概括了整门语言，而且每一条都由编译器亲自把关。其余规则在规范中逐条写明。",
    "langspec.spec": "阅读语言总览 →",

    "langspec.types.title": "可信的类型",
    "langspec.types.body":
      "<code>i32</code>、<code>i64</code>、<code>f32</code>、<code>f64</code>，外加 <code>byte</code>、<code>bool</code>、<code>char</code>、<code>string</code>，以及自定义的 struct 和 enum——泛型也不例外。任何东西都不会自动转换：两个类型不匹配，编译器会直接告诉你。",
    "langspec.errors.title": "错误也是值",
    "langspec.errors.body":
      "缺失用 <code>Option[T]</code> 表达，失败用 <code>Result[T, E]</code> 表达，而 <code>?</code> 把错误原样交还调用方。漏掉一种情况，程序就编译不过。",
    "langspec.match.title": "穷尽式匹配",
    "langspec.match.body":
      "<code>match</code> 把值一层层拆开：每个变体都必须覆盖，每个分支都必须返回同一类型。守卫、或模式、结构体模式、范围和字面量分支，让每一次检查都贴着它面对的数据。",
    "langspec.traits.title": "trait 与泛型",
    "langspec.traits.body":
      "<code>trait</code> 声明方法，<code>impl</code> 为类型提供实现，而 <code>fn draw[T: Shape](x: T)</code> 这样的约束把契约写在泛型函数上。缺少实现是编译错误，而不是运行时的意外。",
    "langspec.collections.title": "自带内存管理的集合",
    "langspec.collections.body":
      "<code>Array[T]</code>、<code>Map[K, V]</code>、<code>Set[T]</code> 和 <code>Bytes</code> 都是内建类型，与其它值一样按引用计数管理。<code>Map.get</code> 返回 <code>Option</code>，因为键可能不存在；插值 <code>\"${expr}\"</code> 让拼接文本不必借助 builder API。",
    "langspec.memory.title": "没有回收器的内存管理",
    "langspec.memory.body":
      "对象按引用计数管理，最后一个所有者离开的那一刻立即释放——没有回收扫描，没有停顿，也没有追踪。<code>weak[T]</code> 能观察一个对象而不延长它的寿命，程序结束时堆上不留任何存活对象。",

    "tour.eyebrow": "代码导览",
    "tour.title": "四个程序，看懂 rho",
    "tour.lede": "本页的每个程序都是仓库中的真实文件，经过测试套件检验。按下 Run，就在这个浏览器里编译并运行。",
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
    "bench.noscript": "基准测试需要 JavaScript。同样的程序也可以在检出后用 <code>node bench/run.mjs</code> 运行。",
    "bench.working": "编译并运行中…",
    "bench.measured": "刚刚在这台设备、这个浏览器里测得。",
    "bench.missing": "找不到程序",

    "bench.lab.title": "真实内核，实测数据",
    "bench.lab.lede":
      "上面的实时基准在这个浏览器里跑的是玩具程序。下面这张表是性能实验室存档的测量：四个真实内核——Mandelbrot 扫描、32 抽头 FIR 滤波、luma 亮度统计、FNV-1a 哈希——每个都按同一算法、同一输入、同一精确校验和写出三份实现，在同一台安静的机器上测量。每个内核的比值、机器记录与完整方法见<a href=\"./bench/\">基准测试页</a>。",
    "bench.lab.th.kernel": "内核",
    "bench.lab.th.rho": "rho (ms)",
    "bench.lab.th.rust": "Rust→wasm (ms)",
    "bench.lab.th.js": "JavaScript (ms)",
    "bench.lab.th.ratio": "rho ÷ Rust",
    // 测量日期来自数据而非文案：prepare.mjs 从 lab/results/baseline.json 生成
    // 单元格与日期，文案里不再手写日期（此前 zh 文案里漂移的 2026-12-13 就是教训）。
    "bench.lab.measured": "测量于",
    "bench.lab.note":
      "每个实现先预热 3 次，再取 5 次挂钟时间（<code>performance.now</code>）中的最优值；计时段包含输入生成与校验和。逐内核数据、机器记录与完整方法见<a href=\"./bench/\">基准测试页</a>与仓库的 <a href=\"https://github.com/play-rho/rho/tree/master/lab\" rel=\"noopener noreferrer\">lab/ 目录 ↗</a>。",

    "teaser.eyebrow": "JavaScript 互通",
    "teaser.title": "一个宿主可以调用的库接口",
    "teaser.lede":
      "顶层 <code>pub fn</code> 会成为 wasm 导出，它的签名随模块的 <code>rho_abi</code> 段一起保存——就算没有源码，宿主也能看到真实的接口面。<code>rho build --web</code> 会把这一段变成模块旁边的类型化 ES 模块胶水代码和 TypeScript 声明。右边这对文件是真的：声明就是构建为左边那个模块生成的产物。",
    "teaser.link": "类型化边界，现场演示——编辑模块，直接从 JavaScript 调用 →",

    "tooling.eyebrow": "工具链",
    "tooling.title": "建立在同一个编译器上的工具",
    "tooling.lede": "每个工具都是一个小包，直接调用 <code>@play-rho/compiler</code>；没有哪一个重新实现这门语言。",
    "tooling.cli.title": "命令行",
    "tooling.cli.body":
      "<code>rho build</code>、<code>rho check</code>、<code>rho run</code>、<code>rho test</code> 和 <code>rho fmt</code>。格式化器绝不丢弃注释：放不下注释时就保持原样，并如实告知。",
    "tooling.lsp.title": "语言服务器",
    "tooling.lsp.body": "输入时即时诊断、悬停提示、跳转定义、补全和文档符号。它基于 stdio 使用 JSON-RPC 通信，没有任何运行时依赖。",
    "tooling.recover.title": "能从错误中恢复的解析器",
    "tooling.recover.body": "一个语法错误不会掩盖下一个。编译器在一趟里报告它能找到的所有问题，每个错误都带着行号和源码下方的插入符。",
    "tooling.pg.title": "Playground",
    "tooling.pg.body":
      "在浏览器里编辑、运行并分享程序。高亮来自编译器自己的词法分析器，分享链接把整个程序装进 URL。",
    "tooling.std.title": "标准库",
    "tooling.std.body":
      "34 个生产级的 rho 单元——<code>json</code>、<code>csv</code>、<code>math</code>、<code>sort</code>、<code>text</code> 等等——每个函数都经真实编译器测试。单元只有在被 import 时才会进入模块。<a href=\"./std/\">参考页</a>直接由源码生成。",
    "tooling.vscode": "仓库中还附带提供语法高亮与语言服务器客户端的 VS Code 扩展。",

    "install.eyebrow": "开始上手",
    "install.title": "安装",
    "install.lede":
      "从 npm 安装 <code>rho</code> 命令——只需要 Node.js 24 或更新版本。<code>rho init</code> 搭好一个项目，在其中运行 <code>rho run</code> 即可编译并执行它。",
    "install.playground": "不想碰终端？<a href=\"./playground/\">Playground</a> 在浏览器里运行同一个编译器。",
  },
};
