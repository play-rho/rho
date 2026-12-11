#!/bin/zsh
# Merge one agent copy's changes into the main tree, three-way where needed.
# usage: merge-agent.sh <name>   e.g. merge-agent.sh fix
set -e
SNAP=/Users/ning/Developer/play-rho/snapshot-20261209-2230
WT=/Users/ning/Developer/play-rho/wt-$1
MAIN=/Users/ning/Developer/play-rho/rho

echo "== changed files in wt-$1 vs snapshot =="
diff -qr "$SNAP" "$WT" 2>/dev/null | sed "s|$SNAP/||" | grep -v node_modules | grep -v '/dist/' || true

echo
echo "== files ALSO modified in main tree since snapshot =="
diff -qr "$SNAP" "$MAIN" 2>/dev/null | sed "s|$SNAP/||" | grep -v node_modules | grep -v '/dist/' | grep -v '.probe' || true
