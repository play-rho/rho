# The dead-surface recount — the pre-publication session, re-census (2026-12-27)

> **Maintainer documentation.** Dated cells from one working session,
> taken on `master` at `92fbf1782` plus this recount's own apply. Every
> number re-proofs with the named command and rots like any dated cell.
> The companion to `lab/notes/dead-file-sweep-2026-12.md` (the method and
> the first census) and `lab/notes/owner-decisions-2026-12-27.md`
> (section 5c, the dispositions this recount executes the residue of).

The pre-publication session executed earlier the same day: the
zero-mention deletions and the live-by-flow un-pubs (`ced9bd0ab`,
`fd6e4edaf`, `721c2c18f`, `6bb756133`), the documented-surface pin
(`30cf997db`), and the compiler's thirteen un-exports (`b03e5153b`).
Its own census read ~20 further merges landing around it the same day,
so this recount re-ran the census on the tree as it stands, to catch
names that gained or lost consumers since — and to sweep the compiler's
export surface again for names the earlier walk's boundary could not
see.

## Method

- **rho side.** Every top-level `pub` declaration in `packages/std/src`
  and `packages/rho-libs/*/src` (fn/const/struct/enum/trait/value,
  `pub async fn` included), deduped by name. A name is a consumer hit
  when it appears as a word-boundary match in any other tracked file's
  `.rho` source — examples, tests, showcase, demo, sibling std units.
  A hit in a `.mjs`/`.ts` driver counts when the driver embeds the rho
  program that uses the name (the sweep's rescue class). Prose mentions
  (notes, spec, docs, READMEs, result records) are **not** consumers —
  this is the sweep's own grading, and the stricter of the two
  boundaries the day's walks used. `dist/`, generated `.d.ts`, the
  declaring file(s) and the census notes themselves are excluded.
- **TS side.** Every exported name of the scanned package
  (`export const/function/class/type/interface/enum/namespace` plus
  export-list entries, single- and multi-line blocks). Export-list
  lines are surface, not use; alias re-exports (`export { X as Y }`)
  are followed one hop so the alias counts as a consumer spelling.
  `dist/` and generated declarations excluded. Two boundaries are
  reported: the **lenient** one (any mention outside the declaring
  file(s) counts, the earlier walk's) and the **strict** one (pure
  re-export lines don't count).

## The recount

| Tree | pub lines | names (deduped) | zero `.rho` consumers |
| --- | --- | --- | --- |
| `@play-rho/std` | 851 | 851 | 128 names (111 of them the SIMD op family, counted once across `simd/raw.rho` + `simd/typed.rho`) |
| the thirteen `@rho-libs` libraries | 858 | 338 | 21 names (web 17, graphics 2, binary 1, decimal 1) |
| total | 1,709 | 1,189 | **149 names, 0 actionable** |

The pub-line total against the owner ledger's reading (`1,786` at
`42e6f7292`): the session's own apply removed 77 lines (22 by deletion,
55 by un-pub), which this recount starts from.

Every one of the 149 zero-consumer names lands in a class the owner
already ruled on — **zero additional removals on the rho side**:

- **111 — the SIMD op family** (`f32x4*`, `f64x2*`, `i8x16*`, `i16x8*`,
  `i32x4*`, `v128*`, the Bytes loads/stores). The checker's surface
  table names every one (`packages/compiler/src/checker/surfaces.ts`),
  the engine matrix and the spec document the set, and the family's
  completeness is the typed-SIMD feature's own design. Deliberate
  surface; left.
- **19 — the sweep's rescue class**, alive inside `.mjs`/`.ts`-embedded
  rho programs: `std/atomic`'s `andI32 orI32 subI32 xorI32 xchgI32
  xchgI64 casI64 xorI64` (the claims drivers, the fuzz corpora, the
  realtime test), `std/io`'s `bufReader bytesCursor limitReader
  multiWriter`, `std/memory`'s `liveBytes highWater classCount
  deallocations` (the mem probes and the builtins doc table),
  `std/time`'s `dayAndWall`, `webgl.DEPTH_BUFFER_BIT` and
  `mesh.Mesh` (the platform scenarios). Left.
- **17 — name collisions**, not uses: `binary.codec.Decoder`,
  `serial.Parity`, `webcodecs.Pipeline`, `midi.Output`, the webgl mode
  constants (`LINE_LOOP LINE_STRIP TRIANGLE_FAN TRIANGLE_STRIP
  UNSIGNED_BYTE`), the webgpu usage/mode constants (`INDIRECT
  MAP_WRITE QUERY_RESOLVE RENDER_ATTACHMENT STORAGE_BINDING
  TEXTURE_BINDING UNIFORM VERTEX`). The TS-side tables are the host
  replay's own; the families' completeness is the design. Left.
- **2 — the declared error types** (`tex.TexErr`, `decimal.DecErr`):
  the error-nameability law (spec/style.md's Errors census) requires
  every declared error type to stay nameable; the session's own un-pub
  commit records the same keep for `TexErr`. Left.

**One gap the recount closed on the rho side:** `atomic.xorI64`. The
reference's wide row and the module's own op table document the free
rmw family, and `30cf997db` pinned `subI64 andI64 orI64` — but `xorI64`
was left caller-less (the handle's `.xor` covers the semantics, the
free spelling had no caller; its only other mentions are the fuzz
corpora's own same-named helper functions, not std consumers). The pin
extends the driver's raw-cell walk — 50 → 47 → 44 → 47 → 223 — and the
exact-output pin moves with it.

## The compiler recount

1,950 exported names scanned across `packages/compiler/src`.

- **14 un-exported** (zero mentions anywhere outside their declaring
  file under even the lenient boundary, each re-verified by a
  tree-wide word grep): `doc-text.ts`'s `DOC_FIELD_SECTIONS
  DocCodeBlock DocExampleBlock DocPart DocSection ParsedDoc
  docCommentLineText isDocCommentLine` (8); `index.ts`'s own
  `DebugStepEvent RhoRunOptions RhoRunResult` (3) — the option/result
  types of `run()`, live-by-flow, kept as private declarations riding
  the exported signature; `builtins-doc.ts`'s `BuiltinTraitInfo`;
  `lint-rules.ts`'s `lintRuleByName`; `calibration.ts`'s `LoadVerdict`.
  The module keeps each name; only the export drops.
- **The strict-boundary finding (listed, not taken):** 184 further
  exported names have no reader outside their declaring module and the
  barrel's own re-export lines — live-by-flow types (`ParseResult`,
  `LexResult`, `LineCol`, `Severity`, `DiagnosticNote`, the
  reuse/incremental records, the dts Declaration family, the ABI
  records) and the host-bridge const/replay/maker families
  (`WEBGPU_*`, `SERIAL_*`, `MIDI_*`, `WC_*`, `WEBGL_*`, `AUDIO_*`,
  `CANVAS_*`, `PARITY_*`, `PIXELFORMAT_*`, the `Web*Replay` and maker
  types). The host-bridge families are the replay's own tables — the
  owner-decision ledger's collision row classes them deliberate; the
  live-by-flow types ride exported signatures the way §5c's rho types
  did. Whether the barrel should stop re-exporting the nameable-but-
  never-named residue is an owner-sized decision; this recount did not
  take it.

## Listed for their owners (not touched)

- `packages/cli/src`: 66 zero-consumer export names (the doc/apidiff/
  help/benchcmd records among them). The dependency-command surface is
  in flight in this package; the list is its owners'.
- `packages/resolver/src`: 9 (the add/remove machinery's own new
  types — `AddSpec`, `ManifestEdit`, the manifest/projection records —
  surface-in-progress for the dependency commands, doubly not this
  recount's).
- `packages/lsp/src`: 63 (the analysis and debug records). The lsp
  surfaces are in flight; also the two compiler names the lsp
  re-exports through the `builtins-doc` subpath (`BuiltinConstructorSpec`,
  `BuiltinTypeDoc`) — zero direct readers, but their removal would
  edit lsp files, so they stay.
- The OIR five (`OirEnter`, `OirTerm`, `OirUse`, `FoldGvnReport`,
  `LegalizedOirBody`): zero readers outside the spike's own test
  adapter (`packages/compiler/test/ssair.ts`), whose header keeps the
  spike's names over the production modules on purpose — the ADR
  freshness pin's parity surface. Left with that justification.
- The method-level `pub` surface (the 629 indented `pub fn` members
  inside struct/trait bodies) is outside this census, as it was outside
  the sweep's and the session's; a member-level walk would need its own
  name-collision policy and is not promised here.

## Re-proof commands

- pub-line recount: `grep -rhE "^pub " packages/std/src
  packages/rho-libs/*/src --include="*.rho" | wc -l`
- per-name deadness: `grep -rlw <name> packages tools lab demo docs spec`
  — the answer names only the declaring module and this note.
- export recount: the TS walk as described under Method; the un-export
  re-proof is the same word grep reading the declaring file only.
- the pin: `node --test tools/threads.test.mjs` (the std/atomic driver
  leg), `node packages/cli/dist/cli.js fmt --check
  packages/std/tests/atomic_api.rho`.

## Verification legs run for this recount (2026-12-27, `92fbf1782` + apply)

| Leg | Command | Result |
| --- | --- | --- |
| Focused compiler modules | `node --test packages/compiler/dist/test/{doc-text,builtins-doc,naming-lint,dts}.test.js` | 104 pass, 0 fail |
| Compiler build with the un-exports | `pnpm --filter @play-rho/compiler build` | green |
| The pin's driver | `node --test tools/threads.test.mjs` | 31 pass, 0 fail (after one honest red: the first pin wrote xor's post-write value where the free fn answers the OLD value — the corrected line rides this change) |
| The std lint/pack pins | `pnpm --filter @play-rho/std test` | 9 pass, 0 fail |
| The edited rho file formatter-clean | `rho fmt --check packages/std/tests/atomic_api.rho` | exit 0 |
| Pre-existing red, not this apply's | `node --test packages/compiler/dist/test/array-inline-structs.test.js` on stashed-clean master | 3 fail on clean master too (mixed-width inline-struct codegen), same before and after the apply |
| Full compiler fast suite attempt | `pnpm --filter @play-rho/compiler test:fast` | killed by the machine's memory patrol mid-run twice (exit 137, peak 2.1 GiB) while sibling lanes ran heavy suites on the same box; the focused legs above are this apply's evidence, and the array-inline-structs row is the one red the file-by-file run surfaced |

One test was run for the last row after this file was written; its line
is entered by hand from that run's output, like every dated cell above.
