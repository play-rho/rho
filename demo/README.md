# JSON in rho — a parser, serializer and structural equality

`demo/json.rho` is a complete JSON tool written in rho and exercised
through the real toolchain: recursive-style parsing over an explicit
container stack, string escapes including `\\uXXXX` surrogate pairs,
exact decimal-to-double conversion (a small bignum on 30-bit limbs), a
canonical serializer, structural equality, and diagnostics with byte
offsets instead of traps.

## Run it

```sh
rho run demo/main.rho     # the showcase (demo/main.rho calls json.rho)
rho test demo/            # the fixture suite in demo/json.test.rho
```

`rho run demo/json.rho` does nothing on its own: a file that other files
import cannot define `main` (E0210), so the entry point lives in
`demo/main.rho`, which imports `json.rho` and calls `runDemo`. The
fixtures live in `demo/json.test.rho`; `pnpm test` runs both through
`tools/demo.test.mjs`, which additionally fuzzes ~250 generated numbers
against Node's own JSON parser and times a ~55 KB parse microbench.

The benchmarks under `demo/bench-*.rho` are measurement programs, not
part of `rho test demo/`:

```sh
rho run demo/bench-json.rho    # builds a ~55 KB document, parses it 10x
rho run demo/bench-build.rho   # build-only baseline for subtracting
```

## Public surface

- `parse(text: Bytes) -> Result[Json, JErr]` — one value plus optional
  whitespace; a malformed document returns a message and the byte offset
  of the offending byte, never a trap.
- `serialize(v: Json) -> Bytes` — compact canonical text.
- `equal(a: Json, b: Json) -> bool` — structural equality.
- `depth(v: Json) -> i32` — nesting depth.

Whitespace is allowed between every pair of tokens exactly where RFC 8259
allows it: `{ "a" : [ 1 , 2 ] , "b" : { "c" : null } }` parses like its
compact spelling (covered by fixture 10).
- `errMsg(e: JErr) -> string`, `errPos(e: JErr) -> i32`,
  `bytesEqual(a: Bytes, b: Bytes) -> bool`.

## Laws

**Values.** `Json` is `Null`, `Bool(bool)`, `Int(i64)`, `Float(f64)`,
`Str(Bytes)`, `Arr(Array[Json])` or `Obj(Array[Member])`. Object keys are
raw UTF-8 held as `Bytes`; members are kept sorted by key bytes, so
serialization is canonical. A duplicate key keeps the first position and
the last value.

**Numbers.** A number without `.` or `e` that fits i64 parses exactly as
`Json::Int`; every other number parses as `Json::Float`, the nearest
f64, computed by an exact decimal-to-binary conversion — `0.1`, `1e300`,
`1e-323` and `5e-324` parse bit-exactly (checked against Node's parser on
a ~250-case fuzz in `tools/demo.test.mjs`). Integers beyond i64 become
floats; exponents beyond the double range round the way IEEE rounding
would: `1e400` parses to infinity, `1e-400` to zero. `-0` parses to
float negative zero; unsigned zero stays an `Int`.

**Serialization.** Compact, no whitespace. Floats are printed as the
shortest decimal (no exponent notation) that parses back to the
identical double, so serialization is a fixed point:
`serialize(parse(serialize(v))) == serialize(v)`. Non-finite floats
serialize as `1e999` / `-1e999` so they round-trip too. Strings re-escape
only `"`, `\`, and control bytes (as `\b \f \n \r \t` or `\u00xx`);
`\/` shrinks to `/`; every other byte, including raw UTF-8 multibyte
sequences, passes through.

**Equality.** Structural. `Int(n)` and `Float(x)` compare numerically
(`x == n as f64`), which the round-trip law needs when an integral float
serializes without a decimal point (`1e2` parses as `Float(100)`,
serializes as `100`, reparses as `Int(100)` — equal).

**Depth.** Parsing, serialization, equality and depth use explicit
heapside stacks, not call recursion, so document depth is bounded by
memory only. (The recursive first draft overflowed the wasm call stack
near 400 levels; the fixtures now cover 600, and 5000-deep documents
round-trip.)

## Why the code looks the way it does (dogfooding notes)

These are language findings from writing this program, kept here because
the code carries their consequences:

- **Strings are opaque.** rho strings expose only `len`, `+`, `==` and
  interpolation — no character access, no slicing, no ordering. A parser
  therefore cannot take a `string` apart: documents and string values
  are `Bytes` throughout.
- **`Bytes` cannot be `Map` keys, and strings have no `<`.** Objects use
  a key-sorted `Array[Member]` instead of `Map[string, Json]`; sorting by
  raw UTF-8 bytes is what makes canonical output and positional
  equality possible at all.
- **`?` carries the parser's error propagation**: `let p =
  parseString(b, i)?;` at every sub-parse. It did not always — the first
  compiler build rejected aggregate Ok payloads through `?` with an
  internal RC-balance error (E0900), and every site here held a manual
  `match` statement with pre-declared dummy locals until that fix landed
  upstream. Payloads that wrap another value still need one extraction
  `match` at the consumption site (`strOf` pulls the key's `Bytes` out of
  the `Json::Str` a string parse returns).
- **Plain recursion is stack-bound** (a 10-local rho frame costs roughly
  15x a two-local frame; the wasm stack caps around a few thousand small
  frames). Every tree walk in this module is therefore worklist-based.
- **`main` is root-only** (E0210): an imported file may not define it,
  hence `demo/main.rho`.
- **Match arms are expressions, not statements**: `return` cannot appear
  as a bare arm body. The rule still shapes non-`Result` callers — the
  showcase and the fixtures return from inside block arms of match
  statements (`Err(e) => { println(...); return 1; }`), which is the
  legal form.
- **`let` always needs an initializer**, and parameters cannot be
  declared `mut` — mutable state is threaded through locals: `skipWs`
  copies its `pos` parameter into a `let mut`, and the demo driver and
  fixtures pre-declare `mut` locals that match arms fill in.
- **`char` ranges work in match patterns but not in `for` loops**, and
  `byte -> char` is Latin-1, so a `char` above U+00FF can only come from
  a source literal. Printing non-ASCII content from rho is effectively
  impossible, which is why `printAscii` renders only ASCII and the
  fixtures assert on bytes.
- **No `\\uXXXX` escape in rho source literals** — the lexer rejects it.
  JSON-side surrogate pairs are assembled arithmetically in
  `parseUnicodeEscape`.
