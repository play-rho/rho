# escape pass: the O(1) store-id cursor (VERIFIED, not yet landed)

Written 2026-10-07 ~05:45 by session night6. This exact patch
was fully verified once (compile OK; f1/f2/f3 eliminate, k1-k4
keep — the /tmp/wr3c2 probe dumps; battery_selfrun 290s → 177s
with 69/72 where the 3 fails were the PARALLEL session's mid-
flight usize std, unrelated). It was then wiped THREE times by
the parallel session's git restore cycles — land it when the
tree is quiet.

## Why

`esc_store_id` resolved each store's registry id by a linear
scan over the whole registry — O(insts × stores) per sweep, the
pass's quadratic term and the reason battery rows kept hitting
their interpreter budgets after W.R3 cut 2.

## The patch (libs/compiler/ir/passes.rho, escape_func)

1. In the store-registry build, add a per-block first-id table
   and drop the now-unneeded s_blk/s_idx vectors:

```rho
  // ... after: let mut s_val = Vec[Val] { buf: [], n: 0 };
  let mut s_first = Vec[i32] { buf: make([]i32, nf.blocks.len() as i32, -1), n: nf.blocks.len() as i32 };
```

   and inside the live-store arm, before the pushes:

```rho
                  if s_first.get(bi).get() < 0 {
                    s_first.set(bi, s_cand.len() as i32);
                  }
```

   (delete `s_blk.push(bi as u32);` and `s_idx.push(ii);` — and
   their declarations at the top of the registry build.)

2. In the sweep, initialize a cursor next to the state copy:

```rho
      let mut scur = s_first.get(bi).get();
```

   and replace the store-site id resolution:

```rho
                  let mut one = Vec[i32] { buf: [], n: 0 };
                  one.push(scur);
                  scur = scur + 1;
```

   (replacing `one.push(esc_store_id(s_blk, s_idx, bi as u32, ii));`)

3. Delete the orphaned helper `fn esc_store_id(...)` (the whole
   function with its doc comment).

## Why it is sound

The registry is built in program order (block order, then inst
order); the sweep walks blocks in the same order and each block
once per sweep pass, top to bottom — so within a block the store
ids are strictly increasing and the cursor is exact. Cross-block
it re-seeds from s_first[bi].

## Landing discipline

Probes first (the /tmp/wr3c2 shapes or the battery's cut-2 rows),
then battery_selfrun timing, then the full gate; commit within
minutes of verifying — the parallel session's restore cycles
wipe uncommitted rho edits (bit this work three times).
