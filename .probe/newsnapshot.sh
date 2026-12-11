#!/bin/zsh
# Cut a fresh snapshot of the main tree and create Phase-B lane copies.
# usage: newsnapshot.sh <label> <lane-name...>
#   e.g. newsnapshot.sh 20261210-0400 iter matchp close traits import
set -e
BASE=/Users/ning/Developer/play-rho
MAIN=$BASE/rho
LABEL=$1
shift
SNAP=$BASE/snapshot-$LABEL

if [ -e $SNAP ]; then echo "snapshot $SNAP already exists"; exit 1; fi

# APFS clonefile copy (fast, copy-on-write); node_modules cloned too so each
# lane can build and test immediately without pnpm install.
cp -Rc $MAIN $SNAP
rm -rf $SNAP/.probe/coverage $SNAP/probes 2>/dev/null || true

for lane in ${=*}; do
  W=$BASE/wt-$lane
  if [ -e $W ]; then echo "wt-$lane already exists — skipping"; continue; fi
  cp -Rc $SNAP $W
  echo "wt-$lane ready"
done
echo "snapshot: $SNAP"
