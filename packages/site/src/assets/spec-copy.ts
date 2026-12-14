/**
 * The spec page's own copy (English + Simplified Chinese): the page title,
 * meta, head and lede, and the chrome around the ported overview body. The
 * body itself follows the repository's `spec/overview.md` in English — a
 * normative document whose text the owner syncs at merge — so only the page
 * chrome is localized. The lede's note says so, in both languages.
 */

import type { Copy } from "./i18n.js";

export const SPEC_COPY: Copy = {
  en: {
    "spec.title": "rho — the language overview",
    "spec.meta":
      "The rho language overview: the type system, pattern matching, traits, generics, closures, the deterministic memory model, programs and projects, the compiler pipeline and its diagnostics — every rule the compiler enforces.",
    "spec.eyebrow": "The language overview",
    "spec.head": "The language, <em>rule by rule</em>",
    "spec.lede":
      "The complete overview of what rho 0.1.x implements today, ported from the repository's language specification and typeset for the web: every rule below is compiled and run by the test suite, and the code cards compile right here in your browser.",
    "spec.note":
      "The body follows the repository's English specification; the language switch translates the surrounding page.",
    "spec.outline.aria": "On this page",
    "spec.style": "The style guide →",
    "spec.status":
      "This overview describes the language rho 0.1.x implements today: everything below is compiled and run by the test suite, and nothing is marked planned that exists. The <a href=\"../guide/\">guide</a> teaches the same rules one runnable step at a time, and the <a href=\"../examples/\">examples</a> show them in whole programs.",
  },

  zh: {
    "spec.title": "rho — 语言规范总览",
    "spec.meta":
      "rho 语言总览：类型系统、模式匹配、trait、泛型、闭包、确定性内存模型、程序与项目、编译器流水线及其诊断——编译器执行的每一条规则。",
    "spec.eyebrow": "语言规范",
    "spec.head": "这门语言，<em>逐条规则</em>",
    "spec.lede":
      "rho 0.1.x 今日实现的完整总览，移植自仓库的语言规范并按网页排版：下面的每条规则都被测试套件编译并运行过，页面上的代码卡片就在你的浏览器里编译。",
    "spec.note": "规范正文沿用仓库的英文原文；语言开关翻译页面框架部分。",
    "spec.outline.aria": "本页目录",
    "spec.style": "风格指南 →",
    "spec.status":
      "这份总览描述的是 rho 0.1.x 今天实现的语言：下面的一切都由测试套件编译并运行，标明的能力都真实存在，没有任何“计划中”的条目冒充已实现。<a href=\"../guide/\">语言指南</a>把这些规则拆成可运行的一步一步，<a href=\"../examples/\">示例</a>则用完整程序展示它们。",
  },
};
