# @rho-libs/decimal

Fixed-point decimal arithmetic for money. A `Dec` value carries an unscaled
128-bit magnitude at a scale of 0..=18 decimal places, so `0.1 + 0.2` equals
`0.3` exactly — no binary floating-point drift. Every arithmetic operation
answers a `Dec` for every input: digits past the type's precision truncate
toward zero, magnitudes past the 128-bit bound saturate at the representable
edge, and nothing traps or wraps. Parsing is the one operation that can
fail, and its error names the position in the text.

## Install

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/decimal`:

```sh
rho add @rho-libs/decimal
```

```toml
[dependencies]
decimal = { package = "@rho-libs/decimal", version = "^0.1.0" }
```

`import "decimal/decimal";` then resolves under
`node_modules/@rho-libs/decimal/` — npm installs, the compiler never
fetches. The generated API reference is on the
[package page](https://play-rho.github.io/rho/libs/decimal/).

## Use

```rho
import "decimal/decimal";

fn main() {
  let total = decimal.fromString("0.1").0 + decimal.fromString("0.2").0;
  println(total.toDecimalString()); // 0.3 — exact
  let cents = decimal.fromString("1.005").0.quantize(2, decimal.Round.HalfAway);
  println(cents.toDecimalString()); // 1.01 — the exact half rounds away from zero
}
```

The API lives in the `decimal` module your import names:

- `decimal.fromString(s)` answers a `(Dec, Option[DecErr])` pair — the value
  and, when the text is not a decimal number, a positioned error.
- `decimal.fromI64(v)` and `decimal.fromI64Scaled(v, scale)` build from
  integers.
- The operators (`+`, `-`, `*`, and the comparison family) work between
  `Dec` values through the module's `impl`s — money reads as math.
- `d.quantize(scale, mode)` re-scales to a fixed number of places
  (`decimal.Round.HalfAway` rounds ties away from zero, `decimal.Round.Banker`
  ties to even).
- `d.toDecimalString()` keeps the scale's trailing zeros (`0.10` prints as
  `0.10`, never `0.1`), spells no exponent, and reparses to the same value.
- `d.fmtParts(group)` hands back the sign, the grouped integer part and the
  fraction digits — the pieces a caller assembles into a currency line with
  `std/fmt`.
- `d.toF64()` converts to a float, correctly rounded, when one is wanted.

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included.

## License

MIT — see [LICENSE](./LICENSE).
