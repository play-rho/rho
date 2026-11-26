#!/usr/bin/env python3
# tools/exit_oracle_lint.py — the exit-oracle class becomes a checked
# fact (session 192, the panic_cov discipline applied to fixtures).
#
# The runner's verdict law: a *_test.rho file's run must reach exit 0
# and, ONLY when pins exist, must its stdout match them. A file whose
# sole assertion is the exit code — the cancelling-return oracle
# (`return a + b - expected`) — asserts silently: a wrong-but-balanced
# compiler answer passes, and a failure names nothing. The class's
# own repair law (W.R19 A1's contract, range_closed's shape): the
# counts PRINT — the oracle is the printed number, never a cancelling
# sum. This lint holds the tree to it.
#
# A file is flagged when it carries NO judged pin of any kind:
#   // out: / // err: / // exit: / // expect: (the runner's golden
#   family — an explicit // exit: pin is a first-class oracle, the
#   law targets the UNPINNED default-exit-0 shape),
#   test "…" blocks (the white-box family),
#   // concurrent: (the spawn leg's external-engine family —
#   judged by // final: pins over three fresh instances).
# Exit-only files are exactly the class; files with nothing at all
# are the same class with a weaker mouth.
#
# EXEMPTS are explicit and one per line, each with a reason, and
# self-heal like panic_cov's: a file that GAINS pins while still
# exempted trips the leg until the entry is retired (an exempt is a
# debt ticket, not a blind spot).
#
# Output: the flagged list; exit 1 when non-empty. Milliseconds.

import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent

SCAN_DIRS = [
    "tests/corpus", "tests/lang", "tests/modsys", "tests/eq",
    "tests/print", "tests/params", "tests/std", "tests/strops",
    "tests/multiline", "tests/robust", "tests/objs", "tests/ir",
    "tests/diag", "tests/inc", "tests/threads", "tests/self",
]

# file -> reason (the reason must name the row that owns the repair)
EXEMPTS = {
    # empty since W.R19 A1's landing (2026-11-26): the last entry was
    # range_closed_test's cancelling-oracle mask, retired in the same
    # commit as the printer heal — the fixture now prints and gilds
    # s=10/t=3/u=3/hit=0 with an explicit return, so no file rides an
    # exempt. A new entry needs a row that owns its repair.
}

PIN_RES = [
    re.compile(r"(?m)^// out:"),
    re.compile(r"(?m)^// err:"),
    re.compile(r"(?m)^// exit:"),
    re.compile(r"(?m)^// expect:"),
    re.compile(r'(?m)^test "'),
    re.compile(r"(?m)^// concurrent:"),
]


def judged(text: str) -> bool:
    return any(rx.search(text) for rx in PIN_RES)


def main() -> int:
    # --root <dir>: the mini-tree seat (the battery's mutations run
    # against a synthesized tree; the real tree is the default)
    root = REPO
    argv = sys.argv[1:]
    if len(argv) == 2 and argv[0] == "--root":
        root = Path(argv[1]).resolve()
    flagged = []
    stale_exempts = []
    for d in SCAN_DIRS:
        base = root / d
        if not base.is_dir():
            continue
        for p in sorted(base.glob("*_test.rho")):
            rel = str(p.relative_to(root))
            text = p.read_text(errors="replace")
            has = judged(text)
            if rel in EXEMPTS:
                # the self-heal: an exempt file that gained pins has
                # paid its debt — the entry must retire
                if has:
                    stale_exempts.append(rel)
                continue
            if not has:
                flagged.append(rel)
    for rel in flagged:
        print(f"exit-oracle: {rel} asserts through the exit code alone "
              f"(no // out:/err:/expect:, no test block, no "
              f"// concurrent:); print the values and pin them")
    for rel in stale_exempts:
        print(f"exit-oracle: exempt {rel} now carries pins — "
              f"retire its EXEMPTS entry")
    if flagged or stale_exempts:
        return 1
    print(f"exit-oracle: clean ({len(EXEMPTS)} exempt"
          + ("s" if len(EXEMPTS) != 1 else "") + ", every other "
          "fixture judged by pins)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
