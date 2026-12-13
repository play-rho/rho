# @play-rho/site

The rho website: a static build of six pages — the landing page
(`index.html`), the playground (`playground/index.html`), the language guide
(`guide/index.html`), the JavaScript interop page (`interop/index.html`), the
examples gallery (`examples/index.html`) and the standard-library reference
(`std/index.html`) — published to GitHub Pages under the `/rho/` sub-path.

## Build and preview

```sh
pnpm build                     # from the repo root, or: pnpm --filter @play-rho/site build
pnpm --filter @play-rho/site preview   # serve dist/ locally
node packages/site/test/browser.mjs --out /tmp/rho-shots   # screenshots (needs Chrome)
pnpm --filter @play-rho/site test      # static + real-browser tests
```

The build (`build.mjs`) bundles the page scripts with esbuild, highlights
every code card at build time with the compiler's own lexer, and copies the
pages into `dist/`. The rho code shown anywhere comes from the real sources:

- cards carrying `data-example="01-fibonacci.rho"` get the file from
  `examples/` through the same plugin the page scripts use, so a page can
  only show programs that exist;
- cards carrying `data-inline` hold their source in an HTML comment, which
  the build highlights in place and (where the card documents a result, in
  `data-expect`) the test suite compiles and runs;
- the std reference is generated from `std/*.rho` itself — taglines,
  signatures and per-function summaries — and the units a runnable card
  imports are copied beside the assets so the browser resolves the imports
  exactly like the CLI;
- the interop page compiles its own demo module at build time and shows the
  `.d.ts` and glue excerpt `rho build --web` generates for it, byte for byte
  (glue generation comes from `@play-rho/cli`).

Every URL in the output is relative, so the site works from any directory —
a local preview, GitHub Pages' `/rho/` sub-path, or a domain root.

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

The landing page, the docs pages, the interop page and the run worker import
`@play-rho/playground/core` — a subpath that excludes CodeMirror — so the
editor bundle never reaches them. The interop page's boundary calls run in
their own worker (`interop-worker.ts`), which implements the same
alloc/write/call/read/free contract the generated glue does.

## Bilingual copy (EN / 简体中文)

Both languages live at one URL. The mechanism (see `src/assets/i18n.ts`):

- The copy is split into layers: `i18n.ts` carries the machinery and the
  strings every page shares; `landing-copy.ts`, `pg-copy.ts` and one file per
  docs page carry the rest. A page registers its layers with `registerCopy`
  before `applyLang`, so each page bundle carries only its own strings.
- The HTML ships the English text; every translatable piece carries a
  `data-i18n` key (plus `data-i18n-html` for copy embedding `<code>`/`kbd`
  markup, and `data-i18n-attr="attr:key;…"` for attributes like
  `aria-label`).
- `applyLang(lang)` swaps the text of all marked elements, updates
  `<html lang>` (`en` / `zh-CN`), and fires the page's `onLangChange`
  listeners so dynamic panels (status line, result, diagnostics, benchmark
  cells, export rows, unit taglines) re-render in the new language.
- A tiny inline script in each page's `<head>` applies the saved choice from
  `localStorage` (`rho.lang`) before the first paint; without a saved choice
  it falls back to the browser language, then to English.

This was chosen over separate `/zh/` pages because the site must stay under
GitHub Pages' `/rho/` sub-path with relative URLs only: one URL per page
means no duplicated page files, no redirect logic, and the language toggle
cannot ever produce a broken link. The cost is that the copy is applied by
JavaScript; without JS visitors see the English default, which matches the
previous site's behavior. The layers are checked for key parity, against
collisions, and for completeness against the built pages by the test suite.

## Content

No page has a status/work-log section by design: copy describes what rho is,
not what it lacks. The landing page's "language" section is six feature
groups with short, durable copy; the "Install" section keeps the
build-from-source steps. The std reference's per-unit taglines and the
example titles are localized in their copy layers; the std units' per-function
summaries stay English (they sit beside signatures, like code documentation).
The integration of new language features into this copy happens after the
language lanes merge.
