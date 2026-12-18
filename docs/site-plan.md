# The rho Website — Rewrite Plan

Status: adopted baseline for the site rewrite lane. The executed proof of this
plan (the design system, the new chrome and the landing page) shipped with this
document; everything else is queued in the migration waves at the end.

---

## a. AUDIT — where the site stands

### What the site is today (not what the rewrite briefing assumed)

The site already passed through two earlier modernizations (the React port and
the NAV2 chrome wave), so several things this plan was asked to introduce are
already in place. The audit states what exists, because the rewrite's real job
is the delta on top of it.

**Architecture.** `packages/site` is a React 19 + React Router v8
(framework-mode) app, prerendered to one static `.html` per route with
`ssr: false` and an explicit prerender list. Navigation is full-page (plain
`<a>`, no client routing) because pages carry engines. Three build steps:
`prepare.mjs` (build-time data: decorated bodies, rho doc, showcase renders,
the vite-plugin probe, bench numbers), the router build (prerender), and
`postprocess.mjs` (flatten, depth-rewrite asset URLs, esbuild `compiler.js`,
copy std units, search index, reference check, size report). Every URL is
relative; GitHub Pages serves it under `/rho/` with `.nojekyll`.

**Page inventory** (route → source → pinned by):

| Route | Body source | Engine | Pinned by |
|---|---|---|---|
| `/` | `src/index.html` (decorated) | `landing.ts` (cards, live bench table) | landing sections law, lab-table pin, math/imgkit anti-stale, `?selftest` browser run, language toggle |
| `/playground/` | `src/playground/index.html` | `playground.ts` (CM6 editor, worker) | top-down layout, runs/traps/loops, stdin, media, exports, projects, completion, quick fixes, format/rename, share, outlines |
| `/guide/` | `src/guide/index.html` | docs-cards | every card compiles and runs; tooling section (relocated from the landing) |
| `/spec/` | `spec/overview.md` via `prepare.mjs` | docs-cards + outline | cards run, outline lands and sticks, EN/zh heading-hash pins |
| `/spec/style/` | `spec/style.md` | docs-cards | renders the repo's style guide |
| `/interop/` | `src/interop/index.html` + generated glue/d.ts | interop demo (worker) | real vite-plugin build; rows from `rho_abi`; edited module recompiles; extern-bound card is `data-static` |
| `/examples/` | generated from `examples/` | docs-cards | every example runs, matches `// expect:` |
| `/std/` | `src/std/index.html` + generated cards | docs-cards | four flagship cards compile against real units |
| `/std/<unit>/` ×41 | generated from `rho doc` + unit source | source panel, toc | module doc intro + doc sections + doc blocks per unit; source `?std=` deep link; per-unit chunk budgets |
| `/api/` | generated (`rho doc` + builtins) | doc fences | 9 doc fences round-trip; switch translates prose around tables |
| `/bench/` | `src/bench/index.html` + `lab/results/baseline.json` | live bench (worker) | tables cell-for-cell vs baseline.json; worker gates on checksums; live run at small sizes |
| `/changelog/` | `CHANGELOG.md` (+ zh twin) | none (static doc) | one section per release, TOC, EN/zh sentinel pins |
| `/404.html` | `src/404.html` | self-contained upward probe | bilingual, themed, works at any depth |

Chrome (every page): `app/chrome/topbar.tsx` — grouped nav (Learn /
Reference / Ecosystem / Project, one chrome-level `NAV_GROUPS`), search dialog
(`Cmd/Ctrl+K`, lazy `search-index.json`), theme toggle (dark default, OS
follow, persisted), EN/中文 switch, mobile drawer with collapsible groups.
`app/boot.ts` applies saved language/theme pre-paint.

**Tests** (`test/site.test.mjs` ~5.9k lines, plus `std-units`, `runner`,
`media-in`): static pins on the prerendered HTML for everything above, byte
budgets on every chunk (tripwires at 2× measured, per the owner's no-byte-
chasing law), and real-browser runs through `test/browser.mjs` (contrast ≥ 4.5
in both schemes on named probes, keyboard walk with visible focus per stop,
drawer behavior, search ranking, phone overflow = 0 on every route, landing
`?selftest` compiling and running every card and benchmark).

### What is good (keep — these are laws, not preferences)

1. **Relative URLs everywhere**, enforced by postprocess's reference check and
   the suite. GitHub Pages `/rho/` works.
2. **The compiler ships once** as `assets/compiler.js`, esbuild-bundled,
   Node-free, lazily loaded. Execution always in a worker with a time limit.
3. **Nothing hand-copied**: every shown program or number is generated from
   the real sources at build (examples, std sources, `rho doc`, showcase
   renders, `lab/results/baseline.json`), and anti-stale pins re-derive them.
4. **Every rho snippet linked or marked static** (the SITECODE contract), with
   the link's payload byte-equal to the shown source — enforced site-wide.
5. **Bilingual by construction**: every page prerenders English and swaps to
   zh live via `data-i18n`; parity is pinned (fallback-equals-dictionary,
   markdown heading hashes, chrome labels complete in both).
6. **Honest budgets**: size ceilings are tripwires at 2× measured, not goals.
7. **A11y already real**: visible focus on every Tab stop (browser-walked),
   aria-current nav, disclosure panels, contrast probes ≥ 4.5 in both schemes.

### What is weak (the rewrite's actual work, named)

1. **IA depth is flat under a four-group dropdown.** The nav names groups, but
   every page is a peer; there is no section landing pattern (Docs hub), no
   breadcrumbs on the 41 unit pages (only "Std" marks current), and the style
   guide (`/spec/style`) is invisible in the nav — reachable only from the
   spec page's body and search.
2. **Docs pages have no local navigation.** Guide, spec, examples carry long
   bodies with no sidebar TOC (the spec has one outline; guide and examples
   have none), no "next/prev" flow, no reading position.
3. **Search is title/section-grep, not search.** No stemming, no prefix
   ranking, no zh segmentation (zh queries match by substring luck), no
   keyboard result preview; index is one 242 KB JSON fetched whole.
4. **Mobile is responsive but not re-thought.** The landing's tour tables and
   showcase grids stack, but the 390 px landing still renders desktop-
   proportioned hero type; the drawer duplicates the desktop structure instead
   of a designed mobile IA; tables scroll instead of re-flowing.
5. **The landing buries the proof.** The hero's only evidence of "deterministic
   memory" is prose; the live-run affordance (the strongest demo the language
   has) sits 3–5 screens down, and the tour's four cards read as a wall of
   similar-looking blocks with weak visual hierarchy between stops.
6. **Design tokens are informal.** Colors, radii and speed are tokens, but
   type sizes, spacing and z-index are ad-hoc per rule (14 distinct font sizes
   on the landing alone, spacing values 4–96 px with no scale). Two CSS
   copies of the light palette (media-query + pinned) must be kept in sync by
   hand. A component consuming the system cannot be trusted consistent
   because there is no system, only conventions.
7. **Perf budget structure**: React + router (~92 KB gzip shared runtime)
   loads on every page including pure-static docs pages. Acceptable, but the
   rewrite should stop the chrome chunk from growing with each page feature
   (search dialog already moved once to keep `root` under 4 KB).
8. **A11y residue**: the lang switch has no `aria-label` in the drawer's
   narrow layout (it does via the group), tables lack `scope` on some
   generated rows (they have it), and `aria-live` is missing on async output
   strips (run results appear silently for screen readers).
9. **No redirect layer**: any future URL change (e.g. moving `/spec/style`)
   would 404 against already-published links; there is no static redirect
   convention yet.

## b. TARGET IA

go.dev-inspired, adapted to rho's smaller surface. Five top-level destinations
plus the repo; the group model stays (the chrome's `NAV_GROUPS` survives as
the implementation of this map), with two changes: **Docs becomes a real hub
page**, and **the std reference gains its own identity** distinct from API.

### The map

| Destination | Contents |
|---|---|
| **Docs** (hub at `/docs/`) | Guide (`/docs/guide/`), Language overview (`/docs/spec/`), Style guide (`/docs/spec/style/`), Interop (`/docs/interop/`), Examples gallery (`/docs/examples/`) — each with a local TOC sidebar and prev/next |
| **Playground** (`/playground/`) | unchanged URL, unchanged laws (worker, time limit) |
| **Lib** | Std index (`/std/`), 41 unit pages (`/std/<unit>/`), API reference (`/api/`), Benchmarks (`/bench/`) |
| **Spec** | keeps `/spec/` as alias of the language overview (canonical `/docs/spec/`) |
| **Changelog** (`/changelog/`) | unchanged |
| Repo | GitHub (external) |

### Full URL map old → new

| Old | New | Redirect page needed |
|---|---|---|
| `/` | `/` | no |
| `/guide/` | `/docs/guide/` | yes |
| `/spec/` | `/docs/spec/` (alias `/spec/` kept) | alias, not redirect: prerender both paths' `index.html` from one source |
| `/spec/style/` | `/docs/spec/style/` | yes |
| `/interop/` | `/docs/interop/` | yes |
| `/examples/` | `/docs/examples/` | yes |
| `/std/` | `/std/` | no |
| `/std/<unit>/` ×41 | `/std/<unit>/` | no |
| `/api/` | `/api/` | no |
| `/bench/` | `/bench/` | no |
| `/changelog/` | `/changelog/` | no |
| `/playground/` | `/playground/` | no |
| `/docs/` (new) | Docs hub | new page |

**Redirect-compatibility concerns (static hosting — no server config).**
GitHub Pages serves files; the only redirect that works is a page whose HTML
(or meta refresh) sends the visitor on. The convention this plan adopts:

1. **One static redirect page per moved route**: `dist/<old>/index.html`
   containing `canonical` + `meta refresh 0` + a visible "moved" link with the
   new href, generated by postprocess from a single REDIRECTS table
   (`[{from: "guide/", to: "docs/guide/"}]`). Relative URLs in the redirect
   page resolve from the old route's depth, keeping the relative-path law.
   Meta refresh is honored by crawlers when canonical is present; for humans
   it is instant.
2. **Preserved query semantics**: the playground's `?code=`/`?std=`/share URLs
   are route-stable (the playground never moves), so redirects never carry
   queries. Doc-page moves lose only `#anchors`; the redirect table therefore
   maps the anchor names too when a page's section ids change (v1: ids are
   kept stable so this stays empty).
3. **search-index.json** updates the same build; old anchors die with the old
   index.
4. **The 404 page** stays the last-resort bilingual way home (already
   self-contained with an upward root probe).
5. **Cost control**: redirects are one more prerendered file each; the
   reference check learns `data-redirect` pages (they carry no assets, so no
   budget impact).

### Navigation changes

- The five destinations become the top bar's items: **Docs** (dropdown: Guide,
  Spec, Style, Interop, Examples), **Playground**, **Lib** (dropdown: Std, 41
  units' parent index, API, Bench), **Changelog**, **Repo**. Same grouped-nav
  implementation, new membership — pinned by the shared-navigation test,
  updated once.
- **Breadcrumbs** on all generated pages (`Lib / Std / regex`), skipping the
  landing.
- **Local TOC sidebars** on guide/spec/examples (the spec's outline component
  generalized), sticky at ≥ 981 px, collapsed strip on mobile (the pattern the
  std unit pages already use).
- **Docs hub page**: short landing for the Docs section — cards for Guide /
  Overview / Style / Interop / Examples with one-line pitches (reuses the std
  index card grid), so `/docs/` is never a bare redirect target.

## c. VISUAL SYSTEM

One design system, one stylesheet, tokens first. This section is the spec the
executed proof implements; the token names below are the ones now in
`site.css`.

### Type scale (fluid where it matters)

| Token | Value | Use |
|---|---|---|
| `--fs-display` | `clamp(2.5rem, 5.2vw, 3.75rem)` / lh 1.05 / ls −0.03em | hero h1 |
| `--fs-h2` | `clamp(1.7rem, 3vw, 2.25rem)` / lh 1.15 / ls −0.02em | section heads |
| `--fs-h3` | `1.35rem` / lh 1.3 | card/tour heads |
| `--fs-h4` | `1.1rem` / lh 1.35 | sub-heads |
| `--fs-body` | `1rem` / lh 1.7 | body copy |
| `--fs-lede` | `1.125rem` / lh 1.65 | section ledes, hero lede |
| `--fs-small` | `0.875rem` | notes, captions |
| `--fs-mono` | `0.875rem` / lh 1.65 | code blocks |
| `--fs-mono-sm` | `0.8125rem` | chips, table code |

Font stacks stay: `--sans` system stack with PingFang/YaHei for zh; `--mono`
ui-monospace stack. No webfonts (zero-request typography stays a law).

### Spacing scale

`--space-1..8`: 4, 8, 12, 16, 24, 32, 48, 64 px. Section rhythm =
`--space-8` top / bottom on desktop, halved under 520 px. Component padding
uses the scale (cards `--space-4`, bars `--space-2 --space-3`); gutter
`--space-5`. No raw px values outside the token block (one documented
exception set: hairline borders).

### Color tokens (light + dark)

Structural tokens are unchanged in name (`--bg`, `--panel`, `--panel-soft`,
`--panel-hover`, `--border`, `--border-strong`, `--text`, `--muted`,
`--faint`, `--accent`, `--accent-ink`, `--accent-soft`, `--accent-softer`,
`--hl`, `--ok`, `--err`, `--warn`, `--code-bg`, `--code-text`, `--tk-*`,
`--shadow-sm/md`, `--glow`) — every existing rule and test probe keeps
working. The system's additions:

- **A single palette definition**: the light values are written once as
  `:root { --light-*: … }` custom properties, then consumed by both the
  `prefers-color-scheme` branch and `[data-theme="light"]` — the current
  hand-duplicated block becomes impossible to desync.
- **Semantic roles** alias the primitives: `--ink` (text on page),
  `--ink-soft` (muted), `--surface` (page bg), `--surface-raised` (panels),
  `--line`, `--line-strong`, `--brand`, `--brand-contrast`, `--good`,
  `--bad`, `--caution`. New components use the semantic names only.
- Contrast floors (measured by the browser suite, kept): body text ≥ 4.5:1 on
  every surface in both schemes; `--accent` on `--accent-ink` ≥ 4.5:1; the
  faint tier ≥ 4.26:1 light / 5.57:1 dark (current measured).

### Component inventory

| Component | Notes |
|---|---|
| Topbar | sticky, blur, height 60/54; brand + version tag; grouped nav disclosures; tools (search, theme, lang) |
| Footer | two rows: license + links; quiet |
| Nav group/panel | disclosure button + panel, current-group mark, aria-current on the page link |
| Drawer | phone nav: full-width rows, collapsible groups, pre-expanded current group |
| Search dialog | `<dialog>`, input, ranked results, keyboard drive, hints row |
| Button | `.btn`, `-primary`, `-small`; icon buttons 34×30 |
| Code card | bar (dots, name, playground link, copy, run) + highlighted code + run-output strip |
| Doc fence | `figure.api-doc-code`: code + playground anchor + copy |
| Table | `.table-scroll` card, uppercase small-caps header, mono numerals, hover row |
| Card | `.feature`-class content card with top accent line on hover |
| Terminal | install snippet: prompt/out coloring |
| Eyebrow | small-caps accent label above heads |
| Facts chip | pill with accent dot (hero) |
| Sidebar TOC | sticky outline (spec/std pattern generalized) |
| Breadcrumb | new: `Lib / Std / regex`, muted, last segment ink |
| Output strip | `.run-output` idle/running/done/error states — gains `aria-live="polite"` in the rewrite |
| Badge | `.card-expect` result chip |

### A11y requirements (laws)

- Contrast ≥ 4.5:1 for text on every surface, both schemes — browser-probed
  per page (existing test extended to new components).
- Every Tab stop shows a visible focus ring (2 px `--accent`, offset 2);
  the keyboard-walk test pins the chrome's stop order — new chrome keeps the
  order: brand → groups → search → theme → lang.
- Disclosure panels: `aria-expanded`/`aria-controls`, Escape closes and
  restores focus (implemented; keep).
- New in the rewrite: `aria-live="polite"` on run outputs and bench notes;
  `aria-current="location"` on breadcrumbs; skip-to-content link evaluated
  against the tab-order pin (adding one costs a re-pin — decision deferred to
  the chrome wave, listed in the debt register).

### Mobile behavior

- Breakpoints: 980 px (two-column grids stack, nav folds to drawer), 520 px
  (tight rhythm, wrapping table cells, code at `--fs-mono-sm`).
- Tables: scroll-inside-card at all widths (existing law, zero page overflow
  pinned at 390 px); landing lab table additionally clipped-shot at 390 px in
  the picture pass.
- Hero: fluid type via the scale; the two-column hero stacks with the code
  card first at ≤ 520 px (proof before pitch on a phone).
- Touch: hover-only affordances (dropdown hover-open, hover toolbars) are
  gated on `(hover: hover) and (pointer: fine)` (implemented; keep).

## d. PLAYGROUND REDESIGN SPEC

The briefing asked for a CodeMirror 6 vs custom-editor decision. It is already
decided and shipped: the editor **is** CodeMirror 6
(`@play-rho/{state,view,commands,language,lint,autocomplete}` in
`packages/playground`), with a rho language mode (`cm-lang.ts`), lint
integration, hover tooltips, completions, occurrences, and the site's tests
exercising it in a real browser. What follows is the honest comparison the
decision rested on, then the remaining UX deltas this plan commits to.

### Editor comparison (as built)

| Capability | Custom textarea editor (pre-2026) | CodeMirror 6 (current) | Monaco | Ace |
|---|---|---|---|---|
| rho-aware highlighting | manual overlays | lexer-backed mode (always agrees with the compiler) | manual grammar | manual grammar |
| Diagnostics as you type | none | CM lint + compile-on-idle (worker/typecheck on keystroke allowed; execution stays in the worker) | possible, heavier | manual |
| Completions | none | context-aware (members, traits, std modules, whole-form kw) | good, heavy | basic |
| Quick fixes UI | none | custom tooltip strip over CM ranges | possible | none |
| Occurrences / rename (F2) | none | custom facet on CM | built-in | partial |
| Format (Alt+Shift+F) | none | custom command + context menu | none built-in | none |
| Bundle cost | ~0 | ~140 KB gzip shared by pages that use it | ~600 KB+ | ~250 KB |
| Integration cost | low | paid already | high (theming, a11y) | medium |
| Worker/typecheck fit | — | proven: compile in page thread is pure JS over the shared compiler bundle, execution only ever in the worker | same possible | same possible |

**Recommendation: CodeMirror 6 — confirmed, do not revisit.** Monaco's weight
and a11y cost buy nothing rho's services don't already provide; a custom
editor would have to re-grow six years of CM. The site law stays: the editor
never executes; the worker does, under the time limit.

### Modern-editor UX deltas still open (the actual redesign work)

1. **Gutter markers**: error/warning positions currently render as squiggles
   only; add the lint gutter (CM `lintGutter`) so a glance finds the worst
   line. Cheap, no law touches it.
2. **Status line**: line:col, tab size, rho version, and the last run's time
   in a quiet strip above the output — turns "where am I" from a hover into a
   read.
3. **Settings**: font size (editor-scoped, persisted `rho.pg.font`), theme
   follows the site theme (already true), "wrap long lines" toggle. A three-
   control popover; no new chunk (rides `playground.ts`).
4. **Keyboard help**: a `?` shortcut sheet (modal) listing the chords the
   menus already name — F2, Alt+Shift+F, Ctrl/Cmd+Enter, Ctrl+Space, Esc.
5. **Examples menu**: the `<select>` picker becomes a searchable command
   palette entry (reuses the search dialog's ranking against the examples'
   titles/tags) — the select stays as the no-JS/fallback affordance.
6. **Share UX**: the share panel already produces `?code=` URLs; add a
   "copy link" affordance next to it and a length warning near the URL cap
   (the longest gallery link is 9.4 KB — fine, but say so).
7. **Mobile editor**: the 440 px fixed editor height stays; add a floating
   Run thumb (the action bar is below the fold on phones).

## e. BUILD PIPELINE

The three-step pipeline survives; the rewrite formalizes it.

### Prerender architecture (what prepare.mjs becomes)

- **`prepare.mjs` stays the single data authority**, split internally into
  clearly banded sections (it already is, informally): sources → decorate →
  per-page generation → generated data (`app/data/generated/*.json` + route
  tables + per-unit page modules). The rewrite's change: the generated-data
  contract is named — routes render `{mainClass, body}` payloads and nothing
  else; any new page joins by (a) a `src/<page>/index.html` fragment, (b) a
  route entry, (c) a copy layer, (d) a `PAGES` row in the tests, (e) a
  `PAGE_ORDER` row in postprocess. This five-point checklist goes in the site
  README.
- **Compile-at-build + run-at-build stay laws.** Every shown program compiles
  at build (the cards' links encode the source), outputs shown as build
  results (mathpaper, imgkit, vite-plugin probe) are produced by the build,
  and live numbers come only from `lab/results/baseline.json` — stale or
  missing fails the build.
- **`postprocess.mjs` gains**: the REDIRECTS table emitter (section b), and a
  `#anchors` stability check (a section id that disappeared from a page while
  the search index still names it fails the build).
- **Marker splices use replacer functions, never replacement strings.** This
  lane fixed a real bug here: `.replace(marker, html)` collapsed `$$` in a
  regex doc fence on /api (the SITECODE round-trip caught it). The convention
  is now repo law with a comment at the splice sites.

### Page-by-page test law

- Every page keeps: static pins (prerendered HTML), a copy-layer completeness
  pin (both languages), and where the page runs things, a browser test that
  actually runs them (`?selftest` harness pattern where a full click-walk is
  impractical).
- New chrome work extends three existing browser tests rather than adding
  parallel ones: contrast probes (add the new selectors), the keyboard walk
  (same stop count discipline), phone overflow (every route).
- Budgets: tripwires at 2× measured; a wave that moves a number records the
  measurement in the ceiling comment and bumps once. CSS joins the same
  discipline (ceiling today: 36 KB gzip; measured 19.8).

### zh parity mechanism (unchanged in kind, tightened)

- One copy layer per page (`*_copy.ts`), EN + zh; the prerendered HTML ships
  English with `data-i18n` keys; a live switch swaps. Pins: (1) every
  `data-i18n` key renders from the registered layers in both languages;
  (2) the shipped English fallback equals the EN dictionary value; (3) chrome
  labels complete in both; (4) markdown-source pages (spec, changelog,
  style) pin heading counts + content hashes against their zh twins, with
  the re-pin recipe written at the pin.
- The rewrite adds: a build-time key-lint (prepare fails on an EN key missing
  a zh twin) so parity stops being test-caught and becomes build-caught.

### Search index strategy

- Keep the read-back-from-prerendered-HTML principle (the index can only
  contain what ships). Improvements, in order: (1) record per-entry language
  (strip the zh chunk text at build — the zh text lives in the copy layers,
  so the index can carry zh entries keyed `u` + `lang: "zh"`); (2) add a
  trivial scorer upgrade: exact-prefix title matches rank above substring
  body matches (pure build/index-side, no new deps); (3) split the index per
  top-level section (`search/docs.json`, `search/lib.json`, …) fetched by
  need — the whole-file fetch is 242 KB and grows with the site.

## f. MIGRATION PLAN

### Decision: in-place, behind the shared design system (confirmed)

A parallel `packages/site-v2` was weighed and rejected:

- Every page's contract is enforced by tests that read **the built site**; a
  v2 fork would fork the tests, and forked tests stop pinning the laws
  (relative URLs, snippet links, zh parity, budgets) — the exact failure mode
  the project's test culture exists to prevent.
- The chrome, tokens and build pipeline are already shared infrastructure in
  one package; there is no technical seam that needs a second package to
  cross.
- The lane history (NAV2, SITECODE, clickcode) shows in-place waves landing
  green with pinned budgets repeatedly. No hard blocker for this rewrite was
  found.

**Therefore: in-place, page-by-page, each wave landing the full suite green.**

### Ordered waves (each = one lane, tests green, budgets re-measured)

1. **Design system + chrome + landing** — *this wave, shipped.* Tokens
   (type/spacing/semantic color), single-source light palette, restyled
   chrome, landing rewrite. Everything else depends on these tokens.
2. **Docs IA wave**: the `/docs/` hub, moves (`guide`, `spec/style`,
   `interop`, `examples`), the REDIRECTS emitter, breadcrumbs, nav membership
   change (one shared-navigation re-pin), sidebar TOCs on the moved pages.
   Depends on wave 1's components only.
3. **Landing → docs pages reskin**: guide, examples, spec, spec/style, std
   index, api, changelog, bench — one wave each where the page is large
   (guide, spec), else batched. Each wave: same markup contracts (`data-i18n`
   keys, card classes, table structures), new visual system classes only.
4. **Playground UX wave**: section d's deltas (lint gutter, status line,
   settings, keyboard sheet, palette picker, share affordances, mobile Run).
   Independent of 2–3 except tokens.
5. **Search wave**: per-section indexes, zh entries, scorer upgrade.
   Depends on wave 2 (section boundaries = URL layout).
6. **Deletion wave**: everything the deletion list names, after the last
   consumer wave lands.

### Deletion list (what dies)

- The duplicated light-palette CSS block (replaced by the single-source
  palette this wave).
- The landing's hero drafting-grid pseudo-element if the new hero keeps the
  cleaner canvas (decision landed: kept, subtle).
- `landing-copy.ts` keys orphaned by the landing rewrite (checked by the
  copy tests — any key left unused fails nothing today; the key-lint in
  wave 2 will, so they are removed now).
- The per-page hand-authored relative-prefix logic wherever the chrome's
  `depthPrefix` covers it (already true for topbar/footer; page bodies keep
  their authored-relative hrefs by law — those do NOT die).
- After wave 5: the whole-file `search-index.json` fetch path (kept one
  release for stale-cached clients, then deleted).
- Never deleted: `?selftest` harnesses, the `data-static` marks, the worker
  time limit, the `.nojekyll` write.

### Debt register (what this wave did not do)

- Landing zh copy beyond what the chrome and existing keys carried (no new
  translation work was needed — the rewrite reused the existing bilingual
  keys verbatim).
- The skip-to-content link (blocked on the tab-order pin; see section c).
- `aria-live` on run outputs (listed in c; lands with the docs-page reskin
  wave since it touches every card engine's output path).
- Per-section search indexes, redirects, TOCs, breadcrumbs — waves 2/5.
