# Formatting

`rho fmt`'s laws: deterministic reprinting, the break points, and the
never-lose-a-comment rule. The style the formatter enforces — naming,
spelling and layout conventions — is `spec/style.md`'s subject; this page
is the tool's contract. Formatting carries no diagnostic codes: a comment
the printer cannot place leaves the file untouched (reported through
`formatResult`'s `unplacedComments`), never a mangled program.

### The formatter (`rho fmt`)

`rho fmt` reprints source deterministically: two-space indentation, single spaces
around operators and inside braces, trailing commas on every multi-line
container, and the declaration spellings the checker already accepts. It is
idempotent — formatting formatted output is the identity — and it never changes
a program's meaning, which the compiler's own suite pins by re-parsing the
formatted text into the same AST and by compiling and running it.

Lines break at the print width of 100 columns, at three kinds of break point,
each one indent unit deeper with the trailing commas above: the argument lists
of calls and of `fn` declarations (the closer returns to the header's own
indentation), collection and struct literals (one element or field per line), and
the top-level operators of a binary chain, which stay at the end of their line —
the same shape pressing Enter after `&&`, `->` or `=` asks of the editors. The
`?` of a try operator rides its call's closer, and `while`/`if`/`match` headers
measure the line their condition shares with the block's opening brace. A line
whose overflow no break point can shorten — a long string literal or a long
import path — keeps its one-line form.

A comment the formatter cannot place without moving it — inside an expression,
a declaration header, a `match` arm's `=>` — makes the whole file come back
untouched, reported through `formatResult`'s `unplacedComments`. Comments the
printer can place (above statements and items, on their own line within a
container, trailing a line) survive verbatim, in order. `rho fmt --check`
verifies formatted form without writing; the language server and the playground's
Format button share the same machinery.

The pass also has a machine face: `rho fmt --format json` writes one JSON
document on stdout — the mode (`write` or `check`), a row per file (changed,
unchanged, the `unplacedComments` files left byte-for-byte alone, the failures
with their reasons) — with the human rendering off the channel and the
document written synchronously, so a document larger than the pipe buffer
lands whole. `--diff` refuses the JSON reporter (one document per channel),
and an unknown format name is a usage refusal naming the valid values — part
of the CLI's exit-code law: 2 for a usage refusal, 1 for a compile failure
and every run verdict, with each command's manual stating its side in its
Exit row.
