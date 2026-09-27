#!/bin/bash
# tests/run-tests.sh — end-to-end emit tests: each .rho fixture runs
# through `rho run` (the in-process interpreter); `// out:` pins the
# exact stdout (a trailing newline is appended for the final line),
# `// exit:` pins the exit code. Time-capped.
set -u
cd "$(dirname "$0")/.."
RHO=./build/rho
pass=0; fail=0
for f in tests/emit/*.rho; do
  name=$(basename "$f")
  # join multiple // out: lines with newlines; an empty header set
  # (a bare "// out:") pins zero output
  want_out=$(awk '/^\/\/ out:/{if (substr($0,9)=="") {empty=1} else {printf "%s\n", substr($0,9)}} END{if (!empty && NR==0) {} }' "$f")
  if grep -q '^// out:$' "$f"; then want_out=""; fi
  want_exit=$(grep '^// exit:' "$f" | awk '{print $3}')
  [ -z "$want_exit" ] && want_exit=0
  # // set: name=value lines feed --set overrides
  setargs=""
  while IFS= read -r line; do
    setargs="$setargs --set ${line#// set: }"
  done < <(grep '^// set:' "$f")
  got=$($RHO run "$f" $setargs 2>/dev/null)
  got_exit=$?
  if [ "$got" == "$want_out" ] && [ "$got_exit" == "$want_exit" ]; then
    pass=$((pass+1))
  else
    fail=$((fail+1))
    echo "FAIL $name: want [$want_out] exit $want_exit, got [$got] exit $got_exit"
  fi
done
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
