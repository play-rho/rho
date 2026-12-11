#!/bin/zsh
# Three-way merge one lane copy into the main tree (base = the snapshot the lane started from).
# usage: merge3b.sh <snapshot-dir> <lane-name>
#   e.g. merge3b.sh /Users/ning/Developer/play-rho/snapshot-20261210-0410 iter
set -e
SNAP=$1
WT=/Users/ning/Developer/play-rho/wt-$2
MAIN=/Users/ning/Developer/play-rho/rho
TMP=/tmp/m3b-$2
rm -rf $TMP

files=$(diff -qr $SNAP $WT 2>/dev/null | grep '^Files' | sed "s|^Files $SNAP/||; s| and .*||" | grep -v node_modules | grep -v '/dist/' | grep -v '^\.git/' | grep -v tsbuildinfo | grep -v '^\.probe/' | grep -v '^probes/')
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
echo "done. resolve CONF files in $TMP, copy them into $MAIN, then run the full gate."
