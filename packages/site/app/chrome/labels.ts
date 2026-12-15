/**
 * The chrome's own bilingual labels: the search dialog, the theme toggle
 * and the mobile menu button. These are not page copy (no `data-i18n`
 * attribute carries them); the React chrome reads them through the i18n
 * context, exactly as the hand-rolled chrome.ts followed `<html data-lang>`.
 */

import type { Lang } from "../../src/assets/i18n";

export const LABELS: Record<Lang, Record<string, string>> = {
  en: {
    search: "Search",
    themeToLight: "Switch to the light theme",
    themeToDark: "Switch to the dark theme",
    menu: "Menu",
    query: "Search the site — guide, examples, std, api, spec, style, interop, changelog",
    noResults: "No matches.",
    emptyQuery: "Type to search the site's pages.",
    hint: "↑↓ choose · enter open · esc close",
    results: "results",
    indexError: "The search index did not load ({status}).",
  },
  zh: {
    search: "搜索",
    themeToLight: "切换到浅色主题",
    themeToDark: "切换到深色主题",
    menu: "菜单",
    query: "搜索本站——语言指南、示例、标准库、API、规范、风格指南、互通、更新日志",
    noResults: "没有匹配的条目。",
    emptyQuery: "输入文字，搜索全站页面。",
    hint: "↑↓ 选择 · enter 打开 · esc 关闭",
    results: "条结果",
    indexError: "搜索索引加载失败（{status}）。",
  },
};

/** One chrome label in the page's current language, English as the fallback. */
export function chromeLabel(name: string, lang: Lang): string {
  return LABELS[lang][name] ?? LABELS.en[name] ?? name;
}
