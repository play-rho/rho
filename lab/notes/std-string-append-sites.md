# std — per-char string-append sites (the char-append lever map)

Audit round 2, FINDING 9 record. The std-wide append idiom is
`out += "${...}"`: one interpolated append per character/byte inside a
manual while loop (31 sites at audit time; 27 after the std-dedup lane
deleted the fmt/props substring copies and text's padStart moved to
`repeat`). Recorded here as the lever map for a future lane — the fix is a
COMPILER lever, not a std rewrite, so this lane changed none of the sites.

## Why no site converts today (measured, not guessed)

A plain string append and an interpolated append do NOT lower the same:

- `out += someString` lowers to one `rho_str_concat` call
  (packages/compiler/src/lower.ts, the local string `+=` path).
- `out += "${expr}"` with a scalar `expr` lowers through
  `lowerInterpString` + `interpScalarKind` (lower.ts): one
  `rho_fmt_char` / `rho_fmt_i32` / ... call that formats the scalar into a
  fresh one-value string, then one `rho_str_concat` of it.

So every site below pays one extra formatter call and one extra allocation
per character. No rho-source rewrite removes that: the appended value is a
computed `char`/`i32`, rho 0.1 cannot spell a non-interpolating
char-to-string append, and binding the value to a temp first still
interpolates at the append (same two calls). hex.rho's encode — the audit's
named candidate — appends `"${digitChar(...) as byte as char}"` (a computed
char), not a plain char variable against a lookup string, so it has no
cheap conversion either. Nothing was churned; the honest win needs the
lever below.

## The lever (future lane, compiler)

A char-append (or scalar-append) builtin for `x += c` / `x += d` that
formats into the accumulator's buffer in place — one call, no intermediate
one-char string — would delete one allocation per character across every
site below. `rho_fmt_char` already knows how to spell the bytes; the lever
is teaching the `+=` lowering to call it without the intermediate.

## Sites (std/*.rho, branch lane-stddedup post-edit line numbers)

| Site | Loop | Appended expression |
|---|---|---|
| base64.rho:103-106 | encode | `alphabet(v >> .. & 0x3F)` (char) |
| base64.rho:112-113 | encode | `alphabet(...)` (char) |
| base64.rho:118-120 | encode | `alphabet(...)` (char) |
| base64.rho:244 | decodeToStr | `byte as byte as char` |
| bigint.rho:102 | toDecimalString | `chunks[i]` (i32 chunk) |
| bigint.rho:442 | pad9 | `c / div % 10` (i32 digit) |
| hex.rho:91-92 | encode | `digitChar(...) as byte as char` |
| hash.rho:90 | u32Hex | `hex::digitChar(...) as byte as char` |
| hash.rho:102 | u64Hex | `hex::digitChar(...) as byte as char` |
| props.rho:157 | genString draw | `c.1 as i32 as byte as char` |
| text.rho:194 | substring | `cs[i]` (char) |
| text.rho:227 | split | `cs[i]` (char, piece builder) |
| text.rho:297 | replaceAll | `cs[i]` (char) |
| text.rho:472 | padEnd | `pad` (char; padStart now repeats) |
| text.rho:506, 508 | toUpper | `(v - 32) as byte as char` / `c` |
| text.rho:526, 528 | toLower | `(v + 32) as byte as char` / `c` |
| text.rho:578 | reverse | `cs[i]` (char) |
| text.rho:1092 | latin1Decode | `b[i] as byte as char` |

Highest-traffic pairs for a first measurement: hex/hash encoders
(nibble-per-append), text substring/replaceAll/reverse (char-per-append),
latin1Decode (byte-per-append).
