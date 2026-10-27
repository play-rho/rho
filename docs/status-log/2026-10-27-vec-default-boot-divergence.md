# The "Default impl for Vec[T] still missing" debt — investigation and closure report

Sandbox: `/tmp/ag_vec` (copies of `libs`, `std`, `build`; `tests` and `tools`
copied read-only mid-run so the selftest's tree-dependent rows could run —
see §5). The main repo was never modified (`diff -r` proof in §5).

## 1. Verdict in one paragraph

The debt's premise is **stale**: `impl[T] Default for Vec[T]` **already
exists** in `std/collections/lib.rho:28-32` (it landed with W.0.3.0a, the
§29 field-privacy migration, 2026-10-24) and works through both compilers
at every concrete site. What actually remains — and what users hit when
they write `impl Default` for a struct with a `Vec[T]` field — is a
**boot-only checker defect**: inside a *trait-impl member body*, the §25
"self-less associated ctor takes its instance from the consumer's want"
lane (`Vec.default()`) mis-resolves, because boot checks every module's
impl bodies *before* the pass that grafts `[T]` into `Vec.default`'s
gparams has run for `std`. The **self-hosted compiler (rho-self) already
accepts and runs every probed shape** — the two compilers have diverged.
The fix belongs in `boot/src/*.c`, which lives in the main repo and is
out of this sandbox's purview (`build/rho` is a compiled binary; the task
copies only `libs`, `std`, `build`). No std or self-hosted source change
is correct or needed; adding std API to paper over a boot checker bug
would diverge std's spec'd surface. What this run closes: the exact gap
shape, the proven root cause (instrumented trace), the minimal boot fix
proposal, a proposed battery row, and two fixtures that pin today's
behaviors from inside the copied tree.

There is **no `derive(Default)`** in the language — §25's derive law is
Eq and Hash only (`libs/compiler/check/lib.rho:2123`: "only Eq and Hash
derive (the §25 law ...)"; usage: `derive Eq for Pt;` in
`tests/lang/derive_test.rho`). So the task's "structs deriving Default"
shape is not expressible; the debt's real shape is the associated-ctor
refusal below.

## 2. The gap's exact shape

### 2.1 The refusal (before), boot = `./build/rho` (the default toolchain)

The debt fixture — `struct Wrap { items: Vec[i32] }` + `impl Default for
Wrap` whose body names `Vec.default()` — refuses at check:

```
$ cd /tmp/ag_vec && ./build/rho run libs/compiler/zz_vecdef.rho
libs/compiler/zz_vecdef.rho:26:26: error: field 'items' is 'Vec[i32]' but the initializer has type 'Self'
```

The annotated-let form refuses identically (`let v: Vec[i32] =
Vec.default();` inside the impl member):

```
error: let 'v' is annotated 'Vec[i32]' but the initializer has type 'Self'
```

Scope of the refusal, mapped by probes:

| site of `Vec.default()` (concrete want)      | boot     | rho-self        |
| -------------------------------------------- | -------- | --------------- |
| top-level fn body / struct literal           | ok       | ok              |
| native method body (`fn Wrap.describe(self)`) | ok      | ok              |
| **trait-impl member body**                   | **fails: 'Self'** | **ok, runs** |
| trait-impl member body, generic impl (`impl[T: Show] …`) | **fails: 'Self'** | ok, runs |
| generic fn body (`let out: Vec[T] = …`)      | fails: `'Vec[T]' does not match 'Vec[T]'` | checks ok; **lowerer refuses** `default$T` ("this element kind rides a later wave") |

Related lanes that already work in boot (so the defect is narrow): the
non-generic associated ctor (`ByteBuf.new()` inside an impl body), and
the arg-inferred free constructor `vec_of(make([]i32, 0, 0))` inside an
impl body — that is today's workaround, pinned by the second fixture:

```
$ ./build/rho run libs/compiler/zz_vecdef_ok.rho
len=0            (exit 0)
```

Free generic *functions* have no want lane by design (§25's lane is for
self-less **associated ctors** of a named owner): `fresh_vec()` at an
annotated let refuses "cannot infer the type argument(s)" at *every*
site, in both compilers — a law, not a defect.

### 2.2 The std side is complete (nothing was missing)

`std/collections/lib.rho`:

```rho
impl[T] Default for Vec[T] {
  fn default() -> Self {
    return Vec[T] { buf: [], n: 0 };
  }
}
```

plus `impl[V, K: Eq, Hash] Default for Map[V, K]` (line 317) and
`impl Default for ByteBuf` (line 486) — the W.0.3.0a constructor
surface. `Vec.default()` at concrete sites and the `T: Default` bound
satisfaction for `Vec[i32]` both work; `std` is byte-identical to the
main repo after this run (proof in §5).

## 3. Root cause (proven, not inferred)

Instrumented copy of boot's sources (private to the sandbox, removed
afterwards; the patch is reproduced in §6.2) printed every candidate
node and lane decision for the failing file (`let v2: Vec[i32] =
Vec.default();` inside `impl Default for Wrap`, plus the same line in a
plain fn):

```
DBG cand fn=default owner=Vec node=0x768cedae0 gparams=0 ret=Self    home=…/std/collections/lib.rho
DBG assoc-lane fn=default cands=1 want=Vec[i32] cur_fn=default cur_gparams=0
DBG assoc-ret fn=default ret=Self
  → error: let 'v2' is annotated 'Vec[i32]' but the initializer has type 'Self'
DBG cand fn=default owner=Vec node=0x768cedae0 gparams=1 ret=Vec[T]  home=…/std/collections/lib.rho
DBG assoc-lane fn=default cands=1 want=Vec[i32] cur_fn=build_one cur_gparams=0
DBG pick fn=default owner=Vec gparams=1 generic_ctx=0 bound=0 want=Vec[i32] ret_kind=18(TY_APP)
DBG assoc-ret fn=default ret=Vec[i32]
  → ok
```

**The same node** (`0x768cedae0`, std's `Vec.default` member) is seen
**ungrafted (`gparams=0`, raw `Self` ret)** during the consumer's
impl-body pass and **grafted (`gparams=1`, `Vec[T]` ret)** moments
later during the consumer's fn-body pass. Mechanism:

1. boot's global pass order — `boot/src/check.c`, end of `check_all`:
   ```c
   for (usize i = 0; i < npass; i++) check_impl_bodies(ck, pass_mods[i]);
   for (usize i = 0; i < npass; i++) check_module_bodies(ck, pass_mods[i]);
   ```
   The root (consumer) module is first in `g->modules`, so the
   consumer's *impl bodies* are checked before std's `check_impl_bodies`
   has run — and that pass (`check.c` ~1035-1175) is what grafts the
   impl's `[T]` into the member's `gparams` and pins `Self` → `Vec[T]`
   onto the node.
2. boot's §25 want lane — `boot/src/check_stmt.c`, `pick_overload`
   (~lines 236-276, "a self-less associated ctor takes its instance
   from the CONSUMER's want") is gated on
   `ALEN(hit->fn->u.fn.gparams)`; with the graft not yet applied it
   sees `gparams==0`, never enters the generic branch, and the
   associated-call lane returns the **raw `SelfT` ret** unchanged.
3. The self-hosted twin does not have the ordering hazard: its lane
   (`libs/compiler/check/lib.rho:4430-4467`) keys the instance off the
   **struct decl's** gparams (`ts.decl.gparams.len()` — static
   information), then returns the want instance outright (`return w`),
   so it fires regardless of member-node pass state. That is exactly
   why `rho-self` accepts and runs the debt fixture.

The generic-fn facet (last table row) is the same lane seen from
another angle: with `generic_ctx` true the want lane is skipped by
design ("the clone's re-check binds concrete types"), boot's template
check then mismatches the impl's tvar against the fn's tvar
(`'Vec[T]' does not match 'Vec[T]'`), and the self-hosted checker —
which tolerates it — stops at its lowerer, which cannot yet lower
`default$T` (a monomorphization feature neither compiler has: "this
element kind rides a later wave"). Follow-up scope, not this debt.

## 4. What this run changed (unified diffs)

**No file under `std/` or `libs/compiler`'s existing surface was
modified** — that is the finding, not an omission: the std impl exists
and the self-hosted checker is already correct. Two fixture files were
ADDED under `libs/compiler/` (the zz_* scratch namespace the tree
already uses for driver-adjacent rho files); both are at `rho fmt`
fixpoint (§5).

```diff
--- /dev/null
+++ b/libs/compiler/zz_vecdef.rho
@@ -0,0 +1,34 @@
+// The standing debt's exact shape: a struct with a Vec[T] field
+// carrying a Default impl (type-system §25, W.0.3.0a's constructor
+// surface). The impl body names Vec.default() — the self-less
+// associated ctor — at a concrete consumer type.
+//
+// STATUS (2026-10-27, /tmp/ag_vec investigation):
+//   * rho-self (the self-hosted compiler): checks, compiles, runs
+//     — prints "len=0", exit 0.
+//   * rho (boot): REFUSES —
+//       zz_vecdef.rho:26:26: error: field 'items' is 'Vec[i32]' but
+//       the initializer has type 'Self'
+//     (the annotated-let form refuses identically: "let 'v' is
+//     annotated 'Vec[i32]' but the initializer has type 'Self'").
+//     Root cause: boot checks every module's impl bodies before
+//     std's impl pass grafts [T] into Vec.default's gparams, so
+//     pick_overload's §25 want lane (check_stmt.c, the
+//     "self-less associated ctor takes its instance from the
+//     consumer's want" branch) sees gparams==0 and never fires;
+//     the raw SelfT ret escapes. See /tmp/ag_vec/REPORT.md.
+use std.collections.Vec;
+struct Wrap {
+  items: Vec[i32],
+}
+impl Default for Wrap {
+  fn default() -> Self {
+    return Wrap { items: Vec.default() };
+  }
+}
+fn main() -> i32 {
+  let w = Wrap.default();
+  printf("len={}\n", w.items.len());
+  return 0;
+}
```

```diff
--- /dev/null
+++ b/libs/compiler/zz_vecdef_ok.rho
@@ -0,0 +1,23 @@
+// The workaround shape that BOTH compilers accept today: the same
+// Default-for-a-Vec-field impl, seeding the field through the
+// arg-inferred free constructor vec_of (T comes from the typed
+// make() argument — no consumer-want lane involved). This is what
+// boot users write until the §25 associated-ctor want lane is
+// fixed for trait-impl member bodies (see zz_vecdef.rho).
+use std.collections.Vec;
+use std.collections.vec_of;
+struct Wrap {
+  items: Vec[i32],
+}
+impl Default for Wrap {
+  fn default() -> Self {
+    return Wrap { items: vec_of(make([]i32, 0, 0)) };
+  }
+}
+fn main() -> i32 {
+  let w = Wrap.default();
+  printf("len={}\n", w.items.len());
+  return 0;
+}
```

## 5. Verification evidence

Fixture runs (final, after fmt fixpoint; `rho-self` = the self-hosted
compiler driven through boot's interpreter — each run takes a few
minutes interpreted):

```
$ cd /tmp/ag_vec && ./build/rho run libs/compiler/zz_vecdef_ok.rho
len=0                                exit 0     (boot, workaround shape)
$ ./build/rho run libs/compiler/zz_vecdef.rho
libs/compiler/zz_vecdef.rho:26:26: error: field 'items' is 'Vec[i32]' but the initializer has type 'Self'
                                     exit 1     (boot, debt shape — the gap, documented)
$ ./build/rho-self run libs/compiler/zz_vecdef.rho
len=0                                exit 0     (rho-self, debt shape — accepted and run)
$ ./build/rho-self run libs/compiler/zz_vecdef_ok.rho
len=0                                exit 0     (rho-self, workaround shape)
```

fmt fixpoint (idempotence re-check on both fixtures): `./build/rho fmt
<file> -o /tmp/v && diff /tmp/v <file>` → no diff, both files.

Selftest. The selftest is the boot binary's own suite but several rows
shell into the repo tree (`./build/rho build tests/canary/seed.rho`,
`tests/…` fixture walks, `tools/lsp_e2e.py`). In the minimal sandbox
(libs+std+build only) it reports `2242 passed, 20 failed` — the 20 are
exactly those tree rows (all spawn/512 or missing-file shapes),
**identically with and without my fixtures** (isolation run performed),
so they are environmental, not regressions. After copying `tests/` and
`tools/` into the sandbox (read-only copies; the main repo untouched),
with both fixtures in place under `libs/compiler/`:

```
$ cd /tmp/ag_vec && ./build/rho --selftest
selftest: 2267 passed, 0 failed
```

Main-repo cleanliness:

```
$ diff -r /Users/ning/Developer/play-rho/rho/std /tmp/ag_vec/std     → no differences
$ diff -rq /Users/ning/Developer/play-rho/rho/libs /tmp/ag_vec/libs  → only zz_vecdef.rho, zz_vecdef_ok.rho added
```

Sandbox hygiene: the instrumented boot copy (`boot_analysis/`,
`build_dbg/`) and all scratch probes (`zz_vecdef2..14.rho`) were
removed; a stale `build/selfcli.lock` that rode in with the `cp -r
build` (holder pid from another live session) was deleted once, before
the first rho-self use.

## 6. Follow-ups recommended (nothing below was applied to the main repo)

### 6.1 The boot fix (the debt's actual residue)

Either of these closes the trait-impl-member refusal; (b) is the
smaller diff and restores byte-parity with the self-hosted law:

- (a) **Pass-order fix** (structurally honest): split
  `check_impl_bodies` (`boot/src/check.c` ~1027) into a graft/pin pass
  and a body pass, and run the graft/pin pass for *all* modules before
  any module's impl bodies are checked — mirroring the self-hosted
  checker, which grafts and checks inside one per-decl loop whose
  dependency modules are already fully checked
  (`libs/compiler/check/lib.rho:9204-9213`).
- (b) **Lane fix** (minimal, mirrors the twin): in `pick_overload`'s
  want lane (`boot/src/check_stmt.c` ~248-268), when the hit's own
  `gparams` are empty but `hit->fn->u.fn.owner` names a generic
  struct, take the arity (and the instance stamp) from the owner's
  declared gparams — `ck_lookup_type(c, c->cur_mod, owner)->decl
  ->u.struct_.gparams` — exactly the self-hosted lane's own law
  (`check/lib.rho:4436` keys off `ts.decl.gparams`, which is why
  rho-self already works).

Whichever lands, the divergence battery (below) should ride the same
commit; the repo's protocol ("every commit carries its tests") expects
the row red-before/green-after against boot.

### 6.2 Proposed battery row (do NOT merge until the boot fix lands — it is red on boot today)

For `libs/compiler/battery_stmt.rho` (or the battery that owns §25
rows), following the existing `check.check_src` row shape:

```rho
// ---- §25 + W.0.3.0a: the associated ctor's want lane inside an impl body ----
// `Vec.default()` in a trait-impl member body: the instance-from-want
// law must hold there too. Boot once checked impl bodies before std's
// graft pinned Vec.default's [T], and the raw SelfT ret escaped:
// "field 'items' is 'Vec[i32]' but the initializer has type 'Self'".
test "a self-less generic associated ctor binds from want inside an impl body" {
  match check.check_src("use std.collections.Vec; struct Wrap { items: Vec[i32], } impl Default for Wrap { fn default() -> Self { return Wrap { items: Vec.default() }; } } fn main() -> i32 { let w = Wrap.default(); return w.items.len() as i32; }") {
    Result.Ok(ck) => {},
    Result.Err(e) => {
      assert(false);
    },
  }
}
```

(If `check_src`'s pseudo-module graph is deemed the wrong harness for a
std-importing row, the same body rides a `rho test` fixture file under
`tests/lang/` with `// exit: 0` / `// out: len=0` pins — the row text
above is the checker-side shape.)

### 6.3 The instrumentation used (reproduce the trace on a private copy)

The trace in §3 came from a sandbox-only copy of `boot/` with two
`getenv("RHO_DBG_PICK")`-gated `fprintf` blocks added: one in
`pick_overload` after the `bound` loop (printing fn/owner/gparams/
generic_ctx/bound/want/ret kind), one around the associated-call lane
in `ck_call` (printing candidates and the picked ret), plus one in
`ck_method_candidates` (printing each candidate's node pointer,
gparams, ret, home). Build:
`clang -std=c11 -O1 -w -I boot_analysis/include -o build_dbg/rho boot_analysis/src/*.c`
and run with `RHO_DBG_PICK=1`.

### 6.4 Second-wave residue (separate from this debt; affects BOTH compilers)

A generic fn body that calls `Vec.default()` at a `Vec[T]`-shaped want
is unusable in both compilers today (boot: tvar-identity refusal at
check; self-hosted: `lower ./std/collections/lib.rho.default$T:
lowering: this element kind rides a later wave`). That is the
monomorphization follow-up the lowerer message names — worth its own
row in the phase file rather than being folded into this debt.

### 6.5 Housekeeping note

The debt text "Default impl for Vec[T] still missing" should be retired
in favor of the precise residue: "boot: the §25 associated-ctor
want-lane (Vec.default()) mis-resolves inside trait-impl member bodies
(pass-order: consumer impl bodies check before std's graft/pin);
rho-self already conforms — divergence row + battery row proposed."
