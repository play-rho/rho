// kernel.c — the reclaiming allocator, rc/weak glue, panic, printers
// as wasm functions (B6.2 core). Built through a small instruction
// builder; the block-header law: [rc][wrc][walker_id][size] then data.
//
// Reclamation: k_release decrements rc; at 0 the block is dead — if
// wrc is also 0 it goes on its size class's free list and is ZEROED
// on reuse (the fresh-zero law of spec §1.3). weak views count wrc
// the same way; the last view's release lets a dead block die.

#include "kernel_i.h"
#include "diag.h"

KernelIds k_ids;
usize k_dropped;   // instructions lost to the KMAX cap (must stay 0)

// ---- builder -----------------------------------------------------------------------

void k(KFn *f, WOp op, u64 imm) {
    if (f->n >= KMAX) { k_dropped++; return; }
    memset(&f->code[f->n], 0, sizeof(WInstr));
    f->code[f->n].op = op;
    f->code[f->n].imm = imm;
    f->n++;
}

void k_v(KFn *f, WOp op) {   // void-block control instruction
    if (f->n >= KMAX) return;
    memset(&f->code[f->n], 0, sizeof(WInstr));
    f->code[f->n].op = op;
    f->code[f->n].bt_void = true;
    f->n++;
}

// typed-if: both branches produce a bt value
void k_t(KFn *f, WOp op, ValType bt) {
    if (f->n >= KMAX) return;
    memset(&f->code[f->n], 0, sizeof(WInstr));
    f->code[f->n].op = op;
    f->code[f->n].bt = bt;
    f->n++;
}

// block { loop { ... br_if 1 exits the loop ... br 0 } } — a bare
// loop's br_if 1 would target the FUNCTION label and skip the rest
#define K_BLOCK_LOOP(f) do { k_v(f, OP_BLOCK); k_v(f, OP_LOOP); } while (0)
#define K_END_BLOCK_LOOP(f) do { k(f, OP_END, 0); k(f, OP_END, 0); } while (0)

// memory[addr] <- value (i32): addr then value are on the stack
#define K_MEM_STORE() k(f, OP_I32_STORE, 0)
#define K_MEM_LOAD()  k(f, OP_I32_LOAD, 0)
#define K_GC(idx)     k(f, OP_GLOBAL_GET, idx)

u32 k_emit(WModule *m, KFn *f, const char *name) {
    k(f, OP_END, 0);
    WType t;
    memset(&t, 0, sizeof t);
    ValType *ps = NULL, *rs = NULL;
    for (usize i = 0; i < f->nparams; i++) {
        ValType v = f->params[i];
        APUSH(ps, v);
    }
    for (usize i = 0; i < f->nresults; i++) {
        ValType v = f->results[i];
        APUSH(rs, v);
    }
    t.params = ps;
    t.results = rs;
    APUSH(m->types, t);
    WFunc wf;
    memset(&wf, 0, sizeof wf);
    wf.typeidx = ALEN(m->types) - 1;
    wf.name = name;
    wf.idx = (u32)ALEN(m->imports) + (u32)ALEN(m->funcs);   // imports precede
    for (usize i = 0; i < f->nlocals; i++) {
        ValType v = f->locals[i];
        APUSH(wf.locals, v);
    }
    for (usize i = 0; i < f->n; i++) {
        WInstr w = f->code[i];
        APUSH(wf.code, w);
    }
    APUSH(m->funcs, wf);
    return wf.idx;
}

// ---- the size classes ----------------------------------------------------------------

// THE CLASS LADDER (session 57): the geometric climb to 2 MiB —
// the old table stopped at 2048 and every block past 2 KiB
// bypassed the free lists (over-class frees leak, each realloc
// bumps fresh); the self build's churn passed the 4 GiB wasm32
// ceiling while its live set sat at ~0.6 GiB. Same-class growth
// ladders (Vec doublings, builder buffers) now recycle each
// other's deaths instead of piling onto the bump.
static const u32 K_CLASSES[K_NCLASS] = {
    16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024,
    1536, 2048,
    3072, 4096, 6144, 8192, 12288, 16384, 24576, 32768, 49152,
    65536,
    98304, 131072, 196608, 262144, 393216, 524288, 786432,
    1048576, 1572864, 2097152,
};

// class = class_of(size) = first class >= size + header, else K_NCLASS (bump)

// W.0.2.3h h4 (§27-8): the allocator's spin lock, threads profile
// only. Acquire: cas the lock word 0 -> 1 (the cmpxchg's OLD value
// is 0 exactly when this thread won); the plain profile never
// emits a byte of it (the canary law)
static void k_thr_lock(KFn *f) {
    k_v(f, OP_BLOCK);
    k_v(f, OP_LOOP);
    k(f, OP_I32_CONST, K_THR_LOCK);
    k(f, OP_I32_CONST, 0);
    k(f, OP_I32_CONST, 1);
    k(f, OP_ATOMIC, 0x48);   // i32.atomic.rmw.cmpxchg: old pushed
    k(f, OP_I32_EQZ, 0);
    k(f, OP_BR_IF, 1);       // acquired: exit the block
    k(f, OP_BR, 0);          // lost: spin
    k(f, OP_END, 0);
    k(f, OP_END, 0);
}
// the unlock: a release store back to 0
static void k_thr_unlock(KFn *f) {
    k(f, OP_I32_CONST, K_THR_LOCK);
    k(f, OP_I32_CONST, 0);
    k(f, OP_ATOMIC, 0x17);   // i32.atomic.store
}

static void build_class_of(KFn *f) {
    (void)0;
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;   // 1: class index, 2: best
    f->locals[0] = VT_I32;
    f->locals[1] = VT_I32;
    // local1 = 0 (class idx); local2 = -1 (none)
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 1);
    k(f, OP_I32_CONST, (u64)(u32)(i32)-1); k(f, OP_LOCAL_SET, 2);
    // loop over classes (inside the block: br 0 exits, br 1 continues)
    k_v(f, OP_LOOP);
    k_v(f, OP_BLOCK);
    // if idx == NCLASS break
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, K_NCLASS);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 0);
    // if class[idx] >= size + 16 { best = idx; break }  (the table
    // entries are u32: the address scales by 4 — a B6.2 bug where
    // idx*2 read half-word garbage and every alloc took class 1)
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);   // &classes[idx]
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, K_HDR_BYTES);
    k(f, OP_I32_ADD, 0);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_SET, 2);
    k(f, OP_BR, 1);   // exit the BLOCK (if label is 0, block is 1)
    k(f, OP_END, 0);   // if
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);   // block
    k(f, OP_END, 0);   // loop
    k(f, OP_LOCAL_GET, 2);
}

// The classes table and heap state live in a data segment.
static u8 k_state[8192];   // covers the pool base at 8192

static void put_u32(u32 off, u32 v) {
    memcpy(k_state + off, &v, 4);
}

static void put_str(u32 off, const char *s) {
    usize n = strlen(s);
    memcpy(k_state + off, s, n);
    k_state[off + n] = 0;
}

// The defined OOM tail: the message parks at the panic buffer's
// tail (1248) as immediate stores — the panic line copy never
// reaches it ("out of memory", 13 bytes).
static void k_oom(KFn *f, u32 panic_fn) {
    static const char oom[] = "out of memory";
    for (int i = 0; i < 13; i++) {
        k(f, OP_I32_CONST, 1248 + i);
        k(f, OP_I32_CONST, (u64)(u8)oom[i]);
        k(f, OP_I32_STORE8, 0);
    }
    k(f, OP_I32_CONST, 1248); k(f, OP_I32_CONST, 13);
    k(f, OP_CALL, panic_fn); k(f, OP_UNREACHABLE, 0);
}

// ---- alloc: k_alloc(size) -> ptr -------------------------------------------------------
//
// locals: 1 class idx, 2 ptr, 3 need, 4 class size, 5 delta pages
//
// THE UNSIGNED HEAP LAW (session 57): wasm memory addresses are
// u32 by spec — the heap lawfully spans [0, 4 GiB) — but every
// ADDRESS-ORDER compare inside must be UNSIGNED: with signed
// compares a bump past 2^31 flips `need` negative, the grow is
// skipped, and the handed-out block writes one-past-the-end (an
// OOB trap on every host engine, not the defined panic; the
// child-scale self build died exactly there on both roads). One
// guard rides the entry: a single block at or past 0x7FFF0000
// refuses — the header's size@12 word and the class math are
// i32-sized, so no single block may cross 2^31 (the total heap
// may; the block may not).
static void build_alloc(KFn *f, KCtx ctx, bool thr) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 6;
    for (int i = 0; i < 6; i++) f->locals[i] = VT_I32;

    // W.0.2.3h h4 (§27-8): the whole body mutates allocator state
    // (class heads, the bump, the end word) — it rides the lock;
    // the OOM panics never return (no unlock rides them)
    if (thr) k_thr_lock(f);

    // a single block past 2^31 - 64 KiB cannot be described by
    // the i32 header words — the defined OOM panic, up front
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, (u32)0x7FFF0000);
    k(f, OP_I32_GE_U, 0);
    k_v(f, OP_IF);
    k_oom(f, ctx.panic);
    k(f, OP_END, 0);

    // class = class_of(size)
    k(f, OP_LOCAL_GET, 0); k(f, OP_CALL, ctx.class_of);
    k(f, OP_LOCAL_SET, 1);
    // csize = class >= 0 ? classes[class] : 0
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 0); k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0); K_MEM_LOAD();
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 4);
    k(f, OP_END, 0);

    // if class >= 0 { ptr = heads[class]; if ptr != 0 { pop; zero;
    // return ptr } } — THE TOMBSTONE LAW (the mac lane's port, the
    // ladder's own seal): the entry is VERIFIED before it hands
    // memory out — mem[ptr+8] must carry the push's tombstone. A
    // forged or mid-block entry (a stale payload word the rc
    // family's DANGLING releases can free inside a live block's
    // span — the mac lane's channel twin forced the law) fails
    // here: its link (the rc seat on this road — itself a foreign
    // word for a forged entry) advances the head through the
    // RANGE GUARD (0 or a block address inside [pool_top, end))
    // and the walk falls to the bump lane — the ladder self-heals
    // at the next consult, no retry loop needed (the one-shot
    // advance is this road's own shape)
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 0); k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, K_OFF_HEADS); k(f, OP_I32_ADD, 0); K_MEM_LOAD();
    k(f, OP_LOCAL_TEE, 2);
    k_v(f, OP_IF);
    // the seal test: mem[ptr+8] == 0x7E12D00D
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD();
    k(f, OP_I32_CONST, (u64)(u32)2116556557);
    k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    // VALID: the guarded head advance — heads[class] =
    // (link >=u pool_top && link <u end) ? link : 0 (local 5 is
    // the link scratch; its grow-path use re-writes it first)
    k(f, OP_LOCAL_GET, 2); K_MEM_LOAD(); k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, K_OFF_HEADS); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_GE_U, 0);
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_I32_CONST, K_OFF_END); K_MEM_LOAD();
    k(f, OP_I32_LT_U, 0);
    k(f, OP_I32_AND, 0);
    k(f, OP_SELECT, 0);
    K_MEM_STORE();
    // zero the data area [ptr+16, ptr+csize); the header keeps its
    // size (word 3) for the next death; counts read zero again
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 4); k(f, OP_I32_SUB, 0); k(f, OP_LOCAL_SET, 3);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 3);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, K_HDR_BYTES); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_GE_U, 0);   // unsigned: the reused block may live past 2^31
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 0); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 4); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // rc, wrc read zero; vt@8 = the zero-record (§1.6: a recycled
    // block must never carry its previous life's record pointer)
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 0); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, K_VT_BASE); K_MEM_STORE();
    if (thr) k_thr_unlock(f);
    k(f, OP_LOCAL_GET, 2); k(f, OP_RETURN, 0);
    k(f, OP_ELSE, 0);
    // FORGED: the entry dies — the same guarded advance empties
    // or advances the head, and the walk falls to the bump lane
    // (the caller's lock still holds; the bump path rides under
    // it, as the entry's own law)
    k(f, OP_LOCAL_GET, 2); K_MEM_LOAD(); k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, K_OFF_HEADS); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_GE_U, 0);
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_I32_CONST, K_OFF_END); K_MEM_LOAD();
    k(f, OP_I32_LT_U, 0);
    k(f, OP_I32_AND, 0);
    k(f, OP_SELECT, 0);
    K_MEM_STORE();
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);

    // bump path: ptr = bump
    k(f, OP_I32_CONST, K_OFF_BUMP); K_MEM_LOAD(); k(f, OP_LOCAL_SET, 2);
    // need = csize != 0 ? ptr + csize : (ptr + size + hdr + 7) & ~3
    k(f, OP_LOCAL_GET, 4);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, K_HDR_BYTES + 7); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, (u64)(u32)(i32)-4); k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_END, 0);

    // a wrapped request (need below the bump pointer) cannot fit
    // the i32 heap — the defined OOM panic, never a wild write (a
    // size past 2 GiB goes negative as i32 and used to hand out a
    // block inside the live heap)
    k(f, OP_LOCAL_GET, 3);
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I32_LT_U, 0);
    k_v(f, OP_IF);
    k_oom(f, ctx.panic);
    k(f, OP_END, 0);

    // if need > end: grow by ceil((need-end)/65536) pages; -1 -> panic
    k(f, OP_LOCAL_GET, 3);
    k(f, OP_I32_CONST, K_OFF_END); K_MEM_LOAD();
    k(f, OP_I32_GT_U, 0);    // unsigned: need may lawfully sit past 2^31
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 3);
    k(f, OP_I32_CONST, K_OFF_END); K_MEM_LOAD();
    k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 65535); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 16); k(f, OP_I32_SHR_U, 0);   // the gap as u32 pages
    k(f, OP_MEMORY_GROW, 0);
    k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    k_oom(f, ctx.panic);
    k(f, OP_END, 0);
    k(f, OP_I32_CONST, K_OFF_END);
    k(f, OP_MEMORY_SIZE, 0); k(f, OP_I32_CONST, 16); k(f, OP_I32_SHL, 0);
    K_MEM_STORE();
    k(f, OP_END, 0);

    // bump = need; header size = need - ptr (total block bytes);
    // vt@8 = the zero-record (fresh bump memory reads 0 — an
    // invalid record offset; every stamp site overwrites after)
    k(f, OP_I32_CONST, K_OFF_BUMP); k(f, OP_LOCAL_GET, 3); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_SUB, 0);
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, K_VT_BASE); K_MEM_STORE();
    if (thr) k_thr_unlock(f);
    k(f, OP_LOCAL_GET, 2);
}

// ---- rc/weak glue -----------------------------------------------------------------------

// retain(p) -> p: the count bumps and the reference flows on
// (expressions thread the +1 through the call)
static void build_retain(KFn *f) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 1;
    f->locals[0] = VT_I32;
    // pool pointers carry no header: retain is a no-op (literals are
    // immortal — data segments re-apply per run, never freed)
    k(f, OP_LOCAL_GET, 0);
    // the literal/pool boundary rides the state word (defect 78)
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_LT_U, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // mem[p] += 1; return p
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); K_MEM_LOAD(); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 0);
}

// the death tail one release owns when its decrement reaches 0:
// the drop-walker dispatch (§1.6), the wrc linger check (§1.1) and
// the free-list push. Shared by the plain and the atomic release
// (W.0.2.3h h4) — the counting lane differs, the death path is
// one law. Local 1 is the scratch (as in both callers).
static void build_release_death_tail(KFn *f, KCtx ctx, bool thr) {
    // drop walker through the vtable record (§1.6): vt@8 is the
    // record's data offset; the drop seat (record + 8) holds the
    // walker's table index — 0 = no walker (record 0). The old
    // form dispatched on the header word itself; the ABI seats
    // now own it
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_LOCAL_SET, 1);
    if (ctx.nwalkers) {
        // THE DISPATCH BOUND (the tombstone law's read side): a
        // dead block's vt seat carries the TOMBSTONE (the push
        // stamps it below) — a dangling release on a freed block
        // must read "no walker", never load past the data
        // segment. The vt record is a data offset; the records
        // live below pool_top, so the range test (with the
        // vt != 0 law of §1.6) folds the tombstone AND every
        // wrapped offset into the skip lane
        k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 0); k(f, OP_I32_NE, 0);
        k(f, OP_LOCAL_GET, 1);
        k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
        k(f, OP_I32_LT_U, 0);
        k(f, OP_I32_AND, 0);
        k_v(f, OP_IF);
        // drop = mem[vt + 8]
        k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
        K_MEM_LOAD(); k(f, OP_LOCAL_SET, 1);
        k(f, OP_LOCAL_GET, 1);
        k_v(f, OP_IF);
        k(f, OP_LOCAL_GET, 0);
        k(f, OP_LOCAL_GET, 1);
        k(f, OP_CALL_INDIRECT, ctx.walker_type);
        k(f, OP_END, 0);
        k(f, OP_END, 0);
    }
    // if wrc == 0: free-list push (else the block lingers for weak
    // observation — its fields are already dead above)
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD();
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // class = class_of(mem[p+12] - 16); if class == -1 return (leak
    // guard: over-class blocks die with the program)
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, K_HDR_BYTES); k(f, OP_I32_SUB, 0);
    k(f, OP_CALL, ctx.class_of);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, (u64)(u32)(i32)-1);
    k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // mem[p] = heads[class]; heads[class] = p — the free-list push
    // is allocator state: it rides the lock (the WALKER above ran
    // outside it — a nested release would self-deadlock inside).
    // THE TOMBSTONE (the mac lane's law, the port): the vt seat
    // carries the seal 0x7E12D00D — stamped ONLY here, at a legal
    // push, verified at k.alloc's pop; the dispatch bound above
    // reads it as "no walker" on a dangling release (the rc seat
    // holds the list's link on this road — a dangling retain or
    // release bends the LINK, and the pop's range guard is the
    // healing side)
    if (thr) k_thr_lock(f);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, (u64)(u32)2116556557); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, K_OFF_HEADS); k(f, OP_I32_ADD, 0); K_MEM_LOAD();
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, K_OFF_HEADS); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0);
    K_MEM_STORE();
    if (thr) k_thr_unlock(f);
}

// release(p): rc--; at 0: walk drops (walker dispatch lands with the
// emitters), then if wrc == 0 push to the free list — the dead block
// stays in place while wrc > 0 (§1.1).
static void build_release(KFn *f, KCtx ctx, bool thr) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;
    f->locals[1] = VT_I32;
    // pool pointers carry no header: release is a no-op
    k(f, OP_LOCAL_GET, 0);
    // the literal/pool boundary rides the state word (defect 78)
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_LT_U, 0);
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // rc = mem[p] - 1; mem[p] = rc
    k(f, OP_LOCAL_GET, 0); K_MEM_LOAD(); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_SUB, 0); k(f, OP_LOCAL_SET, 1);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1); K_MEM_STORE();
    // if rc != 0 return
    k(f, OP_LOCAL_GET, 1);
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    build_release_death_tail(f, ctx, thr);
}

// release_dead(p): the death tail ALONE — the caller (the emitter's
// inline fast path, the P3-compiled fold) owns the boundary test and
// the decrement, and calls here only when its count reached 0. Same
// scratch contract as both release forms (local 1), same lock law
// in the tail. k.release itself stays whole: the kernel-internal
// callers (srelease's death branch, the buffer twins) keep paying
// one call for the whole op, where the call was never the cost.
static void build_release_dead(KFn *f, KCtx ctx, bool thr) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;
    f->locals[1] = VT_I32;
    build_release_death_tail(f, ctx, thr);
}

// W.0.2.3h h4 (§27-1): the Shared[T] cell's counting twins. Every
// retain/release the counting law inserts on a Shared value is an
// atomic RMW (spec §1.4's shared amendment) — the insertion stays
// mechanical, only the count lane changes. Installed under the
// threads profile ONLY: an uncalled atomic fn would still fail
// -W no-threads validation (D19).
// atain(p) -> p: mem[p] atomically += 1, the reference flows on
static void build_atain(KFn *f) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 1;
    f->locals[0] = VT_I32;
    // pool pointers carry no header: retain is a no-op (the cell
    // is always a heap block, but the guard is the counting law's
    // own shape — one boundary check, defect 78's state word)
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_LT_U, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // mem[p] atomically += 1 (rmw32.add); return p
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, 1);
    k(f, OP_ATOMIC, 0x1E);   // i32.atomic.rmw.add, offset 0 (the rc)
    k(f, OP_DROP, 0);
    k(f, OP_LOCAL_GET, 0);
}

// atrelease(p): the atomic decrement; the RMW's OLD value drives
// the death check (old == 1 means the new count is exactly 0 —
// one thread owns the death path), then the shared death tail
static void build_atrelease(KFn *f, KCtx ctx, bool thr) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;
    f->locals[1] = VT_I32;
    // pool pointers carry no header: release is a no-op
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_LT_U, 0);
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // old = rmw32.sub(mem[p], 1); if old != 1 return (old == 1 is
    // the count landing at exactly 0)
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, 1);
    k(f, OP_ATOMIC, 0x25);   // i32.atomic.rmw.sub, offset 0 (the rc)
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_I32_CONST, 1);
    k(f, OP_I32_NE, 0);
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    build_release_death_tail(f, ctx, thr);
}

static void build_wretain(KFn *f) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;   // preserves its argument (the read's lane)
    f->results[0] = VT_I32;
    f->n = 0;
    // W.weak cut 2a — THE ZERO-SAFETY LAW: the null view (0) and
    // pool pointers carry no wrc; retain is a no-op (release's own
    // pool guard is the same boundary — p flows on as the result)
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_LT_U, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 0);
}

// weak_get(p) -> (tag, ref): None once the object died (rc <= 0 —
// masked death, the block stays pinned while wrc > 0; the <= reads
// the §24 sentinel as dead: a dying object is dead to weak views
// for the duration of its own drop). Some is a PEEK under the wrc
// pin — NO retain here: the consumer's keep owns it (type-system
// §9), and the one binding consumer (match) seats the keep at its
// scrutinee (emit_match). The retain-on-peek form leaked the +1
// at every tag-only consumer (the `w.get() != Option.None` shape)
// — the object could never die past the probe; found by
// W.0.2.3h's Shared corpus (the exact-count death oracle).
static void build_weak_get(KFn *f, u32 retain_fn) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 2;
    f->results[0] = VT_I32;
    f->results[1] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;
    f->locals[1] = VT_I32;
    // W.weak cut 2a — THE ZERO-SAFETY LAW: the null view (0) and
    // pool pointers answer None before any load (address 0 is the
    // header region — the null view must never read through)
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_LT_U, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 0);      // None
    k(f, OP_I32_CONST, 0);      // the None lane
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 0);
    K_MEM_LOAD();               // rc at +0
    k(f, OP_LOCAL_SET, 1);      // keep the loaded rc
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_I32_CONST, 0);
    k(f, OP_I32_GT_S, 0);       // alive iff rc > 0
    k(f, OP_LOCAL_SET, 2);
    // THE OWNERSHIP LAW: Some RETAINS (the peeked Option owns its
    // +1; every consumer's value death releases it). The ref
    // lane: 0 under None (a nonzero lane resurrected the dead —
    // the linger law); retain preserves its argument
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_LOCAL_GET, 2);      // the tag result lane
    k_t(f, OP_IF, VT_I32);      // the ref lane: alive ? retain(p) : 0
    k(f, OP_LOCAL_GET, 0);      // (local 2 is the ALIVE cond — the
    k(f, OP_CALL, retain_fn);   // arms ride its polarity; the None
    k(f, OP_ELSE, 0);           // lane stays 0, never resurrecting)
    k(f, OP_I32_CONST, 0);
    k(f, OP_END, 0);
}

// wrelease(p): wrc--; when wrc reaches 0 and rc is already 0 the
// block finally dies onto its free list (§1.1: the last view's
// release lets a dead block die).
static void build_wrelease(KFn *f, KCtx ctx) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;
    f->locals[1] = VT_I32;
    // W.weak cut 2a — THE ZERO-SAFETY LAW: the null view (0) and
    // pool pointers carry no wrc; release is a no-op
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_LT_U, 0);
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 1); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 1);
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // wrc == 0: if rc > 0 the block is dead but pinned
    k(f, OP_LOCAL_GET, 0); K_MEM_LOAD();
    k(f, OP_I32_CONST, 0); k(f, OP_I32_GT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // both counts at 0 — free-list push (same tail as release)
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, K_HDR_BYTES); k(f, OP_I32_SUB, 0);
    k(f, OP_CALL, ctx.class_of);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, (u64)(u32)(i32)-1);
    k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // THE TOMBSTONE (the death tail's own law — the linger path
    // owns its push here, so it owns the seal too): mem[p+8] =
    // 0x7E12D00D, the stamp k.alloc's pop verifies
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, (u64)(u32)2116556557); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, K_OFF_HEADS); k(f, OP_I32_ADD, 0); K_MEM_LOAD();
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, K_OFF_HEADS); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0);
    K_MEM_STORE();
}

// ---- panic: one stderr line, exit 101 ---------------------------------------------------

static void build_panic(KFn *f, KCtx ctx) {
    f->nparams = 2;   // (msg_ptr, msg_len)
    f->params[0] = VT_I32;
    f->params[1] = VT_I32;
    f->n = 0;
    f->nlocals = 4;
    for (int i = 0; i < 4; i++) f->locals[i] = VT_I32;
    // build the line at the panic buffer (1024): "panic: " + msg + "\n"
    // local1 = cursor; the prefix is immediate stores — the number
    // text buffer at 1280 must never be a panic dependency
    k(f, OP_I32_CONST, 1024); k(f, OP_LOCAL_SET, 2);
    k(f, OP_I32_CONST, 1024); k(f, OP_I32_CONST, 'p'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1025); k(f, OP_I32_CONST, 'a'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1026); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1027); k(f, OP_I32_CONST, 'i'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1028); k(f, OP_I32_CONST, 'c'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1029); k(f, OP_I32_CONST, ':'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1030); k(f, OP_I32_CONST, ' '); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1024 + 7); k(f, OP_LOCAL_SET, 2);
    // msg bytes
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_SET, 3);
    k_v(f, OP_LOOP);
    k_v(f, OP_BLOCK);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // newline
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 10); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 2);
    // iovec at 1792: ptr=1024 len=cursor-1024
    k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1024); k(f, OP_I32_STORE, 0);
    k(f, OP_I32_CONST, 1796);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1024); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_STORE, 0);
    // fd_write(2, 1792, 1, 1800); drop; proc_exit(101)
    k(f, OP_I32_CONST, 2); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
    k(f, OP_I32_CONST, 101); k(f, OP_CALL, ctx.proc_exit);
    k(f, OP_UNREACHABLE, 0);
}

// ---- decimal printer -------------------------------------------------------------------

// print_i64(fd, v): signed decimal text of v into the number buffer,
// then one fd_write. Total on MIN: after the (wrapping) negation MIN
// stays negative, and the digit loop works on the negative value —
// digits come out as |v % 10| while v /= 10 truncates toward zero.
static void build_print_i64(KFn *f, KCtx ctx, bool sprint) {
    (void)ctx;
    f->nparams = 2;
    f->params[0] = VT_I32;   // fd (unused in sprint mode)
    f->params[1] = VT_I64;   // v
    f->nresults = sprint ? 2 : 0;
    if (sprint) {
        f->results[0] = VT_I32;
        f->results[1] = VT_I32;
    }
    f->n = 0;
    f->nlocals = 5;
    f->locals[0] = VT_I64;   // local 2: v (stays <= 0 once negated)
    f->locals[1] = VT_I32;   // local 3: neg flag
    f->locals[2] = VT_I64;   // local 4: cursor
    f->locals[3] = VT_I64;   // local 5: digit
    f->locals[4] = VT_I64;   // local 6: start
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_SET, 2);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 3);
    k(f, OP_I64_CONST, 1280 + 20); k(f, OP_LOCAL_SET, 4);
    // if v < 0: neg = 1; v = 0 - v
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 3);
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_GET, 2); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_END, 0);
    // do { d = |v % 10|; v /= 10; buf[--cursor] = '0'+d } while (v)
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 10); k(f, OP_I64_REM_S, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_GET, 5); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 10); k(f, OP_I64_DIV_S, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_NE, 0);
    k(f, OP_BR_IF, 0);
    k(f, OP_END, 0);
    // if neg: buf[--cursor] = '-'
    k(f, OP_LOCAL_GET, 3);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 45); k(f, OP_I32_STORE8, 0);
    k(f, OP_END, 0);
    // iovec at 1792 = (cursor, 1300-cursor); one write — or the
    // sprint form returns the scratch (ptr, len) pair
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_SET, 6);
    if (sprint) {
        k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
        k(f, OP_I32_CONST, 1280 + 20);
        k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
        k(f, OP_I32_SUB, 0);
        return;
    }
    k(f, OP_I32_CONST, 1792);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_I32_CONST, 1796);
    k(f, OP_I32_CONST, 1280 + 20);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_SUB, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
}

// print_u64(fd, bits): unsigned decimal — the same loop over div_u.
static void build_print_u64(KFn *f, KCtx ctx, bool sprint) {
    (void)ctx;
    f->nparams = 2;
    f->params[0] = VT_I32;   // fd (unused in sprint mode)
    f->params[1] = VT_I64;
    f->nresults = sprint ? 2 : 0;
    if (sprint) {
        f->results[0] = VT_I32;
        f->results[1] = VT_I32;
    }
    f->n = 0;
    f->nlocals = 4;
    f->locals[0] = VT_I64;   // local 2: v
    f->locals[1] = VT_I64;   // local 3: cursor
    f->locals[2] = VT_I64;   // local 4: digit
    f->locals[3] = VT_I64;   // local 5: start
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_SET, 2);
    k(f, OP_I64_CONST, 1280 + 20); k(f, OP_LOCAL_SET, 3);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 10); k(f, OP_I64_REM_U, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 10); k(f, OP_I64_DIV_U, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_NE, 0);
    k(f, OP_BR_IF, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_SET, 5);
    if (sprint) {
        k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
        k(f, OP_I32_CONST, 1280 + 20);
        k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
        k(f, OP_I32_SUB, 0);
        return;
    }
    k(f, OP_I32_CONST, 1792);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_I32_CONST, 1796);
    k(f, OP_I32_CONST, 1280 + 20);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_SUB, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
}

// ---- string primitives ------------------------------------------------------------------

// k_strequal(a_ptr, a_len, b_ptr, b_len) -> i32: content equality.
static void build_strequal(KFn *f) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 4;
    for (int i = 0; i < 4; i++) f->locals[i] = VT_I32;
    // local4? indices: params 0-3; locals 4-7 (i, ca, cb)
    // (params ARE locals 0..3; extra locals 4,5)
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // 4: i
    f->locals[1] = VT_I32;   // 5: scratch
    // lengths differ -> 0
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3);
    k(f, OP_I32_NE, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // i = 0
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 4);
    // loop { block { if i >= len break; if a[i] != b[i] return 0; i++ ; continue } }
    k_v(f, OP_LOOP);
    k_v(f, OP_BLOCK);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 1);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_NE, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_I32_CONST, 1);
}

// ---- counted buffers (B7.3) ---------------------------------------------------------
//
// A string/slice VALUE is (data_ptr, len). Literal data lives in the
// pool (ptr < K_HEAP_BASE, immortal, header-less). Heap buffers
// carry the standard block header at data-24: rc@-24, wrc@-20,
// walker@-16, size@-12, len@-8, cap@-4. cat results allocate
// half-again headroom; the append writes in place when the block is
// heap-resident, rc==1 (unaliased by the counting law), and the tail
// fits the slack.

// k_buf_alloc(len, cap) -> data: a zeroed block of cap bytes, len
// and cap stamped, rc = 1 (the +1 the producing expression owns).
static void build_buf_alloc(KFn *f, KCtx ctx) {
    f->nparams = 2;
    f->params[0] = VT_I32;
    f->params[1] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 1;
    f->locals[0] = VT_I32;
    // base = alloc(24 + cap)
    k(f, OP_I32_CONST, 24);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_I32_ADD, 0);
    k(f, OP_CALL, ctx.alloc);
    k(f, OP_LOCAL_SET, 2);
    // rc = 1 (alloc zeroes; this block's +1 is the expression's)
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I32_CONST, 1);
    K_MEM_STORE();
    // vt@8 = the zero-record (§1.6): a recycled block carries its
    // previous life's stamp at +8, and a string/plain slice never
    // stamps — releasing it would dispatch the stale record's
    // drop seat through k.release's table hop (defect 78's
    // grandchild entry trap, carried forward)
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, K_VT_BASE); K_MEM_STORE();
    // len@16, cap@20 (size@12 is NOT written: the bump path's own
    // store — need - ptr, the TOTAL block bytes — is the classing
    // truth every death reads back as class_of(size-16), and the
    // reuse law keeps the word untouched for the block's next
    // death. The overwrite this replaced stored 24+cap, sixteen
    // under the truth: every freed slice block classed one rung
    // LOWER than its allocation, never to be handed to the same
    // shape again — a same-shape loop bumped fresh forever, 64
    // bytes a block, the pre-dyn-container find)
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 1); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I32_CONST, 24);
    k(f, OP_I32_ADD, 0);
}

// k_buf_fill(dst_data, dst_off, src_data, n): n bytes src -> dst+off.
// ---- W.R11: the raw-memory mechanism ---------------------------------------------------
//
// k_memcpy(dst, src, n) / k_memmove(dst, src, n) / k_memset(dst, byte, n):
// byte loops over the linear memory (n is a byte count; the
// unsafe window hands out payload addresses). memmove walks
// backward when dst > src so overlapping ranges copy intact.

static void build_memops(KFn *f, int op) {
    // op: 0 memcpy, 1 memmove, 2 memset
    f->nparams = 3;
    for (int i = 0; i < 3; i++) f->params[i] = VT_I32;
    f->nresults = 0;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // local3: i
    f->locals[1] = VT_I32;   // local4: unused (kept for shape parity)

    if (op == 1) {
        // memmove: overlap-safe — backward walk when dst > src,
        // forward otherwise; each direction is its own loop
        k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_GT_U, 0);
        k_v(f, OP_IF);
        // backward: i = n-1; while i >= 0 { copy; i-- }
        k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
        k(f, OP_LOCAL_SET, 3);
        k_v(f, OP_LOOP);
        k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 0); k(f, OP_I32_GE_S, 0);
        k_v(f, OP_IF);
        k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
        k(f, OP_I32_LOAD8_U, 0);
        k(f, OP_I32_STORE8, 0);
        k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
        k(f, OP_LOCAL_SET, 3);
        k(f, OP_BR, 1);
        k(f, OP_END, 0);
        k(f, OP_END, 0);
        k_v(f, OP_ELSE);
        // forward: i = 0; while i < n { copy; i++ }
        k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 3);
        k_v(f, OP_LOOP);
        k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_LT_S, 0);
        k_v(f, OP_IF);
        k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
        k(f, OP_I32_LOAD8_U, 0);
        k(f, OP_I32_STORE8, 0);
        k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_SET, 3);
        k(f, OP_BR, 1);
        k(f, OP_END, 0);
        k(f, OP_END, 0);
        k(f, OP_END, 0);
        return;
    }
    // forward byte loop (memcpy / memset / memmove-forward)
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 3);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    if (op == 2) {
        k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_GET, 1);
        k(f, OP_I32_STORE8, 0);
    } else {
        k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
        k(f, OP_I32_LOAD8_U, 0);
        k(f, OP_I32_STORE8, 0);
    }
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
}

// k_realloc(pb, old, new) -> pb': header-level compose — fresh
// alloc, byte copy of min(old, new), release of the old base.
static void build_realloc(KFn *f, KCtx ctx) {
    f->nparams = 3;
    for (int i = 0; i < 3; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // local3: q (new base)
    f->locals[1] = VT_I32;   // local4: n = min(old, new)
    // q = alloc(new)
    k(f, OP_LOCAL_GET, 2); k(f, OP_CALL, ctx.alloc);
    k(f, OP_LOCAL_SET, 3);
    // n = min(old, new)
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_SET, 4);
    k_v(f, OP_ELSE);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_SET, 4);
    k(f, OP_END, 0);
    // memcpy(q+16, pb+16, n)
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_CALL, ctx.memcpy);
    // release(pb); return q
    k(f, OP_LOCAL_GET, 0); k(f, OP_CALL, ctx.release);
    k(f, OP_LOCAL_GET, 3);
}

static void build_buf_fill(KFn *f) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 0;
    f->n = 0;
    f->nlocals = 1;
    f->locals[0] = VT_I32;   // local4: i
    // PERF (the fill's word lane): every string-append, builder cat,
    // slice copy and make fill rides this one body — the byte loop
    // was the measured term (the probe's word twin answered -16% on
    // the textparse wall, checksums identical). Eight bytes per
    // iteration over the i64 lane (align=0 hints — the addresses
    // are arbitrary by the block layout), then the byte tail; the
    // destination's offset folds once outside the loops.
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 0);
    k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_SET, 4);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_LE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I64_LOAD, 0);
    k(f, OP_I64_STORE, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
}

// k_strcat(a_data, a_len, b_data, b_len) -> data: a fresh counted
// block with half-again headroom.
static void build_strcat2(KFn *f, KCtx ctx) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // local4: d
    f->locals[1] = VT_I32;   // local5: len
    // len = alen + blen; cap = len + len/2 + 1 (parked first —
    // buf_alloc takes [len, cap])
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 2); k(f, OP_I32_DIV_S, 0);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_CALL, ctx.buf_alloc);
    k(f, OP_LOCAL_SET, 4);
    // fill(a at 0), fill(b at alen), return d
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_CALL, ctx.buf_fill);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 3);
    k(f, OP_CALL, ctx.buf_fill);
    k(f, OP_LOCAL_GET, 4);
}

// k_append(s_data, s_len, t_data, t_len) -> data: in place when the
// block is heap-resident, rc==1, and the tail fits the cap; a fresh
// headroom block otherwise. The caller releases the old block only
// when the returned pointer differs.
static void build_append(KFn *f, KCtx ctx) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    // if s >= HEAP && rc(s-24) == 1 && cap(s-4) >= s_len + t_len:
    // len = s_len + t_len; fill at s_len; return s
    k(f, OP_LOCAL_GET, 0);
    // the literal/pool boundary rides the state word (defect 78)
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_GE_U, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    // len@-8 = s_len + t_len
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 3);
    k(f, OP_CALL, ctx.buf_fill);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // fresh with headroom
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 3);
    k(f, OP_CALL, ctx.strcat2);
}

// k_append_ch(s_data, s_len, ch, n) -> data: the fill twin of
// append — n copies of the byte ch under the same in-place/realloc
// law (a store loop instead of buf_fill; the F1.5 pad tails ride
// it — a (ptr, n) append would read a memory RANGE, not repeat
// one byte).
static void build_append_ch(KFn *f, KCtx ctx) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 3;
    f->locals[0] = VT_I32;   // 4: r
    f->locals[1] = VT_I32;   // 5: total
    f->locals[2] = VT_I32;   // 6: i
    // in place: heap && rc==1 && cap >= len + n
    k(f, OP_LOCAL_GET, 0);
    // the literal/pool boundary rides the state word (defect 78)
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_GE_U, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    // len@-8 = len + n; store ch at [len, len+n)
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6);
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // fresh with headroom: the old bytes, then the ch's
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 5);   // len
    k(f, OP_LOCAL_GET, 5); k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 2);
    k(f, OP_I32_DIV_S, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_CALL, ctx.buf_alloc);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_CALL, ctx.buf_fill);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 4);
}

// k_slice_copy(src_data, a, b) -> data: a fresh counted block
// holding the bytes src[a..b).
static void build_slice_copy(KFn *f, KCtx ctx) {
    f->nparams = 3;
    for (int i = 0; i < 3; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // local3: d
    f->locals[1] = VT_I32;   // local4: len
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 4);
    k(f, OP_CALL, ctx.buf_alloc);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_CALL, ctx.buf_fill);
    k(f, OP_LOCAL_GET, 3);
}

// k_sretain(p) -> p / k_srelease(p): the data-pointer forms — pool
// pointers no-op, block pointers shift to the header's base. The
// count bump rides INLINE (the RHO_CALL_PROFILE census: json's
// string-RC wrappers were 29% of all interpreted calls, each paying
// a second nested call into retain/release that re-tested the same
// boundary — sretain's own pooltop test already covers the header,
// the block zone rides entirely above it, so the nested call bought
// nothing but a frame).
static void build_sretain(KFn *f, KCtx ctx) {
    (void)ctx;
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    k(f, OP_LOCAL_GET, 0);
    // the literal/pool boundary rides the state word (defect 78)
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_GE_U, 0);
    k_v(f, OP_IF);
    // mem[hdr] += 1 — the bump lane, inline (retain's own pool
    // no-op lane is unreachable here: the header sits above the
    // pool zone by the same boundary the test just passed)
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 0);
}

static void build_srelease(KFn *f, KCtx ctx) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // 1: hdr
    f->locals[1] = VT_I32;   // 2: rc
    k(f, OP_LOCAL_GET, 0);
    // the literal/pool boundary rides the state word (defect 78)
    k(f, OP_I32_CONST, K_OFF_POOLTOP); K_MEM_LOAD();
    k(f, OP_I32_GE_U, 0);
    k_v(f, OP_IF);
    // hdr = p - 24; the last count hands the whole decrement back
    // to release's own seat (the death walk needs its decrement,
    // not a second one); the shared-count lane bumps inline
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_LOCAL_GET, 1); K_MEM_LOAD(); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_CALL, ctx.release);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 1); K_MEM_LOAD(); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_SUB, 0);
    K_MEM_STORE();
    k(f, OP_END, 0);
    k(f, OP_END, 0);
}

// k_sb_cat(sb, p, l) -> sb: append bytes to a string-builder block;
// when the append moved, the old block releases here (its rc was 1
// — the caller's builder handle).
static void build_sb_cat(KFn *f, KCtx ctx) {
    f->nparams = 3;
    for (int i = 0; i < 3; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->nlocals = 1;
    f->locals[0] = VT_I32;   // 3: r (the append result)
    f->n = 0;
    // r = append(sb, mem[sb-8], p, l)
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_CALL, ctx.append);
    // the append may move: park r, retire the old block when the
    // pointers differ (its rc was 1 — the caller's handle), then
    // adopt r into the sb local
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 0); k(f, OP_I32_NE, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_CALL, ctx.srelease);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 3);
    k(f, OP_LOCAL_SET, 0);
    k(f, OP_LOCAL_GET, 0);
}

// ---- install ------------------------------------------------------------------------------

u32 kernel_install(WModule *m, u32 nwalkers) {
    return kernel_install_f(m, nwalkers, true, false);
}

// W.R4: the f64 text family installs only when the module uses a
// float anywhere (the caller's conservative pre-pass; a false
// negative would emit a call into a missing fn — the pre-pass
// scans every checked type, so it cannot miss a live float).
// `threads` (W.0.2.3h h4) seats the Shared counting twins — the
// same law for the atomic family: never installed on a profile
// whose modules would not validate
u32 kernel_install_f(WModule *m, u32 nwalkers, bool floats,
                     bool threads) {
    memset(&k_ids, 0, sizeof k_ids);

    // W.R10: user host imports may already occupy the sections'
    // heads — every kernel import AND type index rides the live
    // bases (captured before anything here pushes)
    const u32 IMP_BASE = (u32)ALEN(m->imports);
    const u32 TY_BASE = (u32)ALEN(m->types);

    // imports first (fd_write, proc_exit)
    WType tfd;
    memset(&tfd, 0, sizeof tfd);
    ValType *fdp = NULL;
    ValType v1 = VT_I32;
    APUSH(fdp, v1); APUSH(fdp, v1); APUSH(fdp, v1); APUSH(fdp, v1);
    ValType *fdr = NULL;
    APUSH(fdr, v1);
    tfd.params = fdp;
    tfd.results = fdr;
    APUSH(m->types, tfd);
    WType tex;
    memset(&tex, 0, sizeof tex);
    ValType *exp_ = NULL;
    APUSH(exp_, v1);
    tex.params = exp_;
    APUSH(m->types, tex);
    WImport ifd = { .module = "wasi_snapshot_preview1",
                    .name = "fd_write", .typeidx = TY_BASE };
    APUSH(m->imports, ifd);
    WImport iex = { .module = "wasi_snapshot_preview1",
                    .name = "proc_exit", .typeidx = TY_BASE + 1 };
    APUSH(m->imports, iex);
    WImport ird = { .module = "wasi_snapshot_preview1",
                    .name = "fd_read", .typeidx = TY_BASE };
    APUSH(m->imports, ird);
    const u32 FD_WRITE = IMP_BASE + 0, PROC_EXIT = IMP_BASE + 1,
              FD_READ = IMP_BASE + 2;

    // state: bump/end init + classes table in a data segment
    memset(k_state, 0, sizeof k_state);
    put_u32(K_OFF_BUMP, K_HEAP_BASE);
    put_u32(K_OFF_POOLTOP, K_HEAP_BASE);
    put_u32(K_OFF_END, 65536);
    for (usize i = 0; i < K_NCLASS; i++)
        put_u32(16 + (u32)i * 4, K_CLASSES[i]);
    put_str(K_MSG_EQCYCLE, "eq cycle");
    put_str(K_MSG_HASHCYCLE, "hash cycle");
    // W.0.2.3h h4 (§27-6): the state segment ends BELOW the spawn
    // slots (7168) — wasmtime's wasi-threads builds a FRESH
    // instance per child and re-applies active data segments to
    // the shared memory: a segment covering the slots would wipe
    // the parent's parks underneath the running handshake (the
    // child then read fi=0, called the table dummy and trapped
    // "type mismatch" — the find of the live-run chase)
    WData d = { .bytes = k_state, .len = K_THR_BASE, .offset = 0 };
    APUSH(m->data, d);
    // the vtable records (§1.6, W.0.2.3g): one per walker id plus
    // the all-zero record 0, 8 u32 seats each; the drop seat
    // (word 2) is the record's own walker id — the identity the
    // old header word held. The other seats read 0 in this cut
    // (stride/clone fill is the emitter's follow-up); a C host
    // walks header.vt -> record -> drop through the published
    // offsets. The string pool shifts past this region
    // (K_POOL_BASE_OF on the emitter side)
    {
        u32 nrec = 1 + nwalkers;
        u8 *recs = arena_alloc(g_ar, (usize)nrec * K_VT_REC, 8);
        memset(recs, 0, (usize)nrec * K_VT_REC);
        for (u32 i = 1; i <= nwalkers; i++) {
            usize at = (usize)i * K_VT_REC + 8;
            recs[at] = (u8)(i & 0xff);
            recs[at + 1] = (u8)((i >> 8) & 0xff);
            recs[at + 2] = (u8)((i >> 16) & 0xff);
            recs[at + 3] = (u8)((i >> 24) & 0xff);
        }
        WData rv = { .bytes = recs, .len = nrec * K_VT_REC,
                     .offset = K_VT_BASE };
        APUSH(m->data, rv);
    }
    if (m->mem_min < 2) m->mem_min = 2;

    KCtx ctx = { .fd_write = FD_WRITE, .proc_exit = PROC_EXIT,
                 .fd_read = FD_READ, .path_open = IMP_BASE + 3,
                 .fd_close = IMP_BASE + 4, .nwalkers = nwalkers };
    // (import indexes: the live base + 0..4 for fd_write, proc_exit,
    //  fd_read, path_open, fd_close)
    // the drop-walker signature (i32) -> (): type 2, before any
    // kernel fn types — release dispatches through it
    {
        WType tw;
        memset(&tw, 0, sizeof tw);
        ValType *wp = NULL;
        ValType w0 = VT_I32;
        APUSH(wp, w0);
        tw.params = wp;
        APUSH(m->types, tw);
        ctx.walker_type = TY_BASE + 2;
    }

    // the std.io syscall imports (S1.1): path_open (8 args) and
    // fd_close (1 arg), typed after the walker type
    u32 PATH_OPEN, FD_CLOSE;
    {
        WType tpo;
        memset(&tpo, 0, sizeof tpo);
        ValType *pp = NULL;
        for (int i = 0; i < 5; i++) APUSH(pp, v1);
        ValType v8 = VT_I64;
        APUSH(pp, v8); APUSH(pp, v8);
        APUSH(pp, v1);
        // the trailing i32: wasmtime 40's preview1 linkage carries a
        // ninth lane (verified empirically: 8-lane path_open is
        // refused at instantiation, 9-lane links and runs); the
        // in-process host shim ignores it
        APUSH(pp, v1);
        ValType *pr = NULL;
        APUSH(pr, v1);
        tpo.params = pp;
        tpo.results = pr;
        APUSH(m->types, tpo);
        PATH_OPEN = (u32)ALEN(m->types) - 1;
        WType tcl;
        memset(&tcl, 0, sizeof tcl);
        ValType *cp = NULL;
        APUSH(cp, v1);
        ValType *cr = NULL;
        APUSH(cr, v1);
        tcl.params = cp;
        tcl.results = cr;
        APUSH(m->types, tcl);
        FD_CLOSE = (u32)ALEN(m->types) - 1;
        WImport ipo = { .module = "wasi_snapshot_preview1",
                        .name = "path_open", .typeidx = PATH_OPEN };
        APUSH(m->imports, ipo);
        WImport icl = { .module = "wasi_snapshot_preview1",
                        .name = "fd_close", .typeidx = FD_CLOSE };
        APUSH(m->imports, icl);
    }

    KFn f;
    memset(&f, 0, sizeof f);
    build_class_of(&f);
    ctx.class_of = k_emit(m, &f, "k.class_of");

    memset(&f, 0, sizeof f);
    build_panic(&f, ctx);
    ctx.panic = k_emit(m, &f, "k.panic");
    u32 panic = ctx.panic;

    memset(&f, 0, sizeof f);
    build_alloc(&f, ctx, threads);
    u32 alloc = k_emit(m, &f, "k.alloc");

    memset(&f, 0, sizeof f);
    build_retain(&f);
    u32 retain = k_emit(m, &f, "k.retain");
    ctx.alloc = alloc;
    ctx.retain = retain;

    memset(&f, 0, sizeof f);
    build_release(&f, ctx, threads);
    u32 release = k_emit(m, &f, "k.release");
    ctx.release = release;

    memset(&f, 0, sizeof f);
    build_release_dead(&f, ctx, threads);
    u32 release_dead = k_emit(m, &f, "k.release_dead");

    // W.0.2.3h h4 (§27-1): the Shared cell's atomic counting twins,
    // installed under the threads profile ONLY (an uncalled atomic
    // fn would still fail -W no-threads validation — D19); the ids
    // stay 0 otherwise and no emission can reach them (the Shared
    // surface refuses on the plain profile before any call site)
    if (threads) {
        memset(&f, 0, sizeof f);
        build_atain(&f);
        k_ids.atain = k_emit(m, &f, "k.atain");
        memset(&f, 0, sizeof f);
        build_atrelease(&f, ctx, threads);
        k_ids.atrelease = k_emit(m, &f, "k.atrelease");
    }

    memset(&f, 0, sizeof f);
    build_wretain(&f);
    u32 wretain = k_emit(m, &f, "k.wretain");

    memset(&f, 0, sizeof f);
    build_weak_get(&f, retain);
    u32 weak_get = k_emit(m, &f, "k.weak_get");

    memset(&f, 0, sizeof f);
    build_wrelease(&f, ctx);
    u32 wrelease = k_emit(m, &f, "k.wrelease");

    memset(&f, 0, sizeof f);
    build_print_i64(&f, ctx, false);
    u32 print_i64 = k_emit(m, &f, "k.print_i64");

    memset(&f, 0, sizeof f);
    build_print_u64(&f, ctx, false);
    u32 print_u64 = k_emit(m, &f, "k.print_u64");

    // the float-text helpers, then the formatter, then print_f64
    // (W.R4: the family installs only when a float flowed — the
    // ids stay 0 otherwise, and the emitter provably never calls
    // them without a float-typed operand)
    memset(&f, 0, sizeof f);
    build_bn_set64(&f);
    ctx.bn_set64 = floats ? k_emit(m, &f, "k.bn_set64") : 0;
    memset(&f, 0, sizeof f);
    build_bn_shl(&f);
    ctx.bn_shl = floats ? k_emit(m, &f, "k.bn_shl") : 0;
    memset(&f, 0, sizeof f);
    build_bn_mul10(&f);
    ctx.bn_mul10 = floats ? k_emit(m, &f, "k.bn_mul10") : 0;
    memset(&f, 0, sizeof f);
    build_bn_cmp(&f);
    ctx.bn_cmp = floats ? k_emit(m, &f, "k.bn_cmp") : 0;
    memset(&f, 0, sizeof f);
    build_bn_sub(&f);
    ctx.bn_sub = floats ? k_emit(m, &f, "k.bn_sub") : 0;
    memset(&f, 0, sizeof f);
    build_bn_is_zero(&f);
    ctx.bn_is_zero = floats ? k_emit(m, &f, "k.bn_is_zero") : 0;
    memset(&f, 0, sizeof f);
    build_fmt_f64_digits(&f, ctx, false);
    ctx.fmt_digits = floats ? k_emit(m, &f, "k.fmt_f64_digits") : 0;

    memset(&f, 0, sizeof f);
    build_strequal(&f);
    u32 strequal = k_emit(m, &f, "k.strequal");

    // the counted-buffer family (B7.3)
    memset(&f, 0, sizeof f);
    build_buf_alloc(&f, ctx);
    ctx.buf_alloc = k_emit(m, &f, "k.buf_alloc");
    memset(&f, 0, sizeof f);
    build_buf_fill(&f);
    ctx.buf_fill = k_emit(m, &f, "k.buf_fill");
    memset(&f, 0, sizeof f);
    build_strcat2(&f, ctx);
    ctx.strcat2 = k_emit(m, &f, "k.strcat2");
    memset(&f, 0, sizeof f);
    build_append(&f, ctx);
    u32 append = k_emit(m, &f, "k.append");
    ctx.append = append;
    memset(&f, 0, sizeof f);
    build_append_ch(&f, ctx);
    ctx.append_ch = k_emit(m, &f, "k.append_ch");
    memset(&f, 0, sizeof f);
    build_slice_copy(&f, ctx);
    u32 slice_copy = k_emit(m, &f, "k.slice_copy");
    memset(&f, 0, sizeof f);
    build_sretain(&f, ctx);
    u32 sretain = k_emit(m, &f, "k.sretain");
    memset(&f, 0, sizeof f);
    build_srelease(&f, ctx);
    u32 srelease = k_emit(m, &f, "k.srelease");
    ctx.srelease = srelease;
    memset(&f, 0, sizeof f);
    build_sb_cat(&f, ctx);
    u32 sb_cat = k_emit(m, &f, "k.sb_cat");

    // the F1.5 directive render tails (the printf-family mechanism
    // grows: bases, fixed precision, padding)
    memset(&f, 0, sizeof f);
    build_sprint_bits(&f);
    u32 sprint_bits = floats ? k_emit(m, &f, "k.sprint_bits") : 0;
    memset(&f, 0, sizeof f);
    build_sprint_f64_fix(&f, ctx);
    u32 sprint_f64_fix = floats ? k_emit(m, &f, "k.sprint_f64_fix") : 0;
    memset(&f, 0, sizeof f);
    build_sb_fill(&f, ctx);
    u32 sb_fill = k_emit(m, &f, "k.sb_fill");
    memset(&f, 0, sizeof f);
    build_sb_zfill(&f, ctx);
    u32 sb_zfill = k_emit(m, &f, "k.sb_zfill");

    memset(&f, 0, sizeof f);
    build_print_f64(&f, ctx, false);
    u32 print_f64 = floats ? k_emit(m, &f, "k.print_f64") : 0;

    // the sprint family (format's value-producing twins) + sb_cat
    memset(&f, 0, sizeof f);
    build_print_i64(&f, ctx, true);
    u32 sprint_i64 = k_emit(m, &f, "k.sprint_i64");
    memset(&f, 0, sizeof f);
    build_print_u64(&f, ctx, true);
    u32 sprint_u64 = k_emit(m, &f, "k.sprint_u64");
    memset(&f, 0, sizeof f);
    build_fmt_f64_digits(&f, ctx, true);
    ctx.fmt_digits_sprint = floats ? k_emit(m, &f, "k.fmt_digits_sprint") : 0;
    memset(&f, 0, sizeof f);
    build_print_f64(&f, ctx, true);
    u32 sprint_f64 = floats ? k_emit(m, &f, "k.sprint_f64") : 0;

    // exports for testing (the program's own exports join later);
    // the memory export is a WASI command requirement (runtimes
    // refuse a module whose memory is not exported)
    struct { const char *name; u32 idx; } exps[] = {
        { "alloc", alloc }, { "retain", retain }, { "release", release },
        { "release_dead", release_dead },
        { "wretain", wretain }, { "wrelease", wrelease }, { "panic", panic },
        { "print_i64", print_i64 }, { "print_u64", print_u64 },
        { "print_f64", print_f64 },
        { "strequal", strequal }, { "strcat2", ctx.strcat2 },
        { "append", append }, { "slice_copy", slice_copy },
        { "sretain", sretain }, { "srelease", srelease },
        { "sprint_i64", sprint_i64 }, { "sprint_u64", sprint_u64 },
        { "sprint_f64", sprint_f64 }, { "sb_cat", sb_cat },
        { "sprint_bits", sprint_bits }, { "sprint_f64_fix", sprint_f64_fix },
        { "sb_fill", sb_fill }, { "sb_zfill", sb_zfill },
    };
    for (usize i = 0; i < sizeof exps / sizeof exps[0]; i++) {
        WExport e = { .kind = EXP_FUNC, .name = exps[i].name, .idx = exps[i].idx };
        APUSH(m->exports, e);
    }
    WExport mem = { .kind = EXP_MEM, .name = "memory", .idx = 0 };
    APUSH(m->exports, mem);

    k_ids.fd_write = FD_WRITE;
    k_ids.proc_exit = PROC_EXIT;
    k_ids.alloc = alloc;
    k_ids.retain = retain;
    k_ids.release = release;
    k_ids.release_dead = release_dead;
    k_ids.wretain = wretain;
    k_ids.weak_get = weak_get;
    k_ids.wrelease = wrelease;
    k_ids.panic = panic;
    k_ids.bn_set64 = ctx.bn_set64;
    k_ids.bn_shl = ctx.bn_shl;
    k_ids.bn_mul10 = ctx.bn_mul10;
    k_ids.bn_cmp = ctx.bn_cmp;
    k_ids.bn_sub = ctx.bn_sub;
    k_ids.bn_is_zero = ctx.bn_is_zero;
    k_ids.print_i64 = print_i64;
    k_ids.print_u64 = print_u64;
    k_ids.print_f64 = print_f64;
    k_ids.strequal = strequal;
    k_ids.strcat2 = ctx.strcat2;
    k_ids.buf_alloc = ctx.buf_alloc;
    k_ids.buf_fill = ctx.buf_fill;
    k_ids.append = append;
    k_ids.slice_copy = slice_copy;
    k_ids.sretain = sretain;
    k_ids.srelease = srelease;
    k_ids.sprint_i64 = sprint_i64;
    k_ids.sprint_u64 = sprint_u64;
    k_ids.sprint_f64 = sprint_f64;
    k_ids.sb_cat = sb_cat;
    k_ids.sprint_bits = sprint_bits;
    k_ids.sprint_f64_fix = sprint_f64_fix;
    k_ids.sb_fill = sb_fill;
    k_ids.sb_zfill = sb_zfill;
    // ---- the std.io syscall tails (S1.1) --------------------------------------------
    // scratch: 1832 iov{ptr,len}, 1840 nread, 1844 fd out
    {
        KFn g;
        memset(&g, 0, sizeof g);
        g.nparams = 3;
        g.params[0] = VT_I32; g.params[1] = VT_I32;
        g.params[2] = VT_I32;
        g.nresults = 1; g.results[0] = VT_I32;
        // k.io_read(fd, buf, cap) -> n (an errno folds to n = 0)
        k(&g, OP_I32_CONST, 1832); k(&g, OP_LOCAL_GET, 1);
        k(&g, OP_I32_STORE, 0);
        k(&g, OP_I32_CONST, 1836); k(&g, OP_LOCAL_GET, 2);
        k(&g, OP_I32_STORE, 0);
        // zero the nread cell BEFORE the call: a failed fd_read
        // does not write it (wasmtime's EBADF), and a stale cell
        // fakes a count — the fd_write twin's law (the superdiff
        // tail: boot survived by scratch-history luck, self read 6)
        k(&g, OP_I32_CONST, 1840); k(&g, OP_I32_CONST, 0);
        k(&g, OP_I32_STORE, 0);
        k(&g, OP_LOCAL_GET, 0);
        k(&g, OP_I32_CONST, 1832);
        k(&g, OP_I32_CONST, 1);
        k(&g, OP_I32_CONST, 1840);
        k(&g, OP_CALL, ctx.fd_read); k(&g, OP_DROP, 0);
        k(&g, OP_I32_CONST, 1840); k(&g, OP_I32_LOAD, 0);
        k_ids.io_read = k_emit(m, &g, "k.io_read");

        memset(&g, 0, sizeof g);
        g.nparams = 3;
        g.params[0] = VT_I32; g.params[1] = VT_I32;
        g.params[2] = VT_I32;
        g.nresults = 1; g.results[0] = VT_I32;
        // k.io_open(path, len, write) -> fd (-1 on failure); the
        // preopen dirfd 3 (cwd), oflags creat|trunc when writing
        k(&g, OP_I32_CONST, 3);
        k(&g, OP_I32_CONST, 0);
        k(&g, OP_LOCAL_GET, 0);
        k(&g, OP_LOCAL_GET, 1);
        k(&g, OP_LOCAL_GET, 2);
        k_t(&g, OP_IF, VT_I32);
        k(&g, OP_I32_CONST, 9);
        k(&g, OP_ELSE, 0);
        k(&g, OP_I32_CONST, 0);
        k(&g, OP_END, 0);
        // fs_rights_base by mode (preview1 bit law: FD_READ 1<<1,
        // FD_SEEK 1<<2, FD_TELL 1<<5, FD_WRITE 1<<6) — hosts
        // validate the bit set and enforce the granted rights
        k(&g, OP_LOCAL_GET, 2);
        k_t(&g, OP_IF, VT_I64);
        k(&g, OP_I64_CONST, 0x66);
        k(&g, OP_ELSE, 0);
        k(&g, OP_I64_CONST, 0x26);
        k(&g, OP_END, 0);
        k(&g, OP_I64_CONST, 0);
        // wasmtime 40's linkage (verified against the host): the
        // ninth lane splits fdflags (plain 0) from the fd-out
        // pointer, which moves to the LAST lane
        k(&g, OP_I32_CONST, 0);
        k(&g, OP_I32_CONST, 1844);
        k(&g, OP_CALL, ctx.path_open);
        // errno == 0 (success) yields the opened fd, else -1
        k(&g, OP_I32_EQZ, 0);
        k_t(&g, OP_IF, VT_I32);
        k(&g, OP_I32_CONST, 1844); k(&g, OP_I32_LOAD, 0);
        k(&g, OP_ELSE, 0);
        k(&g, OP_I32_CONST, 0xFFFFFFFFu);
        k(&g, OP_END, 0);
        k_ids.io_open = k_emit(m, &g, "k.io_open");

        memset(&g, 0, sizeof g);
        g.nparams = 1;
        g.params[0] = VT_I32;
        g.nresults = 1; g.results[0] = VT_I32;
        // k.io_close(fd) -> 0
        k(&g, OP_LOCAL_GET, 0);
        k(&g, OP_CALL, ctx.fd_close); k(&g, OP_DROP, 0);
        k(&g, OP_I32_CONST, 0);
        k_ids.io_close = k_emit(m, &g, "k.io_close");

        memset(&g, 0, sizeof g);
        g.nparams = 3;
        g.params[0] = VT_I32; g.params[1] = VT_I32;
        g.params[2] = VT_I32;
        g.nresults = 1; g.results[0] = VT_I32;
        // k.io_write(fd, ptr, len) -> n (one iov at 1832)
        k(&g, OP_I32_CONST, 1832); k(&g, OP_LOCAL_GET, 1);
        k(&g, OP_I32_STORE, 0);
        k(&g, OP_I32_CONST, 1836); k(&g, OP_LOCAL_GET, 2);
        k(&g, OP_I32_STORE, 0);
        k(&g, OP_LOCAL_GET, 0);
        k(&g, OP_I32_CONST, 1832);
        k(&g, OP_I32_CONST, 1);
        k(&g, OP_I32_CONST, 1840);
        k(&g, OP_CALL, ctx.fd_write); k(&g, OP_DROP, 0);
        k(&g, OP_I32_CONST, 1840); k(&g, OP_I32_LOAD, 0);
        k_ids.io_write = k_emit(m, &g, "k.io_write");
    }

    // W.R11: the raw-memory mechanism — memcpy first (realloc
    // composes over it); the ids fill the ctx BEFORE realloc
    memset(&f, 0, sizeof f);
    build_memops(&f, 0);
    ctx.memcpy = k_emit(m, &f, "k.memcpy");
    memset(&f, 0, sizeof f);
    build_memops(&f, 1);
    ctx.memmove = k_emit(m, &f, "k.memmove");
    memset(&f, 0, sizeof f);
    build_memops(&f, 2);
    ctx.memset = k_emit(m, &f, "k.memset");
    memset(&f, 0, sizeof f);
    build_realloc(&f, ctx);
    k_ids.memcpy = ctx.memcpy;
    k_ids.memmove = ctx.memmove;
    k_ids.memset = ctx.memset;
    k_ids.realloc = k_emit(m, &f, "k.realloc");

    // the comparison engines (B7.5): eq/hash with their step
    // dispatch types; k_ids.eq/eq_push/eq_fail/hash/h_* fill there
    kernel_eq_install_f(m, &ctx, floats);
    k_ids.n = (u32)ALEN(m->funcs);
    return k_ids.n;
}

void kernel_prune_exports(WModule *m, u32 nkernel) {
    // PERF P7 (the kernel-floor trim): kernel_install exports every
    // kernel by name (the in-process testing surface); on the
    // emitted ARTIFACT those exports pin the whole kernel set
    // against wasm-opt's DCE — an export is a live root — and the
    // -O kernel floor carried the dead kernels' bodies behind them
    // (c0dd0ad's tombstone port rode those exports). The artifact's
    // surface is what survives: k.panic always (the trap target:
    // the runtime's trap contract and kerneltest's
    // wasm_run(ld, "panic", ...) row ride the name), plus every
    // kernel a NON-kernel function actually calls, plus the memory
    // export (the WASI command law) and the program's own exports
    // (they join after the kernel range). Kernel-internal edges do
    // not count: a helper another kernel calls stays private. A
    // kernel-name export on import idx 0 is the float family's
    // uninstalled stub (floats=false leaves the id 0) — the same
    // dead surface, dropped the same way. Only the export section
    // moves: the install set, the interpreter's seats and the
    // native roads are untouched.
    u32 nimports = (u32)ALEN(m->imports);
    u32 nfuncs = (u32)ALEN(m->funcs);
    u32 nk = nkernel < nfuncs ? nkernel : nfuncs;
    u8 *kused = arena_alloc(g_ar, nk ? nk : 1, 1);
    memset(kused, 0, nk ? nk : 1);
    for (usize fi = nk; fi < ALEN(m->funcs); fi++) {
        WFunc *wf = &m->funcs[fi];
        for (usize ii = 0; ii < ALEN(wf->code); ii++)
            if (wf->code[ii].op == OP_CALL) {
                u32 t = (u32)wf->code[ii].imm;
                if (t >= nimports && t < nimports + nk)
                    kused[t - nimports] = 1;
            }
    }
    WExport *kept = NULL;
    for (usize i = 0; i < ALEN(m->exports); i++) {
        WExport ex = m->exports[i];
        bool kfn = ex.kind == EXP_FUNC && ex.idx < nimports + nk;
        bool keep = !kfn || strcmp(ex.name, "panic") == 0
                    || (ex.idx >= nimports && kused[ex.idx - nimports]);
        if (keep) APUSH(kept, ex);
    }
    m->exports = kept;
}
