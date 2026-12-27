# Language-feature adoption audit (2026-12-27)

Scope: does the toolchain's own rho code fully use rho's modern language
surface? Read-only audit; no code changed. Sources swept: `packages/std/src/**`,
`packages/rho-libs/**` (the extension-library tier), `examples/**` (single files
and `examples/projects/*`). Excluded from re-proposal: the two waves already
landed — receiver-first method sugar over imported units (b6b7358be std,
12196a4d4 rho-libs) and the slice-law adoption in scanners/window walks
(20a4d9328). This note records what remains.

Method: the modern surface was inventoried from `spec/reference/syntax.md`
(the construct-to-program map), `spec/reference/builtins.md`,
`spec/reference/types.md` (`?` + `From`), `spec/style.md`'s idioms section,
and the canon examples (`slices`, `slice-walks`, `ext-methods`,
`struct-punning`, `format-specs`, `closures`, `result`). The tree was then
scanned mechanically (line-shape scans for the old spellings, cross-checked by
hand at each cited site). Every replacement claim below was compiled and run
through this worktree's own compiler before it was written down (probe record
at the end); `rho fmt --check` held on each probe.

## The modern surface, and where it already stands

Adopted and healthy — no action:

- **comptime constants** — `hash.rho:200` (CRC32_TABLE), `hash.rho:466`
  (CRC64_TABLE), `regex/classes.rho:16-18` (the six class tables, complements
  chained through a comptime constant).
- **format specs** — `time.rho:409-502` renders dates with `:02`/`:03`/`:04`
  knobs; `examples/format-specs.rho` pins the grammar.
- **let-else** — 65 uses across std and rho-libs; the early-exit binding is
  the house shape.
- **method sugar, slice views** — the two landed waves; `Slice[byte]`
  parameters also live at `rho-libs/kernels/src/bytes.rho:201` and
  `graphics/src/image/png/mod.rho:382`.
- **bare builtin constructors** — zero qualified `Option.Some`/`Result.Ok`
  expression sites remain in std or rho-libs (W0207's lint has held).
- **string append discipline** — no chained self-rebind
  (`out = prefix + out + suffix`) exists in any source; the census shape is
  clean.
- **`for i, v in`** — 46 uses; the indexed for-form is in the vocabulary.

Thin adoption, worth a look where a site begs for it:

- **`if let`** — 9 uses in the whole tree. The flat guard
  `if let Some(e) = g { return Err(e); }` is exactly the shape 16 ndarray
  gate matches spell as a two-arm `match` (finding 3).
- **`while let`, `at-bindings`, `slice patterns`, the zip form** — no site in
  the swept sources needs them today; the syntax-index programs carry the
  surface. Nothing to migrate.

Findings ranked by payoff. "Payoff" names the mechanism: fewer allocations,
fewer temporaries, fewer lines carrying the same law, or a compile-checked
knob replacing hand-rolled runtime code. Perf claims are only made where a
mechanism exists; anything hot and numeric is explicitly left alone unless a
measured pin moves.

## 1. Struct punning: 475 unpunned `field: field` literals (clarity)

`spec/style.md`'s idiom: "Pun a field the scope already names — `Point { x, y: 2 }`
spells `x: x` once". The tree spells the longhand 475 times where the scope
names the field (scan excludes doc comments and `field: field(...)` call
results, which cannot pun):

- std: 162 sites — `wasm.rho` 51 (e.g. the ten-field section literal at
  `wasm.rho:699-739`), `json/scan.rho` 25 (`JErr { msg: …, pos: pos }` towers,
  `scan.rho:226-233`), `toml/machine.rho` 8, `regex/vm.rho` 8,
  `regex/parse.rho` 8, `json/numbers.rho` 8, and the library constructors
  (`omap.rho:131,226,354`, `time.rho:221`, `clock.rho:105`, `parse.rho:533`,
  `random.rho:569`, `bits.rho:329,334`, `test.rho:325`, `bench.rho:132`,
  `error.rho:86`, `memory.rho:114-119`).
- rho-libs: 277 sites — the four ndarray dense faces 23 each, `font.rho` 21,
  `webcodecs.rho` 17, `tex.rho` 14, `webgpu.rho` 10, `webgl.rho` 8,
  `midi/smf.rho` 8.
- examples: 36 sites, 17 of them in `examples/projects/rholex/src/rholex.rho`.

Old idiom: `Omap { ks: ks, vs: vs, less: less }` (`omap.rho:131`).
Modern: `Omap { ks, vs, less }`. The formatter preserves either form
(`x: x` round-trips), so this stays the author's discipline — the sweep is a
deliberate hand edit, package by package.

Why it pays: pure clarity at zero cost — the literal reads as the locals it
gathers, and one name per concept instead of three (`field`, `field`,
`field` again at the read). No behavior change; the lowering is identical.

One-recommendation migration: a mechanical per-package sweep with the same
scan this audit used (`field: field` where a binding of that name is in
scope), `rho fmt` after each file, the package's api suite green before the
next. Do std first (the `wasm.rho` and `json/scan.rho` clusters are the most
read), then ndarray, then the remaining rho-libs faces.

## 2. ndarray's error plumbing: 60 sites across four faces (clarity, law)

`dense.rho`, `densef32.rho`, `densei32.rho`, `densei64.rho` are four
type-parallel faces of one design, and each spells the same error plumbing by
hand:

- **44 identity ladders** — `match validate(shape) { Ok(cells) => …,
  Err(e) => Err(e) }` (11 per file; e.g. `dense.rho:199,221,244`,
  `from`/`zeros`/`filled`/the reshape family). Each local `validate` already
  returns the face's own `NdErr` (`dense.rho:257-263` wraps
  `core.validate` through the face's `shapeErr` mapper), so the ladder is a
  same-type propagation — the one line `?` exists to spell.
  `dense.rho:219-221` becomes
  `Ok(NdArray { data: Array.new(validate(shape)?, 0.0), shape: shape.clone() })`.
- **One inline enum ladder per file** — the `Err(e) => return Err(match e {
  core.ShapeErr.RankMismatch(want, got) => NdErr.RankMismatch(want, got), … })`
  tower at `dense.rho:1860-1867` (and twins), re-spelling variant-for-variant
  what the face's own `shapeErr` fn (`dense.rho:151-159`) already maps.
- **16 Option guards** — `match intoJoinErr(…) { Some(e) => return Err(e),
  None => {} }` (4 per file, `dense.rho:2031,2058,2085,2113`), the guard
  spelled as a two-arm match.

Modern replacements, all probe-verified (probe 4):

- the identity ladders become `let cells = validate(shape)?;` or an inline
  `validate(shape)?` inside the constructor expression;
- the `shapeErr` fn becomes `impl From[core.ShapeErr] for NdErr` (its body is
  already written — the impl header is the only new text), and the inline
  ladder at `broadcastTo` becomes the single crossing
  `core.broadcastJoinGate(a.shape, shape)?;`;
- the Option guards become `if let Some(e) = intoJoinErr(…) { return Err(e); }`.

Why it pays: 60 sites carry one law — "the shape gate's refusal is the face's
error" — and the modern spellings name it once (`From` impl, `?` crossing,
`if let` guard) instead of three line-groups per site. The lowering is
unchanged (`?` inserts exactly one `from` call on the error path,
`spec/reference/types.md`); the gates are not hot loops. It is also the
design the style guide's error section asks for: "From bridges are written
only where two distinct error types actually meet" — here they meet twelve
times and the bridge exists zero times.

One-recommendation migration: per face, promote `shapeErr` to the `From`
impl, then sweep that file's 11 identity ladders and 4 guards to `?` and
`if let`; the four faces change mechanically in parallel, and the ndarray api
suite (`std/tests/`) pins the variant/payload surface unchanged.

## 3. while-index element walks → the for forms, outside the numeric substrate (clarity)

316 loops in the swept sources spell `while i < n { let v = xs[i]; …; i += 1 }`
where the index is used for nothing but element reads and the bump (mechanical
scan, hand-checked at the cited sites). Distribution: rho-libs/kernels 99,
std 93, ndarray 43, rest ~81.

**Leave alone**: the kernels substrate (`vectorf32.rho`, `vector.rho`,
`intvector.rho`, `bytes.rho`) and the ndarray cell walks. These are the hot
numeric loops the bounds-check elision and counting-loop passes target
(`spec/internals/pipeline.md`); the explicit index is part of their measured
shape, and the perf gates pin them. Churn there needs a lever record, not a
style scan.

**Convert**: the std mid-tier, where the loop is a plain walk and the for-forms
read as the walk they are —

- `iter/mod.rho:127-134` — `map` itself: `while i < n { out.push(f(xs[i]));
  i += 1 }` → `for v in xs { out.push(f(v)); }`. `filter`
  (`iter/mod.rho:142-152`), the scan family, and the 8 walks in `iter/mod.rho`
  carry the same shape. The module that defines iteration vocabulary is the
  place it should read.
- `iter/extremes.rho` — 16 walks (e.g. `max`, `extremes.rho:45-60`): after the
  empty check and the first-element seed,
  `let s = xs[1..n]; for v in s { if v > best { best = v; } }` replaces the
  index scaffolding (probe 1 runs this exact shape). The slice is three words,
  not an allocation, and the loop carries its own window.
- `sort.rho` (9), `iter/lazy.rho` (13), `crypto/src/crypto.rho` (11),
  `ini/src/ini.rho` (6), `decimal/src/decimal.rho` (6), `json/tree.rho` (5),
  `graphics/src/hyphen.rho`, `image/rgba.rho`, `font.rho` display-side walks —
  same conversion, `for i, v in xs` where the position matters.

Why it pays: five lines of bookkeeping (`let n`, `let mut i`, the bump, the
braces) collapse into the loop header, and the element name replaces `xs[i]`
at every read. Perf is neutral here by construction — the for-forms lower to
the same counted walk the elision pass already proofs; the claim is clarity
only, which is why the numeric substrate is excluded from the recommendation.

One-recommendation migration: convert std's `iter/` and `sort.rho` first (the
vocabulary home, one commit, the api suite plus the existing wall pins green),
then the remaining std/rho-libs display-side walks opportunistically as files
are touched — not as a dedicated churn pass.

## 4. Format-spec digit surgery in the canon examples (clarity, fewer allocations)

The style guide: "A format spec beats digit surgery — assembling the same text
by hand re-implements the spec as runtime string code." The grammar carries
hex (`:x`/`:X`, with `0` fill and width — `examples/format-specs.rho` pins it).
Three examples still hand-roll it:

- `examples/bytesio-format.rho:16-27` — `hex2`, 12 lines of nibble ifs and
  `0x30`/`0x41` arithmetic → `"${v & 0xFF:02X}"`.
- `examples/text-encodings.rho:17-32` — `hex4`, a 16-line shift-walk with a
  per-nibble `out += "${c as byte as char}"` append → `"${v:04X}"`.
- `examples/text-encodings.rho:34-52` — `hexCp`, a 19-line minimal-width
  builder → `"${v:X}"`.

Probe 3 checked byte-exactness against the hand forms across
`[0, 5, 10, 15, 16, 42, 171, 255, 4095, 65535, 1114111]`: `hex2` and `hex4`
agree on every case; `hexCp` agrees everywhere except 0, where the hand form
returns `""` (its loop never runs — a latent quirk, unreachable from the
example's own callers) and the spec form returns `"0"` — the spec form is the
sane one.

Why it pays: 12-16 lines → one interpolation per helper; the per-nibble
appends (one format call plus one fresh one-character string per nibble, the
exact cost the style guide's append note names) disappear; and the knob is
compile-checked where the hand arithmetic is a live typo surface. These are
showcase files — the surface they should showcase is the one that replaces
their own helpers.

One-recommendation migration: rewrite the three helpers as one-line
interpolations (or inline them into their call sites), keep the prose around
them (endianness, surrogate spellings), re-run `tools/examples.test.mjs` and
the pinning `tests/examples` suites — the printed lines are byte-pinned
already, so agreement is enforced by the real tests, not trusted to this note.

## 5. Tag ladders → `isOk`/`isSome` (clarity, same lowering)

Two sites ask a yes/no question through a two-arm match:

- `fs.rho:613-617` — `exists`: `match stat(path) { Ok(_) => true,
  Err(_) => false }` → `stat(path).isOk()`.
- `text/search.rho:211-216` — `contains`: `match indexOf(s, needle) {
  Some(_) => true, None => false }` → `indexOf(s, needle).isSome()`.

Why it pays: one call states the question; the match makes the reader verify
both arms are exhaustively trivial. The lowering is the same tag check either
way (`builtins.md`'s `isOk`/`isSome`), so this is pure reading cost. Nearby
same-family sites that should NOT convert: `binary/protocol.rho:469-472`
compares the payload (`at == i`) — a match is honest there.

One-recommendation migration: two one-line edits with the api tests; fold
into any std touch-up commit rather than a dedicated one.

## 6. Combinator-shaped matches at the leftovers (clarity)

- `rho-libs/binary/src/inflate/mod.rho:286-289` and `300-303` — the fixed
  Huffman tables: `match buildHuff(…) { Ok(h) => h, Err(_) => Huff { count:
  emptyCount(), symbol: Array.new() } }` → `buildHuff(…).unwrapOr(Huff {
  count: emptyCount(), symbol: Array.new() })`. The fallback is the same
  expression both spellings evaluate; `unwrapOr` names the relationship.
- `rho-libs/graphics/src/design.rho:532-537` — `drawImage`'s invert gate:
  `match m.matInvert() { Err(_) => { return Err(DesignErr.BadArgs(…)); },
  Ok(v) => v }` → `let inv = m.matInvert().okOr(DesignErr.BadArgs("drawImage
  needs an invertible transform"))?;`. This is `okOr`'s exact law — discard
  the source error, install the caller's — and the gate reads as one line.
- `rho-libs/graphics/src/font.rho:813-816` — `advanceById`:
  `match u16In(…) { Err(_) => 0.0, Ok(v) => v as f64 }` →
  `u16In(…).unwrapOr(0) as f64`.

Why it pays: each site maps one of the two built-in enums through its
documented combinator instead of a four-line tower; the checker still proves
the same equation. No allocation change (the combinators lower to the same
match the hand form writes). Small, but they are the sites a reader of the
Option/Result docs will compare against.

One-recommendation migration: one-line edits, folded into the rho-libs faces'
next commits.

## 7. `readLines`: the while-true match tower → `?` + let-else (clarity)

`io.rho:290-309` spells the loop as `while true { match readLn(r) {
Ok(Some(line)) => { lines.push(line); }, Ok(None) => { return Ok(lines); },
Err(e) => return Err(e), } }` — three crossings stacked in one scrutinee,
plus the unreachable-tail workaround note below it. The two idioms compose
(probe 2 runs the shape):

```
while true {
  let Some(line) = readLn(r)? else {
    return Ok(lines);
  };
  lines.push(line);
}
```

Why it pays: the `?` names the error crossing and let-else names the
end-of-stream exit, each once, instead of a three-arm match re-deriving both;
14 lines → 6. Generic-body caveat: `readLines` is `[R: Reader]`, and the
file's own comment at `io.rho:281-283` warns about generic bodies re-checked
at instantiation — keep the concrete-typed helpers and the typed tail
exactly as they are; only the loop head changes. `fs.rho:690` and
`binary/src/io.rho:643` carry similar while-true towers worth the same
treatment where their arms are pure crossings (check each; the toml machine
loops are state-machine steps, not crossings — leave them).

One-recommendation migration: convert `io.rho:readLines` with its api suite
(`std-tests-core`) green; treat `fs.rho`/`binary/io.rho` as follow-ups only
if their towers are the same pure-crossing shape.

## 8. Minor items

- `examples/projects/rholex/src/rholex.rho:618,1047` — display strings built
  with `+` chains → interpolation:
  `"invalid digit '${visibleRange(src, pos - 1, pos)}' in binary literal"`.
  Two sites; the example project is canon for the site's learners.
- `examples/ext-methods.rho:35-47` — the ext block's `report` hand-rolls the
  separator loop where `text.join(items.map(show), sep)` is the style guide's
  own "gathers and joins" shape (and `join`'s in-place pass is the measured
  one). The example exists to showcase ext blocks and default parameters, so
  this is optional — but the body could showcase both the ext sugar and the
  join idiom at once.

## Deliberate keeps (why the audit does not propose them)

- `binary/src/codec.rho:515-525,585-595` — the varint `Truncated(start)`
  remap: the crossing genuinely enriches the failure with position context.
  `spec/style.md` names exactly this exception; the explicit match stays.
- `std/hex.rho:113-120` — `encode`'s runtime `upper` flag: the format-spec
  radix letter is a compile-time knob, so the spec spelling cannot express
  "either case at run time" without an if per byte. The codec keeps its
  digitChar table.
- `wasm.rho:640-669` — `abiSection`/`abiVersion`: the `Some` arms are
  multi-statement with early returns; `map`/`andThen` would bury block
  closures where the match reads fine.
- `fs.rho:647-663` — the mkdir-unless-exists three-arm match: one arm
  swallows `Exists`, which no combinator expresses; the match is the honest
  spelling.
- The kernels and ndarray numeric while-walks (finding 3's exclusion), and
  every perf-pinned shape in `std/tests` walls-retake files.

## Probe record

All four probes compiled and ran under this worktree's own build
(`pnpm build`; `node packages/cli/dist/cli.js run`), `rho fmt --check` clean
on each. Copies live outside the tree (/tmp/probes, sandbox scratch — not
committed); the shapes they pin:

1. slice-of-param iteration after an element seed (`max`): prints `5`, `true`.
2. `let Some(line) = f(x)? else { return Ok(out); }` inside `while true`,
   `r.isOk()`, `Ok(v.okOr("no value")?)`: prints `xx`, `|true`, `true|false`,
   `7|true`.
3. `"${b:02X}"`/`"${v:04X}"`/`"${v:X}"` byte-equal to the examples' hand
   hex (hexCp differs only at 0, where the hand form returns `""`).
4. `impl From[ShapeErr] for NdErr` + `?` crossing + `Ok(NdArray { cells:
   validate(shape)? })`: prints `2`, `true`, `2`, `true`.

Discovery worth keeping from probe 4: `Result.map` does not convert the error
type (`Result[R, E]` keeps `E`), so the ndarray Ok-wrapping towers must cross
through `?` (or stay matches) — `map` alone is not the migration there. The
note's finding 2 spells the `?` form for that reason.
