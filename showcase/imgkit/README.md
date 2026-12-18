# imgkit — a layered vector-design program in pure rho

One of the repository's showcase programs: a real, sized project that
takes a design's scene text in and renders it honestly — a PNG through
the compositor and an SVG twin through the emitter — through seven rho
modules and nothing else:

```
scene text ──parse──▶ Scene (layers × shapes) ──paint──▶ PNG bytes
                    │                        └─svgout──▶ <svg> twin
                    ▲
              scene.rho        shapes.rho ─ paint.rho ─ color.rho
                                (std/geom's fill + stroke machinery
                                 under every mask and outline)
```

| module | what it is | lines |
| --- | --- | --- |
| `color.rho` | the color model: RGB8, the `#rgb`/`#rrggbb` spellings, the linear gradient, and the exact integer alpha arithmetic (quantize, compose, source-over blend) | ~340 |
| `shapes.rho` | the document model: five closed shape kinds and the open `line`, the style that dresses one, device-path transforms over std/geom's `Mat2d` | ~380 |
| `scene.rho` | the scene DSL and its parser: one line per element, every refusal a positioned `SceneErr` (reason, line, character offset) | ~890 |
| `paint.rho` | the compositor: coverage masks painted by std/geom's own fill machinery, per-pixel source-over blending, gradients at pixel centers (SVG's objectBoundingBox convention) | ~470 |
| `svgout.rho` | the SVG twin: M/L/C/Z paths only — the subset std/svg accepts, honored by construction; shortest round-trip decimals so the numbers parse back bit-exactly | ~270 |
| `scenes.rho` | the gallery: four designed pieces written in the DSL (nightlaunch, dunes, orbit, kitcard) | ~130 |
| `main.rho` | the demo entry (`rho run showcase/imgkit/main.rho`) | ~180 |

Formatter-clean throughout, every run leak-free
(`__rho_live_objects() == 0`), no input traps.

## Run it

```sh
rho run showcase/imgkit/main.rho           # four designs, checksums, thumbnails
node --test tools/imgkit.test.mjs          # the pinned suite (see below)
```

## What the suite pins (`tools/imgkit.test.mjs`)

- **The pipeline laws, one line each** — the alpha model's exact vectors
  (quantize, compose, blend identities at ea 0/255, pinned blends), the
  transform pipeline order (rotate × scale × translate about a shape's
  center), z-order cover and blend, the gradient's per-pixel bytes, the
  winding rules through the mask machinery, the ellipse's box area, the
  stroke geometry — including the round-cap law the std/geom sweep fix
  restored — the cross-render byte-equality against std/svg's own
  renderer, and the determinism replay.
- **16 positioned refusals** — the malformed scene corpus refuses with
  the exact documented message, line and character offset: unknown and
  duplicated attributes, out-of-range values, an open line that takes a
  fill, a shape that paints nothing, a second canvas, and the rest —
  the same refusal culture as the compiler and std/parse.
- **Golden checksums** — one line per design: the PNG's byte count,
  crc32 and xxh64, plus the SVG twin's size and checksum. Any pixel
  change moves them.
- **The determinism law** — same scene → same PNG bytes: the demo and
  the pipeline driver render and encode twice in-process, the suite
  pins the goldens across runs, and two compiles of the project
  produce the same wasm bytes.
- **The site contract** — `tests/site_art.rho` prints `@@name WxH`
  marker lines then the base64 PNGs; the suite cross-checks them
  against the golden checksums, and `packages/site/prepare.mjs`
  compiles the same driver at build time and embeds the four designs
  in the landing page's design section (a PNG's own header must agree
  with its marker before it ships).
- **The anti-aliased layer** — `tests/aa_layer.rho` adopts the std
  coverage surface beside this pipeline without touching it: the alpha
  laws moved verbatim into std are pinned equal to color.rho's own
  spellings, the hard compositor's seam-law bytes are pinned, and the
  SAME device paths then go through `geom::fillRingsCov` into
  `image::Mask`s, composite over each other through `image::maskOnto`
  on an RGBA canvas, and round-trip through the RGBA PNG codec with
  alpha intact — the exact quarter-grid coverage bytes and the exact
  blends, hand-recomputed and pinned.

The claimcheck suite (`.probe/claimcheck.mjs`) carries `imgkit/*`
probes that re-run the same drivers leak-free.

## The website

`packages/site/prepare.mjs` compiles `tests/site_art.rho` at build time
through this very pipeline and inlines the four rendered PNGs into the
landing page's design section — the site can only ever show designs
that compile and run here.
