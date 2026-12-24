# std — working conventions

This directory is @play-rho/std's source tree: one module per unit — a
`.rho` file, or a directory holding the `mod.rho` entry beside its files
(the module law, `spec/reference/modules.md`; `json`, `text`, `regex`, `toml`
and `iter` are directories) — imported as `import "std/<unit>";`. The units
beyond this set — the ordered containers, the byte-level kit, graphics,
audio, the web bindings and the rest — live in their own packages under
`packages/rho-libs/<name>/`
(the packages law, pinned by `tools/packages.test.mjs`);
their working conventions are the ones below. The language and release laws live in
`spec/style.md` (naming) and `spec/versions.md` (versioning, deprecation);
this README records only what those pages do not spell out — the
conventions a new unit should follow so the tree stays one library rather
than forty accents. Everything here is descriptive of the units on disk;
when this file and a unit disagree, the unit's pins decide.

## Unit shape

- The module opens with its `///` doc run: the laws a reader needs — the
  value laws, the error paths, the deterministic-and-leak-free guarantee —
  stated in prose, never machine-parsed. Sources carry no version lines:
  a module's version is its package's `[package]` version
  (spec/versions.md).
- Units import siblings by relative path (`import "math";`) at the
  top, after the doc run. An unused import is a real cost: the compiler
  retains the imported unit's message literals even when nothing calls
  it, and the `tools/std-tests-*.test.mjs` suites pin the per-unit wasm bounds that
  document this.
- One home per function: a helper two units keep re-spelling belongs in
  the unit that owns the law (`math` for the integer clamp/abs/min/max
  family, `hex` for the fixed-width nibble loop, `image` for the alpha
  laws), and callers import it instead of carrying a private copy. A
  private helper with a differing accepted set (e.g. `svg.isWsp` takes
  FF where `text.isAsciiWhitespace` does not) stays private, with a
  comment saying why.

## Naming

`spec/style.md`'s camelCase law governs. The std-specific voices:

- A fallback read ends in `Or` (`getOr`, `atOr`) and takes the fallback
  as an ordinary, always-evaluated argument.
- A `Str` suffix is the string flavor of a `Bytes` entry point
  (`encodeStr`, `crc64Str`); the `I32`/`I64` suffix fixes the integer
  width (`absI64`, `encodeI32`).
- Predicates read `is*` and take `char` (`isAsciiWhitespace`).
- The unit's prefix stays on exported names where a bare name would
  collide across units (`bits.putBitsMSB`, `bits.writerLSB`); a type's
  method surface needs no prefix — the receiver already names the unit
  (`m.getOr(k, fb)` on an `Omap`, `s.test(i)` on a `Bitset`).

## Error shapes — both are accepted, pick deliberately

Two shapes coexist in the tree; both are current conventions, and
migrating either direction is a breaking change, so an existing unit
keeps its shape. A new unit chooses up front:

1. **The single struct** — `pub struct XErr { msg: string, pos: i32 }`
   (line-oriented grammars carry `line`/`col` instead of `pos`:
   `csv.CsvErr`, `ini.IniErr`; message-only failures drop the
   location: `dsp.DspErr`). Choose this when every failure is the same
   kind of thing — a positioned refusal where `msg` names it and the
   location points at the offending byte — and callers only ever print
   it. Units in this shape: base64, bytesio, color, csv, dsp, hex,
   inflate, ini, json, parse, regex, text's `Utf8Err`/`Utf16Err`/
   `Latin1Err`, time, video, wav.

2. **The classified enum** — `pub enum XErr { Variant(msg [, pos]) ... }`
   plus `pub fn errMsg(e: XErr) -> string`, the short-reason reader that
   spares print-only callers the match (`geom`, `nn`, `svg`; `image`
   adds `errPos`; `audio`'s variants carry no payloads at all and are
   matched, not printed). Choose this when a caller plausibly needs the
   failure CLASS — a truncated stream is recovered from differently than
   an unsupported feature — or when the unit wraps other units' errors
   and wants its own variants for them (`design`'s `GeomErr`/`FontErr`
   variants, `pdf`'s per-argument classes). Units in this shape: audio,
   design, font, geom, image, nn, pdf, svg.

Either way the contract is the same: no input traps — a failure is a
`Result.Err` payload, the message is a short reason, and the driver
pins every error path's exact wording.

## Versioning and deprecation

- Every observable change to a unit's surface or behavior is a change of
  the package's one version — patch for a fix invisible to a correct
  caller, minor for additive exports or newly accepted inputs, and (while
  the tree is pre-publication) a break rides the minor. Docs-only,
  formatter-layout and behavior-identical rewrites justify no bump. The
  package's manifest carries the only version; the sources carry none.
- Deprecation follows `spec/versions.md`: the fn's doc run grows a
  `# Deprecated` section naming the replacement; the changelog entry of
  the minor that deprecates states the replacement and the earliest
  version that may remove it (while 0.x, no earlier than the next
  minor); the unit stops teaching the spelling, and nothing in
  `examples/` uses it. Until the 0.1.0 freeze the tree carries no
  deprecation at all — nothing is published, so there is nothing to
  deprecate: no `# Deprecated` mark anywhere in std, and the compiler's
  deprecation lint is gone with the legacy bare-constructor builtins it
  warned on (the decisions table's Deprecations row; both return with
  the freeze).

## Tests

- `std/tests/*.rho` are the drivers: plain rho programs whose stdout
  the `tools/std-tests-*.test.mjs` suites pin line by line, each ending leak-free
  (`__rho_live_objects()` must read 0).
- What a doc-comment example computes is pinned in
  `tests/std-docs/*.test.rho` (`rho test tests/std-docs`); every fenced
  `rho` block in a `///` run must compile, run and end leak-free
  (`tools/doc-examples.test.mjs`).
- Every source here is formatter-clean: `rho fmt --check std` passes,
  and a comment the printer cannot place is never dropped.
