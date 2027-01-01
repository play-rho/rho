# mathpaper — a small math-formula-to-SVG pipeline in pure rho

One of the repository's showcase programs: a real, sized project that
takes a small LaTeX-math subset in and emits honest SVG out — text as
stroke paths, never `<text>` — through four rho modules and nothing
else. A deliberate scope note: this is a worked pipeline demo, not a
LaTeX-grade typesetter. The subset is tiny (fractions, radicals,
super/subscripts, a couple of dozen greek letters and operators —
`parse.rho`'s header lists the whole inventory), and the glyphs are a
hand-built monoline stroke set with sheared-roman italics, not a real
math font; the rendered pages read as clean sketches of formulas. The
repo's serious typesetting surface — real font outlines, kerning,
hyphenation, the Knuth-Plass line breaker — lives in
`@rho-libs/graphics`' `tex`, `font` and `hyphen` units.

```
source  ──parse──▶  MNode tree  ──layout──▶  Laid box  ──render──▶  <svg> snippet
                          ▲                        ▲
                     parse.rho               layout.rho
                                              ▲
                                          glyphs.rho  (the vector font)
```

| module | what it is | lines |
| --- | --- | --- |
| `glyphs.rho` | the vector glyph set: digits, latin (roman + sheared italic), 21 greek, operators, brackets — stroke paths built from segments, ellipse arcs, quadratic beziers and Catmull-Rom splines | ~580 |
| `parse.rho` | the LaTeX-math-subset parser: fractions, radicals, super/subscripts, greek, operators, function names; every refusal a positioned `ParseErr` | ~520 |
| `layout.rho` | the metrics-driven box model: fraction stacking on the math axis, the script scale/shift laws, the parametric radical, the TeX spacing table with binary demotion | ~650 |
| `render.rho` | the SVG emitter: stroke paths per glyph, exact-thickness filled rules, a fixed two-decimal formatter so the bytes are stable | ~160 |
| `main.rho` | the demo entry (`rho run showcase/mathpaper/main.rho`) | ~45 |

Formatter-clean throughout, every run leak-free
(`__rho_live_objects() == 0`), no input traps.

## Run it

```sh
rho run showcase/mathpaper/main.rho        # six formulas, box + SVG sizes
node --test tools/showcase.test.mjs        # the pinned suite (see below)
```

## What the suite pins (`tools/showcase.test.mjs`)

- **Golden parses** — the quadratic formula, the pendulum period,
  Euler's identity, the sine limit and the rest of the golden corpus
  parse and lay out with pinned node counts and box extents.
- **Positioned refusals** — the malformed corpus (`\frac{a}`, `x^2^3`,
  `\foo`, a stray `~`, ...) refuses with the exact documented message
  and character offset — the same refusal culture as the compiler.
- **Layout laws, numerically** —
  - LAW F: a fraction's box height is exactly
    `numH + denH + ruleThickness + 2*clearance` (the math axis cancels
    in the height and shows only in the placement);
  - LAW S+/S-: scripts shrink to 0.7 em and the superscript baseline
    rides the base's ascent line / the subscript's top hangs 0.1 em
    below the baseline;
  - LAW Q: the radical's overbar rides 0.08 em above the content's
    ascent and the hook dips below its descent;
  - LAW B: the laid box contains every glyph box, polyline and rule;
  - LAW SP: the TeX class table — relations thick, binary medium,
    punctuation thin, juxtaposition silent — and the binary-demotion
    law (`a=-b` spaces like `a = (-b)`).
- **Byte-stable golden SVG** — `E = mc^2`'s snippet is pinned character
  for character; two compiles of the project produce the same wasm
  bytes; the snippet is a standalone `<svg>` of stroke paths with no
  `<text>`.
- **Font coverage** — every command the parser accepts lays out with
  real ink (the whole inventory compiled into a driver).

The claimcheck suite (`tools/claimcheck.mjs`) carries `mathpaper/*`
probes that re-run the same drivers leak-free.

## The website

`packages/site/prepare.mjs` compiles `tests/site_formulas.rho` at build
time through this very pipeline and inlines six rendered formulas into
the landing page's showcase section — the site can only ever show
formulas that compile and run here.
