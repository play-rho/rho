/**
 * The errors page's own copy (English + Simplified Chinese): errors are
 * values, diagnostics read like this, `rho --explain` answers any code,
 * and the exit statuses are spelled. The diagnostic texts the page shows
 * are the checker's real output, and the code index is generated from the
 * compiler's registry at build time.
 */

import type { Copy } from "./i18n.js";

export const ERRORS_COPY: Copy = {
  en: {
    "page.title": "rho — errors",
    "page.meta":
      "rho's errors: absence is Option, failure is Result, `?` hands the error back; how to read a diagnostic — the message, the NOTE, the suggestion — rho --explain for any code, the full code index, and the exit statuses a run answers.",
    "errors.eyebrow": "Errors",
    "errors.head": "Errors are values, <em>diagnostics read like this</em>",
    "errors.lede":
      "Two halves: the errors your program answers (Option, Result, ?) and the errors the compiler answers (diagnostics, codes, explanations). Both are designed to be read, not decoded.",

    "errors.values.title": "Failure is Result, absence is Option",
    "errors.values.body":
      "A function that can fail answers <code>Result[T, E]</code>; a lookup that can miss answers <code>Option[T]</code>. <code>?</code> hands the failure straight back to the caller — on a <code>Result</code> the error early-returns (through a <code>From</code> impl when the two error types differ), on an <code>Option</code> a <code>None</code> early-returns <code>None</code> — so the happy path stays flat and a <code>match</code> at the top decides what a failure means.",

    "errors.reading.title": "Reading a diagnostic",
    "errors.reading.body":
      "A diagnostic names the file, line and column, shows the offending span under a caret, and — where the checker knows a root cause's second place — attaches a NOTE with its own labeled span. A typo'd name carries a structured suggestion, and every report ends with the code's name and its <code>rho --explain</code> pointer. The texts below are the checker's own output.",
    "errors.reading.card1": "a mismatch, with its NOTE",
    "errors.reading.card2": "a typo, with its suggestion",
    "errors.reading.body2":
      "The language server maps the NOTE to related information, and its quick fixes match on the diagnostic's structured data — never on the message text — so a suggestion survives a wording change and a rename lands where the span names.",
    "errors.index.th.code": "Code",
    "errors.index.th.name": "Name",
    "errors.index.th.summary": "What it covers",

    "errors.explain.title": "rho --explain, and the code index",
    "errors.explain.body":
      "Every diagnostic code has a registry entry: the short name, the phase and family, what the family covers, the rule behind the code, the repair, and a minimal reproducer. <code>rho --explain E0207</code> prints it in the terminal; the table below is the whole index, generated from the same registry this build compiles with. The full page — every code with its reproducer's compiled output — lives in the repository at <a href=\"https://github.com/play-rho/rho/blob/master/docs/errors.md\" rel=\"noopener noreferrer\">docs/errors.md</a>, the same address the checker, the LSP and <code>rho --explain</code> point at.",

    "errors.exits.title": "Exit codes and the leak report",
    "errors.exits.body":
      "<code>rho run</code> exits with the status <code>main()</code> returned, truncated to 0..255 like any POSIX process. A <code>Result</code> main's <code>Err</code> prints one <code>error: … at file:line:col</code> line on stderr and fails the run. And a program whose objects are still alive when <code>main</code> returns fails with exit 1 and a report naming each leaked type and its allocation site — <code>rho test</code> holds a test file to the same standard, and <code>[build] allow-leaks = true</code> opts a build out.",

    "errors.next.title": "Where next",
    "errors.next.body":
      "The <a href=\"../faq/\">FAQ</a> answers the traps each with a runnable card — the reference cycle and its <code>Weak[T]</code> fix among them. The <a href=\"../modules/\">modules</a> page explains what a <code>rho.toml</code> declares; the <a href=\"../guide/\">guide</a>'s errors section runs the file-reading shape end to end.",
  },

  zh: {
    "page.title": "rho — 错误",
    "page.meta":
      "rho 的错误：缺席是 Option，失败是 Result，`?` 把错误递还回去；如何读一条诊断——消息、NOTE、建议——`rho --explain` 解释任意代码，完整的代码索引，以及一次运行会给出的退出状态。",
    "errors.eyebrow": "错误",
    "errors.head": "错误是值，<em>诊断这样读</em>",
    "errors.lede":
      "两半：你的程序给出的错误（Option、Result、?），和编译器给出的错误（诊断、代码、解释）。两者都以「读得懂」为设计目标，不需要解码。",

    "errors.values.title": "失败是 Result，缺席是 Option",
    "errors.values.body":
      "可能失败的函数回答 <code>Result[T, E]</code>；可能落空的查找回答 <code>Option[T]</code>。<code>?</code> 把失败直接递还给调用者——在 <code>Result</code> 上错误提前返回（两个错误类型不同时经过 <code>From</code> 转换），在 <code>Option</code> 上 <code>None</code> 提前返回 <code>None</code>——快乐路径保持平坦，顶部的一个 <code>match</code> 决定失败意味着什么。",

    "errors.reading.title": "读一条诊断",
    "errors.reading.body":
      "一条诊断会给出文件、行与列，在插入符下展示出错的片段；当编译器知道根因的第二处时，还会附上带自己标注片段的 NOTE。拼错的名字带着结构化的建议，每份报告都以代码名和 <code>rho --explain</code> 指针收尾。下面的文本就是检查器自己的输出。",
    "errors.reading.card1": "一次类型不匹配，带着它的 NOTE",
    "errors.reading.card2": "一个拼写错误，带着它的建议",
    "errors.reading.body2":
      "语言服务器会把 NOTE 映射为相关信息，它的快速修复匹配的是诊断的结构化数据——绝不是消息文本——所以措辞变了建议仍在，重命名落在片段点名的地方。",
    "errors.index.th.code": "代码",
    "errors.index.th.name": "短名",
    "errors.index.th.summary": "覆盖什么",

    "errors.explain.title": "rho --explain 与代码索引",
    "errors.explain.body":
      "每个诊断代码在注册表里有一条记录：短名、所处阶段与族、该族覆盖什么、代码背后的规则、修法，以及一个最小复现。<code>rho --explain E0207</code> 在终端把它打印出来；下面的表格是完整索引，由本次构建实际使用的同一注册表生成。整页——每个代码连同其复现的编译输出——在仓库的 <a href=\"https://github.com/play-rho/rho/blob/master/docs/errors.md\" rel=\"noopener noreferrer\">docs/errors.md</a>，这也是检查器、语言服务器和 <code>rho --explain</code> 共同指向的地址。",

    "errors.exits.title": "退出码与泄漏报告",
    "errors.exits.body":
      "<code>rho run</code> 以 <code>main()</code> 返回的状态退出，像任何 POSIX 进程一样截断到 0..255。<code>Result</code> main 的 <code>Err</code> 在 stderr 上打印一行 <code>error: … at file:line:col</code> 并让运行失败。而当 <code>main</code> 返回时仍有对象存活，程序以退出码 1 失败，并给出报告，逐个类型点名泄漏及其分配位置——<code>rho test</code> 对测试文件持同一标准，<code>[build] allow-leaks = true</code> 可为构建显式豁免。",

    "errors.next.title": "接下来",
    "errors.next.body":
      "<a href=\"../faq/\">常见问题</a>用可运行卡片回答每个陷阱——引用环与它的 <code>Weak[T]</code> 修法也在其中。<a href=\"../modules/\">模块</a>页解释 <code>rho.toml</code> 声明什么；<a href=\"../guide/\">语言指南</a>的错误小节会把读文件的形状完整跑一遍。",
  },
};
