# testaudit7 — the coverage audit round (lane-diagaudit7, base aaab2e86)

Audit method: the diagnostics registry (packages/compiler/src/diagnostics.ts)
walked code by code against what the suites actually pin — refusal, position,
and the docs-table message voice; the formatter's printer refusal paths and
its unusual-but-legal shapes; the CLI's error paths and the exit-status
window; the LSP's quick fixes applied. testaudit6 (base 9de5d4ad) declared
the diagnostics surface "fully pinned by construction" — true for the codes
themselves, and this round found the layer beneath that census: the registry's
own example text. Findings first, then what this lane landed.

## 1. Diagnostics registry (55 rows: 50 with reproducers, E0900 internal,
##    W0203-W0206 server lints)

The drift census (diagnostics-codes.test.ts) compiles all 50 reproducers and
pins code + severity; the numbering law (diagnostics-law.test.ts) pins block
contiguity and the next-code derivation; diagnostics-negative and
diagnostics-quality pin spans and message voice per family; `rho --explain`
walks every code (packages/cli/test/diagnostic-links.test.mjs). All intact.

The gap — **the registry's `example` field was pinned to nothing**. It is
"A representative message from the family", and it is what `rho --explain`
prints and docs/errors.md renders, but no test ever compiled a program that
produces it. The round's census compiled every row's reproducer and compared:

- 26 rows: the primary reproducer raises the example verbatim.
- 24 rows: it does not. Of those, **7 were true drift** — no input produces
  the example string anymore, because the raise site's template outgrew the
  text:
  - E0201: the example taught the OLD export boundary ("Bytes and Array[byte]
    so far"); the real message now lists the typed scalar arrays, structs,
    enums, Option and Result (checker/signatures.ts:347).
  - E0202: the example spelled `takes a 'string[]' parameter`; the template
    spells `takes a 'Array[string]' parameter ('xs')` plus the
    "(the typed scalar arrays are export-side only)" clause.
  - E0205: the real message quotes and comma-joins EVERY member's signature
    (`declared as 'min(i32, i32) -> i32', 'min(f64, f64) -> i32'`); the
    example showed one bare spelling — an overload set always has >= 2
    members, so the example shape was unproducible.
  - E0223: the message gained "(a tag word plus payload words)" and the
    `('Array[BoxedOpt]' over 'struct BoxedOpt { v: Option[i32] }')`
    workaround clause; the example predated both.
  - E0227/E0228: the template spells `${what} a '${typeName(root)}'` and the
    path clause changed shape; the examples predated both.
  - W0213: the example wrapped the match shape in quotes; the lint's message
    builds the shape unquoted (lints.ts:293-295), so no message carries them.
- The other 17 rows' examples are REAL second voices of their families —
  different arms of the same raise site (E0005's hex-escape vs
  unknown-escape, E0213's #[requires] vs SIMD-builtin, E0220's wrong-count
  vs not-generic, W0200's bare-unreachable vs after-total, W0201's
  functions-and-methods vs locals, E0100's import-statement `;` vs the let's)
  or different names in the same template (E0206/E0208/E0214/E0219/
  E0224/W0208/W0209/W0211), or different project shapes (E0210's
  main-in-imported-file, E0211's dependency-root clause, E0212's
  relative-path ambiguity). None had ever been compiled against the text.

Landed: the 7 drifted examples corrected to repro-verified messages,
docs/errors.md regenerated (tools/errors-page.test.mjs pins freshness), and
packages/compiler/test/diagnostics-examples.test.ts — the example census:
every row's example must be raised verbatim by its primary reproducer or by
a registered second reproducer (18 of them, each compiled in the suite);
stale secondary entries refuse; the second voices are held to the severity
law; and the five thinnest position pins land (E0203 the premature read,
E0215 the index literal, E0210 the file field, E0224 the whole file-spelled
import statement, W0211 the binding name). After the fixes: 32 rows pin by
primary equality, 18 by a second voice, 50/50 repro-verified.

Also repaired: diagnostics-codes.test.ts's gap-free block check had drifted
in its OWN text — title and loop bounds stopped at E0223/W0208 while the
registry grew to E0228/W0213. Contiguity itself was enforced transitively
(diagnostics-law's next-code pin catches any hole), so this was a
documentation-law repair, not a live hole; the bounds now walk to the real
allocations.

## 2. Formatter invariants

fmt∘fmt and never-lose-a-comment ride tools/fuzz.mjs; the PRINTER's refusal
paths were already pinned thickly (format.test.ts:234 the syntax-error
refusal; :660-746 the unplaceable-comment table incl. the three wrapped-list
classes; :753-780 the EOF classes; :921-982 the import-run attribution;
attributes.test.ts:254; generics.test.ts:1145 the unplacedCount > 0 shape).
Two families the fuzz grammar cannot generate were unpinned:

- **Deep-but-legal nesting through the printer.** nesting-limits.test.ts
  pins the parser's refusals at 700; nothing drove the band BELOW the limit
  through formatResult. Landed (format-deep-edges.test.ts): 300 nested
  parenthesized folds format stably and FLATTEN in the canonical form (a
  left-assoc `+` chain re-parses to the same tree — the value pinned by
  compiling and running both shapes), the load-bearing twin `(1 + 2) * 3`
  keeps its group; a 200-term chain wraps and stays idempotent at the
  wrapped shape; 60 nested if-else arms break onto their own lines.
- **Comment text outside the ASCII band.** The fuzzer sprinkles ASCII `//`
  lines only; astral scalars and combining marks move the scanner's offset
  math onto surrogate-pair ground. Landed: placed astral/CJK/combining
  comments come back byte-exact; an unplaceable astral interior comment is
  reported (unplacedComments 1) with the source untouched byte-exact; an
  astral comment survives a CRLF-to-LF rewrite and the next pass is clean.

Report-only: formatResult's safety net (the reparse + comment-multiset
check, format.ts:1558) is unreachable from input by design — a formatResult
that returns malformed text is itself the bug it guards against; the fuzz
corpus exercises it transitively only.

## 3. CLI error paths

Thick everywhere this round probed: cli-negative (26), cli-edges (15),
cli-dx (37), toml (14), project (32), deps (27); the stdin laws (200KB line,
binary garbage, empty, lazy serving); the missing/unreadable source and
write-error refusals; the manifest field refusals (stack-budget bounds and
non-integer, retired depth-limit key, unknown [web] keys, view-spec table
shapes); the flag laws (--, =, duplicates, extra positionals, closest-match);
`rho --explain` walking every code; the exit-status window pinned at both
boundaries plus trap parity (tools/wasmparity.test.mjs) and the errors page
freshness (tools/errors-page.test.mjs). Nothing to land.

## 4. LSP quick fixes

Every fix in fixes.ts has an application test: turbofish (capabilities:477),
did-you-mean rename (:521, :535, with the tie and out-of-bar negatives),
W0201 rename (completion-insertion:508, stale-diagnostic refusal
capabilities:713), W0208 skeleton (capabilities:408), W0212 deletion
(lints-inlays:554), the qualified-call rewrite
(sugar-truth-and-qualified-fix:536-661), E0227's both fixes applied
(capabilities:1511), E0225's make-pub (:1557), the cross-file no-fix shape
(:1587). Nothing to land.

## Landed by this lane

- packages/compiler/src/diagnostics.ts — the 7 example rows corrected.
- docs/errors.md — regenerated from the corrected rows.
- packages/compiler/test/diagnostics-examples.test.ts — the example census
  (3 tests over all 50 reproducer rows) + the position pins.
- packages/compiler/test/format-deep-edges.test.ts — the printer's deep and
  non-ASCII edges (6 tests).
- packages/compiler/test/diagnostics-codes.test.ts — the gap-free block
  check's bounds un-drifted.

## Report-only leftovers

- The E0227/E0228 template's article wart ("returns a 'Image'") — the
  examples now match the real voice; fixing a/an in the raise site is a
  message-voice change with pin ripple (export-attribute.test.ts pins exact
  messages), left to a voice lane.
- formatResult's safety-net path: unreachable from input, transitively
  fuzz-covered only.
- The shared-machine baseline run went red once on a wall pin
  (tools/std-tests-text.test.mjs findAll 141ms vs the 100ms bound) — the
  documented loaded-machine corner; the gate decision rides the solo re-run.
- The compiler's SOAK leg (stack-safety.test.ts, filtered out of the fast
  suite) went red on this machine — the three 20000-arm pins die with
  `RangeError: Maximum call stack size exceeded` in vec.ts's visit recursion.
  The failure is PRE-EXISTING and environmental, not this lane's: running the
  PRISTINE master dist read-only reproduces the same three reds, and the
  lane's diff touches only diagnostics.ts data strings, two new test files
  and one census file. Suspect: the machine's node (v26.15.0) main-thread
  stack depth vs whatever the merge gates ran under. Out of this coverage
  lane's scope either way; a voice/engine lane should re-measure the soak
  leg on this node before trusting it.
