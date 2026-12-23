# rho — what remains

Status: pre-0.1.0. Nothing is published, so every item here may break syntax
and semantics until the 0.1.0 freeze (spec/versions.md). Numbers are never
reused.

**This file is an implementation reference, nothing else.** It is the list
of work not yet done, written so an implementer can land each item whole.
It keeps no record of what is done: an item leaves this file in the commit
that meets its acceptance, and nothing here says "landed", "stands" or
"in flight" beyond the lane names in the Order section. The law lives in
the standard documents only — `spec/` for the language, the ABI, the
style and the versions; `docs/` for the gates, the status and the
errors; `lab/results/` for the measurements — and those are the files
this project maintains. A landing writes its law into the spec and its
numbers into a record, then deletes its item; it never summarizes itself
here. Nothing outside this file may cite a todo item: no "item 52" in a
spec chapter, a lab note, a source comment or a test name — a document
that needs the law states the law, and points at the spec section that
holds it.

Revision 2026-12-22 — the production plan. The planning documents
(`spec/roadmap.md` §4's per-stage "Remaining" lists, `spec/1.0-target.md`,
`spec/versions.md`, the `lab/notes/*` verdicts, the package READMEs and the
site plan) were audited against the tree; every gap they name that is in
scope for a production-ready 0.1.0 is a numbered item here (57 onward),
ordered by the Order section at the end. The roadmap's "Remaining" lists
retired into this file and the roadmap keeps only what has landed. The standard every item is judged against: a language a team can
use in production.

Working rules for every item:

- One item per landed whole, `pnpm build && pnpm test` green, `master` merged
  first: an item too large for one commit names its slices in its own text,
  each slice green, reversible and merged in order, and the item leaves when
  the last slice lands.
- Each item lands whole: rule → diagnostics → std/examples migration → tests →
  docs. The syntax index turns red when a change skips the docs.
- Each item is written as **Why** (the observation that makes it a problem),
  **Change** (the rule to implement) and **Acceptance** (the test that proves
  it) — the present tense describes the tree before the item, never after.
- A feature is called working only when a test compiles and runs it; a
  performance lever lands with its A/B record under `lab/results/`; a refusal
  lands with its diagnostic, its fix and its page in `docs/errors.md`.
- The landing commit deletes the item, writes the law into `spec/` (and the
  site's spec port), the measurement into `lab/results/`, the decision — if
  the item settled one — into `spec/charter.md` or the reference chapter it
  belongs to, and removes every "item NN" pointer the work touched. A
  decision row below leaves with the item that implements it.
- An item in flight names its lane in the Order section; the lane's merge
  deletes the item, it does not annotate it.

## Language



### 132. `dynamic`: JavaScript values without a declaration

**Why.** Split from item 82. Code with no declaration to write against — a
JSON-shaped host object, an untyped event payload — has no rho type:
`extern "ns" class` (item 80) and the generated `.d.ts` declarations cover
the typed host, not the untyped one.

**Change.** Slices, each green and merged in order. Slices 1–2 are in
(the changelog's Unreleased bullet names them; the item leaves when the
last slice lands):

- Slice 1 — the cheaper answer, tried and recorded: a JSON-shaped host
  value converted at the boundary into `std/json`'s `JsonValue` through
  the boundary's landed element-walking kinds answers most of the need
  with no new type; the record (`lab/results/jsonvalue-boundary.json`)
  states what it answers and what it cannot.
- Slice 2 — the `dynamic` value type for what remains: a JS value held
  opaque, with `dyn.get("x")`, `dyn.set("x", v)`, `dyn.call("m", args)`,
  `dyn.index(i)`, `dyn.has("x")`, the kind taking its number from the
  record grammar's reserved range (item 125) and the security review
  (item 88) covering it. The checker's door set is the surface's law:
  the leaf conversion (`to`) is cut — the fuzz battery exposed
  corruption under its Err-arm build that was not root-caused inside
  the lane's budget — so what remains after this slice is the leaf
  conversion (`dyn.as(T) -> Result[T, …]`, its root cause named in the
  security review's F11), iteration over a JS iterable under `for` (the
  streaming walk), and rho values exposed as JS iterables through the
  runtime package; `Show` for `dynamic` prints the JSON form.

**Acceptance.** A record states what the `JsonValue` boundary did not
answer (slice 1's record); a `dynamic` reads a nested host object,
calls a method and iterates an array in a recorded-host test (the
reads and the call are pinned; the iteration rides the last slice); the
fuzz covers the kind's type tests; the security review names the kind.

## The standard library and the platform libraries

### 118. The engine matrix's first green composite run

**Why.** The repository's GitHub Actions has never run a workflow — no
run is registered. The four legs in
`.github/workflows/engine-matrix.yml` (the Chrome, Firefox and Safari
contract jobs and the nightly JSC bench) exist, and their local
equivalents answer where a machine can — the Chrome contract suite
green, the bench measuring JSC with SpiderMonkey skipping by name, the
Firefox leg skipping by name without a browser, the Safari leg failing
loudly with its one-line cure (`safaridriver --enable`) — but no
composite run has ever answered them, and `docs/engine-matrix.md`'s
Firefox row publishes its cells from the first green run.

**Change.** The workflows ride the repository's first pushed state and
the legs answer on the composite: the three browser jobs and the nightly
bench run green (SpiderMonkey stays out — Mozilla ships no official
prebuilt `jsshell` for the runners), the bench record uploads as its
per-commit artifact, and the Firefox cells land in
`docs/engine-matrix.md` from the green run.

**Acceptance.** The workflow's runs are green on the composite —
`chrome-contract`, `firefox-contract`, `safari-contract` and the nightly
`jsc-bench` — with the bench record uploaded as the
`engine-startup-<commit>` artifact and the Firefox row's cells published
into `docs/engine-matrix.md`.

### 124. The cleanup pass — no work records, no dead comments, no compatibility code

**Why.** The tree carries its own history. Work records sit in comments and
documents — lines matching the census's own patterns over the census's
scope, counted 2026-12-22: 106 citing a todo item, 29 naming a lane, 35
saying "phase N" and 3 "wave" in the planning sense, and 10 TODO/FIXME
notes that are notes to self — and paragraphs narrating what a change
did rather than what the code does. Compatibility code survives a
compatibility problem the project does not have: nothing is published,
yet the glue keeps "the legacy bare
spellings" for an unnamed module (`packages/cli/src/glue.ts:128,746,802,
830,936,1258`), the four deprecated bare constructors and W0202 answer the
retired spellings, the three `../std/<stem>.rho` key layers the module law
was to remove still hold 24 sites under `packages/` and `demo/`, and
the ABI reader tolerates older record shapes. Each of these is a path a
reader must understand, a test must keep green and a new item must work
around.

**Change.** One pass over the whole tree, in three sweeps, each its own
commit, after the in-flight lanes have merged so no file is shared:
1. *Work records.* Every citation of a todo item, a lane, a phase or a
   wave leaves `spec/`, `docs/`, `lab/notes/`, every source comment and
   every test name; the law a citation pointed at is stated where the
   citation stood. TODO/FIXME notes are triaged: a note that describes work
   becomes an item here or is deleted; a note that states a law becomes a
   plain sentence. Narration — "previously", "used to", "no longer",
   "the old shape", dated notes, who-changed-what — is deleted, not
   reworded.
2. *Dead comments.* A comment states a law, a why or a contract — never
   the obvious, never a commit. Comments that restate the code, repeat a
   neighbouring comment, or explain a change rather than the thing are
   removed; the compiler's long narrative headers are rewritten to the law
   they carry (the law stays, the story goes). The std's unit headers keep
   their module doc (`///`) and lose their history. The AGENTS.md law
   "comments are only comments" gains its second half: a comment is also
   never a record.
3. *Compatibility code.* The tree accepts exactly the current spelling and
   the current ABI version, nothing else: the deprecated bare constructors
   and their lint are gone already, the glue's unnamed-
   module legacy branch goes (a module is named or the build refuses), the
   `.rho`-in-an-import tolerance and every "accepts both spellings" path go,
   the `../std/<stem>.rho` key layers and their tests go, the ABI readers
   stop carrying a version history (item 125 gives the section its grammar;
   this sweep removes the narrative), and every
   `compat`/`legacy`/`fallback` identifier is either the law under its
   right name or deleted.
A census test holds the result: the banned vocabulary is narrow and
mechanical — `item \d+`, `lane-`, `TODO`, `FIXME` — and may not appear in
a comment or a document outside this file and the changelog (the law's
own words — `legacy`, `backward`, `deprecat` — name what the code
refuses and stay; the narration words — `previously`, `used to`, `no
longer` — are swept by reading in sweep 2, not by the census), and
`git grep` for the
retired spellings and keys is empty.

**Acceptance.** The census counts read zero for each category over
`packages/*/src`, `tools/`, `spec/`, `docs/`, `lab/notes/` and every
package's sources; `git grep '\.\./std/'` over `packages demo` is empty;
the glue has no unnamed-module branch; an import with `.rho` and a bare
constructor are refused outright with their fixes; the ABI reader refuses
every version but the current one by name; `pnpm build && pnpm test`,
claimcheck, `rho fmt --check` and `rho lint` are green; the site's spec
pages and the errors page regenerate; no comment that states a law was
lost (the pass is reviewed diff by diff, and the reviewers' law is the
header of this file).
