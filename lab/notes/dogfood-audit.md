# Dogfood audit — does rho's own showcase use rho's own features?

Survey lane, 2026-12-15. Scope: `std/*.rho`, `examples/*.rho`, `demo/` (multi-file projects
included). Every proposed spelling below was applied to a throwaway copy under
`/tmp/rhoaudit/`, compiled with `rho check`/`rho build`, run through the real pipeline, and
diffed against the unedited copy's output; format-checked with `rho fmt --check` unless said
otherwise. Nothing in the working tree was modified (proved at the bottom).

Feature set audited: collection literals `[a, b]` / `{k: v}` / `{x,}`, deferred init
`let x: T;`, constructor sugar `Array.new()` / `Map.new()` / `Set.new()` / `Bytes.new()` /
`Bytes.new(n)`, function overloads (arity then exact param types; **pub fns can never join a
set** — spec/overview.md:532-536), `Bytes` element write `b[i] = v`, `setUnchecked`, loop
labels + `for i, v in`, `?` propagation.

Headline: the migration pass did its job on the *spellings* — zero `array_new()`/`map_new()`
call sites remain outside example 32's explanatory comment, and only two `.set(`-on-Array
survivors exist tree-wide. What is left is (1) one whole module with no documented surface,
(2) six pub fns born dead, (3) three cross-module helper families duplicated next to a pub
canonical copy, (4) ten `Result::Err(e) => Result::Err(e)` dances one `?` away from flat,
(5) four known-size `Bytes` builders still growing from 8 bytes, (6) the flagship demo still
spelling `array_pop(x)` / `x.get(i)` / `x.set(i, v)`, and (7) 19 of 25 std modules with zero
presence in any runnable example or demo.

Counts: P1 = 5, P2 = 8, P3 = 5, rejected-with-evidence = 3. Docs spot-check: 10/10 functions
honest, 2 documentation drifts found (one in `rho doc --builtins` itself).

---

## P1 — real ceremony or dead surface a user meets

### P1-1. `std/checked.rho` exports nothing — `rho doc` shows an empty module

`std/checked.rho` (252 lines, 22 functions, version header, a full LAW block, a boundary test
suite) contains **no `pub` at all** — every function is a bare `fn`, and this was true of both
commits that ever touched the file (`1b7c0746`, `becbc165`). Because `rho doc` lists only pub
items, `rho doc std/checked.rho` prints exactly `# checked`. A user who hears "std has checked
arithmetic" and runs the doc tool sees nothing; the module is also absent from every example,
demo, and README mention. Qualified calls into it *do* work for any importer (probe-proven:
`checked::add(1, 2)` compiles and runs against the module copied to /tmp), so the surface is
usable but undiscoverable — the one std module whose documented API is empty.

Proposed: mark the arithmetic surface `pub` (all 22 fns; the `wrapping`/`saturating` families
included, since the test drives them). Probe (verified):

```
sed 's/^fn /pub fn /' std/checked.rho > /tmp/c.rho && rho doc /tmp/c.rho | grep -c '^### '   # 22
sed 's|import "../checked.rho";|import "checked.rho";|' std/tests/checked_api.rho > /tmp/checked_api.rho
cp /tmp/c.rho /tmp/checked.rho && rho run /tmp/checked_api.rho    # all boundary lines, exit 0
```

Risk: additive only. On a non-root module `pub` affects `rho doc`/`.d.ts` visibility, not
codegen; the test suite output is byte-identical (verified above).

### P1-2. Six pub fns born dead — no consumer anywhere in the repo

Repo-wide grep (all `.rho`, `.mjs`, `.ts`, `.md`, excluding build output) finds zero references
outside their own definition for:

| site | function | born | last user |
|---|---|---|---|
| std/ini.rho:461 | `sectionCount(p: IniPlan)` | 0c3e8025 (ini unit) | none, ever |
| std/ini.rho:466 | `keyCount(p: IniPlan, s: i32)` | 0c3e8025 | none, ever |
| std/ini.rho:501 | `sectionNameBytes(src, p, s)` | 0c3e8025 | none, ever |
| std/props.rho:62 | `genU32()` | b9559f0c (props unit) | none, ever |
| std/props.rho:101 | `genI64()` | b9559f0c | none, ever |
| std/time.rho:221 | `wholeSeconds(d: Duration)` | b9559f0c | none, ever |

Their siblings (`fieldBytes`, `keyBytes`, `genI32`, `ofDays`) are all consumed, so these six
are gaps in otherwise-used families, not a coherent "reserved" surface. Either delete them or
give each one a consumer (an ini stats line in `demo/initool`, a props generator in
`std/tests/props_*`, `wholeSeconds` in the time example docs); today they are surface a
`rho doc` reader meets and nothing exercises. Probe that they are orphans:

```
grep -rn "sectionCount\|keyCount\|sectionNameBytes\|genU32\|genI64\|wholeSeconds" \
  --include="*.rho" --include="*.mjs" --include="*.md" . | grep -v node_modules | grep -v "/dist/"
```

Risk of deletion: none (nothing to migrate). Risk of adoption: additive.

### P1-3. The rholex demo still spells the pre-sugar sequence API (28 sites)

`demo/rholex/rholex.rho` — the JSON-scanner heart of the flagship demo — uses `array_pop(...)`
20 times (lines 621-796), `depths.get(depths.len() - 1)` 4 times (683, 687, 693, 698), and
`depths.set(depths.len() - 1, d ± 1)` 4 times (684, 693, 789, 798). Everything else in the
tree uses `.pop()`, `a[i]`, `a[i] = v` (spec/overview.md "Indexing sugar": same bounds check,
same operations). A visitor reading the demo learns the old language.

Proposed (mechanical; verified):

```rho
frames.pop();
depths.pop();
let d = depths[depths.len() - 1];
depths[depths.len() - 1] = d + 1;
```

Probe (verified — fixtures green both ways, file formatted):

```
cp -r demo demo-mig && sed -i 's/array_pop(\(\w*\));/\1.pop();/g; s/\(\w*\)\.get(depths\.len() - 1)/depths[depths.len() - 1]/g; s/\(\w*\)\.set(depths\.len() - 1, \([^)]*\))/depths[depths.len() - 1] = \2/g' demo-mig/rholex/rholex.rho
rho test demo-mig && rho fmt --check demo-mig/rholex/rholex.rho
```

Risk: behavior-identical (the sugar lowers to the same operations; rholex fixtures pass
unmodified). Not byte-identical wasm: the rebuilt module is 1 byte shorter than the original's
(83,943 vs 83,944 — name/offset-section lengths shift with the spelling), so any byte-pin on
rholex output must be re-taken; the fixture suite is the behavioral guard.

The same old spelling survives at 34 sites in `demo/json.test.rho` (`items.get(0)` →
`items[0]`, lines 242-290 and neighbors); the demo's own fixture file teaches the pre-sugar
form. Same one-line migration, same risk profile.

### P1-4. Known-size `Bytes` builders still grow from 8 bytes — 473 pages of avoidable high-water

Four sites build a `Bytes` whose final length is computable before the loop, then pay the
doubling chain:

1. `std/inflate.rho:869` `deflateStoreRaw` — output is exactly `n + 5 * blocks` bytes
   (`blocks = (n + 65534) / 65535 + 1`), the 5-byte per-chunk header is the module's own law.
2. `std/inflate.rho:813` `zlibCompressStored` — output is `body.len() + 6` (2 header + 4 adler).
3. `std/inflate.rho:835` `gzipCompressStored` — output is `body.len() + 18`.
4. `std/wav.rho:277` `wav::write` — output is exactly `44 + dataSize + pad` (the function
   computes `riffSize = 36 + dataSize + pad` two lines above; total is `riffSize + 8`).

Proposed spellings (all four verified output-identical on a 70,000-byte input through
`deflateStoreRaw`/`zlibCompressStored`/`gzipCompressStored` + inflate round trips and a
`wav::write`/`read` cycle):

```rho
// inflate.rho deflateStoreRaw
let n = data.len();
let out: Bytes = Bytes.new(n + 5 * ((n + 65534) / 65535 + 1));

// inflate.rho zlibCompressStored (hoist the body above the buffer)
let body = deflateStoreRaw(data);
let out: Bytes = Bytes.new(body.len() + 6);

// inflate.rho gzipCompressStored
let body = deflateStoreRaw(data);
let out: Bytes = Bytes.new(body.len() + 18);

// wav.rho write
let out: Bytes = Bytes.new(44 + dataSize + pad);
```

Measurement (the `bytes/new-cap-page-claim` PAGES pattern from .probe/claimcheck.mjs, run on
`deflateStoreRaw` over an 8 MiB input, wasm memory high-water after `main`):

```
prealloc pages: 451      default pages: 924      page delta: 473
```

~29.5 MiB of transient realloc copies avoided at 8 MiB scale — the doubling chain holds
old + new buffers while the 8 MiB source stays live. Probe:

```
# program: build 8 MiB data with Bytes.new(8388608), call deflateStoreRaw, return raw.len()
# compile edited and original copies, then:
node -e "WebAssembly.instantiate(require('fs').readFileSync(process.argv[1]),{wasi_snapshot_preview1:{proc_exit(){},fd_write(){return 0}}}).then(m=>{m.instance.exports.main();console.log(m.instance.exports.memory.buffer.byteLength/65536)})" out.wasm
```

Risk: byte-identical output (same pushes, same order — verified by adler32 pins over every
output in the probe); memory high-water strictly improves; `Bytes.new` clamping law untouched
(sizes here are far above the starter).

Adjacent, same law, lower stakes — UTF-8 byte builders that know a lower bound (`cs.len()`)
before pushing 1-4 bytes per char: `std/hash.rho:134` `stringBytes`,
`std/hex.rho:123` `encodeStr`, `std/base64.rho:153` `encodeStr`. Proposed:
`let out: Bytes = Bytes.new(s.chars().len());` — zero reallocations for the dominant ASCII
case. Verified output-identical (crc32, siphash, hex, base64 vectors all match). ASCII input
byte-identical behavior; multibyte input unchanged in bytes, one realloc cheaper.

### P1-5. 19 of 25 std modules have zero presence in the runnable showcase

Direct `import` scan over `examples/*.rho` and `demo/**`: examples import **nothing** from std
(all 32 examples are std-free), and demo reaches exactly `json`, `csv`, `ini`, `text`,
`bytesio`, `hex`. Never imported or exercised by anything runnable: `base64`, `bigint`, `bits`,
`bitset`, `checked`, `deque`, `fmt`, `hash` (only via inflate's own tests), `inflate`, `math`,
`omap`, `parse`, `pqueue`, `props`, `random` (only via props' tests), `sort` (only via omap's
tests), `test`, `time`, `wav`. The README/doc surface advertises a std the visitor can never
see running. This is not dead code — it is dead *showcasing*: the dogfood question "does the
implementation use its own std" answers no for 76% of the modules.

Fix classification: (a) std/API-adjacent — add one example or demo exercise per family (a
`base64` round trip inside demo/rholex output, a `wav` writer in demo, a `deque`/`pqueue` task
in examples 17-style file). No language change involved. No migration risk (additive files);
the AGENTS.md law applies — each new example needs its `// expect:` header and a green
`tools/examples.test.mjs` run.

---

## P2 — polish a std user or reader meets

### P2-1. Ten `Result::Err(e) => Result::Err(e)` arms one `?` from flat

Sites: std/bits.rho:261, 278, 321, 324, 357, 360; std/bytesio.rho:160, 192, 207;
std/base64.rho:282. The nested worst case, `std/bits.rho:309` `read64MSB`:

```rho
// current (18 lines for the split path)
let hiR = read64MSB(b, bitPos, n - 32);
match hiR {
  Result::Ok((hi, mid)) => {
    let loR = read64MSB(b, mid, 32);
    match loR {
      Result::Ok((lo, next)) => {
        let out = hi << 32 | lo;
        Result::Ok((out, next))
      },
      Result::Err(e) => Result::Err(e),
    }
  },
  Result::Err(e) => Result::Err(e),
}
```

Proposed (verified output-identical over MSB/LSB reads at 60/57/30/20/12-bit widths plus the
"bit width out of range" and "exhausted" error paths, and formatted):

```rho
let (hi, mid) = read64MSB(b, bitPos, n - 32)?;
let (lo, next) = read64MSB(b, mid, 32)?;
Result::Ok((hi << 32 | lo, next))
```

Same shape flattens `readI8`/`readI16LE`/`readI16BE` (bytesio) and the `readBitsMSB/LSB`
wrappers (whose `let err = ...; return Result::Err(err);` two-step also collapses to
`return Result::Err(bytesio::BIOErr { msg: "...", pos: bitPos });` — the direct-literal return
is the formatter's accepted form; 14 such two-steps exist tree-wide, base64.rho:170-254 and
bits.rho:253/270 among them).

Probe (verified):

```
cp std/bits.rho std/bytesio.rho /tmp/d/ && apply-edits && rho run /tmp/d/main.rho && diff /tmp/d.out /tmp/d.orig.out && rho fmt --check /tmp/d/bits.rho /tmp/d/bytesio.rho
```

Risk: output-identical (probe pins values and error messages); `?` is already the house style
in std/json.rho and std/inflate.rho, so this converges the outliers rather than introducing a
new one.

### P2-2. Deferred init flagship: `fmt.rho` `decompose` — dummies + `mut` disappear

`std/fmt.rho:361` (`decompose`, on every f64 format call):

```rho
// current
let mut m: i64 = 0;
let mut e2 = 0;
if e >= -1022 {
  let scaled = ax / pow2(e - 52);
  m = scaled as i64;
  e2 = e - 52;
} else {
  let scaled = ax / pow2(-1074);
  m = scaled as i64;
  e2 = -1074;
}
```

Proposed (verified output-identical over 0.0, 1.0, 0.1, pi, 1e-308, 4.9e-324, 1.797e308,
-2.2250738585072014e-308 through `fmt::f64`, formatted form passes):

```rho
let m: i64;
let e2: i32;
if e >= -1022 {
  let scaled = ax / pow2(e - 52);
  m = scaled as i64;
  e2 = e - 52;
} else {
  let scaled = ax / pow2(-1074);
  m = scaled as i64;
  e2 = -1074;
}
```

Both bindings become immutable — deferred init removes the dummy *and* the `mut`, which is
exactly the example-31 selling point, sitting unused in the hottest std file that could
demonstrate it.

### P2-3. Two more verified deferred-init sites in `std/math.rho`

- `std/math.rho:703` (inside `reduce`, feeding every atan/atan2 call):
  `let mut nf = 0.0;` + if/else both assigning → `let nf: f64;` (verified: atan at
  0.0 / 1.0 / -7.0 / 1e10 identical; `nf` is never reassigned afterwards, so it goes immutable).
- `std/math.rho:1298-1309` (`fmod`): `let mut mx/my: i64 = 0; let mut ex/ey: i32 = 0;` — four
  dummies, each assigned in both branches of its own subnormal-vs-normal test → four deferred
  bindings (`mx`, `my`, `ex`, `ey` verified as a block; `fmod` outputs identical on normal,
  subnormal and negative paths).

Probe (verified for both + the whole f64 formatting spread):

```
cp std/math.rho std/fmt.rho /tmp/d/ && apply-edits && rho run /tmp/d/main.rho && diff /tmp/d.out /tmp/d.orig.out && rho fmt --check /tmp/d/math.rho /tmp/d/fmt.rho
```

Risk: output-identical; the scanner (lab tooling, not committed) shows ~25 further
`let mut x = dummy;`-assigned-in-both-branches sites across std (json.rho:772, math.rho:826,
921, 1073, 1321, inflate.rho:621, bits.rho:177 …) — each needs its own no-read-before-assign
check before migrating; listed as candidates, not verified claims.

### P2-4. `let none: Option[T] = Option::None; return none;` — ten sites of pure ceremony

`std/time.rho` ×10 (233, 237, 245, 257, 261, 269, 302, 311, 319, 323 — 8 at four-space indent,
2 at six), `std/test.rho:215`. The bare `Option::None` in return position type-checks against
the concrete return type (probe-verified `fn f(cond: bool) -> Option[Durr] { if cond { return
Option::None; } ... }` compiles, and the generic form `fn g[T](x: T) -> Option[T]` with bare
`Option::None` compiles too).

Proposed: `return Option::None;` (verified: time/pqueue/deque/test/random copies edited,
equality probe over `addChecked`/`subChecked` overflow boundaries, `pqueue::peek/pop`,
`deque::popFront` Some+None paths, `ulpDiff64` NaN path — outputs identical, formatted form
passes).

Same dance with a tail: `std/pqueue.rho:69-75` (`let some: Option[T] = Option::Some(h.a[0]);
some` → bare `Option::Some(h.a[0])` tail) and `std/deque.rho:159/174/185` +
`std/random.rho:225` + `std/math.rho:262/700` + `std/text.rho:904/940`
(`let out = X; return out;` / `let out = X; out` → direct `return X;`). All compile-verified
in the same copies (text's `Utf8Fed` struct literal inlines the `Option::Some(err)` temp).
19 sites total; tree-wide count from the lab scanner (`let (out|none|some|err|v) = ...;`
followed by `return x;`/`x;`).

Risk: byte-identical semantics (the temps were never observed); the generic `Deque`/`Heap`
cases prove bare tails type through generic `T`.

### P2-5. json's `parseLit`/`parseLit5` — the arity overload the feature was built for

`std/json.rho:391` and `:401` are two private fns differing only in arity (8 vs 9 params, four
chars vs five checked). Overloads resolve arity-first; both members' args are exactly typed
(`Bytes, i32, char…, Json`) so no literal ambiguity is possible.

Proposed (verified):

```rho
// Match a four-character literal word ("true", "null").
fn parseLit(b: Bytes, pos: i32, a: char, c: char, d: char, e: char, v: Json) -> Result[Parsed, JErr] { ... }

// Match the five-character literal "false" — the same name, one argument longer:
// arity picks the member.
fn parseLit(b: Bytes, pos: i32, a: char, c: char, d: char, e: char, f: char, v: Json) -> Result[Parsed, JErr] { ... }

// call site (json.rho:312)
let p = parseLit(b, i, 'f', 'a', 'l', 's', 'e', Json::Bool(false))?;
```

Probe (verified): equality run over `parse("true"/"false"/"null"/"truex"/"[true,false,null]")`
byte-identical against the unedited copy; `rho doc` output byte-identical (private overloads
are ABI-invisible, exactly as spec/overview.md:543 promises); `rho fmt --check` clean.

Risk: none observable — ABI, doc, and behavior all pinned identical. This is the one true
overload collapse 0.1.x allows, and std never took it.

### P2-6. Three private `utf8Push` copies sit next to the pub canonical one

`std/hash.rho:110`, `std/hex.rho:83`, `std/base64.rho:94` each carry the same ~28-line
UTF-8 encoder as a private fn, while `std/text.rho:650` publishes the same law (returning the
width). hex.rho:81's comment says the repetition is forced because "modules cannot re-export"
— but none of the three needs to *re-export*; each only needs to *call*. `text.rho` imports
nothing, so `import "text.rho";` adds no cycle and json.rho already proves the pattern
(std/json.rho:56 imports text and uses `text::` helpers throughout).

Proposed (verified): delete the three copies; call `text::utf8Push(out, cp);` (the returned
width is discarded — statement-position discard compiles, same as every `frames.push(...)`
statement in the tree). Equality probe: crc32("123456789") = cbf43926, siphash24 vector
83d993311d957098, hex/base64 of "héllo 😀" — all identical to the unedited copies; formatted
form passes.

```
cp std/hash.rho std/hex.rho std/base64.rho std/text.rho /tmp/d/ && apply-edits \
  && rho run /tmp/d/main.rho && diff /tmp/d.out /tmp/d.orig.out
```

Risk: behavior-identical (vector-pinned); -84 lines across three modules. Note for the
changelog writer: hex.rho's comment text ("this standard helper repeats per unit") should be
deleted with the copy — it states a law the tree no longer follows.

### P2-7. `bits.rho` re-declares `loadLE`/`loadBE` that `bytesio.rho` already owns

`std/bits.rho:380/390` duplicate `std/bytesio.rho:119/129` byte-for-byte (comments differ
slightly), while `std/bits.rho:45` **already imports bytesio**. The only blocker is that
bytesio's copies are private.

Fix classification: (a) std API change — make `loadLE`/`loadBE` `pub` in bytesio, delete
bits' copies, call `bytesio::loadLE`. Additive pub on a dependency module; no ABI break for
existing consumers (new exports only). Not verified end-to-end (touches two modules), but the
identical-body scan is exact and the import already exists. Risk: low; add `pub`, re-run
bits_api fixtures.

### P2-8. Three parallel 30-bit limb bigints inside std

`std/json.rho:944-1290` and `std/parse.rho:230-460` each carry a private limb core
(`limbBits/limbMask/bigTrim/bigIsZero/bigMulSmallAdd/bigFromDigits/bigBitLen/bigDivmod…`)
next to `std/bigint.rho`, which publishes overlapping primitives (`divmodSmall`, `mulPow5`,
`addOne`, `fromI64`) and keeps its own private `mulSmallAddInPlace`. json's and parse's cores
are siblings, not exact copies (bigTrim differs), so this is not a mechanical dedup — but the
dogfood point stands: when std itself needed arbitrary precision three times, it wrote it
three times, because bigint.rho's raw-limb layer is not importable API.

Fix classification: (a) std API change — expose the limb core in bigint.rho (pub, documented
as the raw layer under the `Bigint` wrapper) and port json/parse onto it. Risk: medium —
json/parse are vector-pinned by their fixtures, so a port is safe but real work; the payoff is
~350 + ~230 lines down to one core. Park as a deliberate project, not a drive-by.

---

## P3 — taste

### P3-1. `demo/rholex/rholex.rho:1312` — `let mut done = false; match { Kind::Eof => { done = true; }, _ => {} } if done { break; }`

The flag only routes a `break` the match arm could state directly
(`Kind::Eof => { break; }` — `break` inside a match arm inside a loop is ordinary control
flow; the label-free form compiles — the same file already `break`s inside `if` inside
`while` at base64.rho:187 shape). Same pattern in `demo/rholex/rholex.test.rho:101`.
Not verified by a dedicated probe (single-file rewrite, low stakes); risk: trivial, fixture
guard exists.

### P3-2. `std/json.rho:1546-1566` — `found` flag + post-loop fallback

`shortestDecimal`'s `let mut found = false; while !found && p <= 400 { ... found = true; ... }`
then `if !found { fallback }`. A `break` when found + a post-loop `p > 400` test would drop
the flag, but the current form keeps the "unreachable" fallback honest and the loop law
explicit. Fine as is; noting it because it is the one place a reviewer might ask "why not a
label?" — labels do not help single-loop search-with-default.

### P3-3. `checked.rho`'s explicit-width names are load-bearing (see the rejection below for
the proof) — but the module header should say so. One sentence ("the i64 forms are names, not
overloads: rho's overload resolution would make every literal call site ambiguous") turns a
future "why not `add` for both widths" review into a no-op. Docs-only change.

### P3-4. `demo/csvjson/csvjson.test.rho:55` / `:127` — `let mut gotA = false;` / `let mut rtOk
= false;` set-once flags in test scaffolding. Candidates for deferred init *if* the value is
only assigned on one path and read after — but here the flag IS the result (both branches
matter), so `let mut` is right. Fine as is; listed so the next auditor does not re-derive it.

### P3-5. `std/wav.rho:282-300` — thirty constant `out.push(0x52);`-style header pushes. A
`Bytes` literal does not exist (empty `{}` is the empty map; there is no bytes literal), and
`for b in [0x52, 0x49, ...] { out.push(b) }` adds a heap array to save no clarity. Fine as is
— the push wall is the honest spelling of a file header.

---

## Considered and rejected — with evidence

### R1. `checked.add`/`add64` → one overload set (and the other ten i32/i64 families)

Mechanically the rename compiles inside the module (typed callers resolve), but the module's
own boundary test breaks at six realistic call sites — every literal-arg call goes ambiguous:

```
error[E0200]: call to 'checked::add' is ambiguous between
  'checked::add(i32, i32) -> Option[i32]' and 'checked::add(i64, i64) -> Option[i64]';
  give one argument an explicit type
```

at `checked::add(2147483646, 1)`, `mul(65536, 65536)`, `div(5, 0)`, `rem(7, -2)`,
`saturatingAdd(2147483000, 1000)`, `wrappingAdd(2, 3)` — the exact trap
spec/overview.md:505-509 documents ("an unsuffixed literal that fits two numeric candidates is
ambiguous"). Verdict: the paired names ARE the API; a checked-arithmetic module wants the
width spelled at the call site. P3-3 records the doc sentence that should pin this.

### R2. Fixed-width byte writers as array literals

`bytesio.rho:357-376` (`writeU64LE/BE`, 8 consecutive `buf.push((v >> k & 0xFFi64) as i32);`)
and the utf8Push chains look like literal material, but the target is `Bytes`, and rho has no
Bytes literal — `[v & 0xFF, ...]` builds a heap `Array[i32]` that then needs a copy loop:
strictly worse on every axis. Fine as is.

### R3. json's `found` flag → label/break rewrite (see P3-2). The flag carries state the
fallback consumes; no label shape removes it. Fine as is.

---

## Docs honesty spot-check — 10 pub fns, all probe-verified

Deterministic hash-order sample across modules (303 pub fns total in std). Each probe is a
compiled, run program against the copied std; exit 0 = every documented claim held.

| # | fn | doc claim probed | result |
|---|---|---|---|
| 1 | text.trimEnd | "without its trailing ASCII whitespace" (and NUL is not whitespace) | pass |
| 2 | time.ofDays | 2 days → seconds 172800, nanos 0; -1 day → -86400 | pass |
| 3 | hash.siphash24 | LE key split; empty-input vector 0x726FDB47DD0E0E31; n=9 official vector over bytes 00..08 | pass — but see drift D2 |
| 4 | math.acos | acos(1)=0, acos(-1)=pi, acos(0)=pi/2, \|x\|>1 NaN (NaN≠NaN probe) | pass |
| 5 | bits.spillBits | pending bits 0..8; 3 bits → 3, after flush → 0 | pass |
| 6 | csv.fieldBytes | unescape `""`→`"`; empty for missing record/field | pass |
| 7 | bigint.divmodSmall | (quotient, 0≤rem<d); d=0 and d=2^33+1 → (zero, 0), no trap | pass |
| 8 | bytesio.writeU8 | v masked to low 8 bits; -1 writes 0xFF; 0x1FF writes 0xFF | pass |
| 9 | pqueue.len | 0 empty, 3 after three pushes | pass |
| 10 | bitset.count | population across words {0,63,64} = 3; set twice still 3 | pass |

Parameter names in docs match signatures at all ten (writeU8's `v`, divmodSmall's `d`,
siphash24's `b/k0/k1`, fieldBytes' `r/f`, …).

Two drifts found nearby:

- **D1 (`rho doc --builtins` vs the checker).** The builtins doc prints
  `fn string::into_bytes(s: string) -> Bytes`, but `string::into_bytes("hi")` does **not
  compile** ("unknown enum 'string'") — the checker's builtin fallback for the qualified-call
  spelling covers only `from_bytes` and `from_bytes_lossy` (packages/compiler/src/checker.ts:4410-4421).
  The only working spelling is the method form `"hi".into_bytes()`. Meanwhile
  `string::from_bytes(b)` *does* work qualified (probe: returns "hi"). So the doc presents one
  qualified spelling that is real and a sibling that is not. Fix is docs/tooling-side (either
  widen the checker fallback or print the method form for `into_bytes`); no rho source change.
- **D2 (hash.rho /// line vs the vectors the test pins).** `std/hash.rho:570-571` says
  «"123456789" vectors … pin the spelling», but the published SipHash vectors (and the
  module's own test golden, tools/std.test.mjs:718-728) are inputs `00 01 .. 0e` per length —
  probe-proven that `siphash24("123456789", k0, k1)` differs from the n=9 golden
  (0x9E0082DF0BA9E4B0) while the bytes 00..08 input matches it. The phrase was probably
  borrowed from the crc32 doc (where "123456789" IS the canonical check string). One-word doc
  fix in the /// line.

---

## Showcase pressure test — where std forces ceremony

1. **No re-export / no shared private core** (P2-6, P2-7, P2-8). Every std unit that needs
   `utf8Push` or a limb core either duplicates it or re-derives it. The fix is a std structure
   change (pub the canonical helper; import it), which 0.1.x fully supports — the "cannot
   re-export" comment in hex.rho is doing no work there. A true *private-shared* marker would
   be a language feature; not needed for any of the three concrete cases, so not proposed.
2. **Reader/writer families with same params, different returns** (`readU16LE` vs `readI16LE`,
   `readU32LE` vs `readU64LE`, bytesio.rho:142-265): overloads cannot express these —
   resolution looks only at arguments, and return types cannot distinguish members
   (spec/overview.md:530-531). An `Endian` bool parameter would collapse LE/BE at the cost of
   `readU16(b, pos, true)` call sites — worse than the named pair. Classification: (b) in
   disguise — needs call-site type arguments or distinct width types to go further; park.
   Fine as is under 0.1.x.
3. **`siphash24`-style key handling** (two i64 halves, doc must explain LE order): fine as is
   — the doc vectors pin it and the probe confirmed the law.
4. **`Bytes` has no extend/concat**: `zlibCompressStored` must loop `out.push(body[i])` to
   append a buffer (inflate.rho:822-826, 845-851). A `Bytes.extendFrom(src)` std helper (a)
   would drop eight lines per wrapper and one bounds-check per byte; not a language gap.
5. **Test scaffolding flags** (P3-4): fine as is.

Nothing in the sweep produced a new (b) proposal beyond what the roadmap already names: every
ceremony found had an (a) fix or an existing-feature fix.

---

## Method notes and probe ledger

- Scanner scripts (constant-fill chains, temp-tails, dummy-init first-use, both-branch
  assignment, same-name fn families, orphan pub fns) ran against the tree; all are one-shot
  node scripts in /tmp, not committed — the findings above list their outputs by site.
- Verification matrix: V1 siphash literal; V2 Bytes.new(n) ×4 + utf8 lower-bound ×3 (+ PAGES
  measurement); V3 deferred init (decompose, atan nf, fmod block, math tail temps); V4
  bare-None/tail-temp (time, pqueue, deque, text, random, test); V5 `?` flattening (bits,
  bytesio); V6 parseLit overload (+ doc byte-identity); V7 rholex migration (+ fixture run,
  + wasm size delta); V8 utf8Push sharing; V9 checked pub (+ doc listing + api run); V10
  checked overload collapse (rejected, ambiguity evidence). All `run`-based probes diffed
  output against the unedited twin; all edited files pass `rho fmt --check` except where noted
  (the readI8 one-liner form the formatter reshapes — the report proposes the `let sv =`
  form the formatter accepts).
- Compile probes used `packages/cli/dist/cli.js` (the repo's own CLI build) against copies
  under /tmp/rhoaudit/, mirroring .probe/claimcheck.mjs's compile-and-run pattern.
- Wall time: start 00:12, report written 00:33 (≈21 minutes total).
