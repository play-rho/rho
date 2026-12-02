#!/bin/sh
# panic_cov_test.sh — the rows for tools/panic_cov.py (the catalog
# becomes a checked fact). Every row rides cap.sh (the house
# anti-wedge wrapper), so the whole file bounds at well under a
# minute.
#
#   1  the real tree: exit 0, verdict ok, the self-minted census in
#      the summary (scan set d rides the real tree)
#   2  the real tree: two runs byte-identical (determinism)
#   3  mini tree green: code+host+catalogs+allowlists aligned
#   4  code-only: an unreachable-by-catalog message trips, named
#   5  doc-only: a row nothing reaches trips, named
#   6  stale doc-only allowlist: the row became code-backed
#   7  fresh nonliteral slot: an unregistered dynamic message trips
#   8  stale nonliteral allowlist: the site moved
#   9  catalog drift: the two tables disagree
#  10  unanchored: a row the anchor table does not name
#  11  host anchor lost: the literal left boot/src
#  12  exclusions: boot's engine trap text never becomes a row
#  13  self-minted code-only: an uncatalogued Term.Trap minter trips
#  14  internal-trap retirement: the message became a catalog row
#  15  self nonliteral slot: an unregistered dynamic minter trips
#  16  a concatenated slot registers AND surfaces its literal
#  17  dead anchor: a pinned-by fixture resolves to no file
#  18  unbacked anchor: the resolved fixture drifted off the message
#  19  stale prose allowlist: the prose row gained its fixture
#  20  family resolution: the glob form resolves and stays green
#
# Output: one ok/FAIL line per row, then N/M passed; nonzero exit
# on any FAIL.

cd "$(dirname "$0")/.." || exit 71
pass=0; tot=0

row() { tot=$((tot+1)); if [ "$1" = 0 ]; then pass=$((pass+1)); echo "ok $tot - $2";
else echo "FAIL $tot - $2"; fi }

# ---- the mini tree: code {a,b} + the four host stops + one pending row ----
# prelude lines 159 and 221 carry the allowlisted dynamic sites (the
# comment padding keeps the line numbers exact; comment stripping
# preserves numbering).
mini_tree() {
    rm -rf "$1"
    mkdir -p "$1/boot/src" "$1/boot/prelude" "$1/std/x" "$1/docs" "$1/tests/lang"
    # the fixture backing the resolution checks: one judged err pin
    # (the tool reads it, never compiles it)
    printf '// exit: 101\n// err: panic: a\nfn main() -> i32 {\n  let n: Option[i32] = Option.None;\n  let v = n.get();\n  return 0;\n}\n' > "$1/tests/lang/a_test.rho"
    cat > "$1/boot/src/kern.c" <<'EOF'
// the host stops' strings live in this file: stack overflow,
// out of memory, eq cycle, hash cycle
void f(void *em) {
    emit_panic(em, "b");
}
EOF
    python3 - "$1" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "boot/prelude/prelude.rho"
lines = ["// pad"] * 159          # 1-based line 159 = index 158
lines[158] = "  let x = panic(msg)"
lines += ["// pad"] * (221 - len(lines))
lines[220] = "  let y = panic(msg)"   # line 221
p.write_text("\n".join(lines) + "\n")
EOF
    printf 'pub fn g() -> i32 {\n  panic("a");\n  return 0;\n}\n' > "$1/std/x/lib.rho"
    for m in a b "stack overflow" "out of memory" "eq cycle" "hash cycle" "index out of range"; do
        printf '| `%s` | when |\n' "$m"
    done > "$1/catalog.rows"
    # docs catalog + anchor table (every row named backticked; `a`
    # rides its fixture so the resolution check exercises the
    # file-backed path, the rest stay prose rows)
    {
        printf '# t\n\n## The catalog (complete)\n\n| panic | when |\n| --- | --- |\n'
        cat "$1/catalog.rows"
        printf '\n## Where every row is pinned\n\n| row | pinned by |\n| --- | --- |\n'
        awk '{ pin = "the seat"; if ($0 ~ /^\| `a` \|/) pin = "`lang/a_test`";
              print substr($0, 1, index($0, "| when")-2) " | " pin " |" }' "$1/catalog.rows"
    } > "$1/docs/panics.md"
    {
        printf '# t\n\n## 3. Panic catalog (complete)\n\n| panic | when |\n| --- | --- |\n'
        cat "$1/catalog.rows"
        printf '\n## 4. next\n\nbody\n'
    } > "$1/spec.md.tmp"
    mkdir -p "$1/spec"
    mv "$1/spec.md.tmp" "$1/spec/spec.md"
    rm -f "$1/catalog.rows"
}

# the mini tree seeds `index out of range` as its pending row —
# the real tree's DOC_ONLY_ALLOW retired at C1's landing (the row
# became code-backed), so the battery registers its own via the
# tool's --doc-allow seat; its prose anchor rows (`b`, the four host
# stops, the pending row itself) register through --prose-allow the
# same way — the real tree's PROSE_ANCHOR_ALLOW holds its own three
pc() { python3 tools/panic_cov.py --root "$1" \
    --doc-allow 'index out of range' \
    --prose-allow 'b' \
    --prose-allow 'stack overflow' \
    --prose-allow 'out of memory' \
    --prose-allow 'eq cycle' \
    --prose-allow 'hash cycle' \
    --prose-allow 'index out of range' 2>&1; }

# ---- 1: the real tree is green -----------------------------------------------
# the real tree's allowlists are its own (the flag would mark the
# code-backed index row stale) — the plain invocation here
python3 tools/panic_cov.py --root . > /tmp/pcov_t1.log 2>&1; rc=$?
grep -q "^verdict: ok$" /tmp/pcov_t1.log \
    && grep -q ' self-minted + 4 host)' /tmp/pcov_t1.log \
    && [ "$rc" -eq 0 ]
row $? "real tree green with the self-minted census (rc $rc)"

# ---- 2: determinism, two real-tree runs byte-identical ------------------------
pc . > /tmp/pcov_t2a.log 2>&1
pc . > /tmp/pcov_t2b.log 2>&1
cmp -s /tmp/pcov_t2a.log /tmp/pcov_t2b.log
row $? "two runs byte-identical"

# ---- 3: the mini tree green ----------------------------------------------------
T=/tmp/pcov_mini
mini_tree "$T"
pc "$T" > /tmp/pcov_t3.log 2>&1; rc=$?
grep -q "^verdict: ok$" /tmp/pcov_t3.log && [ "$rc" -eq 0 ]
row $? "mini tree green (rc $rc)"

# ---- 4: code-only trips, named -------------------------------------------------
mini_tree "$T"
printf 'void h(void *em) {\n    emit_panic(em, "zz");\n}\n' >> "$T/boot/src/kern.c"
pc "$T" > /tmp/pcov_t4.log 2>&1; rc=$?
grep -q '^code-only (a reachable message with no catalog row): 1$' /tmp/pcov_t4.log \
    && grep -q 'zz' /tmp/pcov_t4.log && [ "$rc" -eq 1 ]
row $? "code-only trips and names zz (rc $rc)"

# ---- 5: doc-only trips, named ---------------------------------------------------
mini_tree "$T"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "docs/panics.md"
t = p.read_text().replace("## Where every row is pinned",
                          "| `q` | when |\n\n## Where every row is pinned")
p.write_text(t)
EOF
pc "$T" > /tmp/pcov_t5.log 2>&1; rc=$?
grep -q '^doc-only (a catalog row nothing reaches): 1$' /tmp/pcov_t5.log \
    && grep -q '  q' /tmp/pcov_t5.log && [ "$rc" -eq 1 ]
row $? "doc-only trips and names q (rc $rc)"

# ---- 6: stale doc-only allowlist ------------------------------------------------
mini_tree "$T"
printf 'void h(void *em) {\n    emit_panic(em, "index out of range");\n}\n' >> "$T/boot/src/kern.c"
pc "$T" > /tmp/pcov_t6.log 2>&1; rc=$?
grep -q '^stale doc-only allowlist (the row became code-backed): 1$' /tmp/pcov_t6.log \
    && [ "$rc" -eq 1 ]
row $? "stale doc-only allowlist trips (rc $rc)"

# ---- 7: fresh nonliteral slot trips ----------------------------------------------
mini_tree "$T"
printf '  let z = panic(m)\n' >> "$T/boot/prelude/prelude.rho"
pc "$T" > /tmp/pcov_t7.log 2>&1; rc=$?
grep -q '^nonliteral message slot (register it with a reason): 1$' /tmp/pcov_t7.log \
    && grep -q 'prelude.rho:222' /tmp/pcov_t7.log && [ "$rc" -eq 1 ]
row $? "fresh nonliteral slot trips (rc $rc)"

# ---- 8: stale nonliteral allowlist ------------------------------------------------
mini_tree "$T"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "boot/prelude/prelude.rho"
lines = p.read_text().split("\n")
lines[158] = '  let x = panic("literal now")'
p.write_text("\n".join(lines))
EOF
pc "$T" > /tmp/pcov_t8.log 2>&1; rc=$?
grep -q '^stale nonliteral allowlist (the site moved or went literal): 1$' /tmp/pcov_t8.log \
    && [ "$rc" -eq 1 ]
row $? "stale nonliteral allowlist trips (rc $rc)"

# ---- 9: catalog drift --------------------------------------------------------------
mini_tree "$T"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "spec/spec.md"
p.write_text(p.read_text().replace("| `eq cycle` | when |\n", ""))
EOF
pc "$T" > /tmp/pcov_t9.log 2>&1; rc=$?
grep -Fq "docs-only ['eq cycle'], spec-only []" /tmp/pcov_t9.log \
    && grep -q '^catalog drift' /tmp/pcov_t9.log && [ "$rc" -eq 1 ]
row $? "catalog drift trips (rc $rc)"

# ---- 10: unanchored -----------------------------------------------------------------
mini_tree "$T"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "docs/panics.md"
t = p.read_text().replace("| `b` | the seat |\n", "")
p.write_text(t)
EOF
pc "$T" > /tmp/pcov_t10.log 2>&1; rc=$?
grep -q '^unanchored (a row the anchor table does not name): 1$' /tmp/pcov_t10.log \
    && grep -q '  b' /tmp/pcov_t10.log && [ "$rc" -eq 1 ]
row $? "unanchored trips and names b (rc $rc)"

# ---- 11: host anchor lost ------------------------------------------------------------
mini_tree "$T"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "boot/src/kern.c"
p.write_text(p.read_text().replace("eq cycle", "cycle-eq"))
EOF
pc "$T" > /tmp/pcov_t11.log 2>&1; rc=$?
grep -q '^host anchor lost (a host stop'"'"'s literal left boot/src): 1$' /tmp/pcov_t11.log \
    && grep -q '  eq cycle' /tmp/pcov_t11.log && [ "$rc" -eq 1 ]
row $? "host anchor lost trips (rc $rc)"

# ---- 12: exclusions: engine trap text is never a row ----------------------------------
mini_tree "$T"
printf 'void h(void *em) {\n    emit_panic(em, "wasm: fuel exhausted");\n}\n' >> "$T/boot/src/kern.c"
pc "$T" > /tmp/pcov_t12.log 2>&1; rc=$?
grep -q '^excluded (toolchain traps): 1$' /tmp/pcov_t12.log \
    && grep -q '^code-only (a reachable message with no catalog row): none$' /tmp/pcov_t12.log \
    && [ "$rc" -eq 0 ]
row $? "engine trap text excluded, tree stays green (rc $rc)"

# ---- 13: self-minted code-only trips ------------------------------------------
mini_tree "$T"
mkdir -p "$T/libs/compiler/ir"
printf 'pub fn f(mut lw: Lower) -> u32 {\n  lw.f.set_term(b, Term.Trap("qq"));\n  return b;\n}\n' > "$T/libs/compiler/ir/x.rho"
pc "$T" > /tmp/pcov_t13.log 2>&1; rc=$?
grep -q '^code-only (a reachable message with no catalog row): 1$' /tmp/pcov_t13.log \
    && grep -q '  qq' /tmp/pcov_t13.log && [ "$rc" -eq 1 ]
row $? "self-minted code-only trips and names qq (rc $rc)"

# ---- 14: internal-trap retirement: the message became a row --------------------
mini_tree "$T"
mkdir -p "$T/libs/compiler/ir"
printf 'pub fn f(mut lw: Lower) -> u32 {\n  lw.f.set_term(b, Term.Trap("match: unreachable fallthrough"));\n  return b;\n}\n' > "$T/libs/compiler/ir/x.rho"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
for rel in ("docs/panics.md", "spec/spec.md"):
    p = Path(sys.argv[1]) / rel
    t = p.read_text().replace("## The catalog (complete)",
                              "## The catalog (complete)" if rel.endswith("panics.md") else "## 3. Panic catalog (complete)")
    t = t.replace("| `index out of range` | when |",
                  "| `index out of range` | when |\n| `match: unreachable fallthrough` | when |")
    p.write_text(t)
EOF
pc "$T" > /tmp/pcov_t14.log 2>&1; rc=$?
grep -q '^stale internal-trap allowlist (the row landed): 1$' /tmp/pcov_t14.log && [ "$rc" -eq 1 ]
row $? "internal-trap allowlist retires when the row lands (rc $rc)"

# ---- 15: self nonliteral slot trips --------------------------------------------
mini_tree "$T"
mkdir -p "$T/libs/compiler/backends/native"
printf 'pub fn g(mut a: Asm, msg: string) {\n  emit_arm64_trap_seq(mut a, msg, "m");\n}\n' > "$T/libs/compiler/backends/native/y.rho"
pc "$T" > /tmp/pcov_t15.log 2>&1; rc=$?
grep -q '^nonliteral message slot (register it with a reason): 1$' /tmp/pcov_t15.log \
    && grep -q 'native/y.rho:2' /tmp/pcov_t15.log && [ "$rc" -eq 1 ]
row $? "self nonliteral slot trips and names the site (rc $rc)"

# ---- 16: a concatenated message is dynamic AND its literal counts ----
mini_tree "$T"
printf 'pub fn h(s: string) -> i32 {\n  panic("part:" + s);\n  return 0;\n}\n' >> "$T/std/x/lib.rho"
pc "$T" > /tmp/pcov_t16.log 2>&1; rc=$?
grep -q '^nonliteral message slot (register it with a reason): 1$' /tmp/pcov_t16.log \
    && grep -q '  part:' /tmp/pcov_t16.log && [ "$rc" -eq 1 ]
row $? "concatenated slot registers and surfaces its literal (rc $rc)"

# ---- 17: dead anchor trips -------------------------------------------------
mini_tree "$T"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "docs/panics.md"
p.write_text(p.read_text().replace("| `a` | `lang/a_test` |",
                                   "| `a` | `lang/gone_test` |"))
EOF
pc "$T" > /tmp/pcov_t17.log 2>&1; rc=$?
grep -q '^dead anchor (a pinned-by fixture resolves to no file): 1$' /tmp/pcov_t17.log \
    && grep -q '  lang/gone_test' /tmp/pcov_t17.log && [ "$rc" -eq 1 ]
row $? "dead anchor trips and names the token (rc $rc)"

# ---- 18: unbacked anchor trips ----------------------------------------------
# the drift shape: the fixture keeps its exit pin but LOSES the err
# pin (a one-letter message would otherwise substring-match the
# `panic:` prefix every err line carries)
mini_tree "$T"
printf '// exit: 101\nfn main() -> i32 {\n  return 0;\n}\n' > "$T/tests/lang/a_test.rho"
pc "$T" > /tmp/pcov_t18.log 2>&1; rc=$?
grep -q '^unbacked anchor (a message no resolved fixture asserts): 1$' /tmp/pcov_t18.log \
    && grep -q '  a (no resolved anchor asserts it)' /tmp/pcov_t18.log && [ "$rc" -eq 1 ]
row $? "unbacked anchor trips when the fixture drifts off the message (rc $rc)"

# ---- 19: stale prose allowlist ------------------------------------------------
mini_tree "$T"
printf '// exit: 101\n// err: panic: b\n' > "$T/tests/lang/b_test.rho"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "docs/panics.md"
p.write_text(p.read_text().replace("| `b` | the seat |", "| `b` | `lang/b_test` |"))
EOF
pc "$T" > /tmp/pcov_t19.log 2>&1; rc=$?
grep -q '^stale prose-anchored allowlist (the row gained a fixture): 1$' /tmp/pcov_t19.log \
    && [ "$rc" -eq 1 ]
row $? "stale prose allowlist retires when the row gains its fixture (rc $rc)"

# ---- 20: family resolution stays green ----------------------------------------
mini_tree "$T"
printf '// exit: 101\n// err: panic: a\n' > "$T/tests/lang/a2_test.rho"
python3 - "$T" <<'EOF'
import sys
from pathlib import Path
p = Path(sys.argv[1]) / "docs/panics.md"
p.write_text(p.read_text().replace("| `a` | `lang/a_test` |", "| `a` | `lang/a_*` |"))
EOF
pc "$T" > /tmp/pcov_t20.log 2>&1; rc=$?
grep -q '^anchor resolution: 1 file-backed, 6 prose-anchored (all registered)$' /tmp/pcov_t20.log \
    && grep -q '^verdict: ok$' /tmp/pcov_t20.log && [ "$rc" -eq 0 ]
row $? "family glob resolves; verdict green (rc $rc)"

echo "$pass/$tot passed"
[ "$pass" -eq "$tot" ]
