#!/bin/sh
# fmt_behavior_test.sh — positive and negative pins for fmt_behavior.sh.
# Every fixture lives in a private temporary directory, outside tests/*/, so
# the targeted-path cleanup contract is exercised on every invocation.
set -u
cd "$(dirname "$0")/.."

TOOL=./tools/fmt_behavior.sh
[ -x ./build/rho ] || { echo "fmt_behavior_test: needs ./build/rho" >&2; exit 1; }
[ -x "$TOOL" ] || { echo "fmt_behavior_test: needs $TOOL" >&2; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "fmt_behavior_test: needs python3" >&2; exit 1; }

T=$(mktemp -d /tmp/fmt-behavior-test.XXXXXX) || exit 1
cleanup() { rm -rf "$T"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

work_before=$(ls -d /tmp/fmt-beh.* 2>/dev/null || true)
passed=0
failed=0

pass() {
    passed=$((passed + 1))
    printf 'ok %s - %s\n' "$1" "$2"
}

fail() {
    failed=$((failed + 1))
    printf 'not ok %s - %s\n' "$1" "$2" >&2
}

expect_run() {
    name=$1
    want_rc=$2
    needle=$3
    strict=$4
    files=$5
    if [ "$strict" = 1 ]; then
        out=$(FMT_BEHAVIOR_STRICT=1 FMT_BEHAVIOR_FILES="$files" "$TOOL" 2>&1)
        rc=$?
    else
        out=$(FMT_BEHAVIOR_FILES="$files" "$TOOL" 2>&1)
        rc=$?
    fi
    if [ "$rc" -ne "$want_rc" ] || ! printf '%s\n' "$out" | grep -qF -- "$needle"; then
        fail "$name" "wanted rc=$want_rc and output containing '$needle'; got rc=$rc"
        printf '%s\n' "$out" >&2
        return
    fi
    pass "$name" "rc=$rc, expected diagnostic/result"
}

cat > "$T/preserved.rho" <<'EOF'
// fmt-preserves: return 0;
fn main() -> i32 {
  return 0;
}
EOF

cat > "$T/lost-top.rho" <<'EOF'
// fmt-preserves: payload_that_does_not_exist
fn main() -> i32 {
  return 0;
}
EOF

cat > "$T/lost-indented.rho" <<'EOF'
fn main() -> i32 {
// fmt-preserves: payload_that_does_not_exist
  return 0;
}
EOF

cat > "$T/literal-contract.rho" <<'EOF'
// fmt-preserves: 0Xdead
// fmt-preserves: let x = 0Xdead;
// Ordinary prose containing 0Xdead is not the authored code site.
fn main() -> i32 {
  let x = 0Xdead;
  return 0;
}
EOF

cat > "$T/refusal.rho" <<'EOF'
// expect: this fixture is refusal-only
fn main() -> i32 {
  return 0;
}
EOF

cat > "$T/invalid.rho" <<'EOF'
fn this is not valid rho
EOF

expect_run preserved-payload 0 '1/1 preserved' 1 "$T/preserved.rho"
expect_run lost-payload-census 0 "lost 'payload_that_does_not_exist'" 0 "$T/lost-top.rho"
expect_run lost-payload-strict 1 "lost 'payload_that_does_not_exist'" 1 "$T/lost-top.rho"
expect_run indented-marker-cannot-self-match 1 "lost 'payload_that_does_not_exist'" 1 "$T/lost-indented.rho"
expect_run literal-contract 1 "lost 'let x = 0Xdead;'" 1 "$T/literal-contract.rho"
expect_run missing-explicit-path 1 'selected fixture not found:' 1 "$T/does-not-exist.rho"
expect_run missing-path-among-valid 1 'selected fixture not found:' 1 "$T/preserved.rho $T/does-not-exist.rho"
expect_run empty-selection 1 'no runnable fixtures selected' 1 '   '
expect_run refusal-only-selection 1 'no runnable fixtures selected' 1 "$T/refusal.rho"
expect_run mixed-runnable-and-refusal 0 '1 refusal-skipped' 1 "$T/preserved.rho $T/refusal.rho"
expect_run format-refusal 1 'FMT REFUSE:' 1 "$T/invalid.rho"

# Two simultaneous instances use different literal payloads AND one shared
# fixture. Shared preserve files or copy names make this family flaky/red.
files_a="$T/preserved.rho"
files_b="$T/preserved.rho"
i=1
while [ "$i" -le 6 ]; do
    cat > "$T/alpha$i.rho" <<EOF
// fmt-preserves: let alpha$i = $i;
fn main() -> i32 {
  let alpha$i = $i;
  return 0;
}
EOF
    cat > "$T/beta$i.rho" <<EOF
// fmt-preserves: let beta$i = $i;
fn main() -> i32 {
  let beta$i = $i;
  return 0;
}
EOF
    files_a="$files_a $T/alpha$i.rho"
    files_b="$files_b $T/beta$i.rho"
    i=$((i + 1))
done

FMT_BEHAVIOR_STRICT=1 FMT_BEHAVIOR_FILES="$files_a" "$TOOL" > "$T/alpha.log" 2>&1 &
pid_a=$!
FMT_BEHAVIOR_STRICT=1 FMT_BEHAVIOR_FILES="$files_b" "$TOOL" > "$T/beta.log" 2>&1 &
pid_b=$!
wait "$pid_a"; rc_a=$?
wait "$pid_b"; rc_b=$?
if [ "$rc_a" -eq 0 ] && [ "$rc_b" -eq 0 ]; then
    pass concurrent-scratch 'independent payloads and copies stay isolated'
else
    fail concurrent-scratch "alpha rc=$rc_a, beta rc=$rc_b"
    cat "$T/alpha.log" "$T/beta.log" >&2
fi

# Kill the whole process group only after a formatted copy appears. This
# proves the signal trap removes both the same-dir copy and per-run workdir.
cat > "$T/interrupt.rho" <<'EOF'
fn main() -> i32 {
  let mut i = 0;
  while true {
    i += 1;
  }
  return 0;
}
EOF
if python3 - "$T" "$TOOL" "$PWD" <<'PY'
import glob
import os
import signal
import subprocess
import sys
import time

root, tool, cwd = sys.argv[1:]
fixture = os.path.join(root, "interrupt.rho")
before = set(glob.glob("/tmp/fmt-beh.*"))
env = dict(os.environ, FMT_BEHAVIOR_FILES=fixture, FMT_BEHAVIOR_STRICT="1")
proc = subprocess.Popen(
    [tool], cwd=cwd, env=env, stdout=subprocess.PIPE,
    stderr=subprocess.STDOUT, text=True, start_new_session=True,
)
seen = False
try:
    for _ in range(200):
        if glob.glob(os.path.join(root, "interrupt*.fmtbeh.rho")):
            seen = True
            break
        if proc.poll() is not None:
            break
        time.sleep(0.05)
    if proc.poll() is None:
        os.killpg(proc.pid, signal.SIGTERM)
    out, _ = proc.communicate(timeout=10)
except subprocess.TimeoutExpired:
    os.killpg(proc.pid, signal.SIGKILL)
    out, _ = proc.communicate()
    print(out)
    raise SystemExit(1)
created = set(glob.glob("/tmp/fmt-beh.*")) - before
leftovers = [p for p in created if os.path.exists(p)]
copies = glob.glob(os.path.join(root, "interrupt*.fmtbeh.rho"))
if not seen or proc.returncode == 0 or leftovers or copies:
    print(out)
    print(f"seen={seen} rc={proc.returncode} leftovers={leftovers} copies={copies}")
    raise SystemExit(1)
PY
then
    pass interruption-cleanup 'signal removes the exact copy and workdir'
else
    fail interruption-cleanup 'copy or workdir survived the signal'
fi

leftovers=$(find "$T" -name '*.fmtbeh.rho' -print)
if [ -n "$leftovers" ]; then
    fail targeted-cleanup "formatted copies leaked: $leftovers"
else
    pass targeted-cleanup 'no targeted copies leaked'
fi

work_after=$(ls -d /tmp/fmt-beh.* 2>/dev/null || true)
if [ "$work_before" != "$work_after" ]; then
    fail workdir-cleanup 'the /tmp/fmt-beh.* directory set changed'
    printf 'before:\n%s\nafter:\n%s\n' "$work_before" "$work_after" >&2
else
    pass workdir-cleanup 'no per-run workdirs leaked'
fi

printf 'fmt_behavior_test: %s passed, %s failed\n' "$passed" "$failed"
[ "$failed" -eq 0 ]
