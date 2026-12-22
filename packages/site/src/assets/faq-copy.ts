/**
 * The FAQ page's own copy (English + Simplified Chinese). One entry per
 * trap, each answered with a runnable card: the prose names the law and
 * the workaround, the card's pinned run proves the behavior.
 */

import type { Copy } from "./i18n.js";

export const FAQ_COPY: Copy = {
  en: {
    "faq.title": "rho — the FAQ",
    "faq.meta":
      "The rho FAQ: the traps written down, each with a runnable card — the .2 format rounding the binary value, len() counting bytes, charAt's linear cost, Map iteration order, reference cycles and weak, i64 as bigint at the boundary, Array.new's capacity form, and the mut law.",
    "faq.eyebrow": "The FAQ",
    "faq.head": "The traps, <em>each one runnable</em>",
    "faq.lede":
      "The corners of rho that surprise a reader arriving from another language — every trap stated as a question, answered with a program that compiles and runs right here, its result pinned like every card on the site.",

    "faq.fmt.title": "Why does ${x:.2} print 2.67 for 2.675?",
    "faq.fmt.body":
      "Because <code>2.675</code> is not the decimal you wrote. An <code>f64</code> stores the nearest binary fraction — 2.67499999999999982… — and the format spec rounds <em>that</em> value half away from zero, honestly, to <code>2.67</code>. Nothing in the pipeline looks at the decimal spelling: the literal, the arithmetic and the formatter all see the same double, so the rounding is deterministic and reproducible — just not the schoolbook answer. Where cents matter, do the money math in integers (or spell the rounding you want by hand).",

    "faq.len.title": "Why does len() disagree with the character count?",
    "faq.len.body":
      "<code>string.len()</code> counts <strong>bytes</strong> — the UTF-8 encoding's length — while <code>string.charsCount()</code> counts Unicode scalar values. <code>\"héllo 🦀\"</code> is 11 bytes and 7 scalars: <code>é</code> encodes as two bytes, <code>🦀</code> as four. The string itself carries no UTF-16 view — it is bytes on the wire and scalars when walked (a UTF-16 shape exists only as std/text's explicit conversion) — so pick the count the question actually asks: storage sizes with <code>len()</code>, text positions with <code>charsCount()</code>, characters with <code>for c in s</code>.",

    "faq.charat.title": "Why is charAt(i) O(n)?",
    "faq.charat.body":
      "A string indexes by nothing — the bytes are UTF-8, variable-width — so <code>s.charAt(i)</code> decodes from the <em>start</em> and walks to the i-th scalar: correct everywhere, and the cost grows with i. A loop that calls <code>charAt</code> for every position is quadratic over the string's length. The flat spellings stay linear: <code>for c in s</code> and <code>s.chars()</code> make one pass. Reach for <code>charAt</code> at a single known position — for a walk, use the walk.",

    "faq.map.title": "In what order does a Map iterate?",
    "faq.map.body":
      "In <em>some</em> order: <code>Map</code> and <code>Set</code> are hash-based, the iteration order is deterministic within one toolchain version and a contract with nobody across versions — the card below prints this build's order so you can see it is no order anyone spelled; never write a program around it. Where the order is the meaning, <code>std/omap</code> is the ordered map: keys live under a comparison you give, and every walk — <code>omapPairs</code>, <code>omapKeys</code>, <code>omapAt</code> — answers that order, with <code>lowerBound</code>, neighbors and the unordered table's sorted reads (<code>sortedKeys</code>/<code>sortedEntries</code>) on top.",

    "faq.cycles.title": "Why does a reference cycle leak — and how do I break it?",
    "faq.cycles.body":
      "Objects free the moment their last strong reference drops — so two objects holding each other strongly never reach zero, and the cycle survives to the exit, where the leak check catches it: <code>rho run</code> and <code>rho test</code> fail by default when objects are still alive (<code>--leak-report</code> prints the same per-type histogram with the allocation sites on demand). The fix is one <code>Weak[T]</code> edge: the field rides <code>Option[Weak[T]]</code>, stores <code>Some(Weak.new(x))</code>, reads back through <code>.upgrade()</code> as an <code>Option</code>. The compile-time voice is the W0206 lint: two structs whose every connecting field is strong get named, with the weak spelling as the fix.",

    "faq.i64.title": "What does an i64 look like from JavaScript?",
    "faq.i64.body":
      "A <code>bigint</code>. At the rho_abi boundary an <code>i64</code> parameter accepts a plain number when it is a safe integer (the glue converts) or a <code>bigint</code> spelled directly, and an <code>i64</code> <em>result</em> always comes back a <code>bigint</code> — because JavaScript's <code>number</code> cannot carry the range exactly. Inside rho the width is exact everywhere: the card computes fib(79) = 14472334024676221, digits past <code>Number.MAX_SAFE_INTEGER</code>, and holds it against the literal. The interop page pins the boundary calls themselves.",

    "faq.array.title": "Why is Array.new(4) empty?",
    "faq.array.body":
      "<code>Array.new(n)</code> is the <em>capacity</em> form: it reserves room for n elements and answers length 0 — push grows into the room without reallocating. The <em>fill</em> form takes the value: <code>Array.new(n, v)</code> answers length n with every slot holding v. The distinction matters at every read: after <code>Array.new(4)</code>, index 0 is still out of bounds; after <code>Array.new(4, 0)</code> it is a legal 0. The element type comes from the binding's annotation (<code>let xs: Array[i32] = Array.new(4)</code>) or explicit type arguments (<code>Array.new[i32](4)</code>) — nothing defaults silently. (The fill value refuses a mutable reference type — every slot would alias one object — and names the tabulate spelling as the fix.)",

    "faq.mut.title": "When does a binding need mut?",
    "faq.mut.body":
      "Every write <em>through a binding</em> — assignment, compound assignment, or a mutating method call — needs a mutable root: the binding is spelled <code>let mut</code>. A plain <code>let</code> binding that receives a write is refused with E0218 naming the fix (change its declaration). The receiver of a <code>mut self</code> method must be exactly that: a <code>let mut</code> binding, or a field chain over one. Reads stay legal through anything — immutability binds the name, not the object graph behind it.",
  },

  zh: {
    "faq.title": "rho — 常见问题",
    "faq.meta":
      "rho 常见问题：把陷阱一一写明，每条都配一张可运行的卡片——.2 格式按二进制值舍入、len() 数的是字节、charAt 的线性代价、Map 迭代顺序、引用循环与 weak、边界上的 i64 是 bigint、Array.new 的容量形式，以及 mut 之律。",
    "faq.eyebrow": "常见问题",
    "faq.head": "陷阱，<em>每条都能运行</em>",
    "faq.lede":
      "rho 里最容易让别的语言来的读者吃亏的角落——每个陷阱都作为一个问题提出，用一个当场编译运行的程序回答，结果和站上的每张卡片一样被钉死。",

    "faq.fmt.title": "为什么 ${x:.2} 对 2.675 打印出 2.67？",
    "faq.fmt.body":
      "因为你写的 <code>2.675</code> 不是它存储的那个数。<code>f64</code> 存的是最近的二进制分数——2.67499999999999982…——格式说明对<em>那个</em>值按零舍入（half away from zero），老老实实地给出 <code>2.67</code>。流水线里没有任何一步去看十进制写法：字面量、算术和格式化器看到的是同一个双精度数，所以舍入是确定、可复现的——只是不合小学算术。分 位要紧的场合，用整数做钱的算术（或者亲手写明你要的舍入）。",

    "faq.len.title": "为什么 len() 和字符数对不上？",
    "faq.len.body":
      "<code>string.len()</code> 数的是<strong>字节</strong>——UTF-8 编码的长度——而 <code>string.charsCount()</code> 数的是 Unicode 标量值。<code>\"héllo 🦀\"</code> 是 11 个字节、7 个标量：<code>é</code> 编成两个字节，<code>🦀</code> 编成四个。字符串本身没有 UTF-16 视图——在线上是字节、走读时是标量（UTF-16 形状只作为 std/text 的显式转换存在）——所以选问题真正问的那个数：存储大小用 <code>len()</code>，文本位置用 <code>charsCount()</code>，字符本身用 <code>for c in s</code>。",

    "faq.charat.title": "为什么 charAt(i) 是 O(n)？",
    "faq.charat.body":
      "字符串不能按下标索引——字节是变宽的 UTF-8——所以 <code>s.charAt(i)</code> 从<em>头</em>开始解码，走到第 i 个标量：处处正确，代价随 i 增长。对每个位置都调 <code>charAt</code> 的循环，代价是字符串长度的平方。平铺的写法保持线性：<code>for c in s</code> 与 <code>s.chars()</code> 都只走一遍。在单个已知位置取字符才找 <code>charAt</code>——要遍历，就用遍历。",

    "faq.map.title": "Map 按什么顺序迭代？",
    "faq.map.body":
      "按<em>某种</em>顺序：<code>Map</code> 与 <code>Set</code> 是哈希实现的，迭代顺序在一个工具链版本内确定，跨版本不对任何人作保——下面的卡片打印的是本构建的顺序，让你亲眼看到它并非任何人写下的顺序；绝不要把程序押在它上面。顺序本身有意义时，<code>std/omap</code> 才是有序映射：键活在你给定的比较之下，每次遍历——<code>omapPairs</code>、<code>omapKeys</code>、<code>omapAt</code>——都按那个顺序作答，还有 <code>lowerBound</code>、邻居查询，以及无序表的有序读取（<code>sortedKeys</code>／<code>sortedEntries</code>）。",

    "faq.cycles.title": "引用循环为什么会泄漏——又该怎么断开？",
    "faq.cycles.body":
      "对象在最后一个强引用落下的那一刻释放——两个互持强引用的对象永远到不了零，循环活到程序退出，而退出检查就在那里等着：<code>rho run</code> 和 <code>rho test</code> 默认会在仍有对象存活时判为失败（<code>--leak-report</code> 按需打印同样的按类型分桶直方图，带分配位置）。修法是让一条边变 <code>Weak[T]</code>：字段用 <code>Option[Weak[T]]</code>，存入 <code>Some(Weak.new(x))</code>，经 <code>.upgrade()</code> 以 <code>Option</code> 读回。编译期的声音是 W0206 lint：两个结构体若每条相连字段都是强引用，会被点名，并给出 weak 写法作修法。",

    "faq.i64.title": "从 JavaScript 看，i64 是什么？",
    "faq.i64.body":
      "一个 <code>bigint</code>。在 rho_abi 边界上，<code>i64</code> 参数在安全整数范围内可以直接收普通 number（胶水代码转换），也可以直接写 <code>bigint</code>；而 <code>i64</code> 的<em>结果</em>永远以 <code>bigint</code> 回来——因为 JavaScript 的 <code>number</code> 无法精确承载这个范围。在 rho 内部这个宽度处处精确：卡片算出 fib(79) = 14472334024676221，位数越过 <code>Number.MAX_SAFE_INTEGER</code>，并与字面量对齐。边界调用本身由互通页钉住。",

    "faq.array.title": "为什么 Array.new(4) 是空的？",
    "faq.array.body":
      "<code>Array.new(n)</code> 是<em>容量</em>形式：为 n 个元素留好地方，回答长度 0——push 长进留好的空间里，不重新分配。<em>填充</em>形式多带一个值：<code>Array.new(n, v)</code> 回答长度 n，每格都是 v。区别在每次读取处都要紧：<code>Array.new(4)</code> 之后，下标 0 仍越界；<code>Array.new(4, 0)</code> 之后它就是合法的 0。元素类型来自绑定的注解（<code>let xs: Array[i32] = Array.new(4)</code>）或显式类型实参（<code>Array.new[i32](4)</code>）——没有任何东西默默默认。（填充值拒绝可变引用类型——每一格都会别名同一个对象——诊断会点名 tabulate 写法作修法。）",

    "faq.mut.title": "绑定什么时候需要 mut？",
    "faq.mut.body":
      "任何<em>穿过绑定的写入</em>——赋值、复合赋值、可变方法调用——都需要可变根：绑定写成 <code>let mut</code>。plain <code>let</code> 绑定收到写入会被 E0218 拒绝，并点名修法（改它的声明）。<code>mut self</code> 方法的接收者必须正是这样的位置：<code>let mut</code> 绑定，或架在它之上的字段链。读取穿什么都合法——不可变约束的是名字，不是名字背后的对象图。",
  },
};
