/**
 * The style-guide page's own copy (English + Simplified Chinese): the page
 * title, meta, head, lede and the note around the ported guide body. The
 * body follows the repository's `spec/style.md` in English — the same
 * treatment the spec and changelog pages give their normative sources — so
 * only the page chrome is localized, and the note says so, in both
 * languages.
 */

import type { Copy } from "./i18n.js";

export const STYLE_COPY: Copy = {
  en: {
    "style.title": "rho — the style guide",
    "style.meta":
      "The rho style guide: one voice across the standard library, the examples and the docs — naming, files and imports, errors, doc comments, tests and formatting, as the repository states them.",
    "style.eyebrow": "The style guide",
    "style.head": "One voice, <em>rule by rule</em>",
    "style.lede":
      "The project's one-voice conventions — naming, files and imports, errors, doc comments, tests and formatting — in one place, ported from the repository's <code>spec/style.md</code>. The formatter and the compiler carry much of it mechanically; the rest is the convention a review cites.",
    "style.note":
      "The style guide's body follows the repository's English document; the language switch translates the surrounding page.",
    "style.back": "The language overview →",
  },

  zh: {
    "style.title": "rho — 风格指南",
    "style.meta":
      "rho 风格指南：标准库、示例与文档共用同一种声音——命名、文件与导入、错误、文档注释、测试与格式化，逐条与仓库中的表述一致。",
    "style.eyebrow": "风格指南",
    "style.head": "同一种声音，<em>逐条规则</em>",
    "style.lede":
      "项目的统一约定——命名、文件与导入、错误、文档注释、测试与格式化——集中在一处，移植自仓库的 <code>spec/style.md</code>。其中大半由格式化工具和编译器机械地保证，其余是评审时援引的约定。",
    "style.note": "风格指南正文沿用仓库的英文原文；语言开关翻译页面框架部分。",
    "style.back": "语言规范总览 →",
  },
};
