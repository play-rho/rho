/**
 * The site's bilingual copy: every chrome and page string of the landing page
 * and the playground, in English and Simplified Chinese.
 *
 * How the switch works: the HTML ships the English text, with `data-i18n`
 * attributes naming the key of each translatable piece. `applyLang` swaps the
 * text of every such element (and a few attributes) for the other language,
 * so both languages live at one URL — no separate `/zh/` pages, and no
 * relative-URL headaches on GitHub Pages. The choice is persisted in
 * localStorage and `<html lang>` is kept in sync. The tiny inline script at
 * the top of each page sets `data-lang` before the stylesheet applies, so a
 * returning visitor never sees a flash of the wrong language.
 *
 * This module is imported by the site's tests as raw TypeScript (Node strips
 * the types), so the dictionary stays the single source of truth.
 */

export type Lang = "en" | "zh";

export const LANG_STORAGE_KEY = "rho.lang";

export const LANGUAGES: ReadonlyArray<{ id: Lang; label: string }> = [
  { id: "en", label: "EN" },
  { id: "zh", label: "中文" },
];

const HTML_LANG: Record<Lang, string> = { en: "en", zh: "zh-CN" };

/**
 * The example dropdown's titles, by file. The `// title:` header of each
 * example (English) is the fallback, so a newly added example shows up
 * untranslated rather than missing; this map only needs entries for the
 * ones worth translating. Keys are example file names, so the list stays
 * honest with `examples/`.
 */
const EXAMPLE_TITLES: Readonly<Record<string, Readonly<Record<Lang, string>>>> = {
  "01-fibonacci.rho": { en: "Fibonacci", zh: "斐波那契" },
  "02-structs-and-traits.rho": { en: "Structs and traits", zh: "结构体与 trait" },
  "03-result.rho": { en: "Result and the ? operator", zh: "Result 与 ? 运算符" },
  "04-collections.rho": { en: "Collections", zh: "集合" },
  "05-weak.rho": { en: "Deterministic lifetimes with weak[T]", zh: "weak[T] 与确定的生命周期" },
  "06-loops.rho": { en: "Loops", zh: "循环" },
  "07-numbers.rho": { en: "Numbers, characters and strings", zh: "数字、字符与字符串" },
  "08-for-and-patterns.rho": { en: "For loops and match patterns", zh: "for 循环与 match 模式" },
  "09-closures.rho": { en: "Closures and function values", zh: "闭包与函数值" },
  "10-generics.rho": { en: "Generics", zh: "泛型" },
  "11-printing.rho": { en: "Printing and string interpolation", zh: "打印与字符串插值" },
  "12-casts-and-bytes.rho": { en: "Casts and the byte law", zh: "类型转换与 byte 法则" },
  "13-trait-bounds.rho": { en: "Trait bounds on generics", zh: "泛型上的 trait 约束" },
  "14-match-guards.rho": { en: "Match guards, or and range patterns", zh: "match 守卫、或模式与范围模式" },
  "15-shared-captures.rho": { en: "Shared captures and method values", zh: "共享捕获与方法值" },
  "16-struct-patterns.rho": { en: "Struct patterns", zh: "结构体模式" },
  "17-sets-bytes-maps.rho": { en: "Sets, bytes and map snapshots", zh: "集合、字节与 Map 快照" },
  "18-read-line.rho": { en: "Reading standard input", zh: "读取标准输入" },
  "19-tail-recursion.rho": { en: "Deep tail recursion", zh: "深层尾递归" },
  "20-strings.rho": { en: "Strings, character by character", zh: "逐个字符处理字符串" },
  "21-dynamic-dispatch.rho": { en: "Dynamic dispatch with dyn Trait", zh: "dyn Trait 动态派发" },
  "22-tuples-and-operators.rho": { en: "Tuples, operators and for-over-Map", zh: "元组、运算符与 for 遍历 Map" },
  "23-patterns-strings.rho": { en: "Matching strings and character ranges", zh: "匹配字符串与字符范围" },
  "24-stderr.rho": { en: "Writing to standard error", zh: "写入标准错误" },
  "25-word-frequency.rho": { en: "Word frequency — traits, maps, tuples", zh: "词频统计：trait、Map 与元组" },
};

/** The title of one example, in `lang`; falls back to the file's own title. */
export function exampleTitle(file: string, original: string, lang: Lang = current): string {
  return EXAMPLE_TITLES[file]?.[lang] ?? original;
}

/**
 * All translatable strings. Keys with the same name in both languages are
 * checked for parity by the site tests; nothing may be empty. Template
 * placeholders use `{name}` and are filled by `tf`.
 */
export const STRINGS: Record<Lang, Readonly<Record<string, string>>> = {
  en: {
    "landing.title": "rho — a small, statically typed language for WebAssembly",
    "landing.meta":
      "rho compiles to plain WebAssembly with reference-counted memory: no garbage collector, no pauses, modules of a few kilobytes. Try it in your browser.",
    "pg.title": "rho playground",
    "pg.meta":
      "Write, run and share rho programs in the browser. The compiler runs locally and the result executes in WebAssembly.",

    "nav.sections": "Sections",
    "nav.language": "Language",
    "nav.tour": "Tour",
    "nav.numbers": "Benchmarks",
    "nav.tooling": "Tooling",
    "nav.install": "Install",
    "nav.playground": "Playground",
    "nav.github": "GitHub ↗",

    "lang.switch.aria": "Language",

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
    "langspec.spec": "Read the language overview ↗",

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
    "tooling.vscode":
      "A VS Code extension with syntax highlighting and a language-server client lives in the repository.",

    "install.eyebrow": "Get started",
    "install.title": "Install",
    "install.lede":
      "Build rho from a checkout — you need Node.js 24 and pnpm 10 — or try it first: the playground runs the same compiler in your browser.",
    "install.playground":
      "Prefer to skip the terminal? The <a href=\"./playground/\">playground</a> runs the same compiler in your browser.",

    "footer.license": "rho · MIT License",
    "footer.links": "Project links",
    "footer.readme": "README",
    "footer.changelog": "Changelog",
    "footer.overview": "Language overview",

    "card.idle": "Compiles and runs in your browser.",
    "card.compiling": "Compiling…",
    "card.detail": "{wasm} wasm · compiled in {compile} · ran in {run}",
    "card.noMain": "This program does not define a main function.",
    "card.runtimeError": "Runtime error: {error}",
    "card.stopped": "Stopped: the program did not finish within {seconds} seconds.",
    "card.noCompile": "The program did not compile.",
    "card.compilerError": "The compiler could not be loaded: {error}",
    "common.error": "error",
    "common.warning": "warning",
    "common.objectsAlive": "{count} objects alive",

    "pg.example": "Example program",
    "pg.file.source": "rho source",
    "pg.file.edited": "edited program",
    "pg.file.shared": "shared program",
    "pg.format": "Format",
    "pg.format.title": "Format the program (Alt+Shift+F)",
    "pg.rename": "Rename",
    "pg.rename.title": "Rename the symbol at the caret (F2)",
    "pg.download": "Download .wasm",
    "pg.run": "Run",
    "pg.running": "Running…",
    "pg.stdin": "program input (stdin)",
    "pg.status.loading": "Loading the compiler…",
    "pg.status.ready": "rho {version} · compiler ready {ms} after page start",
    "pg.panel.outline": "Outline",
    "pg.panel.exports": "Exports",
    "pg.panel.result": "Result",
    "pg.panel.diagnostics": "Diagnostics",
    "pg.panel.module": "Module",
    "pg.panel.share": "Share",
    "pg.exports.empty":
      "This program exports no functions. A top-level pub fn with scalar parameters becomes callable from JavaScript here.",
    "pg.exports.arg": "{type} value",
    "pg.module.idle": "Run to measure the compiled module.",
    "pg.module.size": "{bytes} in {count} sections",
    "pg.result.idle": "Press Run to compile and execute.",
    "pg.result.noDiagnostics": "No diagnostics.",
    "pg.result.noMain": "This program does not define a main function.",
    "pg.result.runtimeError": "Runtime error: {error}",
    "pg.result.stopped": "Stopped: the program did not finish within {seconds} seconds.",
    "pg.result.noCompile": "The program did not compile.",
    "pg.result.seeDiagnostics": "The program does not compile. See the diagnostics.",
    "pg.result.compilerError": "The compiler could not be loaded: {error}",
    "pg.result.detail": "{wasm} wasm · compiled in {compile} · ran in {run} · {alive}",
    "pg.diag.title": "Show in the editor",
    "pg.outline.empty": "No declarations.",
    "pg.share.link": "Link to this program",
    "pg.share.copy": "Copy",
    "pg.share.copied": "Copied",
    "pg.share.manual": "Select all, then copy",
    "pg.format.done": "Already formatted.",
    "pg.format.refused":
      "Left unchanged: the program does not parse, or a comment sits where the formatter would have to move it.",
    "pg.rename.aria": "Rename symbol",
    "pg.rename.name.aria": "New name",
    "pg.rename.nothing": "Nothing to rename at the caret.",
    "pg.tabs.aria": "Project files",
    "pg.tabs.add.title": "Add a file to the project",
    "pg.tabs.add.invalid": "Name it like vec.rho — the stem is the module name.",
    "pg.tabs.add.exists": "That name is already open.",
    "pg.tabs.main.title": "The root file: its main() runs. Click to move the root.",
    "pg.tabs.close.title": "Remove this file",
    "pg.hint":
      "A program exports <code>main</code>; its return value is the result. Diagnostics update as you type, and nothing runs until you press Run. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> (<kbd>⌘</kbd>+<kbd>Enter</kbd> on macOS) runs the program, typing offers completions automatically, and resting the mouse on a name shows its type. <kbd>F2</kbd> renames the symbol at the caret — every use of it, shadowing included — and <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> formats the program. The Outline panel lists the program's declarations — clicking one places the caret there, and the entry holding the caret stays highlighted.",
    "pg.noscript": "The playground needs JavaScript: the compiler runs in your browser.",
  },

  zh: {
    "landing.title": "rho — 面向 WebAssembly 的静态类型小语言",
    "landing.meta":
      "rho 直接编译为标准 WebAssembly，采用引用计数内存：没有垃圾回收器，没有停顿，模块只有几 KB。现在就在浏览器里试一试。",
    "pg.title": "rho Playground",
    "pg.meta": "在浏览器中编写、运行并分享 rho 程序。编译在本地进行，结果以 WebAssembly 执行。",

    "nav.sections": "页面导航",
    "nav.language": "语言特性",
    "nav.tour": "代码导览",
    "nav.numbers": "基准测试",
    "nav.tooling": "工具链",
    "nav.install": "安装",
    "nav.playground": "Playground",
    "nav.github": "GitHub ↗",

    "lang.switch.aria": "语言",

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
    "langspec.spec": "阅读语言总览 ↗",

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
    "tooling.vscode": "仓库中还附带提供语法高亮与语言服务器客户端的 VS Code 扩展。",

    "install.eyebrow": "开始上手",
    "install.title": "安装",
    "install.lede": "从检出开始构建 rho（需要 Node.js 24 和 pnpm 10），或者先直接试一试：playground 在你的浏览器里运行同一个编译器。",
    "install.playground": "不想碰终端？<a href=\"./playground/\">Playground</a> 在浏览器里运行同一个编译器。",

    "footer.license": "rho · MIT 许可证",
    "footer.links": "项目链接",
    "footer.readme": "README",
    "footer.changelog": "更新日志",
    "footer.overview": "语言总览",

    "card.idle": "在浏览器里编译并运行。",
    "card.compiling": "编译中…",
    "card.detail": "{wasm} wasm · 编译 {compile} · 运行 {run}",
    "card.noMain": "这个程序没有定义 main 函数。",
    "card.runtimeError": "运行时错误：{error}",
    "card.stopped": "已停止：程序未能在 {seconds} 秒内运行结束。",
    "card.noCompile": "程序没有编译通过。",
    "card.compilerError": "无法加载编译器：{error}",
    "common.error": "错误",
    "common.warning": "警告",
    "common.objectsAlive": "{count} 个对象存活",

    "pg.example": "示例程序",
    "pg.file.source": "rho 源码",
    "pg.file.edited": "编辑过的程序",
    "pg.file.shared": "分享的程序",
    "pg.format": "格式化",
    "pg.format.title": "格式化程序（Alt+Shift+F）",
    "pg.rename": "重命名",
    "pg.rename.title": "重命名光标处的符号（F2）",
    "pg.download": "下载 .wasm",
    "pg.run": "运行",
    "pg.running": "运行中…",
    "pg.stdin": "程序输入（stdin）",
    "pg.status.loading": "正在加载编译器…",
    "pg.status.ready": "rho {version} · 编译器就绪，页面启动后 {ms}",
    "pg.panel.outline": "大纲",
    "pg.panel.exports": "导出",
    "pg.panel.result": "结果",
    "pg.panel.diagnostics": "诊断",
    "pg.panel.module": "模块",
    "pg.panel.share": "分享",
    "pg.exports.empty":
      "这个程序没有导出函数。顶层的 pub fn（标量参数）会出现在这里，可以从 JavaScript 调用。",
    "pg.exports.arg": "{type} 参数值",
    "pg.module.idle": "运行后显示编译产物的大小。",
    "pg.module.size": "{bytes}，共 {count} 个段",
    "pg.result.idle": "按下 Run 编译并执行。",
    "pg.result.noDiagnostics": "没有诊断信息。",
    "pg.result.noMain": "这个程序没有定义 main 函数。",
    "pg.result.runtimeError": "运行时错误：{error}",
    "pg.result.stopped": "已停止：程序未能在 {seconds} 秒内运行结束。",
    "pg.result.noCompile": "程序没有编译通过。",
    "pg.result.seeDiagnostics": "程序没有编译通过，详见诊断信息。",
    "pg.result.compilerError": "无法加载编译器：{error}",
    "pg.result.detail": "{wasm} wasm · 编译 {compile} · 运行 {run} · {alive}",
    "pg.diag.title": "在编辑器中定位",
    "pg.outline.empty": "没有声明。",
    "pg.share.link": "分享本程序的链接",
    "pg.share.copy": "复制",
    "pg.share.copied": "已复制",
    "pg.share.manual": "已全选，请手动复制",
    "pg.format.done": "已经是格式化好的了。",
    "pg.format.refused": "保持原样：程序无法解析，或者有注释必须移动才能格式化。",
    "pg.rename.aria": "重命名符号",
    "pg.rename.name.aria": "新名称",
    "pg.rename.nothing": "光标处没有可重命名的符号。",
    "pg.tabs.aria": "项目文件",
    "pg.tabs.add.title": "向项目添加一个文件",
    "pg.tabs.add.invalid": "请像 vec.rho 这样命名——主干就是模块名。",
    "pg.tabs.add.exists": "这个名字已经打开了。",
    "pg.tabs.main.title": "根文件：main() 在这里运行。点击移动根。",
    "pg.tabs.close.title": "移除这个文件",
    "pg.hint":
      "程序导出 <code>main</code>，其返回值就是结果。诊断信息随输入即时更新；按下 Run 之前什么都不会运行。<kbd>Ctrl</kbd>+<kbd>Enter</kbd>（macOS 上是 <kbd>⌘</kbd>+<kbd>Enter</kbd>）运行程序，输入时自动弹出补全，鼠标停在名字上可以看到它的类型。<kbd>F2</kbd> 重命名光标处的符号——所有使用处一起改，遮蔽也不会放过；<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> 格式化程序。大纲面板列出程序里的声明——点一下就把光标移过去，光标所在的那一项会保持高亮。多个文件可以共享一个项目：添加一个标签页，<code>import \"name.rho\";</code> 引入它，Run 会把它们编译到一起——标记为 <em>main</em> 的文件拥有 <code>main()</code>。",
    "pg.noscript": "Playground 需要 JavaScript：编译器就运行在你的浏览器里。",
  },
};

/** The languages whose keys must (and will) match exactly. */
export const LANG_IDS: ReadonlyArray<Lang> = ["en", "zh"];

let current: Lang = "en";

/** The language to start with: the saved choice, else the browser language. */
export function initialLang(storage: Pick<Storage, "getItem"> | undefined = undefined): Lang {
  const saved = readSaved(storage);
  if (saved !== undefined) return saved;
  const nav =
    typeof navigator === "undefined" ? undefined : (navigator as { language?: string }).language;
  return nav !== undefined && nav.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function readSaved(storage: Pick<Storage, "getItem"> | undefined): Lang | undefined {
  try {
    const saved = (storage ?? window.localStorage).getItem(LANG_STORAGE_KEY);
    return saved === "en" || saved === "zh" ? saved : undefined;
  } catch {
    return undefined; // storage may be unavailable (private mode, sandboxed frame)
  }
}

/** The language the page is currently showing. */
export function currentLang(): Lang {
  return current;
}

/** One string, in the current language. Unknown keys fall back to English. */
export function t(key: string, lang: Lang = current): string {
  return STRINGS[lang][key] ?? STRINGS.en[key] ?? key;
}

/** One string with `{name}` placeholders filled in. */
export function tf(
  key: string,
  args: Record<string, string | number> = {},
  lang: Lang = current,
): string {
  return t(key, lang).replace(/\{(\w+)\}/g, (match, name: string) =>
    name in args ? String(args[name]) : match,
  );
}

const langChangeListeners = new Set<(lang: Lang) => void>();

/** Register a callback that re-renders the page's dynamic strings. */
export function onLangChange(listener: (lang: Lang) => void): () => void {
  langChangeListeners.add(listener);
  return () => langChangeListeners.delete(listener);
}

/**
 * Swap the whole page's copy for `lang`: the `data-i18n` elements (textContent),
 * the `data-i18n-html` elements (innerHTML, for copy that embeds <code> and
 * <kbd> markup), the `data-i18n-attr` attributes ("attr:key;attr2:key2"), and
 * `<html lang>` itself. The page's own dynamic strings re-render through
 * `onLangChange` listeners.
 */
export function applyLang(lang: Lang, doc: Document = document): void {
  current = lang;
  const root = doc.documentElement;
  root.dataset["lang"] = lang;
  root.lang = HTML_LANG[lang];
  // The page module is running: the switch and the dynamic re-renders are
  // wired from here on. Tests wait for this before clicking the switch.
  root.dataset["i18nReady"] = "true";

  for (const node of root.querySelectorAll<HTMLElement>("[data-i18n]")) {
    node.textContent = t(node.dataset["i18n"] ?? "", lang);
  }
  for (const node of root.querySelectorAll<HTMLElement>("[data-i18n-html]")) {
    node.innerHTML = t(node.dataset["i18nHtml"] ?? "", lang);
  }
  for (const node of root.querySelectorAll<HTMLElement>("[data-i18n-attr]")) {
    for (const pair of (node.dataset["i18nAttr"] ?? "").split(";")) {
      const separator = pair.indexOf(":");
      if (separator <= 0) continue;
      const attribute = pair.slice(0, separator).trim();
      const key = pair.slice(separator + 1).trim();
      if (attribute !== "" && key !== "") node.setAttribute(attribute, t(key, lang));
    }
  }
  for (const listener of langChangeListeners) listener(lang);
}

/** Apply `lang` and remember it for the next visit. */
export function setLang(lang: Lang, storage: Storage | undefined = undefined): void {
  try {
    (storage ?? window.localStorage).setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Without storage the choice still applies, just for this page view.
  }
  applyLang(lang);
}

/**
 * Wire the language switch: every `.lang-btn` with `data-lang-choice` applies
 * its language, and the buttons reflect which one is active.
 */
export function initLangSwitch(doc: Document = document): void {
  const buttons = [...doc.querySelectorAll<HTMLButtonElement>(".lang-btn[data-lang-choice]")];
  const syncButtons = (lang: Lang): void => {
    for (const button of buttons) {
      button.setAttribute("aria-pressed", button.dataset["langChoice"] === lang ? "true" : "false");
    }
  };
  syncButtons(current);
  onLangChange(syncButtons);
  for (const button of buttons) {
    button.addEventListener("click", () => {
      const choice = button.dataset["langChoice"];
      if (choice === "en" || choice === "zh") setLang(choice);
    });
  }
}
