# @play-rho/site

The rho website: a static build of two pages — the landing page (`index.html`)
and the playground (`playground/index.html`) — published to GitHub Pages under
the `/rho/` sub-path.

## Build and preview

```sh
pnpm build                     # from the repo root, or: pnpm --filter @play-rho/site build
pnpm --filter @play-rho/site preview   # serve dist/ locally
node packages/site/test/browser.mjs --out /tmp/rho-shots   # screenshots (needs Chrome)
pnpm --filter @play-rho/site test      # static + real-browser tests
```

The build (`build.mjs`) bundles the page scripts with esbuild, highlights the
landing page's code cards at build time with the compiler's own lexer, and
copies both pages into `dist/`. Every URL in the output is relative, so the
site works from any directory — a local preview, GitHub Pages' `/rho/`
sub-path, or a domain root.

## The editor

The playground's editor is CodeMirror 6 (`@play-rho/playground`'s
`cm-editor`/`cm-lang`), bundled into `assets/playground.js`. Syntax coloring
comes from the compiler's own lexer (`tokenSpansOf`), rendered as CodeMirror
mark decorations — the same token source the build-time highlighter uses, so
both always agree. Completions (auto-triggered while typing), hover tooltips,
diagnostics squiggles and occurrence marks are CodeMirror extensions built on
the language services in `@play-rho/playground`; the F2 rename box and the
transient note are small hand-rolled overlays anchored with `coordsAtPos`.
Indentation follows rho's brackets (`indent.ts` in the same package): Enter
after a line that leaves one open goes a unit further in, and a closing bracket
typed at the start of a line lines up with the line that opened it.

The landing page and the run worker import `@play-rho/playground/core` — a
subpath that excludes CodeMirror — so the editor bundle never reaches them.

## Bilingual copy (EN / 简体中文)

Both languages live at one URL. The mechanism (see `src/assets/i18n.ts`):

- The HTML ships the English text; every translatable piece carries a
  `data-i18n` key (plus `data-i18n-html` for copy embedding `<code>`/`kbd`
  markup, and `data-i18n-attr="attr:key;…"` for attributes like
  `aria-label`).
- `applyLang(lang)` swaps the text of all marked elements from the
  `STRINGS` dictionary, updates `<html lang>` (`en` / `zh-CN`), and fires the
  page's `onLangChange` listeners so dynamic panels (status line, result,
  diagnostics, benchmark cells) re-render in the new language.
- A tiny inline script in each page's `<head>` applies the saved choice from
  `localStorage` (`rho.lang`) before the first paint; without a saved choice
  it falls back to the browser language, then to English.

This was chosen over separate `/zh/` pages because the site must stay under
GitHub Pages' `/rho/` sub-path with relative URLs only: one URL per page
means no duplicated page files, no redirect logic, and the language toggle
cannot ever produce a broken link. The cost is that the copy is applied by
JavaScript; without JS visitors see the English default, which matches the
previous site's behavior. The dictionary is checked for key parity and for
completeness against the built pages by the test suite.

## Content

The landing page has no status/work-log section by design: copy describes
what rho is, not what it lacks. The "language" section is six feature groups
with short, durable copy; the "Install" section keeps the build-from-source
steps. The integration of new language features into this copy happens after
the language lanes merge.
