/**
 * The migration page's own copy (English + Simplified Chinese): the three
 * origin guides' heads, concept-table note cells and trap lists. The
 * tables' code cells are spellings and stay as written; every prose cell
 * carries a key here.
 */

import type { Copy } from "./i18n.js";

export const MIGRATION_COPY: Copy = {
  en: {
    "migration.title": "rho — the migration guides",
    "migration.meta":
      "The rho migration guides: from TypeScript, from Rust, from AssemblyScript — a concept table, the traps in both directions, and one ported example each, the rho half compiling and running in your browser.",
    "migration.eyebrow": "Migrating",
    "migration.head": "Arriving from <em>another language</em>",
    "migration.lede":
      "Three guides for the three origins rho meets most: TypeScript, Rust and AssemblyScript. Each one carries a concept table — the source concept, its rho spelling, the difference in one clause — the traps in both directions, and one ported example whose rho half compiles and runs right here.",
    "migration.th.difference": "The difference",

    "migration.start.title": "Before you port",
    "migration.start.body":
      "Every port answers the same three questions, whatever the origin: where the memory lives, where the failures live, and where the boundary sits. rho's answers are fixed — reference counting frees every object the moment its last reference drops, <code>Option</code> and <code>Result</code> carry absence and failure in the return type, and the boundary is the generated glue — so the porting work is mostly finding the old answers in your code and naming them rho's way.",
    "migration.start.th.question": "The question",
    "migration.start.th.rho": "rho's answer",
    "migration.start.q1": "Where does memory live?",
    "migration.start.a1": "in the object, freed by reference counting — no GC, no arena, no borrow checker",
    "migration.start.q2": "Where do failures live?",
    "migration.start.a2": "in the return type: Option[T] for absence, Result[T, E] for everything that can refuse",
    "migration.start.q3": "Where does the boundary sit?",
    "migration.start.a3": "at the generated glue — the root file's pub fns, typed, range-checked",

    "migration.after.title": "After the port",
    "migration.after.body":
      "The same loop finishes every port: <code>rho fmt</code> puts the file in canonical form, a <code>std/test</code> suite holds the ported logic to the original's answers, the run ends at zero live objects (the leak check every card on this site passes), and <code>rho build --web</code> hands the result to the host — the interop page shows the glue, the declarations and the boundary calls it generates.",

    "migration.ts.title": "From TypeScript",
    "migration.ts.body":
      "The big shift is that every maybe becomes a type: no <code>null</code>, no <code>undefined</code>, no <code>throw</code> — an absence is <code>Option[T]</code>, a failure is <code>Result[T, E]</code>, and the compiler refuses both to be ignored. The second shift is that <code>number</code> is four types, and integers are exact at their width.",
    "migration.ts.traps-head": "The traps, in both directions:",
    "migration.ts.src-name": "order.ts — the shape being ported",
    "migration.ts.row.number": "one type becomes four; integer math is exact at its width",
    "migration.ts.row.null": "absence is a typed value, not a second truthiness",
    "migration.ts.row.throw": "failure is a return value the caller cannot skip",
    "migration.ts.row.interface": "nominal: nothing satisfies a shape silently",
    "migration.ts.row.class": "fields in the struct, methods in the impl block",
    "migration.ts.row.collections": "element types exact; keys hash structurally",
    "migration.ts.row.string": "len() is bytes; positions are scalar values",
    "migration.ts.row.union": "closed sums, exhaustively matched",
    "migration.ts.row.generics": "square brackets; monomorphized into wasm, not erased at run time",
    "migration.ts.row.async": "the module is synchronous; the host schedules around it",
    "migration.ts.trap1":
      "Truthiness does not exist: <code>if (list)</code> compiles in TypeScript and is refused here — <code>if</code> takes a <code>bool</code>, and <code>list.len() &gt; 0</code> is the spelling.",
    "migration.ts.trap2":
      "<code>+</code> never mixes types: <code>\"1\" + 1</code> is a compile error, <code>as</code> is the only conversion, and it widens only where nothing is lost.",
    "migration.ts.trap3":
      "Every binding is single-assignment until <code>let mut</code> — including through methods; the write through a plain <code>let</code> is E0216 naming the declaration to change.",
    "migration.ts.trap4":
      "Closures capture by value: two closures share nothing unless the program hands both the same object — no implicit shared state, no <code>this</code>.",
    "migration.ts.trap5":
      "No <code>any</code>, no <code>as unknown</code>: the escape hatches are compile errors; generics and traits carry the abstraction instead.",
    "migration.ts.trap6":
      "Calling rho from TypeScript: an <code>i64</code> result is a <code>bigint</code>, the glue validates every parameter's range and refuses with a <code>TypeError</code> naming it — the interop page runs the real boundary.",

    "migration.rust.title": "From Rust",
    "migration.rust.body":
      "The vocabulary ports almost one to one — <code>Option</code>, <code>Result</code>, <code>match</code> with guards, traits, generics, <code>impl</code> blocks, even <code>?</code>. What changes is the memory story: no borrow checker, no lifetimes, no <code>Rc</code> — every reference owns its object, reference counting frees it, and aliasing is ordinary.",
    "migration.rust.traps-head": "The traps, in both directions:",
    "migration.rust.src-name": "shapes.rs — the shape being ported",
    "migration.rust.row.option": "the same names, the same shapes, the same exhaustive match",
    "migration.rust.row.question": "the bridge crosses the operator the same way",
    "migration.rust.row.vec": "growable, len(), push, pop",
    "migration.rust.row.string": "one owned UTF-8 type; a view is a Slice",
    "migration.rust.row.hashmap": "structural keys; a composite key is deep-copied in",
    "migration.rust.row.smartptr": "every reference owns; the count frees; a back edge is weak[T]",
    "migration.rust.row.lifetimes": "no borrow checker, no annotations; slices are views bounded by scope instead",
    "migration.rust.row.self": "the receiver names its own mutability, checked at the binding",
    "migration.rust.row.derive": "Show, Eq, Hash, ToJson, FromJson are synthesized when first used",
    "migration.rust.row.panic": "a located trap — file, line, column — no unwinding",
    "migration.rust.row.manifest": "the manifest names the entry and the dependencies",
    "migration.rust.trap1":
      "There are no moves: passing a struct to a function leaves your binding alive and usable — aliasing is ordinary, and shared mutation is the owner's <code>let mut</code>, not a cell type.",
    "migration.rust.trap2":
      "A graph with back edges takes one <code>weak[T]</code> on the reverse direction, not a smart-pointer kit — and a cycle both ends strong is a leak the tooling names (the FAQ has the card).",
    "migration.rust.trap3":
      "for-in walks a snapshot (an <code>Array</code>) or the table's own slots (a <code>Map</code>); a map that changes under a live loop is a located trap — the runtime's rule, not a borrow error.",
    "migration.rust.trap4":
      "<code>as</code> follows the wasm conversion rules: float→int saturates, int→float rounds, int→int truncates — worth reading before porting bit tricks or narrowing casts.",
    "migration.rust.trap5":
      "No <code>Iterator</code> trait to implement: <code>for</code> walks collections natively, and <code>std/iter</code> carries <code>map</code>/<code>filter</code>/<code>take</code> for when a pipeline reads better.",
    "migration.rust.trap6":
      "<code>.</code> replaces <code>::</code> everywhere — modules, enum variants, type statics (<code>vector.Color.Red(v)</code>, <code>f64.fromBits(b)</code>); the double colon is refused at the lexer, E0010. The built-in <code>Option</code>/<code>Result</code> constructors even spell bare — <code>Some(x)</code>, <code>Ok(v)</code> — resolving by the expected type.",

    "migration.as.title": "From AssemblyScript",
    "migration.as.body":
      "The closest origin — the wasm target, the i32/f64 flavor, the explicit conversions. The differences are the runtime and the strings: rho's reference counting is always on (no <code>--runtime</code> choice), every free is deterministic, and a string is UTF-8 bytes, not UTF-16 units.",
    "migration.as.traps-head": "The traps, in both directions:",
    "migration.as.src-name": "buffers.ts — the shape being ported",
    "migration.as.row.runtime": "RC always on; every free deterministic; every run leak-checked",
    "migration.as.row.null": "the empty case lives in the type, with its methods",
    "migration.as.row.staticarray": "fixed length, stored inline, copied by value",
    "migration.as.row.array": "growable and reference-counted, not GC-aged",
    "migration.as.row.uint8array": "the growable byte buffer; for b in bytes yields byte",
    "migration.as.row.unmanaged": "no RC traffic, copied field-wise, returnable by value",
    "migration.as.row.ints": "byte masks to 8 bits; lengths are i32; every op masks byte",
    "migration.as.row.string": "len() is bytes; a UTF-16 view is an explicit std/text conversion",
    "migration.as.row.export": "the root file's pub fns export to the host",
    "migration.as.row.abort": "a located trap record — file, line, column — not a message",
    "migration.as.trap1":
      "Strings change width: AS's <code>.length</code> counts UTF-16 code units; rho's <code>len()</code> counts UTF-8 bytes and <code>charsCount()</code> counts scalars — every index expression needs re-deriving.",
    "migration.as.trap2":
      "The runtime is not a flag: <code>@unmanaged</code> habits move to <code>value struct</code>, and two objects holding each other strongly leak — the back edge is <code>weak[T]</code>.",
    "migration.as.trap3":
      "No raw pointers, no <code>memory.allocate</code>: bytes live in <code>Bytes</code>, windows over memory in <code>Slice[T]</code>; the host boundary is typed <code>pub fn</code>s and externs, not offsets.",
    "migration.as.trap4":
      "Release builds wrap like wrapt; a debug build (<code>debug = true</code>) traps on <code>+</code>/<code>-</code>/<code>*</code> overflow with the line named — build with it on while porting numeric code.",
    "migration.as.trap5":
      "AS's status codes (-1, 0) become typed returns: the caller's <code>if (r &lt; 0)</code> becomes a <code>match</code>, or <code>unwrapOr</code> when the fallback is real.",
  },

  zh: {
    "migration.title": "rho — 迁移指南",
    "migration.meta":
      "rho 迁移指南：从 TypeScript、从 Rust、从 AssemblyScript——一张概念对照表、双向的陷阱、每个来源一个移植示例，rho 那一半就在你的浏览器里编译运行。",
    "migration.eyebrow": "迁移",
    "migration.head": "从<em>另一门语言</em>而来",
    "migration.lede":
      "三份指南，写给 rho 最常遇到的三类来客：TypeScript、Rust、AssemblyScript。每份都带一张概念对照表——源语言的概念、它的 rho 写法、一句话的差异——双向的陷阱，以及一个移植示例，rho 那一半当场编译运行。",
    "migration.th.difference": "差异",

    "migration.start.title": "移植之前",
    "migration.start.body":
      "无论来自哪里，每次移植都要回答同样三个问题：内存住在哪里、失败住在哪里、边界放在哪里。rho 的答案是固定的——引用计数在最后一个引用落下的那一刻释放对象，<code>Option</code> 与 <code>Result</code> 在返回类型里承载缺席与失败，边界是生成的胶水代码——所以移植的工作大多是在你的代码里找到旧的答案，改用 rho 的说法。",
    "migration.start.th.question": "问题",
    "migration.start.th.rho": "rho 的回答",
    "migration.start.q1": "内存住在哪里？",
    "migration.start.a1": "在对象里，由引用计数释放——没有 GC，没有 arena，没有借用检查器",
    "migration.start.q2": "失败住在哪里？",
    "migration.start.a2": "在返回类型里：缺席用 Option[T]，一切可能拒绝的用 Result[T, E]",
    "migration.start.q3": "边界放在哪里？",
    "migration.start.a3": "在生成的胶水代码上——根文件里的 pub fn，带类型、带范围校验",

    "migration.after.title": "移植之后",
    "migration.after.body":
      "每场移植都由同一个循环收尾：<code>rho fmt</code> 把文件摆成规范形状，一个 <code>std/test</code> 套件把移植后的逻辑钉在原程序的答案上，运行以零个存活对象结束（本站每张卡片都通过的泄漏检查），最后 <code>rho build --web</code> 把成果交给宿主——互通页展示它生成的胶水代码、声明与边界调用。",

    "migration.ts.title": "从 TypeScript",
    "migration.ts.body":
      "最大的转变是一切可空之物都成了类型：没有 <code>null</code>，没有 <code>undefined</code>，没有 <code>throw</code>——缺席是 <code>Option[T]</code>，失败是 <code>Result[T, E]</code>，编译器拒绝你对两者视而不见。第二个转变是 <code>number</code> 变成四个类型，整数在其宽度内精确。",
    "migration.ts.traps-head": "陷阱，双向都有：",
    "migration.ts.src-name": "order.ts — 被移植的形状",
    "migration.ts.row.number": "一个类型变四个；整数运算在其宽度内精确",
    "migration.ts.row.null": "缺席是带类型的值，不是第二种真值",
    "migration.ts.row.throw": "失败是一个调用方无法视而不见的返回值",
    "migration.ts.row.interface": "名义的：没有任何东西默默满足一个形状",
    "migration.ts.row.class": "字段在结构体里，方法在 impl 块里",
    "migration.ts.row.collections": "元素类型精确；键按结构哈希",
    "migration.ts.row.string": "len() 数字节；位置按标量值",
    "migration.ts.row.union": "封闭的和类型，穷尽匹配",
    "migration.ts.row.generics": "方括号；单体化进 wasm，不在运行时擦除",
    "migration.ts.row.async": "模块是同步的；调度由宿主在它之外安排",
    "migration.ts.trap1":
      "真值判断不存在：<code>if (list)</code> 在 TypeScript 里能编译，在这里被拒绝——<code>if</code> 只收 <code>bool</code>，<code>list.len() &gt; 0</code> 才是写法。",
    "migration.ts.trap2":
      "<code>+</code> 从不混合类型：<code>\"1\" + 1</code> 是编译错误，<code>as</code> 是唯一的转换，而且只在毫无损失时拓宽。",
    "migration.ts.trap3":
      "每个绑定在 <code>let mut</code> 之前都是单赋值——穿过方法也一样；穿过 plain <code>let</code> 的写入是 E0216，点名要改的声明。",
    "migration.ts.trap4":
      "闭包按值捕获：两个闭包之间不共享任何东西，除非程序把同一个对象递给双方——没有隐式共享状态，没有 <code>this</code>。",
    "migration.ts.trap5":
      "没有 <code>any</code>，没有 <code>as unknown</code>：那些逃生门就是编译错误；抽象由泛型与 trait 承担。",
    "migration.ts.trap6":
      "从 TypeScript 调 rho：<code>i64</code> 的结果是 <code>bigint</code>，胶水代码校验每个参数的范围并以 <code>TypeError</code> 拒绝——互通页运行的是真实边界。",

    "migration.rust.title": "从 Rust",
    "migration.rust.body":
      "词汇表几乎一一对应——<code>Option</code>、<code>Result</code>、带守卫的 <code>match</code>、trait、泛型、<code>impl</code> 块，连 <code>?</code> 也是。变的是内存的故事：没有借用检查器，没有生命周期，没有 <code>Rc</code>——每个引用都拥有自己的对象，引用计数释放它，别名是家常便饭。",
    "migration.rust.traps-head": "陷阱，双向都有：",
    "migration.rust.src-name": "shapes.rs — 被移植的形状",
    "migration.rust.row.option": "同样的名字，同样的形状，同样穷尽的 match",
    "migration.rust.row.question": "桥接跨过这个操作符的方式也相同",
    "migration.rust.row.vec": "可增长，len()、push、pop",
    "migration.rust.row.string": "一个持有的 UTF-8 类型；视图是 Slice",
    "migration.rust.row.hashmap": "结构化键；复合键深拷贝入表",
    "migration.rust.row.smartptr": "每个引用都拥有；计数负责释放；回边用 weak[T]",
    "migration.rust.row.lifetimes": "没有借用检查器，没有标注；切片是受作用域约束的视图",
    "migration.rust.row.self": "接收者自己声明可变性，在绑定处检查",
    "migration.rust.row.derive": "Show、Eq、Hash、ToJson、FromJson 在首次使用时合成",
    "migration.rust.row.panic": "带位置的陷阱——文件、行、列——没有展开",
    "migration.rust.row.manifest": "清单写明入口与依赖",
    "migration.rust.trap1":
      "没有移动：把结构体传给函数，你的绑定依然活着、依然可用——别名是家常便饭，共享可变是所有者的 <code>let mut</code>，不是什么 cell 类型。",
    "migration.rust.trap2":
      "带回边的图只需在反方向放一个 <code>weak[T]</code>，不需要智能指针全家桶——两端都强的循环就是泄漏，工具会点名（FAQ 里有那张卡片）。",
    "migration.rust.trap3":
      "for-in 走的是快照（<code>Array</code>）或表自己的槽位（<code>Map</code>）；循环还活着时改动 map 是一个带位置的陷阱——这是运行时的规则，不是借用错误。",
    "migration.rust.trap4":
      "<code>as</code> 遵循 wasm 的转换规则：浮点转整数饱和、整数转浮点舍入、整数转整数截断——移植位技巧或窄化转换之前值得读一遍。",
    "migration.rust.trap5":
      "没有要实现的 <code>Iterator</code> trait：<code>for</code> 原生遍历集合，需要管道式写法时 <code>std/iter</code> 提供 <code>map</code>/<code>filter</code>/<code>take</code>。",
    "migration.rust.trap6":
      "<code>.</code> 到处取代 <code>::</code>——模块、枚举变体、类型静态（<code>vector.Color.Red(v)</code>、<code>f64.fromBits(b)</code>）；双冒号在词法层就被拒绝，E0010。内置的 <code>Option</code>/<code>Result</code> 构造子甚至写裸形式——<code>Some(x)</code>、<code>Ok(v)</code>——按位点期望的类型解析。",

    "migration.as.title": "从 AssemblyScript",
    "migration.as.body":
      "最近的来客——同样的 wasm 目标、i32/f64 的味道、显式的转换。差异在运行时和字符串：rho 的引用计数永远开着（没有 <code>--runtime</code> 可选），每次释放都是确定的，而字符串是 UTF-8 字节，不是 UTF-16 单元。",
    "migration.as.traps-head": "陷阱，双向都有：",
    "migration.as.src-name": "buffers.ts — 被移植的形状",
    "migration.as.row.runtime": "RC 永远开着；每次释放都确定；每次运行都被泄漏检查盯住",
    "migration.as.row.null": "空的情形活在类型里，带着自己的方法",
    "migration.as.row.staticarray": "定长、内联存储、按值拷贝",
    "migration.as.row.array": "可增长、引用计数，不是 GC 分代",
    "migration.as.row.uint8array": "可增长的字节缓冲；for b in bytes 产出 byte",
    "migration.as.row.unmanaged": "没有 RC 流量、按字段拷贝、可按值返回",
    "migration.as.row.ints": "byte 掩到 8 位；长度是 i32；每次运算都掩 byte",
    "migration.as.row.string": "len() 数字节；UTF-16 视图是 std/text 的显式转换",
    "migration.as.row.export": "根文件里的 pub fn 导出给宿主",
    "migration.as.row.abort": "带位置的陷阱记录——文件、行、列——不是一条消息",
    "migration.as.trap1":
      "字符串换了宽度：AS 的 <code>.length</code> 数 UTF-16 码元；rho 的 <code>len()</code> 数 UTF-8 字节，<code>charsCount()</code> 数标量——每个下标表达式都得重新推导。",
    "migration.as.trap2":
      "运行时不是一个开关：<code>@unmanaged</code> 的习惯搬进 <code>value struct</code>；两个互持强引用的对象会泄漏——回边用 <code>weak[T]</code>。",
    "migration.as.trap3":
      "没有裸指针，没有 <code>memory.allocate</code>：字节活在 <code>Bytes</code> 里，内存上的窗口是 <code>Slice[T]</code>；宿主边界是带类型的 <code>pub fn</code> 与 extern，不是偏移量。",
    "migration.as.trap4":
      "release 构建像 wrapt 一样回绕；debug 构建（<code>debug = true</code>）会在 <code>+</code>/<code>-</code>/<code>*</code> 溢出处陷阱并报出行号——移植数值代码时把它开着。",
    "migration.as.trap5":
      "AS 的状态码（-1、0）变成带类型的返回：调用方的 <code>if (r &lt; 0)</code> 变成 <code>match</code>，或在前途真实时用 <code>unwrapOr</code>。",
  },
};
