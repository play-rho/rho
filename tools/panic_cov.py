#!/usr/bin/env python3
"""panic_cov.py — the panic catalog becomes a checked fact (W.R21).

Both catalogs say COMPLETE (docs/panics.md's header, spec/spec.md
§3's title); this tool makes that claim a checked fact on every run.
It extracts every reachable panic message from the tree, diffs it
against BOTH catalogs, diffs the two catalogs against each other,
and verifies every current row is named by the docs page's own
"where every row is pinned" table (the page calls a row without an
anchor a defect in itself).

Scan sets:
  (a) compiler-inserted — `emit_panic(..., "...")` in boot/src/*.c;
  (b) library-reachable — `panic("...")` in boot/prelude/prelude.rho
      and std/*/lib.rho;
  (c) host — the runtime's own stops, which are not emit_panic
      calls; each is an explicit HOST_ANCHORS entry verified by a
      literal string search over boot/src so a renamed or removed
      host message cannot keep its row green silently;
  (d) self-minted (cut 2) — the self compiler's own trap minters,
      read-only over libs/: `oob_trap(...)` and literal-bearing
      `Term.Trap("...")` under libs/compiler/ir/, and the native
      trap seats' message argument (`emit_*_trap_seq`) under
      libs/compiler/backends/native/. The wasm backend joins this
      set at A11's heal (its guards land there); the engine-trap
      texts it prints today are the toolchain-defect class, out of
      scope. A self-minted message must carry a catalog row or an
      INTERNAL_TRAP_ALLOW entry with a reason — the two internal
      assertion traps are reachable only through a compiler defect,
      which is exactly what their allowlist entries say out loud.

Every message is a string literal today, so a syntactic extraction
is exact. A message slot with NO string literal (a dynamically
built message) is a NONLITERAL call site and must be registered in
NONLITERAL_ALLOW by file:line with a reason — it cannot escape
silently. Stale allowlist entries fail: a site that became literal,
or a pending row that became code-backed, trips the run until the
entry is retired.

Exclusions are explicit prefix rules (boot's own engine trap text —
`wasm: ...`, `memory.init: ...` — is a toolchain defect, not a user
behavior); every excluded message is reported, never dropped in
silence.

The four registered checks per run:
  (1) code-only  — a reachable message with no catalog row;
  (2) doc-only   — a catalog row nothing reaches (DOC_ONLY_ALLOW
      holds the registered pending rows, message-keyed);
  (3) unanchored — a current docs row the anchor table does not name
      (a row is anchored when some anchor row's FIRST CELL carries
      the message as a literal backticked token);
  (4) anchor resolution (cut 3) — the pin table's own citations are
      checked against the tree, not merely echoed: every fixture-
      shaped token in a pinned-by cell (a leading tests/ subdirectory
      is the discriminator) must RESOLVE — an exact `.rho`, a bare
      stem (its `.rho`, its `_test.rho`, or its prefix family), or a
      `*` glob — and every resolved row must still ASSERT its
      messages: some resolved fixture carries the message on a
      `// err:` pin. A token resolving to nothing is a dead anchor
      (the renamed/deleted class); a resolved row asserting none of
      a message it names is unbacked. A row whose pinned-by cell
      names NO fixture is a prose anchor and must be registered in
      PROSE_ANCHOR_ALLOW message-keyed with a reason (the honest
      rows: a host contract no fixture can force); an entry retires
      when the row gains a fixture.

Plus the catalogs-against-each-other diff: the two COMPLETE tables
must name the same row set.

Deterministic by construction: every list is sorted before print.
Exit 0 only when every check is green; 1 on any gap; 2 on a parse
error (a missing file or section is loud, never a green 0/0).
--root DIR re-points the whole scan at a miniature tree (the test
battery's rows ride it).
"""

import argparse
import re
import sys
from pathlib import Path

# ---- host stops: not emit_panic calls, verified by literal search ----
HOST_ANCHORS = {
    "stack overflow": "the interpreter's own depth cap (boot/src/interp.c)",
    "out of memory": "the kernel allocator's growth-failure stop (boot/src/kernel.c)",
    "eq cycle": "the comparison walker's cycle check (boot/src/kernel.c)",
    "hash cycle": "the hashing walker's cycle check (boot/src/kernel.c)",
}

# ---- dynamically built message slots, by file:line, with a reason ----
NONLITERAL_ALLOW = {
    "boot/prelude/prelude.rho:159":
        "Option.expect(msg) — the caller's message is the payload",
    "boot/prelude/prelude.rho:221":
        "Result.expect(msg) — the caller's message is the payload",
}

# ---- catalog rows nothing reaches yet, message-keyed, with a reason ----
DOC_ONLY_ALLOW = {}

# ---- anchor rows no fixture pins (prose anchors), message-keyed, ----
# ---- with a reason; an entry retires when the row gains a file ----
PROSE_ANCHOR_ALLOW = {
    "rand: random_get failed":
        "the wasi host contract plus the seat's own guard — a failing"
        " host is not forceable deterministically",
    "time: clock_time_get failed":
        "the wasi host contract plus the seat's own guard (same shape)",
    "thread: spawn refused by host":
        "the capability const's compile-time pruning plus the emission"
        " seat — the honesty backstop no fixture can reach",
    "task: the live task table is full (64)":
        "forceable and forced — libs/compiler/ulc_full.rho arms the"
        " table and the 65th spawn refuses; judged by the ulc E2E fly"
        " (tools/ulc_e2e_fly.sh, gate leg 2b), five byte-stable runs:"
        " the runner is the native mac road, no suite // err: pin can"
        " drive it",
    "task: stale join (the handle's generation is gone)":
        "forceable and forced — libs/compiler/ulc_stale_join.rho"
        " (the recycled slot's old handle) and ulc_join_once.rho (the"
        " second join); the same fly, the same reason",
    "task: death outside a task":
        "forceable and forced — libs/compiler/ulc_death_outside.rho"
        " (main calls std.task.death with no current task); the same"
        " fly, the same reason",
    "task: joined a panicked task":
        "forceable and forced — libs/compiler/ulc_panic_join.rho"
        " (the body panics mid-run, the runner continues, the typed"
        " join refuses at its seat); the same fly, the same reason",
    "task: the task fuel is spent":
        "forceable through the RHO_TASK_FUEL env lever (the budget"
        " burns to zero and the next cooperative point refuses) —"
        " the env-lever class: no fly fixture rides it this cut, the"
        " burn seat's bytes are the battery's pins",
    "task: the typed task surface needs the runner's native roads":
        "the wasm road's reach of the plain body (no runner there;"
        " a generic T has no dummy return, so the body's refusal is"
        " the named backstop); the native roads intercept at the"
        " lower — the proc lanes' compile-time refusal names the"
        " same truth",
    "task: the mailbox ring is full":
        "the ring's cap backstop — no standing fixture fills a"
        " mailbox this cut (the E2E drains as it goes; the cap"
        " word's bytes are the battery's pins)",
    "task: the mailbox surface needs the runner's native roads":
        "the wasm road's reach of a mailbox body (no runner there);"
        " the native roads intercept at the lower — the amd64 verb's"
        " compile-time refusal on the sleep/mailbox anchors names"
        " the same truth",
    "the runner is deadlocked (no ready task, no armed timer)":
        "forceable and forced — libs/compiler/ulc_mb_dead.rho (a"
        " waiter parked on a mailbox no live task can send, the"
        " wheel unarmed); judged by the ulc E2E fly, five byte-stable"
        " runs: the same fly class as the table's ulc rows",
}

# ---- self-minted traps reachable only through a compiler defect ----
# (an entry retires when the message becomes a catalog row — the
# escape direction is the code-only check, which these messages do
# not escape because their allowlist entry names them here)
INTERNAL_TRAP_ALLOW = {
    "proc: exit never returns":
        "the dead tail after k.exit — nothing may ride it; reaching"
        " this panic IS a lowering defect (the boundary's own words)",
    "match: unreachable fallthrough":
        "the exhaustiveness checker's backstop block; reaching this"
        " panic IS a checker defect (the boundary's own words)",
    "task: death never returns":
        "the dead tail after the death kernel's dispatch — the death"
        " never returns to its caller (W.ulc cut 3's own law);"
        " reaching this trap IS a runner defect",
    "task: the death tail fell off":
        "the death kernel's unreachable backstop after the reap/"
        "dispatch tail — every path re-dispatches or traps first;"
        " reaching this trap IS a runner defect",
    "task: the spawn mark vanished":
        "the spawn seat's RESERVED canary — the mark is written and"
        " re-read within one kernel; a mismatch means the allocator"
        " or another seat clobbered the band (the session-209 class,"
        " named by tools/ulc_mark_trace.sh); reaching this trap IS a"
        " runner/allocator defect",
    "task: the wrapper fell off":
        "the typed spawn's birth trampoline's dead tail — the minted"
        " wrapper's lawful tail is the death kernel (the result"
        " lands, the env releases, the task dies), so a return to"
        " the trampoline IS a lowering defect",
}

# ---- dynamically built self-side message slots, by file:line ----
SELF_NONLITERAL_ALLOW = {
    "libs/compiler/backends/native/iselh_f32.rho:1113":
        "the darwin twin wrapper passes its caller's message through"
        " — the literal seats are its callers",
    "libs/compiler/backends/native/isel_emit_amd64.rho:1789":
        "the trap label seat builds the DWARF label's message at"
        " runtime — the literals are label fragments",
    "libs/compiler/backends/native/isel_emit_arm64.rho:1650":
        "the trap label seat builds the DWARF label's message at"
        " runtime — the literals are label fragments",
    "libs/compiler/ir/lowidx.rho:215":
        "the bounds seat threads the message its call sites mint",
    "libs/compiler/ir/lower.rho:637":
        "the generic trap re-mint threads a message built earlier",
}

# ---- boot's own engine trap text: a toolchain defect, not a row ----
EXCLUDE_PREFIXES = {
    "wasm: ": "boot's own engine trap text (toolchain defect)",
    "memory.init: ": "boot's own engine trap text (toolchain defect)",
}

# the C side matches ONLY emit_panic (boot's own internal `panic()`
# is the toolchain's abort, a defect class, never a user row); the
# rho side matches ONLY bare `panic(` (no emit_ prefix, no method)
C_CALL_RE = re.compile(r"\bemit_panic\s*\(")
RHO_CALL_RE = re.compile(r"(?<![\w_])panic\s*\(")
OOB_RE = re.compile(r"\boob_trap\s*\(")
TRAP_RE = re.compile(r"\bTerm\.Trap\s*\(")
SEQ_RE = re.compile(r"trap_seq\s*\(")
LITERAL_RE = re.compile(r'"((?:[^"\\]|\\.)*)"')

# the scan shapes: (glob, call regex, message-arg index, literal-only,
# c-side). literal-only marks the Term.Trap shape: its variable-form
# occurrences are mostly IR READERS (match arms), so a nonliteral
# site is registered only when the line mints (a set_term call).
SHAPES = [
    ("boot/src/*.c", C_CALL_RE, 1, False, True),
    ("boot/prelude/prelude.rho", RHO_CALL_RE, 0, False, False),
    ("std/*/lib.rho", RHO_CALL_RE, 0, False, False),
    ("libs/compiler/ir/*.rho", OOB_RE, 1, False, False),
    ("libs/compiler/ir/*.rho", TRAP_RE, 0, True, False),
    ("libs/compiler/backends/native/*.rho", SEQ_RE, 1, False, False),
    ("libs/compiler/backends/native/*.rho", TRAP_RE, 0, True, False),
]

# the scan root's libs/ prefix routes nonliteral sites to the
# self-side allowlist
SELF_PREFIX = "libs/"
CATALOG_ROW_RE = re.compile(r"^\|\s*`([^`]+)`\s*\|")
LINE_COMMENT_RE = re.compile(r"//.*")
BLOCK_COMMENT_RE = re.compile(r"/\*.*?\*/", re.S)


def strip_comments(text, c_block):
    """Drop comments so a commented-out call cannot enter the scan."""
    if c_block:
        text = BLOCK_COMMENT_RE.sub(" ", text)
    return "\n".join(LINE_COMMENT_RE.sub("", ln) for ln in text.split("\n"))


def arg_list(text, open_paren_end):
    """One call's top-level comma segments, plus the character after
    the closing paren — a `{` marks the callee's DEFINITION, not a
    call site. Unbalanced text ends the list with after == ""."""
    depth = 1
    i = open_paren_end
    start = open_paren_end
    args = []
    while i < len(text) and depth > 0:
        ch = text[i]
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                args.append(text[start:i])
        elif ch == "," and depth == 1:
            args.append(text[start:i])
            start = i + 1
        i += 1
    while i < len(text) and text[i] in " \t\n":
        i += 1
    after = text[i] if i < len(text) else ""
    return args, after


def messages_in(arg):
    """(messages, dynamic) for one argument slot: a bare literal is
    the message; a computed slot (the ternary arms) yields every
    literal it holds; an empty slot is fully dynamic. A slot
    concatenated at the top level is dynamic TOO — its literals
    still surface (their catalog rows must exist) while the site
    registers nonliteral, so the composition cannot escape the
    allowlist's reasons."""
    concatenated = any(True for _ in top_level_ops(arg))
    if concatenated:
        return LITERAL_RE.findall(arg), True
    if arg.strip().startswith('"'):
        first = LITERAL_RE.search(arg)
        return [first.group(1)], False
    lits = LITERAL_RE.findall(arg)
    return lits, not lits


def top_level_ops(arg):
    """The operators outside parentheses and string literals —
    enough to see a top-level `+` without regexing inside strings."""
    depth = 0
    in_str = False
    prev_backslash = False
    for ch in arg:
        if in_str:
            if ch == '"' and not prev_backslash:
                in_str = False
            prev_backslash = ch == "\\" and not prev_backslash
            continue
        if ch == '"':
            in_str = True
        elif ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        elif ch == "+" and depth == 0:
            yield ch
        prev_backslash = False


def scan_calls(root, pattern, call_re, arg_index, literal_only, c_side):
    """Yield (file, line, messages, nonliteral) for every call site."""
    sites = []
    for path in sorted(root.glob(pattern)):
        rel = str(path.relative_to(root))
        text = strip_comments(path.read_text(errors="replace"), c_side)
        for m in call_re.finditer(text):
            args, after = arg_list(text, m.end())
            definition = after == "{" or (not c_side and after == "-")
            if definition:
                # a body-opening brace (both languages) or a rho
                # signature's `->` return annotation; C prototypes
                # live in headers, outside the scanned glob, so `;`
                # stays a call in every C file
                continue
            line = text.count("\n", 0, m.start()) + 1
            arg = args[arg_index] if arg_index < len(args) else ""
            msgs, dynamic = messages_in(arg)
            if dynamic:
                if literal_only and "set_term" not in text[
                        text.rfind("\n", 0, m.start()) + 1:
                        text.find("\n", m.end())]:
                    continue  # an IR reader, never a mint
                sites.append((rel, line, msgs, True))
                continue
            sites.append((rel, line, msgs, False))
    return sites


def scan_tree(root):
    """The whole extraction: boot messages, self-minted messages,
    nonliteral sites, exclusions."""
    boot, self_minted = set(), set()
    nonliteral, excluded = [], []
    for pattern, call_re, arg_index, literal_only, c_side in SHAPES:
        for rel, line, msgs, empty in scan_calls(
                root, pattern, call_re, arg_index, literal_only, c_side):
            if empty:
                nonliteral.append(f"{rel}:{line}")
            sink = self_minted if rel.startswith(SELF_PREFIX) else boot
            for lit in msgs:
                msg = lit.replace('\\"', '"').replace("\\\\", "\\")
                cut = next((p for p in EXCLUDE_PREFIXES if msg.startswith(p)),
                           None)
                if cut is not None:
                    excluded.append(f"{msg} ({EXCLUDE_PREFIXES[cut]})")
                else:
                    sink.add(msg)
    return boot, self_minted, nonliteral, excluded


def parse_catalog(root, rel, start_re):
    """The backticked first cells of one catalog's table rows."""
    path = root / rel
    if not path.exists():
        return None
    lines = path.read_text(errors="replace").split("\n")
    rows, inside = [], False
    for ln in lines:
        if not inside and re.search(start_re, ln):
            inside = True
            continue
        if inside and ln.startswith("## "):
            break
        if inside:
            m = CATALOG_ROW_RE.match(ln)
            if m:
                rows.append(m.group(1))
    return rows if inside else None


def parse_anchored(root):
    """Backticked tokens in each anchor row's FIRST CELL."""
    path = root / "docs/panics.md"
    lines = path.read_text(errors="replace").split("\n")
    anchored, inside = set(), False
    for ln in lines:
        if not inside and ln.startswith("## Where every row is pinned"):
            inside = True
            continue
        if inside and ln.startswith("## "):
            break
        if inside and ln.startswith("|"):
            first_cell = ln.split("|")[1]
            anchored.update(re.findall(r"`([^`]+)`", first_cell))
    return anchored


def parse_anchor_rows(root):
    """The pin table as (message_alternatives, pinned_by_cell) pairs —
    every row the resolution check judges. A row whose first cell
    carries backticked tokens is a message row (the tokens are the
    alternatives); one whose first cell is bare text (the defect-
    named row) is a LABEL row — the label text keys it. Header and
    separator rows never pass the cell shape."""
    path = root / "docs/panics.md"
    lines = path.read_text(errors="replace").split("\n")
    rows, inside = [], False
    for ln in lines:
        if not inside and ln.startswith("## Where every row is pinned"):
            inside = True
            continue
        if inside and ln.startswith("## "):
            break
        if inside and ln.startswith("|"):
            cells = ln.split("|")
            if len(cells) < 3:
                continue
            first = cells[1].strip()
            pinned = cells[2]
            if not pinned.strip():
                continue
            if first == "row" or set(first) <= {"-", " "}:
                continue
            msgs = re.findall(r"`([^`]+)`", cells[1])
            rows.append((msgs if msgs else [first], pinned))
    return rows


def resolve_anchor(root, tok):
    """The files one pinned-by token resolves to under tests/ — an
    exact `.rho` name, a bare stem (its `.rho`, its `_test.rho`, then
    its whole prefix family — a family stem names the family), or a
    `*` glob. [] is a dead reference; that is the check's point."""
    tdir = root / "tests"
    if tok.endswith("*"):
        return sorted(p for p in tdir.glob(tok) if p.is_file())
    if tok.endswith(".rho"):
        p = tdir / tok
        return [p] if p.is_file() else []
    hits = [p for p in (tdir / (tok + ".rho"), tdir / (tok + "_test.rho"))
            if p.is_file()]
    hits.extend(p for p in tdir.glob(tok + "*.rho") if p.is_file())
    seen, out = set(), []
    for p in hits:
        if p not in seen:
            seen.add(p)
            out.append(p)
    return out


def resolve_anchors(root, message_universe):
    """The resolution pass over the pin table: (report_counts, dead,
    unbacked, fresh_prose, stale_prose). A row is FILE-BACKED when
    any pinned-by token resolves; then every alternative that is a
    known message must be asserted by some resolved fixture's
    `// err:` pin (a first-cell token outside the message universe is
    the row's LABEL, not a message — the defect-named rows). A row
    with no resolved file is a prose anchor: every alternative must
    carry a PROSE_ANCHOR_ALLOW entry."""
    tdir = root / "tests"
    test_dirs = ({d.name for d in tdir.iterdir() if d.is_dir()}
                 if tdir.is_dir() else set())
    dead, unbacked, fresh_prose, stale_prose = [], [], [], []
    n_file = n_prose = 0
    for msgs, pinned in parse_anchor_rows(root):
        toks = [t for t in re.findall(r"`([^`]+)`", pinned)
                if t.split("/", 1)[0] in test_dirs]
        files = []
        for t in toks:
            r = resolve_anchor(root, t)
            if r:
                files.extend(r)
            else:
                dead.append(t)
        if files:
            n_file += 1
            texts = [f.read_text(errors="replace") for f in files]
            for m in msgs:
                if m not in message_universe:
                    continue
                if not any(m in ln for t in texts for ln in t.split("\n")
                           if ln.lstrip().startswith("// err:")):
                    unbacked.append(f"{m} (no resolved anchor asserts it)")
            stale_prose.extend(m for m in msgs if m in PROSE_ANCHOR_ALLOW)
        else:
            n_prose += 1
            fresh_prose.extend(m for m in msgs if m not in PROSE_ANCHOR_ALLOW)
    return (n_file, n_prose), dead, unbacked, fresh_prose, stale_prose


def check(root):
    """Run the whole audit; return (report_lines, exit_code)."""
    out = []
    bad = 0
    boot, self_minted, nonliteral, excluded = scan_tree(root)
    code = boot | self_minted
    docs = parse_catalog(root, "docs/panics.md", r"^## The catalog")
    spec = parse_catalog(root, "spec/spec.md", r"^## 3\. Panic catalog")
    for label, rows in (("docs/panics.md", docs), ("spec/spec.md", spec)):
        if rows is None:
            out.append(f"parse error: no catalog table found in {label}")
            return out, 2
    anchored = parse_anchored(root)

    union = set(docs) | set(spec)
    host_missing = sorted(m for m in HOST_ANCHORS
                          if not any(m in p.read_text(errors="replace")
                                     for p in root.glob("boot/src/*.c")))
    full = code | set(HOST_ANCHORS)

    out.append(f"panic coverage: {len(full)} reachable messages"
               f" ({len(boot)} boot + {len(self_minted)} self-minted"
               f" + {len(HOST_ANCHORS)} host),"
               f" {len(docs)}+{len(spec)} catalog rows,"
               f" {len(anchored & union)} anchored")
    out.append(f"excluded (toolchain traps): {len(excluded)}")
    for e in sorted(excluded):
        out.append(f"  excluded: {e}")

    def gap(label, items):
        nonlocal bad
        items = sorted(items)
        if items:
            bad = 1
            out.append(f"{label}: {len(items)}")
            out.extend(f"  {i}" for i in items)
        else:
            out.append(f"{label}: none")

    gap("code-only (a reachable message with no catalog row)",
        full - union - set(INTERNAL_TRAP_ALLOW))
    doc_only = union - full

    stale_doc = sorted(m for m in doc_only if m not in DOC_ONLY_ALLOW)
    gap("doc-only (a catalog row nothing reaches)", stale_doc)
    retired_doc = sorted(m for m in DOC_ONLY_ALLOW if m in full)
    gap("stale doc-only allowlist (the row became code-backed)", retired_doc)
    retired_int = sorted(m for m in INTERNAL_TRAP_ALLOW if m in union)
    gap("stale internal-trap allowlist (the row landed)", retired_int)
    nl_allow = {**NONLITERAL_ALLOW, **SELF_NONLITERAL_ALLOW}
    # an allowlist entry is stale only when its FILE still exists —
    # a miniature tree without the real files leaves their entries
    # inert, never stale
    stale_nl = sorted(
        s for s in nl_allow
        if s not in nonliteral and (root / s.rsplit(":", 1)[0]).exists())
    gap("stale nonliteral allowlist (the site moved or went literal)",
        stale_nl)
    fresh_nl = sorted(s for s in nonliteral if s not in nl_allow)
    gap("nonliteral message slot (register it with a reason)", fresh_nl)
    if set(docs) != set(spec):
        bad = 1
        out.append(f"catalog drift (the two COMPLETE tables disagree):"
                   f" docs-only {sorted(set(docs) - set(spec))},"
                   f" spec-only {sorted(set(spec) - set(docs))}")
    else:
        out.append("catalog drift: none (both tables name the same rows)")
    gap("unanchored (a row the anchor table does not name)",
        set(docs) - anchored)
    (n_file, n_prose), dead, unbacked, fresh_prose, stale_prose = \
        resolve_anchors(root, union | full)
    out.append(f"anchor resolution: {n_file} file-backed,"
               f" {n_prose} prose-anchored (all registered)")
    gap("dead anchor (a pinned-by fixture resolves to no file)", dead)
    gap("unbacked anchor (a message no resolved fixture asserts)",
        unbacked)
    gap("prose anchor (register it — no fixture pins the row)",
        fresh_prose)
    gap("stale prose-anchored allowlist (the row gained a fixture)",
        stale_prose)
    gap("host anchor lost (a host stop's literal left boot/src)",
        host_missing)

    out.append("verdict: ok" if not bad else "verdict: FAIL")
    return out, bad


def main():
    ap = argparse.ArgumentParser(description="the panic catalog checker")
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent.parent),
                    help="the tree to scan (default: this checkout)")
    ap.add_argument("--doc-allow", action="append", default=[],
                    help="register a pending catalog row (the battery's"
                    " mini tree seeds one; the real tree's DOC_ONLY_ALLOW"
                    " holds its own)")
    ap.add_argument("--prose-allow", action="append", default=[],
                    help="register a prose-anchored catalog row (the"
                    " battery's mini tree seeds its own; the real tree's"
                    " PROSE_ANCHOR_ALLOW holds its own)")
    args = ap.parse_args()
    for m in args.doc_allow:
        DOC_ONLY_ALLOW[m] = "battery-injected pending row"
    for m in args.prose_allow:
        PROSE_ANCHOR_ALLOW[m] = "battery-injected prose anchor"
    root = Path(args.root)
    if not (root / "docs/panics.md").exists():
        print(f"parse error: {root} does not look like the tree"
              " (docs/panics.md missing)", file=sys.stderr)
        return 2
    out, rc = check(root)
    print("\n".join(out))
    return rc


if __name__ == "__main__":
    sys.exit(main())
