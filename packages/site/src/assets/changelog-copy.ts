/**
 * The changelog page's own copy (English + Simplified Chinese): the page
 * title, meta, head and lede, and the chrome around the release body. The
 * release body itself swaps to the Chinese variant (CHANGELOG.zh.md,
 * merged over the English structure by the build) on toggle; the note
 * states the translation scope rule — Unreleased and the newest release in
 * full, older entries falling back to English until their translation
 * catches up.
 */

import type { Copy } from "./i18n.js";

export const CHANGELOG_COPY: Copy = {
  en: {
    "changelog.title": "rho — the changelog",
    "changelog.meta":
      "Every change each rho release made, rendered from the repository's CHANGELOG.md at build time: the compiler, the language, the CLI and tooling, release by release.",
    "changelog.eyebrow": "The changelog",
    "changelog.head": "Every release, <em>in order</em>",
    "changelog.lede":
      "What each version of rho changed, rendered from the repository's CHANGELOG.md at build time — the same file the releases are cut from, so this page can never drift from it.",
    "changelog.note":
      "Entries are translated into Chinese: the Unreleased notes and the newest release in full. When an entry changes faster than its translation, that entry shows the English original.",
    "changelog.toc.aria": "Releases",
  },

  zh: {
    "changelog.title": "rho — 更新日志",
    "changelog.meta":
      "rho 每个版本的全部变更，构建时从仓库的 CHANGELOG.md 渲染：编译器、语言、CLI 与工具，逐个版本排列。",
    "changelog.eyebrow": "更新日志",
    "changelog.head": "每个版本，<em>按序排列</em>",
    "changelog.lede":
      "rho 每个版本改了什么，构建时从仓库的 CHANGELOG.md 渲染而来——发布说明正是从这份文件切出的，因此本页永远不会与它脱节。",
    "changelog.note":
      "条目已译为中文：Unreleased 与最新版本的条目全文翻译。当某条目的变更快于其翻译时，该条目显示英文原文。",
    "changelog.toc.aria": "版本列表",
  },
};
