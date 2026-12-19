# logsum — a service-log summarizer in pure rho

One of the repository's showcase programs: a real, sized tool that
reads a service log on standard input — JSON lines or CSV, detected at
the first line — and writes one report to standard output: a human
block (levels, services, durations, a per-minute histogram, repeated
message patterns, error codes, a verdict) followed by a `%%json%%`
sentinel and one compact JSON line with the same numbers for a machine
to read. Eight rho modules and nothing else:

```
stdin ──readin──▶ lines ──▶ jsonl / csvlog ──▶ Event[] ──▶ analyze ──▶ Stats
                                                                     ▲
                                              report (human) ────────┤
                                              summary (JSON line) ───┘
                                                       main (wiring, exit code)
```

| module | what it is | lines |
| --- | --- | --- |
| `model.rho` | the shared vocabulary: the six-step severity ladder, one normalized `Event`, the timestamp law (RFC 3339 or epoch seconds) | ~100 |
| `readin.rho` | stdin reading under rho's blank-line/end-of-input ambiguity (the look-ahead reader) and the byte image the std parsers scan | ~65 |
| `jsonl.rho` | the JSON-lines reader: `ts`/`level`/`msg`/`service`/`dur_ms`, positioned refusals, complete-or-nothing | ~145 |
| `csvlog.rho` | the CSV reader: header-driven columns, the same cell laws, row-start lines computed through the plan's byte ranges | ~305 |
| `analyze.rho` | the aggregation engine: ladder counts, worst-first services, nearest-rank percentiles, the digit-collapse pattern table with xxHash64 fingerprints, the error-code scan, the histogram, the verdict | ~400 |
| `report.rho` | the human block: straight-column labels, scaled ASCII bars, one-decimal rates | ~200 |
| `summary.rho` | the machine line: one `json::Json` value the entry serializes | ~180 |
| `main.rho` | format detection, the exit-code law, one stderr line per refused input | ~100 |

Formatter-clean throughout, every run leak-free
(`__rho_live_objects() == 0`), no input traps.

## Run it

```sh
rho run showcase/logsum < showcase/logsum/fixtures/app.jsonl   # a busy hour; exit 2 (unhealthy)
rho run showcase/logsum < showcase/logsum/fixtures/app.csv     # the same law through CSV; exit 0
rho run showcase/logsum < showcase/logsum/fixtures/broken.jsonl # refused; exit 1
rho test showcase/logsum                                       # the project's three suites
```

Both need only the `rho` command on your `PATH`
(`npm install -g @play-rho/cli`), run from this repository's root.
`pnpm test` re-checks the program's core laws on every run through
`tests/examples/logsum.test.rho`, which imports these modules directly.

A sample (the JSONL fixture, output trimmed to the first sections):

```text
logsum: 24 events, 2026-12-19T10:31:00Z to 2026-12-19T10:38:44Z (464s)
levels:     TRACE 0  DEBUG 1  INFO 18  WARN 3  ERROR 2  FATAL 0
services:   worst first (errors of total)
  api          7 events, 1 error
  edge         4 events, 1 error
  ...
durations:  n=24 min=0ms p50=21ms p95=5001ms p99=5010ms max=5010ms mean=747.7ms
minutes:    8 buckets, peak 6 at 2026-12-19T10:31
  2026-12-19T10:31 |######################################## 6
  2026-12-19T10:32 |############## 2
  ...
patterns:   repeats (top 5)
  fbdf5bfd x3 "GET /health 200 in 3ms"
codes:      top error codes
  NET-1042 x1
verdict:    UNHEALTHY (error rate 8.3%, budget 5.0%, fatals 0)
%%json%%
{"tool":"logsum","events":24,...,"health":{"error_rate":8.3,"budget_pct":5,"fatals":0,"ok":false}}
```

`tail -n 1` reads exactly the JSON line.

## The contract

- **stdout** — the human block, then the sentinel line `%%json%%`,
  then one compact JSON line. Sections with nothing to show do not
  print; the verdict line is always present.
- **stderr** — one `logsum: ...` line on a refused input, nothing
  otherwise.
- **exit 0** — summarized and healthy: no FATAL event, error rate under
  the 5.0% budget.
- **exit 1** — the input refused; stdout stays empty (complete-or-
  nothing: a caller never summarizes half an input) and stderr names
  the first offending line or row.
- **exit 2** — summarized but UNHEALTHY: a FATAL happened, or the error
  rate met or exceeded the budget. The budget is met-or-exceeded, not
  approached: exactly 5.0% fails.

This makes logsum usable as a gate: `rho run showcase/logsum < day.log`
in a pipeline fails the step exactly when the day's log says it should.

## Laws

- **One event shape, two readers.** JSONL and CSV reduce to the same
  `Event` (timestamp, ladder level, service, message, optional
  duration), so the analyzer and both renderers never learn the input
  format. The cell laws are identical in both shapes: levels are
  case-insensitive ladder spellings (`info`, `WARN`, `FaTaL`), a `ts`
  is RFC 3339 (offsets honored) or integer epoch seconds, `dur_ms` is
  a non-negative integer — a float duration is a producer bug, not a
  rounding opportunity, and refuses. Unknown JSON members and unknown
  CSV columns are ignored (a forward-compatible reader), duplicate
  JSON members follow std/json's last-value law.
- **Detection is one peek.** A first non-whitespace byte of `{` reads
  JSONL; anything else reads CSV (whose header then names the columns
  `ts`, `level`, `msg`, and optionally `service` and `dur_ms`).
  Detection only picks the law; it never bends one — a log in the
  wrong shape refuses positioned through its own reader.
- **Positioned refusals.** JSONL refusals name the 1-based line and
  quote the offending text; CSV refusals come in two kinds — std/csv's
  own shape errors (`line 3:1: row 3 has 2 fields, header has 3`) and
  cell errors that name the row's START line (a quoted field may span
  lines, so the line the record begins on is what an editor wants),
  the row number the way std/csv numbers rows (1-based, header
  included), and the column.
- **Blank lines.** A trailing blank run is end of input and dropped;
  a mid-file blank line is data and refuses (a JSONL file with a hole
  is malformed, not sparse). An empty input is a valid run: the report
  says `0 events (empty input)` and the exit code is 0 — nothing
  failed, there is nothing to fail.
- **Percentiles are nearest-rank.** Sorted ascending, the 1-based rank
  `ceil(p*n/100)` — p50 of four values is the second, p95 of twenty is
  the nineteenth. No interpolation; the rank is the answer.
- **Patterns collapse digits, never letters.** Every digit run in a
  message becomes one `#` (std/regex), so `connection to 10.0.0.7:5231
  timed out` and `connection to 10.0.0.8:5232 timed out` are one
  pattern while `GET /health` and `GET /ready` stay apart. Only
  repeats (count >= 2) rank; ties order by normalized text; the table
  caps at five, each row carrying the first eight hex digits of the
  normalized text's xxHash64 as the stable short id a diff can key on.
- **Codes are an uppercase shape.** `[A-Z][A-Z0-9]+-[0-9][0-9]+`
  (`NET-1042`, `AB12-34`) scanned out of ERROR and FATAL messages only
  — an INFO line wearing a code is not an incident.
- **The histogram floors to the minute.** Buckets are
  `secs - secs % 60`, rendered ascending with bars scaled to a
  40-column peak (a bucket with events never renders empty); the peak
  bucket is the earliest of the tied.
- **The numbers agree.** Rates and means round to one decimal through
  `fmt::f64`'s toFixed-exact law, and the JSON carries the re-parsed
  value — the human block and the machine line cannot disagree.
  Counts and durations print bare (no grouping; a log tool's numbers
  stay greppable). The JSON preserves the member order the summary
  builds; only parsed JSON is key-sorted by std/json.

## What the suites pin

`src/parse.test.rho` — the ladder's case-insensitivity and refusal
texts, the timestamp law (RFC 3339 with millis, epoch integers, the
positioned failures, `2026` as an epoch), every JSONL record shape and
every refusal message byte for byte, the byte image, the CSV header/
cell laws, a record after a two-line quoted field reporting its own
start line, and the empty document.

`src/analyze.test.rho` — the ladder counts, the verdict boundary
(5.0% fails, 4.76% passes, a lone fatal fails at 1%), the worst-first
service order with dictionary ties, the nearest-rank percentiles on
known arrays, the pattern table (digit collapse, repeats only, tie
order, the five-row cap), fingerprint stability across two analyzer
runs, the code shape and the levels it scans, the histogram and the
earliest-wins peak tie, pre-1970 timestamps bucketing into their own
minutes, the window, and the empty run.

`src/render.test.rho` — the golden run's human block and JSON line
byte for byte (a layout or rounding change shows up as a diff here,
the same culture as mathpaper's golden SVG), the healthy verdict, the
empty block, the sentinel.

`tests/examples/logsum.test.rho` — the repo-wide fast-suite leg: both
readers landing on the same events through different shapes, the
verdicts, the exact JSON line, and the two positioned refusals.
