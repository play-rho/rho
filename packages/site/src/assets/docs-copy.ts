/**
 * The docs hub page's own copy (English + Simplified Chinese): the page
 * title, meta, head and lede, and the destination cards' one-line pitches
 * (the card names ride the shared nav keys, so the hub, the nav and the
 * breadcrumbs spell the pages identically). The zh copy matches the
 * existing voice: short declaratives, the docs vocabulary the nav and
 * the spec/style pages already use.
 */

import type { Copy } from "./i18n.js";

export const DOCS_COPY: Copy = {
  en: {
    "docs.title": "rho — the docs",
    "docs.meta":
      "The rho docs: the runnable guide, the migration guides, the cookbook's recipes, the traps as a FAQ, the one-page cheat sheet, the rule-by-rule language overview, the style guide, the compiled module's ABI, the JavaScript interop boundary and the examples gallery — every code card compiles in the browser.",
    "docs.eyebrow": "The docs",
    "docs.head": "The docs, <em>one path through</em>",
    "docs.lede":
      "Ten pages teach and specify the language: a runnable guide, the migration guides for the three origins, task-shaped recipes, the traps as a FAQ, the one-page cheat sheet, the rule-by-rule overview, the style conventions, the compiled module's ABI, the JavaScript boundary and the whole example gallery — every card on every page compiles right here in your browser.",
    "docs.group.label": "The ten docs pages",
    "docs.card.guide":
      "The language, one runnable step at a time — twenty-two short sections, every card live.",
    "docs.card.migration":
      "From TypeScript, Rust or AssemblyScript: concept tables, the traps, one ported example each.",
    "docs.card.cookbook":
      "Task-shaped recipes, every card runnable: JSON into structs, CSV, PNG, canvas filters, checksums, wire frames.",
    "docs.card.faq":
      "The traps written down — each answered with a runnable card that pins the behavior.",
    "docs.card.cheatsheet":
      "Every construct's spelling on one page — the syntax table generated from the syntax index.",
    "docs.card.spec":
      "The complete overview of what rho implements today, ported rule by rule from the spec.",
    "docs.card.style":
      "The project's one-voice conventions — naming, files, errors, docs, tests, formatting.",
    "docs.card.abi":
      "The compiled module's contract — the rho_abi section's grammar, the heap layout, the boundary value table and the loading paths.",
    "docs.card.interop":
      "The typed JavaScript boundary: rho_abi, generated glue and a live editable demo.",
    "docs.card.examples":
      "Every file in the repository's examples/ directory, grouped and all runnable.",
  },

  zh: {
    "docs.title": "rho — 文档",
    "docs.meta":
      "rho 文档：可运行的语言指南、迁移指南、实战菜谱的配方、写成 FAQ 的陷阱、一页速查表、逐条规则的语言总览、风格指南、编译模块的 ABI、JavaScript 互通边界与示例画廊——每张代码卡片都在浏览器里编译。",
    "docs.eyebrow": "文档",
    "docs.head": "文档，<em>一条路径读完</em>",
    "docs.lede":
      "十个页面讲授并规范这门语言：可运行的指南、写给三类来客的迁移指南、以任务为单位的配方、写成 FAQ 的陷阱、一页速查表、逐条规则的总览、风格约定、编译模块的 ABI、JavaScript 边界与完整的示例画廊——每个页面上的每张卡片都在你的浏览器里编译。",
    "docs.group.label": "十个文档页",
    "docs.card.guide": "这门语言，一次一步、步步可运行——二十二个小节，每张卡片都是活的。",
    "docs.card.migration": "从 TypeScript、Rust 或 AssemblyScript 而来：概念对照表、双向的陷阱、每个来源一个移植示例。",
    "docs.card.cookbook": "以任务为单位的配方，每张卡片都可运行：JSON 转结构体、CSV、PNG、画布滤镜、校验和、线格式帧。",
    "docs.card.faq": "把陷阱一一写明——每条都用一张钉住行为的可运行卡片作答。",
    "docs.card.cheatsheet": "每个构造的写法在一页上——语法表由语法索引生成。",
    "docs.card.spec": "rho 今天实现了什么的完整总览，从语言规范逐条规则移植而来。",
    "docs.card.style": "项目的同一种声音——命名、文件、错误、文档、测试、格式化。",
    "docs.card.abi": "编译模块的契约——rho_abi 节的语法、堆布局、边界值对照表与加载路径。",
    "docs.card.interop": "有类型的 JavaScript 边界：rho_abi、生成的胶水代码，以及可编辑的实时演示。",
    "docs.card.examples": "仓库 examples/ 目录里的每个文件，分组呈现，全部可运行。",
  },
};
