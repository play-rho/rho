# rholex — a tokenizer for rho, written in rho

`examples/projects/rholex` is a complete lexer for the rho language
implemented in rho itself: the same keyword set, numeric literal rules
(hex and binary prefixes, `_` separators, maximal munch at suffix
boundaries), the maximal-munch operator table, string interpolation
with nested strings, character literals and comments inside `${...}`,
nested block comments, and the same recovery behavior as the compiler's
own lexer. It reads a .rho source on stdin and writes one JSON object
per token on stdout:

```
{"col":C,"kind":"K","lexeme":"...","line":L}
```

one line per token, in source order, ending with an `Eof` token.
Comments are tokens (`LineComment`, `BlockComment`), so the stream is a
complete map of the source — this is the shape the formatter needs.

## Run it

```sh
rho run examples/projects/rholex < file.rho
rho test examples/projects/rholex   # the fixtures in src/rholex.test.rho
```

Both need only the `rho` command, run from this repository's root: the
CLI builds here — `pnpm build` at the root writes
`packages/cli/dist/cli.js` — so invoke it as
`node packages/cli/dist/cli.js …`, or put that file on your `PATH` as
`rho`.

The exit status is 0 when the source lexed clean and 1 when any
diagnostic was raised; diagnostics also go to stderr as
`rholex: LINE:COL: message`, and the token stream always runs to `Eof`.
`pnpm test` runs everything through `tools/rholex.test.mjs`.

A real transcript, on a small source:

```text
$ rho run examples/projects/rholex < t1.rho
{"col":1,"kind":"Fn","lexeme":"fn","line":1}
{"col":4,"kind":"Ident","lexeme":"main","line":1}
{"col":8,"kind":"LParen","lexeme":"(","line":1}
{"col":9,"kind":"RParen","lexeme":")","line":1}
{"col":11,"kind":"Arrow","lexeme":"->","line":1}
{"col":14,"kind":"Ident","lexeme":"i32","line":1}
{"col":18,"kind":"LBrace","lexeme":"{","line":1}
{"col":3,"kind":"LineComment","lexeme":"// count down","line":2}
...
{"col":1,"kind":"Eof","lexeme":"","line":7}
```

On malformed input the tool still streams the whole source map, to the
end, with positioned diagnostics on stderr and exit status 1:

```text
$ rho run examples/projects/rholex < t2.rho
rholex: 1:9: unterminated string literal
rholex: 2:9: unknown numeric literal suffix 'q'
{"col":1,"kind":"Let","lexeme":"let","line":1}
...
{"col":9,"kind":"IntLit","lexeme":"12q","line":2}
{"col":1,"kind":"Eof","lexeme":"","line":3}
$ echo $?
1
```

## Laws

- **Same shapes as the compiler lexer.** The token set, keyword table,
  numeric rules (including `0xFFbyte` cutting a hex run at a suffix
  boundary and `0x_f64`-style separator-only runs being errors), the
  operator table with maximal munch (`<<=` over `<<` over `<=`),
  the string/character escape set (the simple escapes, `\xNN`, and the
  `\uXXXX` and `\u{...}` unicode forms with the scalar-value law — the
  brace form is what `rho fmt` writes for a control character),
  the interpolation law (one `StringLit` token, bodies nest strings,
  character literals and comments), and comment nesting all mirror
  `packages/compiler/src/lexer.ts`. Valid input lexes with zero
  diagnostics; the fixtures pin exact spans.
- **Spans.** `line` is 1-based; `col` is the 1-based byte column of the
  token's first byte within its line. Input arrives over `readLine`, so
  a CRLF pair arrives as one LF, and a UTF-8 BOM stays three bytes at
  the head of line 1, counted in its columns. A multi-line token (block
  comment, or a string whose interpolation body spans lines) is
  positioned at its first byte.
- **Recovery.** The scan never stops and never traps: a truncated
  string is a `StringLit` ending at the newline, an unknown byte is a
  1-byte `Error` token, an unknown suffix stays inside its `IntLit`,
  and each token reports its first diagnostic. One diagnostic per token
  (the compiler reports several); stderr output is capped at 20 notes
  plus a `too many diagnostics; stopped reporting` note.
- **Blank lines.** `readLine` answers the line protocol: `Some("")` is
  a blank line, `None` is exactly end of input — the two a stdin tool
  must tell apart. The reader (`src/srcin.rho`) pushes every `Some`
  line, blank ones included, and stops at the first `None`, so blank
  lines keep their line numbers and a blank run never truncates.

## How it is tested

- `src/rholex.test.rho` — in-rho fixtures: exact token kinds and
  spans for keywords, every numeric literal shape, strings with nested
  interpolation, multi-line block comments, and the recovery forms; the
  JSON escaper is validated by reparsing with the real JSON library
  (`json.parse`), and the output format round-trips byte-exactly
  through `serialize(parse(...))`.
- `tools/rholex.test.mjs` — the corpus law: every `.rho` file in the
  repo (the examples tree, the demo tree and showcase/, recursively)
  tokenizes with zero diagnostics; every line is valid JSON with the
  exact four-key schema; spans are monotonic and non-overlapping; every
  lexeme equals the file's own UTF-8 bytes at its span (Node's decoder,
  an independent cross-check); and a whitespace-normalized
  reconstruction (each lexeme placed back at its span, every other byte
  a space) re-lexes to the identical stream — a fixed point. Malformed
  inputs cover every diagnostic shape, a 400,000-byte hostile input
  produces one recovered token per byte without trapping, and a ~2 MB
  synthetic source is timed on both engines.

## Measurements (from `tools/rholex.test.mjs`, machine-dependent)

- compile `examples/projects/rholex`: ~15 ms, wasm ~48 KB.
- ~1.9 MB synthetic source (~250,000 tokens, blank lines included):
  ~0.5 s in-process (Node engine), ~2.3 s wall through
  `rho run --wasmtime` including CLI and engine startup — a few MB/s
  either way.
- a hostile 400,000-byte input of stray `#` bytes tokenizes to ~20 MB
  of JSONL — one recovered Error token per byte — in ~2 s through the
  CLI (linear; see the notes below).

## Why the code looks the way it does

- **The input is carried twice: as bytes and as lines.** The reader
  (`src/srcin.rho`) keeps the `string`s `readLine` produced, rebuilds
  one byte image for the byte-wise scanner with each line's
  `intoBytes()`, and takes per-line `chars()` snapshots for slicing
  lexemes back out. Token lines are printed through the value's own
  `serialize` — the escape law IS the std serializer's, lexeme bytes
  included — and the tests hold the output to that law by reparsing it
  with real JSON parsers.
- **`str_char_at(i)` walks the string from byte 0 on every call** (and
  allocates an `Option` per call), so per-character work over a long
  line is quadratic if built on it. The first draft of this lexer was;
  the fix is `chars()` snapshots taken once per line
  (`srcin.SrcText.lineChars`) indexed at O(1). A 400,000-character
  line went from minutes to milliseconds.
- **`readLine`'s line protocol** (blank line vs end of input) is the
  sharpest edge in the platform for stdin tools; see the law above and
  the reader's documentation.
- **Enums cannot be compared with `==`**, so kind checks go through
  `match`; and a `let` always needs an initializer, so scanner branches
  assign over a pre-declared value.
