# The two-compiler method — how rho buys compiler trust without a proof assistant

> An engineering note on the toolchain's evidence architecture.
> rho is compiled by two independent implementations — boot, the
> C11 seed compiler, and the self-hosted compiler written in rho —
> and every language law is checked by BOTH, byte-compared. This
> page says how the pieces fit and why the composition is
> stronger than any single leg.

## The two compilers, one law

**boot** (`boot/`, C11) is the trust root: it compiled the first
wasm, it compiles the self-hosted compiler today, and it is the
user's `rho` through 0.4.0. **The self-hosted compiler**
> (`libs/compiler/`, rho) is the living one — it grows the new
> roads. Neither is a spec: [`spec/`](../spec/) is. Both check
> every fixture of the suite; a law landed on one road only is a
> defect (the register's landing rule), and the differences
> between the two implementations are themselves pinned by
> differential legs.

## The differential floor

`tools/superdiff.sh` builds every `*_test.rho` fixture twice —
boot to wasm, and the self compiler (itself built by boot, the
"mirror") to wasm — runs both under the same external engine,
and demands identical stdout, exit codes, and artifacts. A
compiler bug that changes observable behavior on either road
breaks the diff. Must-fail (diagnostic) fixtures refuse on both
roads with the same substrings.

## The three parity legs

Where superdiff compares program OUTPUT, the parity legs compare
the compilers' INTERNAL views of the same source (gate legs
10/11/13):

- **leg 10 — tokens**: the self lexer's `--dump-tokens` is
  byte-identical to boot's over the whole fixture sweep;
- **leg 11 — AST**: the self parser's `--dump-ast` is
  byte-identical (`tools/astparity.sh`, 278 fixtures at the
  0.4.0 register);
- **leg 13 — types**: the self checker's `--dump-types` is
  byte-identical.

A front-end change that shifts a single byte of any view on
either road is caught before behavior could drift.

## The determinism canaries

Two pinned artifacts (gate legs 3 and 2f): a fixed program built
by boot (`tests/canary/seed.wasm`) and by the self compiler
(`seed.self.wasm`), each with a SHA256 row. Any emission change —
deliberate or accidental — breaks the compare, and a deliberate
one re-pins in the same commit that changes it, with the reason
in the message. Compilation is deterministic by construction:
same input, same toolchain, byte-identical output.

## The ring

The self-hosting proof is circular by design and closed
regularly: the self compiler compiles ITSELF (the mirror), that
child compiles the corpus, and the grandchild's output is
byte-compared against the mirror's — and on the native roads the
same ring runs to a native binary that rebuilds the corpus
byte-identically (`tools/native_ring.sh`). A compiler that
cannot reproduce itself through itself is not shipping.

## The gate

`tools/gate.sh` is the whole evidence chain as one command:
rebuild + selftest (the trust root's own tests), the suites +
corpus, the canaries, fmt fixpoint over every parseable file,
wasm-validate over every emitted binary, external-engine runs
against golden outputs, the conformance map's no-empty-rows law,
dump determinism, the port map, the parity legs, the re-host
floor (the self compiler re-runs its suites under its own
runner), and the time-capped native ring. Every leg is
time-capped; a red leg fails the gate; nothing is skipped,
ignored, or marked known-failure anywhere in the tree.

## Why this is enough

The composition — one spec, two independent checkers, three
byte-compared internal views, output-differential over the whole
suite, self-reproduction through two backends, and a
deterministic byte trail for every change — catches the defect
classes a small language actually meets: a law checked on one
road only, a diagnostic that drifted, an emission that moved, a
rewrite that changed behavior. It is not a mechanized proof; it
is a set of tripwires whose cumulative silence is the trust.
When a tripwire fires, the discipline is fixed here: the fix
lands in the commit that triggered it, with its own pin.
