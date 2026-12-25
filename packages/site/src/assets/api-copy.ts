/**
 * The API reference page's own copy (English + Simplified Chinese): the
 * page title, meta, head, lede and the note around the generated body, plus
 * the few prose fragments the generator emits around the tables (the
 * builtins section's head and lede, the per-type `methods` label, the
 * no-exports fallback). The reference body itself — signatures and `///`
 * doc comments — is generated at build time by `rho doc` from the std
 * sources and the compiler's builtin tables, and stays English (it sits
 * beside signatures, like code documentation); the note says so in both
 * languages.
 */

import type { Copy } from "./i18n.js";

export const API_COPY: Copy = {
  en: {
    "api.title": "rho — the API reference",
    "api.meta":
      "The rho standard library's API reference, generated at build time by rho doc from the units' own sources: every pub fn with its signature and doc comment, plus the builtin types' methods and functions.",
    "api.eyebrow": "The API reference",
    "api.head": "Every pub function, <em>behavior spelled out</em>",
    "api.lede":
      "The standard library's complete API reference, generated at build time by <code>rho doc</code> from the units' own <code>///</code> doc comments — every <code>pub fn</code> with its exact signature and description, and the builtin types' methods straight from the compiler's tables. Nothing here is maintained by hand.",
    "api.note":
      "The signatures and descriptions follow the sources' English doc comments; the language switch translates the surrounding page.",
    "api.toc.aria": "Reference sections",

    "api.builtins.path": "the compiler's builtin tables",
    "api.builtins.lede":
      "The functions the checker resolves without a declaration, the builtin types, and each type's methods — the same tables the LSP's completions serve to editors, so this page and your editor agree by construction.",
    "api.th.signature": "signature",
    "api.th.description": "description",
    "api.methods": "methods",
    "api.nofns": "This unit exports nothing pub to an importer; its functions serve other units.",
  },

  zh: {
    "api.title": "rho — API 参考",
    "api.meta":
      "rho 标准库的 API 参考，构建时由 rho doc 从各单元自身源码生成：每个 pub fn 连同其签名与文档注释，以及内建类型的方法与内建函数。",
    "api.eyebrow": "API 参考",
    "api.head": "每个 pub 函数，<em>行为写明</em>",
    "api.lede":
      "标准库的完整 API 参考，构建时由 <code>rho doc</code> 从各单元自己的 <code>///</code> 文档注释生成——每个 <code>pub fn</code> 都带精确的签名和描述，内建类型的方法则直接取自编译器的表格。这里的任何内容都不靠手工维护。",
    "api.note": "签名和描述沿用源码中的英文文档注释；语言开关翻译页面框架部分。",
    "api.toc.aria": "参考分区",

    "api.builtins.path": "编译器的内建表格",
    "api.builtins.lede":
      "检查器无需声明就能解析的函数、内建类型，以及每个类型的方法——与 LSP 补全提供给编辑器的是同一批表格，因此本页与你的编辑器天然一致。",
    "api.th.signature": "签名",
    "api.th.description": "说明",
    "api.methods": "的方法",
    "api.nofns": "这个单元没有向导入方导出任何 pub 项；它的函数服务于其它单元。",
  },
};
