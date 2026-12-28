# The owner-decision ledger — the legacy sweep (2026-12-27)

> **Maintainer documentation.** This note is the owner's decision list,
> not user documentation: every status below is a dated reading re-entered
> from the greps, files and commits it names, taken on `master` at
> `42e6f7292` on 2026-12-27, and it rots like any dated cell — re-run the
> named grep before acting on a row. It changes nothing: no code, test or
> document edit is part of it. The one artifact is this file.

The 0.1.0 cleanliness bar reads: all evolution debris gone. This sweep
walked the debris the tree still carries — the dead-file sweep's open
findings, process prose that describes landed work as pending, the
notes-to-self marker census — and compiled the decision list. It is the
dead-file sweep's companion record: §1 triages the sweep's open findings,
and §5b and §5c carry the sweep's decisions and its dead-public-surface
census, summarized here.

## 1. The dead-file sweep, triaged three days later

The sweep's apply landed whole: every commit it named is an ancestor of
master (each verified with `git merge-base --is-ancestor`, 2026-12-27).

- **The two mechanically dead files are gone.** `tools/esbuild-examples.mjs`
  and `tools/examples-modules.d.ts` were deleted in `ff5fec38c`; the
  tree answers the sweep's re-proof greps with that decision record alone.
- **Both broken references are cured** (`c70153f61`): the mem audit's
  real-workload leg rides `bigint-counting.rho` (the byte-identical rename),
  and the cliboot A/B's fmt leg points at `greet.rho` with the guard
  inverted to a loud throw. The hygiene observation is cured (`d214570b8`,
  `lab/mem/results/` gitignored) and so is the std-symbol-resolution break
  the apply-time smoke surfaced (`964b4084d`, the shared disk resolver).
  Nothing of the sweep's SAFE-DELETE or fix-now class remains.

**New since the sweep: `lab/notes/release-prep-2026-12.md` reads zero
inbound references.** `grep -rn "release-prep-2026-12"` over every tracked
text file answers with the file itself only. The sweep's scan predates the
note. It is alive-by-intent — the 0.1.0 stamp's exact file list and the
composed release runbook, consumed at the cut — so it joins the
owner-decision class: keep until the cut, then retire together with the
readiness ledger (the docs-redesign census names that endgame for the
ledger; the runbook rides the same exit). Its two named owner calls —
promoting the stamp file list into `docs/release-gates.md` permanently,
and the CONTRIBUTING pack-recipe sentence — join the cut-day list with it.

**`lab/notes/renumber-plan.md` is post-apply debris: delete it now.** The
renumber applied on master on 2026-12-26 (`884866c44`, verified an
ancestor) and retired the machinery per the plan's own disposition. What
remains is 329 lines describing five deleted files (`tools/renumber-map.mjs`,
`tools/renumber-map.json`, `tools/renumber-map-preview.md`,
`tools/renumber-apply.mjs`, `tools/renumber.test.mjs` — all verified
absent) as if they were runnable. Cure: one `git rm`, plus a one-line
reword of the readiness ledger's second cleanup row, whose status cell
still reads "`lab/notes/renumber-plan.md` keeps the plan" — to the effect
that the plan note is deleted post-apply and the apply's record is commit
`884866c44`. Cost: five minutes. The remaining pointers to the retired
machinery elsewhere (the ledger's own cleanup rows, the acceptance
ledger's evidence legs, the sweep's documented-stale cluster) are history
by design and stay.

**The owner-decision rows**, each re-verified present 2026-12-27 — the
two rows whose notes have since left the tree carry the decision itself
here. The sweep's eleven-row, fourteen-file class, with this
sweep's recommendation and cost per row:

| File(s) | Class | Recommendation | Cost |
|---|---|---|---|
| the fuzz-round campaign notes (`fuzz-round`, its `-fuzz3` follow-up) | week-old campaign notes; findings ride commit messages | keep through the cut; the post-cut notesdiet takes the class (its own precedent is the earlier purge) | zero |
| `lab/notes/walls-retake-2026-12-26-partial.md` | the honest-stop record | keep until the quiet re-take (ledger row O6) lands; delete in that commit | zero |
| `lab/results/perfcompile2.json` | A/B record, zero refs, non-timing class | keep — results are the lab record; deletion costs provenance, buys nothing | zero |
| `lab/results/tree-shaking-strpool-reach.json` | reach census, zero refs | keep, same reason | zero |
| `lab/scaling-phase-report.mjs` | manual summarizer, usage in its header | keep — zero references is the normal state of a manual lab tool | zero |
| `lab/component-lift-recycle.mjs` | the pinned result's only re-take recipe | keep — deleting it orphans the pin's re-take path | zero |
| `lab/probes-archive/ab-wasmtime.mjs` | archive coherence | keep — pruning inside a cited archive breaks the unit | zero |
| the website decision (§5a below) | the site assessment's decision record | keep until the owner review consumes it; archive-with-the-ledger candidate at the cut | zero |
| `tests/nnmig/` (3 files) | landed lane's acceptance fixture, run by nothing | the sharpest row: the repo's own law is that a feature is working only when a test runs it, and this fixture runs nowhere. Either wire it into a test glob (one line in a tools test) or delete it and keep the lab record as provenance — the owner's word | one line, or `git rm` |
| `demo/electron/pnpm-lock.yaml` | standalone-package install pin | keep | zero |
| `demo/interop/npm-interop/*/package-lock.json` (3) | offline legs' integrity pins, regenerated per install | keep — deletion costs reproducibility | zero |

## 2. docs/RELEASE-READINESS.md — still earns its place

What remains: the ledger's 52 rows as tallied 2026-12-27 — 27 green, one
partial (the freeze law's cut-day leg), 11 owner-action, one pending-lane,
one unverified (the full suite), three decided-not-gating, nine debts.
The first cleanup row (C1) and the second (C2) record the renumber
machinery, now retired: their evidence commands name files that no longer
exist, and re-running them is impossible by the apply's own design ("on
an applied registry the machinery computes from codes that no longer
exist, so it cannot load"). They are history rows in a ledger whose
convention keeps green rows as dated evidence — the proof the cleanup
wave closed.

Verdict: **the file earns its place until the cut.** It is the owner's
single checklist by its own header; the docs-redesign census fixed its
endgame years—days—ahead of time: owner-action at the cut, "archive in
place as the release's ledger-of-record, or fold its final tally into the
release notes. Not deleted before the cut." Recommendation: keep; at the
next tally refresh, optionally fold C1 and C2 into one closing line
("~6 lines of editing, zero risk"); at the cut, execute the disposition —
and the post-publication sweep deletes whatever form remains, together
with `lab/notes/renumber-plan.md` (if not deleted sooner, per §1) and
`lab/notes/release-prep-2026-12.md`.

## 3. Stale process prose — every hit, with the cure

Greps run over `docs/`, `spec/`, `packages/*/README.md`, `lab/notes/`:
the changelog marker, "in flight"/"in-flight", "will land", "before the
release"/"before the cut"/"before 0.1.0", "parked", the notes-to-self
markers, and the deleted files' names (the renumber tools, the relocated
docs pages, the retired examples). Every hit, triaged:

| Site | What it says | Verdict and cure |
|---|---|---|
| `lab/notes/typed-vectors.md:103` | the vectorizer "in flight on a work lane" | **stale — cure now.** The vectorizer landed 2026-12-26 (the typed-SIMD slice; ledger row I7's record). One-line revoice to the landed fact. The note is alive — three compiler tests cite it. |
| the quality census's pack-docs cure pointer | cure pointer names `docs/libraries.md` | **stale — cure now.** That file was deleted by the docs relocation; the sentence's own alternative (the pack README, or the site's publishing page) survives. One-line re-point. The census note is a named keeper of the docs-redesign census. |
| the quality census's in-flight header line | "In flight, deliberately not audited" | **stale, low value.** The named surfaces landed since. Optional dated parenthetical: "(landed since; audit them in the next census)". |
| the examples audit's `simd-lanes.rho` status lines | `simd-lanes.rho` "in flight (raw-SIMD lane)" | **stale, one line.** The example exists in the catalog now. One status line at the note head; the rest is the before-state record and stays. |
| the website decision's red browser-leg specimen rows | the red browser-leg specimen (4 of 111) | **cured since.** The tagline sync and the four count pins landed post-assessment (`2c0c7729d`). Nothing needed; the maintainer banner already marks the note a dated observation — optionally one "(cured since)" word. |
| `spec/abi.md:11-12,108,169,218,358` | the *in flight* notes | **keep — not debris.** The chapter header documents the device ("names the delta in a short *in flight* note"); each note states its delta honestly (post-release reading rules await the first release; the emitter's tables stay truth until core ships in rho; the layouts chapter's writer rides the layout slices). |
| `docs/release-gates.md:60`, ledger rows V4/V5/C4/V7, `lab/notes/release-prep-2026-12.md:88-93` | the changelog marker mentions | **keep — the convention's readers, current by design.** The fork about the convention itself is decision (e) below. |
| `lab/notes/lsp-retention.md:389` | "the pin corpus lands before the cut" | **keep.** The open debt the ledger's D5 row owns; sentence and debt retire together when the corpus lands. |
| `lab/notes/docs-redesign-2026-12.md:418` | "Not deleted before the cut" | **keep.** This is the ledger's disposition plan — it answers §2's question. |
| `spec/internals/optimization-ir.md:29` | "before 0.1.0 would risk the working pipeline" | **keep.** Sequencing rationale inside a binding plan record, not pending-work prose. |

Zero-hit greps: "will land" reads nothing anywhere; "parked" is entirely
technical (parked threads, parked futex values, worker pools); the
package READMEs carry none of the grepped vocabularies.

## 4. The marker census

**Zero.** Every package's `src` tree reads zero notes-to-self markers,
and a tree-wide pass over `tools/`, `lab/`, `docs/`, `spec/`,
`examples/`, `tests/`, `demo/` reads zero XXX and zero HACK
(`grep -rnwE` over the text extensions, node_modules and generated
`.d.ts` excluded, 2026-12-27). The census test enforces the class
mechanically — the item-citation, work-branch-spelling and notes-to-self
vocabularies over every package's src and test plus `tools/`, `spec/`,
`docs/` and `lab/notes/`, with exactly ten decision records exempt by
name in its header. Verdict: nothing to cure; the law already holds. One
optional hardening: the census's pattern list carries only the two
classic notes-to-self markers among the shouters — XXX and HACK are
unbanned. Adding them is one line, and the tree is already clean of
both, so the line costs nothing today.

## 5. The decisions

### (a) The website: keep

The website decision stands in this ledger: the site assessment, made
against master at `e2422634f`, 2026-12-27, on a loaded machine so its
timings are ceilings. The verdict: **keep for 0.1.0** — nothing is
published, the README still carries the
build-from-source caveat, so the Pages site is the only way anyone outside
the repository can run rho; the measured recurring cost is ~41 s per
working loop (9.6 s incremental build + 9.7 s typecheck + 7.6 s fast legs
+ 14.4 s site-docs), the clean build pays nothing, and the expensive half
is the 4-minute browser leg in the release suite plus the Pages workflow
per push. Simplify — a minimal static docs home — is the right decision
*after* npm publication, re-weighed on fresh numbers; defer is dominated
by simplify at every point (same relocation work, less retained).

Independent cost/benefit, this sweep's own reading: concur, and the
decisive fact is asymmetric. Simplify-now spends a mid-milestone
refactor — deleting the 12.2k-line playground package and ~12k lines of
site tests, relocating five reverse dependencies (the spec's syntax page
is generated from the site's cheatsheet copy; the example-catalog assets;
four tools legs' browser helper) — to remove the project's only
zero-install surface in the week the milestone most needs adopters, while
the recurring cost it would save is bounded and mostly the mandated docs
layer riding landings that need docs anyway. The assessment's own failure
specimen (a language landing drifted the copy layers past four merges
because only the slow leg could see it) is an argument for the pins, not
against the site — and the specimen was cured post-assessment
(`2c0c7729d`), 111/111 green in a real browser. One amendment this sweep
adds: the assessment's re-weigh trigger ("npm publication lands") should
become a named row at the cut, not a memory — otherwise the simplify
review the assessment schedules has no owner watching for its trigger.

Cost of keep: ~41 s per loop, the 4-minute browser leg inside
`test:all`, the Pages workflow per master push. Cost of simplify-now: the
refactor above plus losing the try path. Recommendation: **keep**, with
the re-weigh row added at the cut.

### (b) The dead files

One recommendation, executable now as a five-minute commit: **delete
`lab/notes/renumber-plan.md` and reword the readiness ledger's second
cleanup row's status cell** (§1). Everything else from the sweep is
either landed (the SAFE-DELETE pair, the two broken references, the
hygiene cure) or an owner row in §1's table — of which only
`tests/nnmig/` (wire it into a runner or delete it) and the two
cut-day retirements (the ledger and the release-prep runbook) need a
decision rather than a habit. Cost: five minutes plus one owner word.

### (c) The dead public surface

The census (the sweep's dead-public-surface findings, summarized here and
re-provable at any deletion time by the per-name grep the sweep ran):
1,024 exported symbols across `packages/std/src` and
`packages/rho-libs/*/src` scanned, **102 with no rho call site anywhere,
46 of them zero-mention**. This tree still carries the same 152 rho
source files, but 143 commits have landed since the sweep and the raw
`pub` declaration line count reads 1,786 (std 895, the thirteen libraries
891), so the census must be re-run at deletion time — the sweep's
per-name grep is the re-proof. Spot-check on this tree: eight sampled
zero-mention names (`webgl.CULL_FACE`, `webgl.STENCIL_BUFFER_BIT`,
`webgpu.MAX_WORKGROUPS_PER_DIMENSION`, `binary.codec.WIRE_FIXED64`,
`midi/smf.metaTimeSignature`, `webcodecs.pixelFormat`,
`std/wasm.AbiValue`, `random.Gauss2`) — all still mention-free outside
the defining module and this note's census summary above.

Recommendation per group:

- **Rescued names** (used inside `.mjs`-embedded rho programs: the std io
  and atomic drivers, the memory probes, the platform scenarios): do
  nothing — the detector rescued them; the census says so.
- **Zero-mention constants and functions** (~11 names: the webgl and
  webgpu constants, the codec wire-type consts, the SMF meta helper, the
  pixel-format table): **delete** — the cleanest dead surface in the tree.
- **Zero-mention types reached only as live factories' return values**
  (~26 names: the io/fs/random/dsp/binary/webgpu/webcodecs/audio/design/
  font/tex/xml/midi type families): **un-pub rather than delete** — the
  shapes are structural (a factory's return type cannot vanish), but the
  export is dead weight on every doc page.
- **The `std/wasm` Abi family** (9 names, the largest cluster): **un-pub**
  unless the readAbi documentation names them — they ride the result
  shape, invisible to every program.
- **Named in spec/README prose only** (the atomic i64 family, the
  parallel queue, the reserved SIMD intrinsics, the ABI format consts):
  **decide per name** — pin each with one program under `tests/` (the
  documented surface earns a caller) or un-pub and revoice the prose; the
  ABI consts have host-side copies in `packages/compiler/src/abi.ts`, so
  the rho consts' pub-ness is the dead part.
- **Name collisions** (the webgl/webgpu mode constants whose spellings
  match TS-side tables): **keep** — the families' completeness is the
  design; the TS tables are the host replay's own, not consumers.
- **The unicode data tables** (DECOMP, PAIRS, CCC, GCB, PICT, INCB,
  WIDE): **un-pub** — the normalization functions consume them inside the
  module; pub-ness is the only dead part.

One concrete recommendation: **run the deletion as a single
pre-publication session before the cut** — delete the ~11 cleanest dead
names, un-pub the live-by-flow types, the Abi family and the unicode
tables, and per-name pin-or-unpub the prose-only families. The window
this exploits closes at publication: before npm, the public surface can
shrink for free; after, every removal is a semver-breaking act under the
0.x law and the 102 names become permanent API. Cost: one session —
re-run the census, apply per name, the compiler and std suites green
(~2 min fast suite) — and the sweep's re-proof command is the
checklist for every name.

### (d) SECURITY.md flip timing

Current state: the policy says pre-0.1.0 — "nothing is published, so
there are no release lines to support; the only supported configuration
is the current master" — and `tools/security-policy.test.mjs` pins that
wording (`/pre-0\.1\.0/` in its assertion), green as of 2026-12-27
(ledger row G6). The flip is a **publication-moment edit, never earlier**:
the Supported-versions section names the 0.1.0 line and the test's
assertion moves in the **same commit** — the two must land together or
the metadata gate reds. The exact recipe is already written:
`lab/notes/release-prep-2026-12.md` §1's stamp table row ("At
publication, not before"). What is missing is a ledger row: the stamp
file list covers it but the readiness ledger's version-moment and
owner-action sections do not (the release-prep note's third named gap).
Recommendation: **add the row at the cut** — one line in the ledger's
owner-action section, "the supported-versions flip and its test, same
commit as the stamp" — and execute it as part of the stamp commit, with
the marketplace and decision-recording steps after the workflow (Stage 6
of the runbook). Cost: one ledger line plus a two-file same-commit edit
at the cut; the alternative (flipping early) reds gate G6 for the whole
pre-release period and states support for a line that does not exist.

### (e) CHANGELOG: fork at the stamp

The fork is real, named, and currently unresolved — the two mechanical
sources disagree. The release workflow's header (step 2,
`.github/workflows/release.yml:7-9`) says: move the entries into the
release's section "and start a fresh empty `[Unreleased]`". The site
test pins the opposite post-stamp shape: `releases.length === 1` with the
assertion message "one version to name: the whole changelog is 0.1.0's
content" (`packages/site/test/site.test.mjs:4130`, with the Unreleased
slug pins at 4133/4143/4185). The release-prep runbook names this as its
second gap: "a real fork with a test consequence… Either choice is fine;
it must be made once, at the stamp." The freeze gate reads either
spelling (its leg passes trivially calm when no `[Unreleased]` heading
exists), so nothing breaks mechanically either way.

Recommendation: **fork at the stamp.** In the stamp commit, date the
`[0.1.0]` section and begin a fresh empty `[Unreleased]` beneath it, and
convert the one-release pin to two-release in the same edit — the stamp
already re-keys the three Unreleased pins in that exact file region, so
this is one more line in an edit the cut makes anyway. Why this side:
the changelog's own preamble declares Keep-a-Changelog format and the
workflow header already prescribes the fresh section (choosing the other
side means editing the workflow header instead, an equal cost in a
mechanized, pinned file); the fresh section is the landing discipline the
0.x law wants (every post-release user-visible change appends under
`[Unreleased]` as it lands, so the next cut is a date-stamp, not an
archaeology dig); and the first post-release landing would otherwise have
to create the section ad hoc, reintroducing exactly the disagreement
being decided. Cost: one test assertion line at the stamp, plus the
standing discipline that landings append under `[Unreleased]` — which is
the intended workflow, not an extra one.

## 6. Ranked by value

1. **The pre-publication dead-surface session** (§5c) — the only item on
   this list that gets permanently more expensive with time; the window
   closes at the tag push.
2. **The renumber plan note's deletion** (§5b) — five minutes; removes
   the last file that presents deleted machinery as runnable.
3. **The four one-line stale-prose cures** (§3 rows 1-4) — three of them
   sit in notes that live tests cite; each is one line.

## Verification legs run for this note (2026-12-27, `master` @ `42e6f7292`)

| Leg | Command | Result |
| --- | --- | --- |
| Dead pair gone | `ls tools/esbuild-examples.mjs tools/examples-modules.d.ts` | both absent |
| Renumber machinery gone | `ls tools/renumber-map.mjs tools/renumber-map.json tools/renumber-map-preview.md tools/renumber-apply.mjs tools/renumber.test.mjs` | all five absent |
| Apply commits landed | `git merge-base --is-ancestor <c> master` for `ff5fec38c`, `c70153f61`, `d214570b8`, `964b4084d`, `884866c44` | all ancestors |
| Renumber plan predates the apply's landing | `git log -1 --format=%ci 884866c44` | 2026-12-26 10:21 +0800 |
| Owner-decision files present | `ls` over the sweep's eleven-row table | all present |
| Release-prep note uncited | `grep -rn "release-prep-2026-12"` over tracked text files | self only |
| Dead-symbol spot check | `grep -rlw <name>` for 8 sampled names | defining module + the sweep's census record only |
| Pub-surface recount | `grep -rhE "^pub " packages/std/src packages/rho-libs/*/src --include="*.rho" \| wc -l` | 1,786 (std 895, libraries 891; 152 files, unchanged since the sweep) |
| Stale-prose greps | the §3 vocabulary over `docs/ spec/ packages/*/README.md lab/notes/` | every hit triaged above; "will land" zero |
| Marker census | `grep -rnw` per marker — the census's two banned shouters plus XXX and HACK — over `packages/*/src` and tree-wide | zero, zero, zero, zero |
| This note vs the census | `node --test tools/census.test.mjs` | 3 pass, 0 fail — after one honest red: the first run caught this file spelling the two banned shouters literally (the §4 hardening sentence and the census row's quoted pattern above), and the reword is part of this change |

One test was run for the last row after this file was written; its line
is entered by hand from that run's output, like every dated cell above.
