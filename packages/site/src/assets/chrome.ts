/**
 * The site's shared chrome, one small script on every page: the theme
 * toggle, the mobile nav disclosure and the site search dialog.
 *
 * This module is deliberately standalone — it imports nothing from the page
 * bundles — so every page can carry it without coupling to the bundle that
 * page happens to load. The bilingual labels live in its own dictionary and
 * follow `<html data-lang>`, which each page's inline head script sets
 * before anything paints (and the page module keeps in sync on a switch).
 *
 * The theme: dark is the site's default. A visitor's explicit choice rides
 * in `<html data-theme>` — set before the stylesheet applies by the same
 * inline head script, so the page never flashes the wrong scheme — and is
 * persisted in localStorage. Without a choice the page follows the OS
 * preference through the stylesheet's media query.
 */

/** One label per language, keyed the way the dialogs read them. */
const LABELS: Record<string, Record<string, string>> = {
  en: {
    search: "Search",
    themeToLight: "Switch to the light theme",
    themeToDark: "Switch to the dark theme",
    menu: "Menu",
    query: "Search the site — guide, examples, std, api, spec, interop, changelog",
    noResults: "No matches.",
    emptyQuery: "Type to search the site's pages.",
    hint: "↑↓ choose · enter open · esc close",
    results: "results",
  },
  zh: {
    search: "搜索",
    themeToLight: "切换到浅色主题",
    themeToDark: "切换到深色主题",
    menu: "菜单",
    query: "搜索本站——语言指南、示例、标准库、API、规范、互通、更新日志",
    noResults: "没有匹配的条目。",
    emptyQuery: "输入文字，搜索全站页面。",
    hint: "↑↓ 选择 · enter 打开 · esc 关闭",
    results: "条结果",
  },
};

const THEME_KEY = "rho.theme";
const INDEX_URL = new URL("../search-index.json", import.meta.url);

type SearchEntry = { t: string; u: string; p: string; x?: string };

const root = document.documentElement;

/** The label for the page's current language, English as the fallback. */
function label(name: string): string {
  const lang = root.dataset["lang"] === "zh" ? "zh" : "en";
  return LABELS[lang]![name] ?? LABELS.en![name]!;
}

/* ---------- Theme ---------- */

function savedTheme(): "light" | "dark" | undefined {
  const theme = root.dataset["theme"];
  return theme === "light" || theme === "dark" ? theme : undefined;
}

/** The scheme the page is showing right now: the explicit choice, else the OS. */
function scheme(): "light" | "dark" {
  const theme = savedTheme();
  if (theme !== undefined) return theme;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

/** Sync the toggle's pressed state and label with the scheme on display. */
function syncThemeButton(button: HTMLButtonElement): void {
  const dark = scheme() === "dark";
  button.setAttribute("aria-pressed", dark ? "true" : "false");
  button.setAttribute("aria-label", label(dark ? "themeToLight" : "themeToDark"));
}

function initTheme(): void {
  const button = document.getElementById("theme-toggle");
  if (button === null) return;
  syncThemeButton(button as HTMLButtonElement);
  button.addEventListener("click", () => {
    const next = scheme() === "dark" ? "light" : "dark";
    root.dataset["theme"] = next;
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Without storage the choice still applies, just for this page view.
    }
    syncThemeButton(button as HTMLButtonElement);
  });
}

/* ---------- Mobile nav disclosure ---------- */

function initNav(): void {
  const button = document.getElementById("nav-toggle");
  const nav = document.getElementById("site-nav");
  if (button === null || nav === null) return;
  const setOpen = (open: boolean): void => {
    const topbar = button.closest(".topbar");
    topbar?.classList.toggle("nav-open", open);
    button.setAttribute("aria-expanded", open ? "true" : "false");
  };
  button.addEventListener("click", () => {
    setOpen(!button.closest(".topbar")?.classList.contains("nav-open"));
  });
  // A link chosen in the drawer closes it; so does Escape, wherever focus sits.
  nav.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest("a") !== null) setOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && button.getAttribute("aria-expanded") === "true") {
      setOpen(false);
      (button as HTMLButtonElement).focus();
    }
  });
}

/* ---------- Site search ---------- */

let index: SearchEntry[] | undefined;
let indexPromise: Promise<SearchEntry[]> | undefined;

function loadIndex(): Promise<SearchEntry[]> {
  if (index !== undefined) return Promise.resolve(index);
  if (indexPromise === undefined) {
    indexPromise = fetch(INDEX_URL)
      .then((response) => {
        if (!response.ok) throw new Error(`the search index did not load (${response.status})`);
        return response.json() as Promise<SearchEntry[]>;
      })
      .then((entries) => {
        index = entries;
        return entries;
      })
      .catch((error: unknown) => {
        indexPromise = undefined;
        throw error;
      });
  }
  return indexPromise;
}

/** Case-insensitive substring match over title, snippet and section id. */
function matches(entry: SearchEntry, query: string): boolean {
  return `${entry.t}\n${entry.x ?? ""}\n${entry.u}`.toLowerCase().includes(query);
}

/**
 * The site root, from this script's own URL: `.../assets/chrome.js` sits one
 * level under the root the built site is published at, whatever path it is
 * published under (GitHub Pages' `/rho/` included).
 */
const SITE_ROOT = new URL("../", import.meta.url);

function openEntryUrl(entry: SearchEntry): string {
  return new URL(entry.u, SITE_ROOT).toString();
}

/** The dialog and its list, built once on first use. */
function buildDialog(): {
  dialog: HTMLDialogElement;
  input: HTMLInputElement;
  list: HTMLUListElement;
  status: HTMLParagraphElement;
} {
  const dialog = document.createElement("dialog");
  dialog.className = "search-dialog";
  dialog.setAttribute("aria-label", label("search"));

  const form = document.createElement("div");
  form.className = "search-bar";
  const input = document.createElement("input");
  input.type = "search";
  input.className = "search-input";
  input.placeholder = label("query");
  input.setAttribute("aria-label", label("search"));
  input.autocomplete = "off";
  input.spellcheck = false;
  form.append(input);
  dialog.append(form);

  const status = document.createElement("p");
  status.className = "search-status";
  status.textContent = label("emptyQuery");
  dialog.append(status);

  const list = document.createElement("ul");
  list.className = "search-results";
  list.setAttribute("role", "listbox");
  dialog.append(list);

  const hint = document.createElement("p");
  hint.className = "search-hint";
  hint.textContent = label("hint");
  dialog.append(hint);

  document.body.append(dialog);
  return { dialog, input, list, status };
}

/** One row: the match's title, its page, and a snippet of its body. */
function resultRow(entry: SearchEntry, position: number): HTMLLIElement {
  const li = document.createElement("li");
  li.setAttribute("role", "option");
  li.id = `search-option-${position}`;
  li.className = "search-result";
  // The entry's own root-relative URL; resolved against the site root when
  // the row is chosen.
  li.dataset["url"] = entry.u;
  const page = document.createElement("span");
  page.className = "search-page";
  page.textContent = entry.p;
  const title = document.createElement("span");
  title.className = "search-title";
  title.textContent = entry.t;
  const snippet = document.createElement("span");
  snippet.className = "search-snippet";
  snippet.textContent = entry.x ?? "";
  li.append(page, title, snippet);
  return li;
}

function initSearch(): void {
  const openButton = document.getElementById("search-open");
  if (openButton === null) return;

  let dialog: HTMLDialogElement | undefined;
  let input: HTMLInputElement | undefined;
  let list: HTMLUListElement | undefined;
  let status: HTMLParagraphElement | undefined;
  let current: SearchEntry[] = [];
  let selected = 0;

  const syncSelection = (): void => {
    if (list === undefined) return;
    [...list.children].forEach((li, at) => {
      const active = at === selected;
      li.classList.toggle("is-active", active);
      (li as HTMLElement).setAttribute("aria-selected", active ? "true" : "false");
      if (active) li.scrollIntoView({ block: "nearest" });
    });
    input?.setAttribute("aria-activedescendant", `search-option-${selected}`);
  };

  const render = (): void => {
    if (list === undefined || status === undefined || input === undefined) return;
    const query = input.value.trim().toLowerCase();
    if (query !== "" && index === undefined) {
      // The index is still on its way; the open() promise re-renders it in.
      return;
    }
    current =
      query === ""
        ? []
        : index!.filter((entry) => matches(entry, query)).slice(0, 20);
    selected = 0;
    list.textContent = "";
    if (query === "") {
      status.textContent = label("emptyQuery");
    } else {
      for (const [at, entry] of current.entries()) {
        list.append(resultRow(entry, at));
      }
      status.textContent =
        current.length === 0
          ? label("noResults")
          : `${current.length} ${label("results")}`;
    }
    syncSelection();
  };

  const open = (): void => {
    if (dialog === undefined) {
      const built = buildDialog();
      dialog = built.dialog;
      input = built.input;
      list = built.list;
      status = built.status;
      input.addEventListener("input", render);
      input.addEventListener("keydown", (event) => {
        if (event.key === "ArrowDown" && current.length > 0) {
          event.preventDefault();
          selected = Math.min(selected + 1, current.length - 1);
          syncSelection();
        } else if (event.key === "ArrowUp" && current.length > 0) {
          event.preventDefault();
          selected = Math.max(selected - 1, 0);
          syncSelection();
        } else if (event.key === "Enter") {
          event.preventDefault();
          const picked = current[selected];
          if (picked !== undefined) {
            dialog?.close();
            window.location.href = openEntryUrl(picked);
          }
        }
      });
      list.addEventListener("click", (event) => {
        const row = (event.target as HTMLElement).closest(".search-result");
        if (row !== null) {
          dialog?.close();
          const target = (row as HTMLElement).dataset["url"] ?? "#";
          window.location.href = new URL(target, SITE_ROOT).toString();
        }
      });
    }
    void loadIndex().then(
      () => {
        if (input?.value.trim() !== "") render();
      },
      (error: unknown) => {
        if (status !== undefined) {
          status.textContent =
            error instanceof Error ? error.message : String(error);
        }
      },
    );
    input!.value = "";
    input!.placeholder = label("query");
    input!.setAttribute("aria-label", label("search"));
    dialog.setAttribute("aria-label", label("search"));
    const hint = dialog.querySelector<HTMLParagraphElement>(".search-hint");
    if (hint !== null) hint.textContent = label("hint");
    render();
    dialog.showModal();
    input!.focus();
  };

  openButton.addEventListener("click", open);
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      if (dialog?.open) {
        dialog.close();
      } else {
        open();
      }
    } else if (event.key === "Escape" && dialog?.open) {
      // Native modal Escape closes the dialog on its own; this explicit
      // branch keeps the same contract when the event is synthesized
      // (tests, assistive tooling) and never reaches the browser UI layer.
      dialog.close();
    }
  });
}

/* ---------- Labels ---------- */

/** Re-label the chrome when the page's language changes. */
function applyLabels(): void {
  const search = document.getElementById("search-open");
  if (search !== null) search.setAttribute("aria-label", label("search"));
  const theme = document.getElementById("theme-toggle");
  if (theme !== null) syncThemeButton(theme as HTMLButtonElement);
  const menu = document.getElementById("nav-toggle");
  if (menu !== null) menu.setAttribute("aria-label", label("menu"));
  if (dialogOpen()) {
    // An open dialog's labels re-render on the next query; the closed ones
    // are rebuilt on open. Only the placeholder and the hint need a pass.
    const bar = document.querySelector<HTMLInputElement>(".search-input");
    if (bar !== null) {
      bar.placeholder = label("query");
      bar.setAttribute("aria-label", label("search"));
    }
    const hint = document.querySelector<HTMLParagraphElement>(".search-hint");
    if (hint !== null) hint.textContent = label("hint");
  }
}

function dialogOpen(): boolean {
  return document.querySelector<HTMLDialogElement>(".search-dialog")?.open === true;
}

initTheme();
initNav();
initSearch();
applyLabels();

new MutationObserver(applyLabels).observe(root, {
  attributes: true,
  attributeFilter: ["data-lang"],
});
