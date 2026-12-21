/**
 * The ABI page's own copy (English + Simplified Chinese): the page title,
 * meta, head and lede around the ported spec body. The body is English,
 * rendered from spec/abi.md.
 */

import type { Copy } from "./i18n.js";

export const ABI_COPY: Copy = {
  en: {
    "abi.title": "rho — the ABI specification",
    "abi.meta":
      "The rho ABI, rho-abi-1: the rho_abi section's grammar, the memory and heap layout, the boundary value table, the extern protocol and the loading paths — every claim checked against the compiler's artifacts, the section grammar proven by the conformance test.",
    "abi.eyebrow": "The ABI",
    "abi.head": "The compiled module's contract, <em>rho-abi-1</em>",
    "abi.lede":
      "The compiled module's contract, ported from the repository's <code>spec/abi.md</code>: the <code>rho_abi</code> section's grammar, the memory and heap layout, the boundary value table and the loading paths — every chapter's claims checked against the artifacts, and the section grammar proven by <code>tools/abi-conformance.test.mjs</code>.",
    "abi.back": "The language overview →",
  },

  zh: {
    "abi.title": "rho — ABI 规范",
    "abi.meta":
      "rho ABI（rho-abi-1）：rho_abi 节的语法、内存与堆布局、边界值对照表、extern 协议与加载路径——每条论断都与编译器的产物核对过，节语法由一致性测试证明。",
    "abi.eyebrow": "ABI",
    "abi.head": "编译模块的契约，<em>rho-abi-1</em>",
    "abi.lede":
      "编译模块的契约，移植自仓库的 <code>spec/abi.md</code>：<code>rho_abi</code> 节的语法、内存与堆布局、边界值对照表与加载路径——每一章的论断都与产物核对过，节语法由 <code>tools/abi-conformance.test.mjs</code> 证明。",
    "abi.back": "语言规范总览 →",
  },
};
