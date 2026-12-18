# csvjson — CSV to JSON, written in rho

`demo/tools/csvjson` is an RFC 4180-ish CSV converter implemented in rho on
top of `std/csv.rho`. It reads CSV on stdin and writes one JSON
document on stdout: the first record becomes `"header"`, every
following record a row of `"rows"`, every value a string (data is
never coerced to numbers, so nothing in the file is reinterpreted).

```
{"header":["id","name","notes"],"rows":[["1","ada","first programmer"],["2","grace","said \"hi\" to me"]]}
```

## Run it

```sh
rho run demo/tools/csvjson/main.rho < file.csv
rho test demo/tools            # the fixtures in demo/tools/csvjson/csvjson.test.rho
```

Both need only the `rho` command on your `PATH`
(`npm install -g @play-rho/cli`), run from this repository's root.

On malformed input stdout stays empty, one
`csvjson: LINE:COL: message` line goes to stderr, and the exit status
is 1 — the document is complete or absent, never partial:

```text
$ rho run demo/tools/csvjson/main.rho < broken.csv
csvjson: 2:1: unterminated quoted field
$ echo $?
1
```

`pnpm test` runs everything through `tools/csvjson.test.mjs`.

## Laws

- **RFC 4180 shapes.** Fields separate at commas, records at LF; a
  quoted field may contain commas, newlines and `""` (an escaped
  quote) — `said ""hi"" to me` parses to `said "hi" to me`. Whitespace
  is data, everywhere. Input arrives over `readLine`, so a CRLF pair
  arrives as one LF and cannot be told apart; a lone `\r` is ordinary
  data.
- **Strict where RFC 4180 is silent.** A `"` inside an unquoted field
  is an error, and any byte other than `,` or a record end after a
  closing quote is an error, each reported at the offending byte.
- **Records.** A trailing newline adds no record; a blank line between
  records is a record with one empty field; a trailing comma is an
  empty final field; empty input parses to `{"header":[],"rows":[]}`.
  Trailing blank lines are dropped by the shared reader (they carry no
  data the format distinguishes from end of input — see
  `srcin::readAllLines` in `demo/tools/shared/srcin.rho`).
- **BOM.** A UTF-8 BOM at the very start is an encoding mark and is
  skipped. Over `readLine` the runtime's UTF-8 decoder renders the
  mark as replacement characters (a known decoder gap — see the
  skipped repro in `tools/csvjson.test.mjs`), so the parser skips the
  mark in any of the forms the pipeline can produce. The BOM bytes
  count toward line 1's columns.
- **Errors never trap.** `csv::parse` returns a message plus the 1-based
  line and byte column of the offending byte (of the opening quote,
  for a field that never closed); `main` turns it into stderr text and
  exit status 1.

## How it is tested

- `demo/tools/csvjson/csvjson.test.rho` — in-rho fixtures: the full document
  shape with quoted commas, escaped quotes and an embedded newline;
  every error shape with its exact position; the record laws above;
  both BOM forms. The output format re-parses through the real JSON
  library and round-trips byte-exactly.
- `tools/csvjson.test.mjs` — the reference law: 120 deterministic
  generated documents (quoted fields, embedded commas/newlines/quotes,
  empty fields, unicode, CRLF) are checked against an independent
  RFC 4180 parser written in the harness; round-trip (rebuild CSV from
  the output, re-run, same document); error cases with positioned
  stderr and empty stdout; a skipped repro for the compiler's decoder
  gap; measurements on a ~2 MB document.

## Measurements (from `tools/csvjson.test.mjs`, machine-dependent)

- compile `demo/tools/csvjson/main.rho`: ~5 ms, wasm ~18 KB.
- ~1.9 MB CSV (31,000 records, quoted fields with commas, quotes and
  embedded newlines) converts to 2.3 MB of JSON in ~0.3 s in-process
  (Node engine), ~1.5 s wall through `rho run --wasmtime` including
  CLI and engine startup.

## Why the code looks the way it does (dogfooding notes)

- **The parse builds no strings.** Per-field string building would be
  quadratic. The parse instead produces a *plan*: the byte ranges of
  every field, with quoted fields stored as segments plus
  literal-quote markers so `""` unescapes without materializing
  anything. Printing is `csv::writeJson` — the std writer walks the
  plan over the byte image — and the root renders the writer's `Bytes`
  with `string::from_bytes`, so the escape law is the serializer's and
  the cost stays linear on multi-megabyte inputs on both passes.
- **Two phases: parse, then print.** The plan is built fully before
  the first output byte, which is what buys the "complete document or
  nothing" error contract.
- **`readLine` yields strings; the parser wants bytes.** rho strings
  cannot be read back byte by byte, so the shared reader
  (`demo/tools/shared/srcin.rho`) rebuilds one byte image from the input
  lines, walking each line's `chars()` snapshot exactly once — the
  same discipline rholex slices its lexemes with.
- **Match arms are expressions and captures are by value**, so the
  parser's error state is pre-declared `mut` locals the branches
  assign, and record closes are spelled at each site rather than
  hidden in a closure.
