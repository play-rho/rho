# Refusal: std signatures in the browser playground (2026-12-14)

The editor lane evaluated teaching the browser playground std's documented
surface (303 `pub fn` across the 56 `std/*.rho` modules) — completions and
hover from one compact data table generated from the modules' `///` runs, the
same text `rho doc` renders. The table does not fit the playground bundle
budget, so the feature is refused at this budget; this file records the
measurement so a future decision (a lazily fetched table, a raised cap) starts
from numbers, not guesses.

## Measured payload (generated through the real docgen parser)

Built with `packages/cli`'s `generateApiDoc` over every `std/*.rho`, each
entry `[module.name, signature, first /// line]`, JSON, gzip level default
(Node `zlib.gzipSync`):

| Variant                          | Raw      | Gzipped  |
| -------------------------------- | -------- | -------- |
| name + signature + one-line doc  | 42.6 KB  | 11.5 KB  |
| name + signature (no doc)        | 20.6 KB  | 4.0 KB   |
| names only                       | 3.5 KB   | 1.5 KB   |

## What it would cost

`packages/site/test/site.test.mjs` caps `playground.js` at 166 KB gzip. The
lane's landing point (all three editor tasks in) is **165.1 KB gzip — 0.9 KB
of headroom**. Even the names-only table exceeds it (1.5 KB); the real feature
payload is 11.5 KB gzipped, roughly **13x the headroom**, and would put the
bundle around 176.6 KB. A raised cap is not this lane's call: the cap exists
to keep the first editor paint fast, and 0.9 KB is also the compiler.js
budget's own slack (122.6 of 123 KB) — the two bundles share the tables'
consumers, so growth there is not free either.

## What a future attempt should reach for

- Serve the table out-of-band: the site already ships `docs.js` (31.5 of 32 KB
  gzip) carrying the doc pages; a std-signatures chunk fetched on first
  completion request keeps the critical path out of the bargain.
- Or split the payload per module and fetch only modules the program imports
  (`import "fmt";` pulls `fmt`'s ~20 entries).
- The generation path is ready: `generateApiDoc` (the `rho doc` engine)
  produces the exact entries measured above, zero parse errors across std.
