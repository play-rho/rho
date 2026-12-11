#!/bin/zsh
# Three-way merge one agent copy into the main tree (base = snapshot).
# usage: merge3.sh <name>
set -e
SNAP=/Users/ning/Developer/play-rho/snapshot-20261209-2230
WT=/Users/ning/Developer/play-rho/wt-$1
MAIN=/Users/ning/Developer/play-rho/rho
TMP=/tmp/m3-$1
rm -rf $TMP

files=$(diff -qr $SNAP $WT 2>/dev/null | grep '^Files' | sed "s|^Files $SNAP/||; s| and .*||" | grep -v node_modules | grep -v '/dist/' | grep -v '^\.git/' | grep -v tsbuildinfo)
for f in ${=files}; do
  mkdir -p $TMP/$(dirname $f)
  cp $MAIN/$f $TMP/$f.mine
  cp $SNAP/$f $TMP/$f.base
  cp $WT/$f $TMP/$f.theirs
  if git merge-file -q $TMP/$f.mine $TMP/$f.base $TMP/$f.theirs 2>/dev/null; then
    cp $TMP/$f.mine $MAIN/$f
    echo "OK   $f"
  else
    n=$(grep -c '^<<<<<<<' $TMP/$f.mine)
    echo "CONF($n) $f  -> $TMP/$f.mine"
  fi
done
