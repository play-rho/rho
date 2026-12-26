/**
 * The spec page's own copy (English + Simplified Chinese): the page title,
 * meta, head and lede, and the chrome around the rendered overview body
 * (the body is the build's render of spec/overview.md and the registry).
 * The body itself is English.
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
      "The language tour and the map of the specification, rendered at build time from the repository's spec/overview.md and the compiler's own diagnostic registry: every rule the tour states is compiled and run by the test suite, and the registry table below is the compiler's own set.",
    "spec.outline.aria": "On this page",
    "spec.style": "The style guide →",
    "spec.abi": "The ABI specification →",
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
      "语言之旅与规范地图，由仓库的 spec/overview.md 和编译器自己的诊断注册表在构建时渲染而成：之旅陈述的每条规则都由测试套件编译并运行，下方的注册表就是编译器的真实集合。",
    "spec.outline.aria": "本页目录",
    "spec.style": "风格指南 →",
    "spec.abi": "ABI 规范 →",
    "spec.status":
      "这份总览描述的是 rho 0.1.x 今天实现的语言：下面的一切都由测试套件编译并运行，标明的能力都真实存在，没有任何“计划中”的条目冒充已实现。<a href=\"../guide/\">语言指南</a>把这些规则拆成可运行的一步一步，<a href=\"../examples/\">示例</a>则用完整程序展示它们。",
  },
};
