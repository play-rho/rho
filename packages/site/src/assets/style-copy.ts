/**
 * The style-guide page's own copy (English + Simplified Chinese): the page
 * title, meta, head and lede around the ported guide body. The body is
 * bilingual — prepare.mjs renders spec/style.md for English and the
 * parallel spec/zh/style.md for Chinese into the page's language-swap
 * region — so the chrome needs no English-only note.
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
    "style.back": "语言规范总览 →",
  },
};
