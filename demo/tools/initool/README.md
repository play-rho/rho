# initool — INI parser and normalized-INI writer, written in rho

`demo/tools/initool` is a config-file tool in two programs sharing one
library. `main.rho` reads INI on stdin and writes one JSON document
mapping section name to object of key to value; keys before any
section header land under `""`:

```
{"":{"name":"rho","retries":"3"},"server":{"host":"example.com","banner":"say \"hello\" there","path":"C:\\Program Files\\rho"}}
```

`wmain.rho` reads the same INI and writes the normalized form —
sections in first-seen order, duplicate keys collapsed to their last
value at the first position, values quoted exactly when the raw form
would not survive the round trip:

```
name = rho
retries = 3
[server]
host = example.com
banner = "say \"hello\" there"
path = "C:\\Program Files\\rho"
```

## Run it

```sh
rho run demo/tools/initool/main.rho  < file.ini   # INI -> JSON
rho run demo/tools/initool/wmain.rho < file.ini   # INI -> normalized INI
rho test demo/tools                             # demo/tools/initool/initool.test.rho
```

The commands need only the `rho` binary, run from this repository's
root: the CLI builds here — `pnpm build` at the root writes
`packages/cli/dist/cli.js` — so invoke it as
`node packages/cli/dist/cli.js …`, or put that file on your `PATH` as
`rho`.

On malformed input the tool writes no document to stdout, one
`initool: LINE:COL: message` line goes to stderr, and the exit status
is 1. The tool itself writes nothing to fd 1 on the error path (the
in-process reference tests pin that); what the terminal shows besides
the diagnostic is `rho run`'s own echo of a quiet main's return value:

```text
$ rho run demo/tools/initool/main.rho < broken.ini
initool: 2:5: unterminated quoted value
1
$ echo $?
1
```

`pnpm test` runs everything through `tools/initool.test.mjs`.

## Laws

- **Line-based, whole-line comments.** A `;` or `#` in the first
  non-space position comments the line; inside keys and values both
  are data, which is why values that start with `;`, `#` or `[` are
  quoted on output. `readLine` already normalized CRLF, and the
  parser accepts a `\r` before the line end for raw-byte callers.
- **Sections.** `[name]` alone; the name is trimmed and non-empty;
  nothing may follow the `]`. Reopening a section merges into its
  first position.
- **Keys and duplicates.** Text to the first `=`, trimmed, non-empty.
  A duplicate key keeps its first position and takes the last value —
  the same canonical law std/json.rho applies to object members.
- **Values.** After leading-space trim: `"..."` where `\n`, `\t`,
  `\r`, `\"` and `\\` unescape and any other backslash sequence is
  literal data (so quoted Windows-style paths survive); `'...'` with
  no escape processing; or raw text to end of line with trailing
  spaces trimmed. `key=` is the empty value; nothing but spaces may
  follow a closing quote.
- **Round trip.** parseIni(writeIni(parseIni(x))) is the same
  document — checked byte-exactly as main(write(x)) == main(x) — and
  the writer is a fixed point: wmain(wmain(x)) == wmain(x).
- **Errors never trap.** Every malformed shape returns a message with
  the 1-based line and byte column of the offending byte; mains turn
  that into stderr text and exit status 1.

## How it is tested

- `demo/tools/initool/initool.test.rho` — in-rho fixtures: both outputs on
  one document, every error shape with its exact position, the
  duplicate-key and section-merge laws, and the output format
  re-parsed by the real JSON library.
- `tools/initool.test.mjs` — the reference law: 120 generated
  documents (quoted values with escapes, literal backslashes,
  single-quoted raw values, duplicates, reopened sections, unicode)
  checked against an independent parser written in the harness; the
  round-trip law byte-exactly; the writer's fixed point; CRLF and
  empty input; error cases with empty stdout; measurements.

## Measurements (from `tools/initool.test.mjs`, machine-dependent)

- compile: ~15 ms; wasm ~22 KB (JSON) / ~24 KB (writer).
- ~1.9 MB INI (103,000 keys) parses to 2.1 MB of JSON in ~0.35 s
  in-process (Node engine), ~1.1 s wall through `rho run --wasmtime`
  including CLI and engine startup.

## Why the code looks the way it does (dogfooding notes)

- **Plans, not strings.** Like csvjson, the parse produces byte ranges
  — keys as ranges, values as segment lists where an escape becomes a
  marker — so unescaping and printing materialize nothing and both
  passes stay linear. Printing is std/ini's own writers
  (`ini::writeJson` for main.rho, `ini::writeIni` for wmain.rho)
  walked over the plan; the root renders their `Bytes` with
  `string::from_bytes`.
- **Items hang off sections as index lists**, which is what lets a
  reopened section append and a duplicate key update its value in
  place without moving anything.
- **The last-value-wins law moves bytes.** An updated duplicate's
  value lands at the end of the image while the key keeps its early
  position — the writer must not assume a document order walk prints
  everything in place. The first draft of the tool's own printer
  printed such a value as empty (caught by the fixtures); the writer
  that handles the case now lives in `std/ini.rho`.
- **Strict and lenient where it pays.** Missing `=`, empty keys and
  section names, trailing text, and unterminated quotes are errors at
  exact positions; unknown escapes inside quoted values are literal
  data, because real config files carry Windows paths and a tool that
  rejects `\P` rejects real files.
