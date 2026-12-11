#!/bin/zsh
# 3-way merge a file using wt-io's version as the common base (correct
# ancestor for closure vs generic overlaps).
# usage: merge-io-base.sh <rel-path>
set -e
WT=/Users/ning/Developer/play-rho/wt-closure
BASE=/Users/ning/Developer/play-rho/wt-io
MAIN=/Users/ning/Developer/play-rho/rho
f=$1
mkdir -p /tmp/mb/$(dirname $f)
cp $MAIN/$f /tmp/mb/$f.mine
cp $BASE/$f /tmp/mb/$f.base
cp $WT/$f /tmp/mb/$f.theirs
if git merge-file -q /tmp/mb/$f.mine /tmp/mb/$f.base /tmp/mb/$f.theirs 2>/dev/null; then
  cp /tmp/mb/$f.mine $MAIN/$f
  echo "OK   $f"
else
  n=$(grep -c '^<<<<<<<' /tmp/mb/$f.mine)
  echo "CONF($n) $f -> /tmp/mb/$f.mine"
fi
