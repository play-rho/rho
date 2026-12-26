/**
 * The site's i18n machinery and the copy every page shares, in English and
 * Simplified Chinese.
 *
 * How the switch works: the HTML ships the English text, with `data-i18n`
 * attributes naming the key of each translatable piece. `applyLang` swaps the
 * text of every such element (and a few attributes) for the other language,
 * so both languages live at one URL — no separate `/zh/` pages, and no
 * relative-URL headaches on GitHub Pages. The choice is persisted in
 * localStorage and `<html lang>` is kept in sync. The tiny inline script at
 * the top of each page sets `data-lang` before the stylesheet applies, so a
 * returning visitor never sees a flash of the wrong language.
 *
 * The copy itself is split per page (`landing-copy.ts`, `pg-copy.ts`,
 * `interop-copy.ts`, ...) so a page bundle carries only its own strings and
 * these shared ones. A page registers its dictionaries with `registerCopy`
 * before `applyLang`; the lookup sees everything registered so far. Keys are
 * globally unique across dictionaries — the site tests enforce that, along
 * with the en/zh parity of every dictionary.
 *
 * This module is imported by the site's tests as raw TypeScript (Node strips
 * the types), so the shared strings stay a single source of truth.
 */

export type Lang = "en" | "zh";

export const LANG_STORAGE_KEY = "rho.lang";

const HTML_LANG: Record<Lang, string> = { en: "en", zh: "zh-CN" };

/** One page's (or layer's) bilingual copy: same keys in both languages. */
export type Copy = Record<Lang, Readonly<Record<string, string>>>;

/**
 * The copy every page shares: the site-wide navigation, the language switch,
 * the footer, and the code-card output vocabulary the landing page and the
 * docs pages render.
 */
export const SHARED_COPY: Copy = {
  en: {
    "nav.sections": "Sections",
    // The nav's stable categories. The groups live in one
    // chrome-level structure (topbar.tsx's NAV_GROUPS) whose members are
    // identical on every page; these are the disclosure buttons' labels.
    // The categories name the docs section's five
    // destinations: Docs (the hub's dropdown: guide, spec, style, interop,
    // examples), Lib (the reference: std, api, bench), with Playground,
    // Changelog and Repo as the top bar's direct links.
    "nav.group.docs": "Docs",
    "nav.group.lib": "Lib",
    // The docs group's reading path, in the order the hub's cards, the
    // nav and the pager all agree on: start, guide, errors, modules,
    // interop, publishing, cli, perf, faq — then the supplementary pages
    // (glossary, migration, cookbook, cheatsheet, spec, style, abi,
    // examples).
    "nav.start": "Get started",
    "nav.guide": "Guide",
    "nav.errors": "Errors",
    "nav.modules": "Modules",
    "nav.interop": "Interop",
    "nav.publishing": "Publishing",
    "nav.cli": "CLI",
    "nav.perf": "Performance",
    "nav.faq": "FAQ",
    "nav.glossary": "Glossary",
    "nav.cookbook": "Cookbook",
    "nav.migration": "Migrating",
    "nav.cheatsheet": "Cheat sheet",
    "nav.examples": "Examples",
    "nav.style": "Style",
    // The ABI spec page follows style in the docs panel.
    "nav.abi": "ABI",
    "nav.std": "Std",
    // The @rho-libs packages' pages join the Lib group after std (the
    // libraries' module pages).
    "nav.libs": "Libs",
    "nav.playground": "Playground",
    "nav.github": "GitHub ↗",
    "nav.spec": "Spec",
    "nav.changelog": "Changelog",
    // The API reference page follows std in the shared nav.
    "nav.api": "API",
    // The benchmarks page (the lab's committed measurement,
    // generated from lab/results/baseline.json) follows api.
    "nav.bench": "Benchmarks",

    // The docs section's shared chrome — the sidebar TOC, the
    // prev/next pager, the breadcrumbs (the section and page names reuse
    // the nav keys so every surface spells a page identically) and the
    // skip-to-content link.
    "docs.toc.aria": "On this page",
    "docs.pager.aria": "More in the docs",
    "docs.pager.prev": "Previous",
    "docs.pager.next": "Next",
    "crumb.aria": "Breadcrumb",
    "chrome.skip": "Skip to content",

    "lang.switch.aria": "Language",

    "footer.license": "rho · MIT License",
    "footer.links": "Project links",
    "footer.changelog": "Changelog",
    "footer.overview": "Language overview",
    "footer.docs": "Docs",

    "card.idle": "Compiles and runs in your browser.",
    "card.compiling": "Compiling…",
    "card.detail": "{wasm} wasm · compiled in {compile} · ran in {run}",
    "card.noMain": "This program does not define a main function.",
    "card.runtimeError": "Runtime error: {error}",
    "card.stopped": "Stopped: the program did not finish within {seconds} seconds.",
    // The three named time caps (runner.ts): the engine download, the
    // compile, the run — each with its own copy, the run's above.
    "card.cap.download": "Stopped: the compiler engine took longer than {seconds} seconds to download — check your connection and run again.",
    "card.cap.compile": "Stopped: compiling took longer than the {seconds}-second ceiling, so the run did not start.",
    "card.noCompile": "The program did not compile.",
    "card.compilerError": "The compiler could not be loaded: {error}",
    // The cards' playground affordance (the build-time link's
    // label, so the language switch rewrites it like every other string) and
    // the copy button the engines attach at mount.
    "card.playground": "Run in playground",
    "card.playground.title": "Open this program in the playground",
    // The std source panels' wording: a unit is a library, not a runnable
    // program, so its `?std=` link says "Open" where a program's says "Run".
    "card.playground.open": "Open in playground",
    "card.playground.open.title": "Open this unit's source in the playground",
    "card.copy": "Copy",
    "card.copied": "Copied",
    "card.copy.manual": "Selected — copy it from the card",
    // The interactive lesson's two stdin doors: the pre-filled form's label
    // and the terminal line's placeholder and EOF affordance (the terminal
    // line shows only while a suspended run is asking for input).
    "card.stdin.label": "stdin",
    "card.stdin.placeholder": "type a line, press Enter",
    "card.stdin.eof": "EOF",
    // The guide's quiz verdicts: the choices' copy lives in the guide's own
    // layer (guide-copy.ts); the answer itself lives in guide-blocks.ts.
    "quiz.idle": "Pick an answer.",
    "quiz.right": "Correct.",
    "quiz.wrong": "Not this one — try again.",
    "common.error": "error",
    "common.warning": "warning",
    "common.objectsAlive": "{count} objects alive",

    "pg.run": "Run",
    "pg.running": "Running…",
    "pg.panel.exports": "Exports",

    // The api reference's unit sections label each unit's
    // link to its own generated /std/<unit> page with this shared word (the
    // api page's copy layer is page-specific, and one key may live in only
    // one layer).
    "std.source.link": "unit page ↗",
  },

  zh: {
    "nav.sections": "页面导航",
    "nav.group.docs": "文档",
    "nav.group.lib": "参考库",
    // 与英文一致的阅读路径：上手、语言指南、错误、模块、互通、发布、
    // CLI、性能、常见问题，随后是补充页面（术语表、迁移、菜谱、速查、
    // 规范、风格、ABI、示例）。
    "nav.start": "快速上手",
    "nav.guide": "语言指南",
    "nav.errors": "错误",
    "nav.modules": "模块",
    "nav.interop": "互通",
    "nav.publishing": "发布",
    "nav.cli": "CLI",
    "nav.perf": "性能",
    "nav.faq": "常见问题",
    "nav.glossary": "术语表",
    "nav.cookbook": "实战菜谱",
    "nav.migration": "迁移指南",
    "nav.cheatsheet": "速查表",
    "nav.examples": "示例",
    "nav.style": "风格指南",
    "nav.abi": "ABI 规范",
    "nav.std": "标准库",
    "nav.libs": "扩展库",
    "nav.playground": "Playground",
    "nav.github": "GitHub ↗",
    "nav.spec": "语言规范",
    "nav.changelog": "更新日志",
    // The API reference page follows std in the shared nav.
    "nav.api": "API",
    // The benchmarks page (the lab's committed measurement,
    // generated from lab/results/baseline.json) follows api.
    "nav.bench": "基准测试",

    "docs.toc.aria": "本页目录",
    "docs.pager.aria": "文档的更多页面",
    "docs.pager.prev": "上一篇",
    "docs.pager.next": "下一篇",
    "crumb.aria": "面包屑",
    "chrome.skip": "跳到正文",

    "lang.switch.aria": "语言",

    "footer.license": "rho · MIT 许可证",
    "footer.links": "项目链接",
    "footer.changelog": "更新日志",
    "footer.overview": "语言总览",
    "footer.docs": "文档",

    "card.idle": "在浏览器里编译并运行。",
    "card.compiling": "编译中…",
    "card.detail": "{wasm} wasm · 编译 {compile} · 运行 {run}",
    "card.noMain": "这个程序没有定义 main 函数。",
    "card.runtimeError": "运行时错误：{error}",
    "card.stopped": "已停止：程序未能在 {seconds} 秒内运行结束。",
    // The three named time caps, zh mirror of the en keys above.
    "card.cap.download": "已停止：编译器引擎下载超过 {seconds} 秒——请检查网络后重试。",
    "card.cap.compile": "已停止：编译时间超过 {seconds} 秒上限，运行未开始。",
    "card.noCompile": "程序没有编译通过。",
    "card.compilerError": "无法加载编译器：{error}",
    // The cards' playground affordance, zh mirror of the en keys above.
    "card.playground": "在演练场运行",
    "card.playground.title": "在演练场中打开这个程序",
    "card.playground.open": "在演练场打开",
    "card.playground.open.title": "在演练场中打开这个单元的源码",
    "card.copy": "复制",
    "card.copied": "已复制",
    "card.copy.manual": "已选中，请从卡片中复制",
    // The interactive lesson's stdin doors, zh mirror of the en keys above.
    "card.stdin.label": "stdin",
    "card.stdin.placeholder": "输入一行，按回车",
    "card.stdin.eof": "EOF",
    // The guide's quiz verdicts, zh mirror of the en keys above.
    "quiz.idle": "选一个答案。",
    "quiz.right": "答对了。",
    "quiz.wrong": "不对——再试一次。",
    "common.error": "错误",
    "common.warning": "警告",
    "common.objectsAlive": "{count} 个对象存活",

    "pg.run": "运行",
    "pg.running": "运行中…",
    "pg.panel.exports": "导出",

    // The api reference's unit sections' shared link word, zh mirror of the en key above.
    "std.source.link": "单元页 ↗",
  },
};

/**
 * The registered copy layers, in registration order. A later layer may
 * shadow an earlier one's key (the site tests forbid collisions, so in
 * practice this is a safety net for hand-maintained dictionaries).
 */
const layers: Copy[] = [SHARED_COPY];

/**
 * Add one copy layer to the lookup. Call before `applyLang`, once per page
 * load; the dictionaries are read-only data, so re-registering the same
 * object is harmless.
 */
export function registerCopy(copy: Copy): void {
  if (!layers.includes(copy)) layers.push(copy);
}

function lookup(key: string, lang: Lang): string | undefined {
  for (let i = layers.length - 1; i >= 0; i--) {
    const value = layers[i]![lang][key];
    if (value !== undefined) return value;
  }
  return layers[0]!.en[key];
}

/** The language to start with: the saved choice, else the browser language. */
export function initialLang(storage: Pick<Storage, "getItem"> | undefined = undefined): Lang {
  const saved = readSaved(storage);
  if (saved !== undefined) return saved;
  const nav =
    typeof navigator === "undefined" ? undefined : (navigator as { language?: string }).language;
  return nav !== undefined && nav.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function readSaved(storage: Pick<Storage, "getItem"> | undefined): Lang | undefined {
  try {
    const saved = (storage ?? window.localStorage).getItem(LANG_STORAGE_KEY);
    return saved === "en" || saved === "zh" ? saved : undefined;
  } catch {
    return undefined; // storage may be unavailable (private mode, sandboxed frame)
  }
}

/** The language the page is currently showing. */
export function currentLang(): Lang {
  return current;
}

/** One string, in the current language. Unknown keys fall back to English. */
export function t(key: string, lang: Lang = current): string {
  return lookup(key, lang) ?? key;
}

/** One string with `{name}` placeholders filled in. */
export function tf(
  key: string,
  args: Record<string, string | number> = {},
  lang: Lang = current,
): string {
  return t(key, lang).replace(/\{(\w+)\}/g, (match, name: string) =>
    name in args ? String(args[name]) : match,
  );
}

const langChangeListeners = new Set<(lang: Lang) => void>();

/** Register a callback that re-renders the page's dynamic strings. */
export function onLangChange(listener: (lang: Lang) => void): () => void {
  langChangeListeners.add(listener);
  return () => langChangeListeners.delete(listener);
}

/**
 * The page's `<title>` key, registered by the page's engine mount. The
 * React chrome (app/chrome/i18n.tsx) keeps `document.title` in step with
 * the language through it.
 */
let pageTitleKey: string | undefined;
export function registerPageTitle(key: string): void {
  pageTitleKey = key;
}
export function registeredPageTitle(): string | undefined {
  return pageTitleKey;
}

/**
 * Swap the whole page's copy for `lang`: the `data-i18n` elements (textContent),
 * the `data-i18n-html` elements (innerHTML, for copy that embeds <code> and
 * <kbd> markup), the `data-i18n-attr` attributes ("attr:key;attr2:key2"), and
 * `<html lang>` itself. The page's own dynamic strings re-render through
 * `onLangChange` listeners.
 */
export function applyLang(lang: Lang, doc: Document = document): void {
  current = lang;
  const root = doc.documentElement;
  root.dataset["lang"] = lang;
  root.lang = HTML_LANG[lang];
  // The page module is running: the switch and the dynamic re-renders are
  // wired from here on. Tests wait for this before clicking the switch.
  root.dataset["i18nReady"] = "true";

  for (const node of root.querySelectorAll<HTMLElement>("[data-i18n]")) {
    node.textContent = t(node.dataset["i18n"] ?? "", lang);
  }
  for (const node of root.querySelectorAll<HTMLElement>("[data-i18n-html]")) {
    node.innerHTML = t(node.dataset["i18nHtml"] ?? "", lang);
  }
  for (const node of root.querySelectorAll<HTMLElement>("[data-i18n-attr]")) {
    for (const pair of (node.dataset["i18nAttr"] ?? "").split(";")) {
      const separator = pair.indexOf(":");
      if (separator <= 0) continue;
      const attribute = pair.slice(0, separator).trim();
      const key = pair.slice(separator + 1).trim();
      if (attribute !== "" && key !== "") node.setAttribute(attribute, t(key, lang));
    }
  }
  for (const listener of langChangeListeners) listener(lang);
}

/** Apply `lang` and remember it for the next visit. */
export function setLang(lang: Lang, storage: Storage | undefined = undefined): void {
  try {
    (storage ?? window.localStorage).setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Without storage the choice still applies, just for this page view.
  }
  applyLang(lang);
}

let current: Lang = "en";
