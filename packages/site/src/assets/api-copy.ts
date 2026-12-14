/**
 * The API reference page's own copy (English + Simplified Chinese): the
 * page title, meta, head, lede and the note around the generated body. The
 * reference body itself — signatures and `///` doc comments — is generated
 * at build time by `rho doc` from the std sources and the compiler's builtin
 * tables, and stays English (it sits beside signatures, like code
 * documentation); the note says so in both languages.
 */

import type { Copy } from "./i18n.js";

export const API_COPY: Copy = {
  en: {
    "api.title": "rho — the API reference",
    "api.meta":
      "The rho standard library's API reference, generated at build time by rho doc from the units' own sources: every pub fn with its signature and doc comment, plus the builtin types' methods and functions.",
    "api.eyebrow": "The API reference",
    "api.head": "Every pub function, <em>with its law</em>",
    "api.lede":
      "The standard library's complete API reference, generated at build time by <code>rho doc</code> from the units' own <code>///</code> doc comments — every <code>pub fn</code> with its exact signature and description, and the builtin types' methods straight from the compiler's tables. Nothing here is maintained by hand.",
    "api.note":
      "The signatures and descriptions follow the sources' English doc comments; the language switch translates the surrounding page.",
    "api.toc.aria": "Reference sections",
  },

  zh: {
    "api.title": "rho — API 参考",
    "api.meta":
      "rho 标准库的 API 参考，构建时由 rho doc 从各单元自身源码生成：每个 pub fn 连同其签名与文档注释，以及内建类型的方法与内建函数。",
    "api.eyebrow": "API 参考",
    "api.head": "每个 pub 函数，<em>连同它的法则</em>",
    "api.lede":
      "标准库的完整 API 参考，构建时由 <code>rho doc</code> 从各单元自己的 <code>///</code> 文档注释生成——每个 <code>pub fn</code> 都带精确的签名和描述，内建类型的方法则直接取自编译器的表格。这里的任何内容都不靠手工维护。",
    "api.note": "签名和描述沿用源码中的英文文档注释；语言开关翻译页面框架部分。",
    "api.toc.aria": "参考分区",
  },
};
