# Test-coverage audit, round 2 — 2026-12-27

Scope: the next tier after the round-1 audit (`lab/notes/test-gap-2026-12.md`,
whose G1–G6 the lane-testclose cures landed — `locals-ceiling.test.ts`, the
over-ceiling CLI cases at `cli-negative.test.mjs:532`/`:553`, the fuzz width
draws at `tools/fuzz.mjs:925`/`:5333`, `defer.test.ts:316`, the
`MAX_SNIPPET_LINE` clip at `span.ts:390`). Four lanes: (1) diagnostics —
every E/W code raised by some test or covered by construction; (2) std
negative/edge spot-checks; (3) CLI failure modes; (4) compiler boundary
edges. Method: read the registries and suites first, then live probes
through the built `packages/cli/dist/cli.js` (rho 0.1.0 at merge 42e6f7292)
and through `compile` + `instantiateRho`; every finding below was verified
by a run, not inferred. Repro sources regenerate from the inline commands at
the bottom; the worktree carries no scratch.

**Headline: the four lanes are, with two real exceptions, covered by
construction or already pinned.** The diagnostics registry's census compiles
one reproducer per allocated code; the CLI and compiler-edge surfaces have
named pins for essentially every refusal class named in the task. The two
exceptions both live where the existing census shape cannot look: a
*constructed* value reaching a serializer that assumes only *parsed* values
(std/json), and a *filesystem* error swallowed mid-walk (the CLI's file
discovery).

---

## Lane 1 — diagnostics: no code lacks a raising test

Every allocated code in `packages/compiler/src/diagnostics.ts` (E0001–E0305,
W0200–W0217 — 95 rows) is raised by a real test:

- Every compile-raised row carries a `repro`, and
  `packages/compiler/test/diagnostics-codes.test.ts` compiles each one and
  pins the exact code — raising coverage is by construction, in both
  directions (an unregistered raise site fails the build).
- The two `internal` rows have direct raising tests: E0900 in
  `packages/compiler/test/compiler.test.ts:43` and
  `rc-verify.test.ts:56`/`:78` (the tripwire branch returns `ok:false` with
  the merged E0900s), E0901 in `unwind.test.ts:894` (the landing-pad refusal
  ladder).
- The five repro-less language-server rows are raised in the LSP suites:
  W0212 in `packages/lsp/test/completion-insertion.test.ts:302` (+ the
  contiguity law at `:453`), W0213/W0214/W0215 in
  `packages/lsp/test/lints-inlays.test.ts:108`/`:251`/`:354`, W0216 in
  `packages/lsp/test/degrade.test.ts:410` (and the disable-config round trip
  in `configuration.test.ts:174-219`). W0217 rides its census repro.

An independent grep of every code across `tests/`, `tools/`,
`packages/*/test` found them named outside the registry too. **No gap.**

## What the other lanes already pin (do not re-research)

- **Std empties/singles/maxima.** `sort.sortBy([])` (`sort_api.rho:50`),
  `case.upper("")` (`case_api.rho:139-141`), `iter.map/fold/sum` on empty
  (`iter_api.rho:133-161`), deque empty/single (`deque_api.rho:35-50`),
  LRU capacity/eviction/clear (`lru_api.rho:8-82`), bytesio peek past end /
  negative index / empty buffer (`bytesio_api.rho:117-127`), bigint zero and
  the 2^64/2^127 boundaries (`bigint_api.rho:41-148`). Unicode boundaries:
  ß and İ in `case_api.rho:109-114`; the UTF-8 decoder's surrogate-exclusion
  table in `e2e.test.ts:3363-3370`; lone-surrogate `\u{D800}` escapes refuse
  with a pointed E0005 (probe). No raw panic sites anywhere in std — errors
  are typed (`Option`/`Result`), and the hostile-input files
  (`malformed_api.rho` for json/csv/ini/wav, `codec_hostile`, `color_hostile`,
  `xml_hostile`, `regex_api.rho`'s positioned `RegexErr` refusals) pin the
  failure voices. `fs` maps the host errnos (`fs_api.rho:5-33`); OOM is a
  named CLI refusal (`build.test.mjs:495-511`).
- **CLI failure modes.** Unknown/missing/duplicate flags, `--`, `-o` into a
  directory, EACCES-on-read, entry-point law, wasmtime-missing, package
  refusals, `--set` spellings (`defines.test.mjs:134`), `init` non-empty
  without `--force` (`cli-edges.test.mjs:279`), watch's storm/deletion/
  manifest-break cases, bench's malformed protocol line, api-diff usage
  refusals, dot/hidden/build-dir discovery skips (`cli.test.mjs:974-981`),
  fmt's continue-past-broken-file summary (`cli.test.mjs:782`, `:881`).
- **Compiler boundary edges.** Empty/whitespace/comment-only files
  (`lexer-edges.test.ts:32-57`), the parser depth limit per shape
  (`nesting-limits.test.ts`), circular imports self/cross-boundary
  (`project-deps.test.ts:286`, `module-law-edges.test.ts:172-179`,
  `multi-file.test.ts:753`), BOM at start/mid-file (`lexer.test.ts:554`,
  `format.test.ts:645-665`), CRLF and lone CR (`lexer-edges.test.ts:141`).
  Probes that came back clean and fast: a 100,000-char identifier compiles
  and runs in 0.15 s; 40/100-element tuple destructures and a
  1000-element tuple across the `pub fn` export boundary compile,
  instantiate and compute exactly.

---

## Ranked gaps

### R1 — P1 — `json.serializeText` of a constructed `Json.Float(NaN)` writes `0`, breaking the documented serialization law, unpinned

**Gap.** The unit's own header states the law (`packages/std/src/json/mod.rho:28-30`):
"Non-finite floats serialize as 1e999 / -1e999 so they too round-trip." The
write path believes NaN cannot happen (`packages/std/src/json/write.rho:154`:
"NaN cannot reach the serializer: parsing never makes one") — but `Json` is
a public enum (`mod.rho:117`) with public constructors (`mod.rho:231`,
`:270`), and a user-computed NaN reaches `writeFloat`. There, `NaN < 0.0` is
false and `NaN/2 == NaN` is false, so the infinity branch is skipped; the
mantissa becomes `NaN as i64` → `0`, the shortest-decimal search can never
satisfy `check == NaN`, and the `!found` fallback emits `"0"`
(`write.rho:175-204`). The parse side is pinned (`json_api.rho:550`
`canon("NaN")` → invalid) and the invalid-UTF-8-in-`Json.Str` constructed
case is pinned (`json_api.rho:605-618`), but the constructed-NaN serialize
side is pinned nowhere.

**Evidence** (live, through the built CLI, std vendored into /tmp):

```
fn main() -> i32 {
  let nan = 0.0 / 0.0;
  let doc = json.obj([json.member("a", json.Json.Float(nan))]);
  println(doc.serializeText());
  let inf = 1.0 / 0.0;
  println(json.obj([json.member("b", json.Json.Float(inf))]).serializeText());
  0
}
```

prints `{"a":0}` and `{"b":1e999}` — the inf case obeys the documented
normalization, the NaN case silently corrupts a value into a plausible
wrong number (`0` parses fine, so nothing downstream ever notices).

**Closing test (ONE recommendation).** Make the law honest and pin it: one
case in `packages/std/tests/json_api.rho` constructing
`json.Json.Float(0.0/0.0)` and pinning the exact serialized bytes —
preferrably after a one-line owner decision that NaN takes the same
normalization as inf (`1e999` is not it; `null` or a positioned refuse
befits a serializer whose law promises round-trip). If the owner rules
today's `0` deliberate, then instead fix the `write.rho:154` comment and
`mod.rho:29` to state "NaN serializes as 0" and pin that — either way the
current doc-contradicted silence ends. **S** (one rho case + one comment or
one guard).

### R2 — P2 — file discovery swallows readdir errors: an unreadable directory silently counts as empty, and `rho test` reports a misleading cause

**Gap.** `discoverRhoFiles`'s walk
(`packages/cli/src/commands/discover.ts:70-76`) catches every `readdir`
error and returns — "a directory that cannot be read simply holds nothing to
run". The same walk serves `rho test` and `rho fmt`. A locked subdirectory
(permissions fixed mid-session, a container mount gone cold, a backup tool
holding the handle) then produces *the wrong refusal*: `rho test` exits 2
with "no '\*.test.rho' test files found under the current directory" while a
test file exists inside the unreadable dir, and the real cause (EACCES on
`src/locked`) is named nowhere. This is a silent skip — the repo's own
feedback law (`AGENTS.md`) says "a skip is a named line, never a silent
one", and every other OS error in the CLI is a named refusal (read EACCES
pinned at `cli-negative.test.mjs:363`).

**Evidence** (live):

```
proj/src/locked/hidden.test.rho   (chmod 000 on src/locked)
  rho test
  → error: no '*.test.rho' test files found under the current directory   (exit 2)
```

**Closing test (ONE recommendation).** One case in
`packages/cli/test/testrun.test.mjs` (or `cli-negative.test.mjs`): lock a
subdir holding a test file, run `rho test`, and assert the refusal names the
unreadable directory — a small fix lets the walk collect EACCES/EPERM and
surface it in the no-files refusal ("no test files found; also: src/locked:
EACCES"). If the silent skip is judged the design, pin today's exact shape
with a comment saying why, so the stance is written down either way. **S**
(the collection fix is a few lines; the test is the usual spawn-and-assert).

### R3 — P3 — no pin for long identifiers or the wide-tuple width boundary

**Gap.** Nothing in `packages/compiler/test`, `tests/` or `tools/` names an
identifier-length or tuple-width boundary (grep for "long identifier",
"identifier length", "wide tuple": nothing). The behaviors are healthy
today — a 100,000-char identifier compiles and runs in 0.15 s, 40- and
100-element tuple destructures compute exactly, and a 1000-element tuple
crosses the `pub fn` export boundary and instantiates (all probe-verified) —
but a lowering change that makes identifier mangling or tuple flattening
quadratic or hit an engine limit would red nothing. The export-boundary's
tuples *row* is pinned (`export-diagnostics.test.ts:148`), the *width* axis
is not; round 1's G1 cured exactly this class for array literals.

**Closing test (ONE recommendation).** One `it` beside
`nesting-limits.test.ts`'s per-shape cases: compile+run a program whose
binding, parameter and field names are 4,000 chars and whose destructure
takes a 50-element tuple, asserting the computed value and
`liveObjects == 0` — the same "the boundary AS IT IS" framing
`feature-edges-audit.test.ts:329` uses. **S**.

### R4 — P3 — toml's write-side control-character re-escape has no exact pin

**Gap.** The parse side's control gate is pinned (`toml_api.rho:155`,
`:166-180`), and the writer escapes other control characters as `\u00XX`
(`packages/std/src/toml/write.rho:150-151`) — but no test round-trips a
parsed escape back through `formatDoc` at an exact byte level (the pinned
`doc()` cases either refuse or carry plain strings). Probe-verified today:
`toml.parse("k = \"a\\u0001b\"\n").formatDoc()` → `k = "a\u0001b"` —
correct, unpinned.

**Closing test (ONE recommendation).** One line in `toml_api.rho`'s
`doc()` battery: `doc("k = \"a\\u0001b\"\n")` pinned to the re-escaped
output, making the `\u00XX` write law a checked claim. **S**.

### R5 — P3 — `build -o`'s EACCES-write spelling is unpinned (the EISDIR twin is)

**Gap.** The write-failure voice is pinned for `-o` into a directory
(`cli-negative.test.mjs:219`, `cli.test.mjs:230`, `engine-shims.test.mjs:190`)
and for reads (`cli-negative.test.mjs:363`), but not for an unwritable
*parent*. Probe-verified today: `rho build ok.rho -o <chmod-500-dir>/out.wasm`
→ `error: failed to write '…': EACCES: permission denied, open '…'`, exit 1,
nothing written — the right shape, held by no assertion.

**Closing test (ONE recommendation).** One case next to `cli-negative.test.mjs:204`'s
EISDIR case: `chmod 000` an output directory, build, assert the
`failed to write … EACCES` line and exit 1 (and `chmod` back in the
cleanup). **S**.

---

## Regenerating the probes

All probes ran against the built dist CLI in the worktree; the std ones
vendored `packages/std` into `/tmp/covaud/lane2/probe/vendor/std` with a
`std = "vendor/std"` dependency (the driver refuses `..`-climbing paths —
itself pinned at `deps.test.mjs:395`). The compiler-API probe (wide tuples
across the export boundary) used `compile` + `instantiateRho` from
`packages/compiler/dist/src/index.js`. Nothing was written to the worktree
except this note.

```
# R1: constructed-NaN serialization
cat > nanjson.rho <<'EOF'
import "std/json";
fn main() -> i32 {
  let nan = 0.0 / 0.0;
  println(json.obj([json.member("a", json.Json.Float(nan))]).serializeText());
  0
}
EOF
rho run nanjson.rho   # → {"a":0}

# R2: unreadable directory during discovery
mkdir -p src/locked && printf 'fn main() -> i32 { 0 }\n' > src/locked/hidden.test.rho
chmod 000 src/locked && rho test   # → "no '*.test.rho' test files found" (exit 2)
chmod 755 src/locked
```
