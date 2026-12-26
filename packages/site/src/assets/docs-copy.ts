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
      "The rho docs: one reading path — getting started, the language guide, errors, modules and rho.toml, the JavaScript boundary, publishing and hosts, the CLI reference, the performance walkthrough, the FAQ — with the glossary and the supplementary pages beside it; every code card compiles in the browser.",
    "docs.eyebrow": "The docs",
    "docs.head": "The docs, <em>one path through</em>",
    "docs.lede":
      "One reading path carries a newcomer from an empty directory to a published, JavaScript-consumed library: get started, the language guide, errors, modules and rho.toml, the JavaScript boundary, publishing and hosts, the CLI reference, the performance walkthrough, the FAQ — with the glossary of rho's own words and the supplementary pages beside them. Every card on the pages that teach compiles right here in your browser.",
    "docs.group.path": "The reading path",
    "docs.card.start":
      "From an empty directory to a tested, built, JavaScript-consumed library — every command shown is one that runs.",
    "docs.card.guide":
      "The language, one runnable step at a time — short sections, every card live.",
    "docs.card.errors":
      "Failure is Result, absence is Option; how a diagnostic reads, rho --explain, and the whole code index.",
    "docs.card.modules":
      "Modules and imports, the rho.toml manifest, dependencies — std, the extension libraries, vendored paths — and the npm projection.",
    "docs.card.interop":
      "The typed JavaScript boundary: rho_abi, generated glue and a live editable demo.",
    "docs.card.publishing":
      "The dist/ artifact set, standalone or shared, versioning, npm publish, and the hosts one source builds into.",
    "docs.card.cli":
      "Every command's usage, flags, worked examples and exit statuses — generated from the help tables rho help renders.",
    "docs.card.perf":
      "Why is my module slow or large? The run and build reports, the leak check, the bench gate — each walked against a real program.",
    "docs.card.faq":
      "The traps written down — each answered with a runnable card that pins the behavior.",
    "docs.card.glossary":
      "The words rho uses its own way — host, boundary, module, extern, glue, handle, receiver, view, dynamic, package projection — each defined once.",
    "docs.group.more": "Also in the docs",
    "docs.card.migration":
      "From TypeScript, Rust or AssemblyScript: concept tables, the traps, one ported example each.",
    "docs.card.cookbook":
      "Task-shaped recipes, every card runnable: JSON into structs, CSV, PNG, canvas filters, checksums, wire frames.",
    "docs.card.cheatsheet":
      "Every construct's spelling on one page — the syntax table generated from the syntax index.",
    "docs.card.spec":
      "The language tour and the spec's map, rendered at build time from spec/overview.md, with the compiler's whole diagnostic registry.",
    "docs.card.style":
      "The project's one-voice conventions — naming, files, errors, docs, tests, formatting.",
    "docs.card.abi":
      "The compiled module's contract — the rho_abi section's grammar, the heap layout, the boundary value table and the loading paths.",
    "docs.card.examples":
      "Every file in the repository's examples/ directory, grouped and all runnable.",
  },

  zh: {
    "docs.title": "rho — 文档",
    "docs.meta":
      "rho 文档：一条阅读路径——快速上手、语言指南、错误、模块与 rho.toml、JavaScript 边界、发布与宿主、CLI 参考、性能走查、常见问题——旁边还有术语表与补充页面；每张代码卡片都在浏览器里编译。",
    "docs.eyebrow": "文档",
    "docs.head": "文档，<em>一条路径读完</em>",
    "docs.lede":
      "一条阅读路径带新手从空目录走到发布、被 JavaScript 消费的库：快速上手、语言指南、错误、模块与 rho.toml、JavaScript 边界、发布与宿主、CLI 参考、性能走查、常见问题——rho 自己用语的术语表与补充页面就放在旁边。每个教学页面上的每张卡片都在你的浏览器里编译。",
    "docs.group.path": "阅读路径",
    "docs.card.start":
      "从空目录到一套经过测试、构建完成、可被 JavaScript 消费的库——展示的每条命令都真实运行过。",
    "docs.card.guide":
      "这门语言，一次一步、步步可运行——小节短小，每张卡片都是活的。",
    "docs.card.errors":
      "失败是 Result，缺席是 Option；诊断怎么读、rho --explain 与完整代码索引。",
    "docs.card.modules":
      "模块与导入、rho.toml 清单、依赖——std、扩展库、vendored 路径——以及 npm 投影。",
    "docs.card.interop":
      "有类型的 JavaScript 边界：rho_abi、生成的胶水代码，以及可编辑的实时演示。",
    "docs.card.publishing":
      "dist/ 产物集、standalone 或 shared、版本管理、npm publish，以及一份源码构建出的各宿主。",
    "docs.card.cli":
      "每条命令的用法、旗标、示例与退出状态——由 rho help 渲染所用的帮助表生成。",
    "docs.card.perf":
      "模块为什么慢、为什么大？运行与构建报告、泄漏检查、基准闸门——每一项都对着真实程序走一遍。",
    "docs.card.faq":
      "把陷阱一一写明——每条都用一张钉住行为的可运行卡片作答。",
    "docs.card.glossary":
      "rho 自成一义的词——host、boundary、module、extern、glue、handle、receiver、view、dynamic、package projection——各定义一次。",
    "docs.group.more": "文档里还有",
    "docs.card.migration":
      "从 TypeScript、Rust 或 AssemblyScript 而来：概念对照表、双向的陷阱、每个来源一个移植示例。",
    "docs.card.cookbook":
      "以任务为单位的配方，每张卡片都可运行：JSON 转结构体、CSV、PNG、画布滤镜、校验和、线格式帧。",
    "docs.card.cheatsheet":
      "每个构造的写法在一页上——语法表由语法索引生成。",
    "docs.card.spec":
      "语言之旅与规范地图，由 spec/overview.md 在构建时渲染，附编译器的完整诊断注册表。",
    "docs.card.style":
      "项目的同一种声音——命名、文件、错误、文档、测试、格式化。",
    "docs.card.abi":
      "编译模块的契约——rho_abi 节的语法、堆布局、边界值对照表与加载路径。",
    "docs.card.examples":
      "仓库 examples/ 目录里的每个文件，分组呈现，全部可运行。",
  },
};
