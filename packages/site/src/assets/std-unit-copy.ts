/**
 * The per-unit std reference pages' own copy (English + Simplified Chinese):
 * the page head's frame, the section labels, the table-of-contents labels
 * and the count words. These keys are the same on every /std/<unit> page;
 * the texts that differ per unit — the title, the meta description and the
 * tagline — are generated per unit into app/data/generated/std-unit-copy.ts
 * (STD_UNIT_PAGES_COPY, keyed "std-unit.title.<unit>" and friends) and
 * registered beside this layer. The API text itself — signatures and `///`
 * doc comments — is generated at build time by `rho doc` from the unit
 * sources and stays English (it sits beside signatures, like code
 * documentation).
 *
 * prepare.mjs imports the English side of this layer to write the pages'
 * shipped fallbacks from, so the generated HTML and this dictionary cannot
 * drift apart.
 */

import type { Copy } from "./i18n.js";

export const STD_UNIT_COPY: Copy = {
  en: {
    "std-unit.eyebrow": "The standard library",
    "std-unit.back": "← All units",
    "std-unit.reference": "The reference ↓",
    "std-unit.prev.aria": "Previous unit",
    "std-unit.next.aria": "Next unit",

    "std-unit.module": "Module",
    "std-unit.submodules": "Sub-modules",
    "std-unit.functions": "Functions",
    "std-unit.types": "Types",
    "std-unit.impls": "Implementations",
    "std-unit.source": "Source",
    "std-unit.source.note":
      "The unit's complete source — the exact text every signature and description above was generated from.",

    "std-unit.toc.aria": "On this page",

    "std-unit.nofns":
      "This unit exports nothing pub to an importer; the surface it documents lives in the language's builtin types and its sub-modules.",

    "std-unit.fns.count": "pub fns",
    "std-unit.types.count": "types",
    "std-unit.impls.count": "impl blocks",
    "std-unit.version": "version",
    "std-unit.lines": "lines",
    "std-unit.anchor.aria": "Link to this item",
  },

  zh: {
    "std-unit.eyebrow": "标准库",
    "std-unit.back": "← 全部单元",
    "std-unit.reference": "参考 ↓",
    "std-unit.prev.aria": "上一个单元",
    "std-unit.next.aria": "下一个单元",

    "std-unit.module": "模块",
    "std-unit.submodules": "子模块",
    "std-unit.functions": "函数",
    "std-unit.types": "类型",
    "std-unit.impls": "实现",
    "std-unit.source": "源码",
    "std-unit.source.note": "单元的完整源码——上方的每个签名与描述正是由它生成的。",

    "std-unit.toc.aria": "本页导航",

    "std-unit.nofns": "这个单元没有向导入方导出任何 pub 项；它所记录的表面活在语言的内建类型与其子模块里。",

    "std-unit.fns.count": "个 pub 函数",
    "std-unit.types.count": "个类型",
    "std-unit.impls.count": "个 impl 块",
    "std-unit.version": "版本",
    "std-unit.lines": "行",
    "std-unit.anchor.aria": "链接到此项",
  },
};
