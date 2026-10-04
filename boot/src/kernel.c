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

static const u32 K_CLASSES[K_NCLASS] = {
    16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024, 1536, 2048,
};

// class_of(size) = first class >= size + header, else K_NCLASS (bump)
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

// ---- alloc: k_alloc(size) -> ptr -------------------------------------------------------
//
// locals: 1 class idx, 2 ptr, 3 need, 4 class size, 5 delta pages
static void build_alloc(KFn *f, KCtx ctx) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 6;
    for (int i = 0; i < 6; i++) f->locals[i] = VT_I32;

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

    // if class >= 0 { ptr = heads[class]; if ptr != 0 { pop; zero; return ptr } }
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 0); k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, K_OFF_HEADS); k(f, OP_I32_ADD, 0); K_MEM_LOAD();
    k(f, OP_LOCAL_TEE, 2);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, K_OFF_HEADS); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); K_MEM_LOAD();
    K_MEM_STORE();
    // zero the data area [ptr+16, ptr+csize); the header keeps its
    // size (word 3) for the next death; counts read zero again
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 4); k(f, OP_I32_SUB, 0); k(f, OP_LOCAL_SET, 3);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 3);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, K_HDR_BYTES); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 0); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 4); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // rc, wrc, walker read zero
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 0); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_RETURN, 0);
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

    // if need > end: grow by ceil((need-end)/65536) pages; -1 -> panic
    k(f, OP_LOCAL_GET, 3);
    k(f, OP_I32_CONST, K_OFF_END); K_MEM_LOAD();
    k(f, OP_I32_GT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 3);
    k(f, OP_I32_CONST, K_OFF_END); K_MEM_LOAD();
    k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 65535); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 16); k(f, OP_I32_SHR_S, 0);
    k(f, OP_MEMORY_GROW, 0);
    k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    // the OOM message parks at the panic buffer's tail (1248):
    // immediate stores — the panic line copy never reaches it
    // ("out of memory", 13 bytes)
    {
        static const char oom[] = "out of memory";
        for (int i = 0; i < 13; i++) {
            k(f, OP_I32_CONST, 1248 + i);
            k(f, OP_I32_CONST, (u64)(u8)oom[i]);
            k(f, OP_I32_STORE8, 0);
        }
    }
    k(f, OP_I32_CONST, 1248); k(f, OP_I32_CONST, 13);
    k(f, OP_CALL, ctx.panic); k(f, OP_UNREACHABLE, 0);
    k(f, OP_END, 0);
    k(f, OP_I32_CONST, K_OFF_END);
    k(f, OP_MEMORY_SIZE, 0); k(f, OP_I32_CONST, 16); k(f, OP_I32_SHL, 0);
    K_MEM_STORE();
    k(f, OP_END, 0);

    // bump = need; header size = need - ptr (total block bytes)
    k(f, OP_I32_CONST, K_OFF_BUMP); k(f, OP_LOCAL_GET, 3); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_SUB, 0);
    K_MEM_STORE();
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
    k(f, OP_I32_CONST, K_HEAP_BASE);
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

// release(p): rc--; at 0: walk drops (walker dispatch lands with the
// emitters), then if wrc == 0 push to the free list — the dead block
// stays in place while wrc > 0 (§1.1).
static void build_release(KFn *f, KCtx ctx) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;
    f->locals[1] = VT_I32;
    // pool pointers carry no header: release is a no-op
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, K_HEAP_BASE);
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
    // drop walker: walker_id = mem[p+8]; != 0 -> walkers[id](p) via
    // call_indirect on table 0 (the emitter registers per-type
    // walkers; id 0 = no managed fields; no walkers = no table)
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_LOCAL_SET, 1);
    if (ctx.nwalkers) {
        k(f, OP_LOCAL_GET, 1);
        k_v(f, OP_IF);
        k(f, OP_LOCAL_GET, 0);
        k(f, OP_LOCAL_GET, 1);
        k(f, OP_CALL_INDIRECT, ctx.walker_type);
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
    // mem[p] = heads[class]; heads[class] = p
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, K_OFF_HEADS); k(f, OP_I32_ADD, 0); K_MEM_LOAD();
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 4); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, K_OFF_HEADS); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0);
    K_MEM_STORE();
}

static void build_wretain(KFn *f) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;   // preserves its argument (the read's lane)
    f->results[0] = VT_I32;
    f->n = 0;
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 0);
}

// weak_get(p) -> (tag, ref): None once the object died (rc == 0 —
// masked death, the block stays pinned while wrc > 0); Some carries
// a peek the consumer's keep owns (an rc retain under it).
static void build_weak_get(KFn *f, u32 retain) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 2;
    f->results[0] = VT_I32;
    f->results[1] = VT_I32;
    f->n = 0;
    k(f, OP_LOCAL_GET, 0);
    K_MEM_LOAD();               // rc at +0
    k(f, OP_I32_EQZ, 0);
    k_t(f, OP_IF, VT_I32);
    k(f, OP_I32_CONST, 0);      // None
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_CALL, retain);
    k(f, OP_DROP, 0);           // retain preserves its arg; the tag only
    k(f, OP_I32_CONST, 1);      // Some
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 0);      // the ref lane (0 under None)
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

// ---- float text: exact rational digit generation --------------------------------------
//
// v = m × 2^e exactly (m odd after normalization). Long division of
// R/S (S scaled by powers of ten) yields the significant decimal
// digits exactly; 17 digits + one guard digit, round-half-even,
// trailing zeros trimmed — text that always round-trips. Bignums are
// K_FLT_LIMBS u32 limbs, little-endian base 2^32, zero padded.

// bn_set64(dst, v): v as limbs, rest zeroed
static void build_bn_set64(KFn *f) {
    f->nparams = 2;
    f->params[0] = VT_I32;
    f->params[1] = VT_I64;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I64;   // 2: v
    f->locals[1] = VT_I32;   // 3: i
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 32); k(f, OP_I64_SHR_U, 0);
    k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_I32_CONST, 2); k(f, OP_LOCAL_SET, 3);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, K_FLT_LIMBS);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
}

// bn_shl(dst, bits): in-place shift left (bits ≤ ~1100)
static void build_bn_shl(KFn *f) {
    f->nparams = 2;
    f->params[0] = VT_I32;
    f->params[1] = VT_I32;
    f->n = 0;
    f->nlocals = 5;
    f->locals[0] = VT_I32;   // 2: q
    f->locals[1] = VT_I32;   // 3: r
    f->locals[2] = VT_I32;   // 4: i
    f->locals[3] = VT_I64;   // 5: carry
    f->locals[4] = VT_I64;   // 6: t
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 5); k(f, OP_I32_SHR_U, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 31); k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 3);
    // limb move: for i = 95 down to 0: dst[i] = i >= q ? dst[i-q] : 0
    k(f, OP_I32_CONST, K_FLT_LIMBS - 1); k(f, OP_LOCAL_SET, 4);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_GE_S, 0);
    k_t(f, OP_IF, VT_I32);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD, 0);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, 0);
    k(f, OP_END, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // bit shift within limbs
    k(f, OP_LOCAL_GET, 3);
    k_v(f, OP_IF);
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_SET, 5);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 4);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, K_FLT_LIMBS);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0);
    k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_I64_SHL, 0);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_OR, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I64_CONST, 32); k(f, OP_I64_SHR_U, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_END, 0);
}

// bn_mul10(dst): in place
static void build_bn_mul10(KFn *f) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->n = 0;
    f->nlocals = 3;
    f->locals[0] = VT_I32;   // 1: i
    f->locals[1] = VT_I64;   // 2: carry
    f->locals[2] = VT_I64;   // 3: t
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_SET, 2);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 1);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, K_FLT_LIMBS);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0);
    k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_I64_CONST, 10); k(f, OP_I64_MUL, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 32); k(f, OP_I64_SHR_U, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
}

// bn_cmp(a, b) -> i32 (-1 / 0 / 1), top limb first
static void build_bn_cmp(KFn *f) {
    f->nparams = 2;
    f->params[0] = VT_I32;
    f->params[1] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 3;
    f->locals[0] = VT_I32;   // 2: i
    f->locals[1] = VT_I32;   // 3: x
    f->locals[2] = VT_I32;   // 4: y
    k(f, OP_I32_CONST, K_FLT_LIMBS - 1); k(f, OP_LOCAL_SET, 2);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0); k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0); k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_NE, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, -1); k(f, OP_I32_CONST, 1);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_LT_U, 0);
    k(f, OP_SELECT, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_I32_CONST, 0);
}

// bn_sub(a, b): a -= b (caller guarantees a >= b)
static void build_bn_sub(KFn *f) {
    f->nparams = 2;
    f->params[0] = VT_I32;
    f->params[1] = VT_I32;
    f->n = 0;
    f->nlocals = 3;
    f->locals[0] = VT_I32;   // 2: i
    f->locals[1] = VT_I64;   // 3: borrow
    f->locals[2] = VT_I64;   // 4: t
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_SET, 3);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 2);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, K_FLT_LIMBS);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0);
    k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0);
    k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k(f, OP_I64_EXTEND_I32_S, 0);   // borrow = t < 0 ? 1 : 0
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
}

// bn_is_zero(a) -> i32
static void build_bn_is_zero(KFn *f) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 2;
    f->locals[0] = VT_I32;   // 1: i
    f->locals[1] = VT_I32;   // 2: v
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 1);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, K_FLT_LIMBS);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 2); k(f, OP_I32_SHL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_I32_LOAD, 0); k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 2);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_I32_CONST, 1);
}

// One byte at the cursor (local 4), then cursor++.
#define KF_PUT(f, ch) do { \
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, (ch)); k(f, OP_I32_STORE8, 0); \
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 4); \
} while (0)

// '0' + dig[i] at the cursor (i = local 5), then cursor++.
#define KF_PUT_DIG(f) do { \
    k(f, OP_LOCAL_GET, 4); \
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_I32_ADD, 0); \
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0); \
    k(f, OP_I32_STORE8, 0); \
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 4); \
} while (0)

// while (i < LIMIT) { PUT_DIG; i++ } — LIMIT_PUSH pushes the limit.
#define KF_DIG_LOOP(f, LIMIT_PUSH) do { \
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 5); \
    K_BLOCK_LOOP(f); \
    k(f, OP_LOCAL_GET, 5); LIMIT_PUSH; k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1); \
    KF_PUT_DIG(f); \
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 5); \
    k(f, OP_BR, 0); \
    K_END_BLOCK_LOOP(f); \
} while (0)

// while (i < LIMIT) { put('0'); i++ }
#define KF_ZERO_LOOP(f, LIMIT_PUSH) do { \
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 5); \
    K_BLOCK_LOOP(f); \
    k(f, OP_LOCAL_GET, 5); LIMIT_PUSH; k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 1); \
    KF_PUT(f, '0'); \
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 5); \
    k(f, OP_BR, 0); \
    K_END_BLOCK_LOOP(f); \
} while (0)

// '0' + dig[0] at the cursor (scientific first digit)
#define KF_PUT_DIG0(f) do { \
    k(f, OP_LOCAL_GET, 4); \
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_I32_LOAD8_U, 0); \
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0); \
    k(f, OP_I32_STORE8, 0); \
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 4); \
} while (0)

// fmt_f64_digits(fd, n, X, sign): text from the digit scratch into the
// number buffer; exp10 = X-1; fixed notation in [-4, 21), else
// scientific. Integral values keep a trailing ".0".
static void build_fmt_f64_digits(KFn *f, KCtx ctx, bool sprint) {
    f->nparams = 4;
    f->nresults = sprint ? 2 : 0;
    if (sprint) {
        f->results[0] = VT_I32;
        f->results[1] = VT_I32;
    }
    f->params[0] = VT_I32;   // fd
    f->params[1] = VT_I32;   // n (significant digits)
    f->params[2] = VT_I32;   // X (integer-part digit count)
    f->params[3] = VT_I32;   // sign
    f->n = 0;
    f->nlocals = 4;
    f->locals[0] = VT_I32;   // 4: cursor
    f->locals[1] = VT_I32;   // 5: i
    f->locals[2] = VT_I32;   // 6: exp10
    f->locals[3] = VT_I32;   // 7: (spare)
    k(f, OP_I32_CONST, 1280); k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 3);
    k_v(f, OP_IF);
    KF_PUT(f, '-');
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 6);
    // fixed when -4 <= exp10 <= 20 (integral floats stay decimal)
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, -4); k(f, OP_I32_GE_S, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 21); k(f, OP_I32_LT_S, 0);
    k(f, OP_I32_AND, 0);
    k_v(f, OP_IF);
    // ---- fixed ----
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    // exp10 < 0: "0." zeros digits
    KF_PUT(f, '0'); KF_PUT(f, '.');
    // count = -exp10 - 1 (local 7)
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0); k(f, OP_LOCAL_SET, 7);
    KF_ZERO_LOOP(f, (k(f, OP_LOCAL_GET, 7), (void)0));
    KF_DIG_LOOP(f, (k(f, OP_LOCAL_GET, 1), (void)0));
    k(f, OP_ELSE, 0);
    // exp10 >= n-1  (exp10 - n + 1 >= 0)
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0); k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    // integral: digits, zeros, ".0"
    KF_DIG_LOOP(f, (k(f, OP_LOCAL_GET, 1), (void)0));
    // count = exp10 - (n-1) into local 7
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); k(f, OP_LOCAL_SET, 7);
    KF_ZERO_LOOP(f, (k(f, OP_LOCAL_GET, 7), (void)0));
    KF_PUT(f, '.'); KF_PUT(f, '0');
    k(f, OP_ELSE, 0);
    // split: digits[0..exp10], '.', digits[exp10+1..n)
    KF_DIG_LOOP(f, (k(f, OP_LOCAL_GET, 6), k(f, OP_I32_CONST, 1),
                  k(f, OP_I32_ADD, 0), (void)0));
    KF_PUT(f, '.');
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 5); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    KF_PUT_DIG(f);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_ELSE, 0);
    // ---- scientific: d[.ddd]e±X ----
    KF_PUT_DIG0(f);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 1); k(f, OP_I32_GT_S, 0);
    k_v(f, OP_IF);
    KF_PUT(f, '.');
    // i = 1; while i < n: put digit
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 5);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 5); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    KF_PUT_DIG(f);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_END, 0);   // IF(n > 1)
    KF_PUT(f, 'e');
    // exponent: '-' then magnitude, 1-3 digits
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    KF_PUT(f, '-');
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 100);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    // three digits: hundreds, tens, ones (308 -> "3", "0", "8")
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 100); k(f, OP_I32_DIV_U, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 100); k(f, OP_I32_REM_U, 0);
    k(f, OP_I32_CONST, 10); k(f, OP_I32_DIV_U, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 10); k(f, OP_I32_REM_U, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 10);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    // two digits
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 10); k(f, OP_I32_DIV_U, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 10); k(f, OP_I32_REM_U, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // ones digit
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_END, 0);   // IF(fixed) vs scientific
    // iovec + one write — or the sprint form returns the (ptr, len)
    if (sprint) {
        k(f, OP_I32_CONST, 1280);
        k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1280); k(f, OP_I32_SUB, 0);
        return;
    }
    k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1280); k(f, OP_I32_STORE, 0);
    k(f, OP_I32_CONST, 1796);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 1280); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
}


// R = R×10; d (local 7) = floor(R/S); R = remainder
#define KF_NEXT_DIG(f, ctx) do { \
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_CALL, (ctx).bn_mul10); \
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 7); \
    K_BLOCK_LOOP(f); \
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, K_FLT_S); \
    k(f, OP_CALL, (ctx).bn_cmp); k(f, OP_I32_CONST, 0); \
    k(f, OP_I32_LT_S, 0); k(f, OP_BR_IF, 1); \
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, K_FLT_S); \
    k(f, OP_CALL, (ctx).bn_sub); \
    k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0); \
    k(f, OP_LOCAL_SET, 7); \
    k(f, OP_BR, 0); \
    K_END_BLOCK_LOOP(f); \
} while (0)

// store byte (val) at K_FLT_DIG + (idx_local) — push val first
#define KF_STORE_DIG(f, IDX_LOCAL, VAL_PUSH) do { \
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, IDX_LOCAL); \
    k(f, OP_I32_ADD, 0); VAL_PUSH; k(f, OP_I32_STORE8, 0); \
} while (0)

// print_f64(fd, v): exact text of v, one fd_write.
static void build_print_f64(KFn *f, KCtx ctx, bool sprint) {
    f->nparams = 2;
    f->params[0] = VT_I32;   // fd (unused in sprint mode)
    f->params[1] = VT_F64;
    f->nresults = sprint ? 2 : 0;
    if (sprint) {
        f->results[0] = VT_I32;
        f->results[1] = VT_I32;
    }
    f->n = 0;
    f->nlocals = 11;
    f->locals[0] = VT_I64;   // 2: bits
    f->locals[1] = VT_I64;   // 3: m (odd mantissa)
    f->locals[2] = VT_I64;   // 4: E (binary exponent)
    f->locals[3] = VT_I64;   // 5: X (decimal integer-digit count)
    f->locals[4] = VT_I32;   // 6: i
    f->locals[5] = VT_I32;   // 7: d
    f->locals[6] = VT_I32;   // 8: n
    f->locals[7] = VT_I32;   // 9: sign
    f->locals[8] = VT_I32;   // 10: round_up
    f->locals[9] = VT_I32;   // 11: j
    f->locals[10] = VT_I32;  // 12: expf

    // specials: exponent all ones -> inf / nan
    k(f, OP_LOCAL_GET, 1); k(f, OP_I64_REINTERPRET_F64, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x7FF0000000000000ULL); k(f, OP_I64_AND, 0);
    k(f, OP_I64_CONST, (u64)0x7FF0000000000000ULL); k(f, OP_I64_EQ, 0);
    k_v(f, OP_IF);
    {
        // frac != 0 -> "nan" (payload bits live in the HIGH half —
        // test the i64 for zero, not its wrapped low 32)
        k(f, OP_LOCAL_GET, 2);
        k(f, OP_I64_CONST, (u64)0x000FFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
        k(f, OP_I64_EQZ, 0); k(f, OP_I32_EQZ, 0);
        k_v(f, OP_IF);
        k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1281); k(f, OP_I32_CONST, 'a'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1282); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        if (sprint) {
            k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, 3);
            k(f, OP_RETURN, 0);
        } else {
        k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1280); k(f, OP_I32_STORE, 0);
        k(f, OP_I32_CONST, 1796); k(f, OP_I32_CONST, 3); k(f, OP_I32_STORE, 0);
        k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
        k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
        k(f, OP_RETURN, 0);
        }
        k(f, OP_END, 0);
        // inf: "inf" at 1281..1283, '-' at 1280 when signed
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k_v(f, OP_IF);
        k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, '-'); k(f, OP_I32_STORE8, 0);
        k(f, OP_ELSE, 0);
        k(f, OP_END, 0);
        k(f, OP_I32_CONST, 1281); k(f, OP_I32_CONST, 'i'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1282); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1283); k(f, OP_I32_CONST, 'f'); k(f, OP_I32_STORE8, 0);
        // ptr = signed ? 1280 : 1281; len = signed ? 4 : 3
        // (address first, then the value — i32.store pops [addr, value])
        if (sprint) {
            k(f, OP_I32_CONST, 1280);
            k(f, OP_I32_CONST, 1281);
            k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0);
            k(f, OP_I64_LT_S, 0);
            k(f, OP_SELECT, 0);
            k(f, OP_I32_CONST, 4);
            k(f, OP_I32_CONST, 3);
            k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0);
            k(f, OP_I64_LT_S, 0);
            k(f, OP_SELECT, 0);
            k(f, OP_RETURN, 0);
        }
        k(f, OP_I32_CONST, 1792);
        k(f, OP_I32_CONST, 1280);
        k(f, OP_I32_CONST, 1281);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k(f, OP_SELECT, 0); k(f, OP_I32_STORE, 0);
        k(f, OP_I32_CONST, 1796);
        k(f, OP_I32_CONST, 4);
        k(f, OP_I32_CONST, 3);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k(f, OP_SELECT, 0); k(f, OP_I32_STORE, 0);
        k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
        k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
        k(f, OP_RETURN, 0);
    }
    k(f, OP_END, 0);
    // zero -> "0" / "-0"
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x7FFFFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
    k(f, OP_I64_EQZ, 0);
    k_v(f, OP_IF);
    // "0" at 1280; "-0" = '-' at 1280, '0' at 1281
    k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, '0'); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, '-'); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1281); k(f, OP_I32_CONST, '0'); k(f, OP_I32_STORE8, 0);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, '0'); k(f, OP_I32_STORE8, 0);
    k(f, OP_END, 0);
    if (sprint) {   // (1280, neg ? 2 : 1)
        k(f, OP_I32_CONST, 1280);
        k(f, OP_I32_CONST, 2);
        k(f, OP_I32_CONST, 1);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k(f, OP_SELECT, 0);
        k(f, OP_RETURN, 0);
    } else {
    k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1280); k(f, OP_I32_STORE, 0);
    k(f, OP_I32_CONST, 1796);
    k(f, OP_I32_CONST, 2);
    k(f, OP_I32_CONST, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k(f, OP_SELECT, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 1792); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_CONST, 1800); k(f, OP_CALL, ctx.fd_write); k(f, OP_DROP, 0);
    k(f, OP_RETURN, 0);
    }
    k(f, OP_END, 0);
    // decompose: sign, m, E
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k(f, OP_LOCAL_SET, 9);
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x000FFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 52); k(f, OP_I64_SHR_U, 0);
    k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_CONST, 0x7FF); k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 12);
    k(f, OP_LOCAL_GET, 12); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_I64_CONST, (u64)(i64)-1074); k(f, OP_LOCAL_SET, 4);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, (u64)1 << 52); k(f, OP_I64_OR, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 12); k(f, OP_I64_EXTEND_I32_S, 0);
    k(f, OP_I64_CONST, 1075); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_END, 0);
    // normalize m odd
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 1); k(f, OP_I64_AND, 0);
    k(f, OP_I64_EQZ, 0); k(f, OP_I32_EQZ, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 1); k(f, OP_I64_SHR_U, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // R, S
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_LOCAL_GET, 3);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_I64_CONST, 1);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, 1);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_I64_CONST, 1);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_I32_CONST, K_FLT_S);
    k(f, OP_I64_CONST, 1); k(f, OP_LOCAL_GET, 4); k(f, OP_I64_SUB, 0);
    k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_END, 0);
    // X scaling: while R >= S: S×=10, X++
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_SET, 5);
    K_BLOCK_LOOP(f);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, K_FLT_S);
    k(f, OP_CALL, ctx.bn_cmp); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_CALL, ctx.bn_mul10);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // skip leading zero fractional digits (X counts them down)
    K_BLOCK_LOOP(f);
    KF_NEXT_DIG(f, ctx);
    k(f, OP_LOCAL_GET, 7);
    k(f, OP_BR_IF, 1);   // first significant digit found — X unchanged
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 5);   // a skipped zero digit shifts X down
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 7);
    k(f, OP_I32_STORE8, 0);   // dig[0] = first significant digit
    // 16 more significant digits: dig[i] for i = 1..16
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 17); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    KF_NEXT_DIG(f, ctx);
    KF_STORE_DIG(f, 6, (k(f, OP_LOCAL_GET, 7), (void)0));
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // guard digit (local 7)
    KF_NEXT_DIG(f, ctx);
    // rounding to 17 significant digits, half-even
    k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 5); k(f, OP_I32_GT_S, 0);
    k(f, OP_LOCAL_SET, 10);
    k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 5); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_CALL, ctx.bn_is_zero);
    k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 10);
    k(f, OP_ELSE, 0);
    // exact tie: half-even on the 17th digit
    k(f, OP_I32_CONST, K_FLT_DIG + 16); k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 10);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_I32_CONST, 17); k(f, OP_LOCAL_SET, 8);
    // round up with carry
    k(f, OP_LOCAL_GET, 10);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 16); k(f, OP_LOCAL_SET, 11);
    k_v(f, OP_BLOCK);
    k_v(f, OP_LOOP);
    // dig[j] == 9 ?
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 11); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 9); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    KF_STORE_DIG(f, 11, (k(f, OP_I32_CONST, 0), (void)0));
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 11);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_STORE8, 0);   // dig[0] = 1, X += 1
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    // depth from inside IF(j<0): 0 IF(j<0), 1 IF(==9), 2 LOOP,
    // 3 BLOCK — the exit targets the BLOCK (if frames carry
    // labels; BR 2 would re-enter the loop with j = -1)
    k(f, OP_BR, 3);   // out of block
    k(f, OP_END, 0);   // IF(j < 0)
    // depth here: 0 IF(==9), 1 LOOP — continue targets the LOOP
    // (BR 0 would only merge the IF and fall out of the loop
    // after zeroing one 9 — the F1.5 probe caught exactly that)
    k(f, OP_BR, 1);   // next j
    // else: dig[j] += 1, done
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 11); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 11); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // trim trailing zeros (keep one digit)
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 8); k(f, OP_I32_CONST, 1); k(f, OP_I32_LE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 8);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_BR_IF, 1);   // nonzero last digit — done
    k(f, OP_LOCAL_GET, 8); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 8);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // format + write (the sprint tail returns the digits fn's pair)
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 8);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 9);
    k(f, OP_CALL, sprint ? ctx.fmt_digits_sprint : ctx.fmt_digits);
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
    // len@16, cap@20, size@12 (allocator classing)
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 1); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 24); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I32_CONST, 24);
    k(f, OP_I32_ADD, 0);
}

// k_buf_fill(dst_data, dst_off, src_data, n): n bytes src -> dst+off.
static void build_buf_fill(KFn *f) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 0;
    f->n = 0;
    f->nlocals = 1;
    f->locals[0] = VT_I32;   // local4: i
    k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_SET, 4);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0); k(f, OP_I32_ADD, 0);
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
    k(f, OP_I32_CONST, K_HEAP_BASE);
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
    k(f, OP_I32_CONST, K_HEAP_BASE);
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
// pointers no-op, block pointers shift to the header's base.
static void build_sretain(KFn *f, KCtx ctx) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, K_HEAP_BASE);
    k(f, OP_I32_GE_U, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    k(f, OP_CALL, ctx.retain);
    k(f, OP_DROP, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 0);
}

static void build_srelease(KFn *f, KCtx ctx) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->n = 0;
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I32_CONST, K_HEAP_BASE);
    k(f, OP_I32_GE_U, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 24); k(f, OP_I32_SUB, 0);
    k(f, OP_CALL, ctx.release);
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

// ---- the F1.5 directive render tails ----------------------------------------------

// k_sprint_bits(bits: i64, width: i32, base: i32, upper: i32) ->
// (ptr, len): the two's-complement bit pattern of the value's
// DECLARED width rendered unsigned in the base (2/8/16), no
// prefix, no leading zeros (zero prints "0"). The caller pushes
// the lane value zero-extended; the mask here normalizes any
// sign-extension. Digits run backward from the top of the number
// buffer (≤ 65 bytes, single-occupancy per render).
static void build_sprint_bits(KFn *f) {
    f->nparams = 4;
    f->params[0] = VT_I64;   // bits (lane value, zext-extended)
    f->params[1] = VT_I32;   // width in bits (8/16/32/64)
    f->params[2] = VT_I32;   // base: 2, 8, 16
    f->params[3] = VT_I32;   // uppercase hex letters
    f->nresults = 2;
    f->results[0] = VT_I32;
    f->results[1] = VT_I32;
    f->n = 0;
    f->nlocals = 3;
    f->locals[0] = VT_I64;   // 4: v (masked)
    f->locals[1] = VT_I32;   // 5: cursor
    f->locals[2] = VT_I64;   // 6: digit

    // v = (width == 64) ? bits : bits & ((1 << width) - 1)
    // (wasm masks shift counts to 63 bits, so width 64 must not
    // go through the shift)
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 64); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_SET, 4);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_I64_CONST, 1); k(f, OP_LOCAL_GET, 1);
    k(f, OP_I64_EXTEND_I32_S, 0); k(f, OP_I64_SHL, 0);
    k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_I64_AND, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_END, 0);

    k(f, OP_I32_CONST, 1280 + 512); k(f, OP_LOCAL_SET, 5);

    // zero -> "0"; else digits backward until v drains
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 48); k(f, OP_I32_STORE8, 0);
    k(f, OP_ELSE, 0);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_I64_REM_U, 0); k(f, OP_LOCAL_SET, 6);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_I64_DIV_U, 0); k(f, OP_LOCAL_SET, 4);
    // '0'+d  vs  (upper?'A':'a') + d-10, picked by d < 10
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 10); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 65); k(f, OP_I32_CONST, 97);
    k(f, OP_LOCAL_GET, 3); k(f, OP_SELECT, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_I32_CONST, 10); k(f, OP_I32_LT_U, 0);
    k(f, OP_SELECT, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 0); k(f, OP_I64_NE, 0);
    k(f, OP_BR_IF, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_END, 0);

    // (cursor, top - cursor)
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_I32_CONST, 1280 + 512);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_SUB, 0);
}

// k_sprint_f64_fix(v: f64, prec: i32) -> (ptr, len): fixed-point
// text with exactly prec fractional digits (checker-capped at
// 99), rounded half-even on the value's EXACT decimal expansion —
// the same R/S long-division machinery as print_f64, extended
// past the significant window: the kept window (integer digits
// then prec fractional digits, zeros where the exact digits ran
// out) plus one guard digit decides the round; a full-window 9
// chain carries into a leading '1'. prec 0 prints no point;
// inf/-inf/nan print as-is (padding still applies at the call
// site); -0.0 keeps its sign.
static void build_sprint_f64_fix(KFn *f, KCtx ctx) {
    f->nparams = 2;
    f->params[0] = VT_F64;
    f->params[1] = VT_I32;
    f->nresults = 2;
    f->results[0] = VT_I32;
    f->results[1] = VT_I32;
    f->n = 0;
    f->nlocals = 19;
    f->locals[0] = VT_I64;   // 2: bits
    f->locals[1] = VT_I64;   // 3: m (odd mantissa)
    f->locals[2] = VT_I64;   // 4: E (binary exponent)
    f->locals[3] = VT_I64;   // 5: X (integer-digit count)
    f->locals[4] = VT_I32;   // 6: i
    f->locals[5] = VT_I32;   // 7: d (KF_NEXT_DIG)
    f->locals[6] = VT_I32;   // 8: n (significant digits stored)
    f->locals[7] = VT_I32;   // 9: sign
    f->locals[8] = VT_I32;   // 10: round_up
    f->locals[9] = VT_I32;   // 11: idx (guard digit index)
    f->locals[10] = VT_I32;  // 12: expf (raw biased exponent)
    f->locals[11] = VT_I32;  // 13: needed
    f->locals[12] = VT_I32;  // 14: guard
    f->locals[13] = VT_I32;  // 15: intc (text integer digits)
    f->locals[14] = VT_I32;  // 16: total (intc + prec)
    f->locals[15] = VT_I32;  // 17: carry (beyond the first digit)
    f->locals[16] = VT_I32;  // 18: c (render cursor)
    f->locals[17] = VT_I32;  // 19: t (fill index)
    f->locals[18] = VT_I32;  // 20: j (carry walk)

    // put: mem[c] = ch; c++   (cursor = local 18)
    #define FX_PUT(f, ch) do { \
        k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, (ch)); \
        k(f, OP_I32_STORE8, 0); \
        k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, 1); \
        k(f, OP_I32_ADD, 0); k(f, OP_LOCAL_SET, 18); \
    } while (0)

    k(f, OP_LOCAL_GET, 0); k(f, OP_I64_REINTERPRET_F64, 0);
    k(f, OP_LOCAL_SET, 2);
    // specials: exponent all ones -> nan / inf (prec ignored)
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x7FF0000000000000ULL); k(f, OP_I64_AND, 0);
    k(f, OP_I64_CONST, (u64)0x7FF0000000000000ULL); k(f, OP_I64_EQ, 0);
    k_v(f, OP_IF);
    {
        // frac != 0 -> "nan"
        k(f, OP_LOCAL_GET, 2);
        k(f, OP_I64_CONST, (u64)0x000FFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
        k(f, OP_I64_EQZ, 0); k(f, OP_I32_EQZ, 0);
        k_v(f, OP_IF);
        k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1281); k(f, OP_I32_CONST, 'a'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1282); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, 3); k(f, OP_RETURN, 0);
        k(f, OP_END, 0);
        // inf: sign at 1280, text at 1281..1283
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k_v(f, OP_IF);
        k(f, OP_I32_CONST, 1280); k(f, OP_I32_CONST, '-'); k(f, OP_I32_STORE8, 0);
        k(f, OP_ELSE, 0);
        k(f, OP_END, 0);
        k(f, OP_I32_CONST, 1281); k(f, OP_I32_CONST, 'i'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1282); k(f, OP_I32_CONST, 'n'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1283); k(f, OP_I32_CONST, 'f'); k(f, OP_I32_STORE8, 0);
        k(f, OP_I32_CONST, 1280);
        k(f, OP_I32_CONST, 1281);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k(f, OP_SELECT, 0);
        k(f, OP_I32_CONST, 4);
        k(f, OP_I32_CONST, 3);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k(f, OP_SELECT, 0);
        k(f, OP_RETURN, 0);
    }
    k(f, OP_END, 0);
    // zero -> [−]0[.000…] (the sign of -0.0 is kept)
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x7FFFFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
    k(f, OP_I64_EQZ, 0);
    k_v(f, OP_IF);
    {
        k(f, OP_I32_CONST, 1280); k(f, OP_LOCAL_SET, 18);
        k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
        k_v(f, OP_IF);
        FX_PUT(f, '-');
        k(f, OP_ELSE, 0);
        k(f, OP_END, 0);
        FX_PUT(f, '0');
        k(f, OP_LOCAL_GET, 1);
        k_v(f, OP_IF);
        FX_PUT(f, '.');
        k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 6);
        K_BLOCK_LOOP(f);
        k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_GE_S, 0);
        k(f, OP_BR_IF, 1);
        FX_PUT(f, '0');
        k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_SET, 6);
        k(f, OP_BR, 0);
        K_END_BLOCK_LOOP(f);
        k(f, OP_ELSE, 0);
        k(f, OP_END, 0);
        k(f, OP_I32_CONST, 1280);
        k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, 1280); k(f, OP_I32_SUB, 0);
        k(f, OP_RETURN, 0);
    }
    k(f, OP_END, 0);
    // decompose: sign, m, E (same shape as print_f64)
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 0); k(f, OP_I64_LT_S, 0);
    k(f, OP_LOCAL_SET, 9);
    k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, (u64)0x000FFFFFFFFFFFFFULL); k(f, OP_I64_AND, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I64_CONST, 52); k(f, OP_I64_SHR_U, 0);
    k(f, OP_I32_WRAP_I64, 0); k(f, OP_I32_CONST, 0x7FF); k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 12);
    k(f, OP_LOCAL_GET, 12); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_I64_CONST, (u64)(i64)-1074); k(f, OP_LOCAL_SET, 4);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, (u64)1 << 52); k(f, OP_I64_OR, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 12); k(f, OP_I64_EXTEND_I32_S, 0);
    k(f, OP_I64_CONST, 1075); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_END, 0);
    // normalize m odd
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 1); k(f, OP_I64_AND, 0);
    k(f, OP_I64_EQZ, 0); k(f, OP_I32_EQZ, 0); k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I64_CONST, 1); k(f, OP_I64_SHR_U, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // R, S
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_LOCAL_GET, 3);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_CONST, 1); k(f, OP_I64_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_I64_CONST, 1);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, 1);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_I64_CONST, 1);
    k(f, OP_CALL, ctx.bn_set64);
    k(f, OP_I32_CONST, K_FLT_S);
    k(f, OP_I64_CONST, 1); k(f, OP_LOCAL_GET, 4); k(f, OP_I64_SUB, 0);
    k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_CALL, ctx.bn_shl);
    k(f, OP_END, 0);
    // X scaling: while R >= S: S×=10, X++
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_SET, 5);
    K_BLOCK_LOOP(f);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_I32_CONST, K_FLT_S);
    k(f, OP_CALL, ctx.bn_cmp); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_I32_CONST, K_FLT_S); k(f, OP_CALL, ctx.bn_mul10);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // skip leading zero fractional digits (X counts them down)
    K_BLOCK_LOOP(f);
    KF_NEXT_DIG(f, ctx);
    k(f, OP_LOCAL_GET, 7);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 1); k(f, OP_I64_SUB, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // dig[0] = first significant digit; n = 1
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 7); k(f, OP_I32_STORE8, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 8);
    // needed = (i32)X + prec + 1 — digits through the guard
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 13);
    // if needed >= 2: dig[1..needed) (NEXT_DIG on a drained R
    // yields zeros — the exact tail past exhaustion is all zero)
    k(f, OP_LOCAL_GET, 13); k(f, OP_I32_CONST, 2); k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 13); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    KF_NEXT_DIG(f, ctx);
    KF_STORE_DIG(f, 6, (k(f, OP_LOCAL_GET, 7), (void)0));
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 13); k(f, OP_LOCAL_SET, 8);
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    // idx = (i32)X + prec (the guard digit's index)
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 11);
    // guard = (0 <= idx < n) ? dig[idx] : 0
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 14);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_CONST, 0); k(f, OP_I32_GE_S, 0);
    k(f, OP_LOCAL_GET, 11); k(f, OP_LOCAL_GET, 8); k(f, OP_I32_LT_S, 0);
    k(f, OP_I32_AND, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 11); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_LOCAL_SET, 14);
    k(f, OP_END, 0);
    // round_up: g > 5, or g == 5 with a nonzero remainder or an
    // odd last kept digit (half-even; idx == 0's implicit last
    // kept digit is 0 — even)
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 10);
    k(f, OP_LOCAL_GET, 14); k(f, OP_I32_CONST, 5); k(f, OP_I32_GT_S, 0);
    k(f, OP_LOCAL_GET, 14); k(f, OP_I32_CONST, 5); k(f, OP_I32_EQ, 0);
    k(f, OP_I32_OR, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 14); k(f, OP_I32_CONST, 5); k(f, OP_I32_GT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 10);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_R); k(f, OP_CALL, ctx.bn_is_zero);
    k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 10);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_CONST, 1); k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 11);
    k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 1); k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 10);
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // intc = max(X, 1); total = intc + prec
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 15);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I64_CONST, 0); k(f, OP_I64_GT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0); k(f, OP_LOCAL_SET, 15);
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 15); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 16);
    // A[k] = dig[t], t = (i32)X - intc + k, zeros outside [0, n)
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 16); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_WRAP_I64, 0);
    k(f, OP_LOCAL_GET, 15); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 19);
    k(f, OP_LOCAL_GET, 19); k(f, OP_I32_CONST, 0); k(f, OP_I32_GE_S, 0);
    k(f, OP_LOCAL_GET, 19); k(f, OP_LOCAL_GET, 8); k(f, OP_I32_LT_S, 0);
    k(f, OP_I32_AND, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, K_FLT_DIG); k(f, OP_LOCAL_GET, 19); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // the round-up carry walk: A[j]==9 zeroes and walks left; a
    // non-9 bumps; past the front a '1' grows the integer part.
    // (Depths count if-frames: from inside IF(j<0) the loop is 2
    // and the done-block 3 — the F1.5 print_f64 fix pins this.)
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 17);
    k(f, OP_LOCAL_GET, 10);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 16); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 20);
    k_v(f, OP_BLOCK);
    k_v(f, OP_LOOP);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 9); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0); k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 20); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 20);
    k(f, OP_LOCAL_GET, 20); k(f, OP_I32_CONST, 0); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 1); k(f, OP_LOCAL_SET, 17);
    k(f, OP_BR, 3);   // out of the done-block
    k(f, OP_END, 0);
    k(f, OP_BR, 1);   // next j (the LOOP)
    k(f, OP_ELSE, 0);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // render: [−][carry '1'] intc digits [. prec digits]
    k(f, OP_I32_CONST, 1280); k(f, OP_LOCAL_SET, 18);
    k(f, OP_LOCAL_GET, 9);
    k_v(f, OP_IF);
    FX_PUT(f, '-');
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 17);
    k_v(f, OP_IF);
    FX_PUT(f, '1');
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 15); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 18);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 18);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 1);
    k_v(f, OP_IF);
    FX_PUT(f, '.');
    k(f, OP_LOCAL_GET, 15); k(f, OP_LOCAL_SET, 6);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 16); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 18);
    k(f, OP_I32_CONST, K_FLT_A); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 48); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 18);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    // (1280, c - 1280)
    k(f, OP_I32_CONST, 1280);
    k(f, OP_LOCAL_GET, 18); k(f, OP_I32_CONST, 1280); k(f, OP_I32_SUB, 0);
    #undef FX_PUT
}

// k_sb_fill(sb, ch, n) -> sb: n copies of ch appended (n <= 0 is a
// no-op) — the space-padding tail over append_ch; the move-retire
// law matches sb_cat (r parked in a local, the old block released
// only on a differing pointer).
#define SB_APPEND_RETIRE(f, ctx, SB, R) do { \
    k(f, OP_CALL, (ctx).append); \
    k(f, OP_LOCAL_SET, (R)); \
    k(f, OP_LOCAL_GET, (R)); k(f, OP_LOCAL_GET, (SB)); \
    k(f, OP_I32_NE, 0); \
    k_v(f, OP_IF); \
    k(f, OP_LOCAL_GET, (SB)); \
    k(f, OP_CALL, (ctx).srelease); \
    k(f, OP_END, 0); \
    k(f, OP_LOCAL_GET, (R)); \
    k(f, OP_LOCAL_SET, (SB)); \
} while (0)

// append_ch + retire: same law, the fill twin
#define SB_APPEND_CH_RETIRE(f, ctx, SB, R) do { \
    k(f, OP_CALL, (ctx).append_ch); \
    k(f, OP_LOCAL_SET, (R)); \
    k(f, OP_LOCAL_GET, (R)); k(f, OP_LOCAL_GET, (SB)); \
    k(f, OP_I32_NE, 0); \
    k_v(f, OP_IF); \
    k(f, OP_LOCAL_GET, (SB)); \
    k(f, OP_CALL, (ctx).srelease); \
    k(f, OP_END, 0); \
    k(f, OP_LOCAL_GET, (R)); \
    k(f, OP_LOCAL_SET, (SB)); \
} while (0)

static void build_sb_fill(KFn *f, KCtx ctx) {
    f->nparams = 3;
    for (int i = 0; i < 3; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->nlocals = 1;
    f->locals[0] = VT_I32;   // 3: r
    f->n = 0;
    // n <= 0: no-op
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 0); k(f, OP_I32_LE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2);
    SB_APPEND_CH_RETIRE(f, ctx, 0, 3);
    k(f, OP_LOCAL_GET, 0);
}

// k_sb_zfill(sb, p, l, w) -> sb: the zero-flag render — when the
// text (p, l) is shorter than w, a leading '-' stays first, then
// '0' padding, then the rest of the text; at l >= w it is a plain
// cat. Numbers only (the checker's law); the total text length
// counts toward w.
static void build_sb_zfill(KFn *f, KCtx ctx) {
    f->nparams = 4;
    for (int i = 0; i < 4; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->nlocals = 3;
    f->locals[0] = VT_I32;   // 4: pad
    f->locals[1] = VT_I32;   // 5: the '-' probe
    f->locals[2] = VT_I32;   // 6: r
    f->n = 0;
    // pad = w - l; pad <= 0: plain cat
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 0); k(f, OP_I32_LE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2);
    SB_APPEND_RETIRE(f, ctx, 0, 6);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // sign = (l > 0 && mem[p] == '-')
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 0); k(f, OP_I32_GT_S, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_LOAD8_U, 0); k(f, OP_I32_CONST, 45);
    k(f, OP_I32_EQ, 0);
    k(f, OP_I32_AND, 0);
    k(f, OP_LOCAL_SET, 5);
    k(f, OP_LOCAL_GET, 5);
    k_v(f, OP_IF);
    // '-' first (a one-byte append_ch)
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_I32_CONST, 45);
    k(f, OP_I32_CONST, 1);
    SB_APPEND_CH_RETIRE(f, ctx, 0, 6);
    // p++, l--
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 1);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_ELSE, 0);
    k(f, OP_END, 0);
    // '0' × pad
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_I32_CONST, 48);
    k(f, OP_LOCAL_GET, 4);
    SB_APPEND_CH_RETIRE(f, ctx, 0, 6);
    // the remaining text
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 8); k(f, OP_I32_SUB, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_LOCAL_GET, 2);
    SB_APPEND_RETIRE(f, ctx, 0, 6);
    k(f, OP_LOCAL_GET, 0);
}

// ---- install ------------------------------------------------------------------------------

u32 kernel_install(WModule *m, u32 nwalkers) {
    memset(&k_ids, 0, sizeof k_ids);

    // imports first (fd_write, proc_exit) at indices 0 and 1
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
                    .name = "fd_write", .typeidx = 0 };
    APUSH(m->imports, ifd);
    WImport iex = { .module = "wasi_snapshot_preview1",
                    .name = "proc_exit", .typeidx = 1 };
    APUSH(m->imports, iex);
    WImport ird = { .module = "wasi_snapshot_preview1",
                    .name = "fd_read", .typeidx = 0 };
    APUSH(m->imports, ird);
    const u32 FD_WRITE = 0, PROC_EXIT = 1, FD_READ = 2;

    // state: bump/end init + classes table in a data segment
    memset(k_state, 0, sizeof k_state);
    put_u32(K_OFF_BUMP, K_HEAP_BASE);
    put_u32(K_OFF_END, 65536);
    for (usize i = 0; i < K_NCLASS; i++)
        put_u32(16 + (u32)i * 4, K_CLASSES[i]);
    put_str(K_MSG_EQCYCLE, "eq cycle");
    put_str(K_MSG_HASHCYCLE, "hash cycle");
    WData d = { .bytes = k_state, .len = 8192, .offset = 0 };
    APUSH(m->data, d);
    if (m->mem_min < 2) m->mem_min = 2;

    KCtx ctx = { .fd_write = FD_WRITE, .proc_exit = PROC_EXIT,
                 .fd_read = FD_READ, .path_open = 3, .fd_close = 4,
                 .nwalkers = nwalkers };
    // (import indexes: fd_write 0, proc_exit 1, fd_read 2,
    //  path_open 3, fd_close 4)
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
        ctx.walker_type = 2;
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
    build_alloc(&f, ctx);
    u32 alloc = k_emit(m, &f, "k.alloc");

    memset(&f, 0, sizeof f);
    build_retain(&f);
    u32 retain = k_emit(m, &f, "k.retain");
    ctx.alloc = alloc;
    ctx.retain = retain;

    memset(&f, 0, sizeof f);
    build_release(&f, ctx);
    u32 release = k_emit(m, &f, "k.release");
    ctx.release = release;

    memset(&f, 0, sizeof f);
    build_wretain(&f);
    u32 wretain = k_emit(m, &f, "k.wretain");

    memset(&f, 0, sizeof f);
    build_weak_get(&f, ctx.retain);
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
    memset(&f, 0, sizeof f);
    build_bn_set64(&f);
    ctx.bn_set64 = k_emit(m, &f, "k.bn_set64");
    memset(&f, 0, sizeof f);
    build_bn_shl(&f);
    ctx.bn_shl = k_emit(m, &f, "k.bn_shl");
    memset(&f, 0, sizeof f);
    build_bn_mul10(&f);
    ctx.bn_mul10 = k_emit(m, &f, "k.bn_mul10");
    memset(&f, 0, sizeof f);
    build_bn_cmp(&f);
    ctx.bn_cmp = k_emit(m, &f, "k.bn_cmp");
    memset(&f, 0, sizeof f);
    build_bn_sub(&f);
    ctx.bn_sub = k_emit(m, &f, "k.bn_sub");
    memset(&f, 0, sizeof f);
    build_bn_is_zero(&f);
    ctx.bn_is_zero = k_emit(m, &f, "k.bn_is_zero");
    memset(&f, 0, sizeof f);
    build_fmt_f64_digits(&f, ctx, false);
    ctx.fmt_digits = k_emit(m, &f, "k.fmt_f64_digits");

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
    u32 sprint_bits = k_emit(m, &f, "k.sprint_bits");
    memset(&f, 0, sizeof f);
    build_sprint_f64_fix(&f, ctx);
    u32 sprint_f64_fix = k_emit(m, &f, "k.sprint_f64_fix");
    memset(&f, 0, sizeof f);
    build_sb_fill(&f, ctx);
    u32 sb_fill = k_emit(m, &f, "k.sb_fill");
    memset(&f, 0, sizeof f);
    build_sb_zfill(&f, ctx);
    u32 sb_zfill = k_emit(m, &f, "k.sb_zfill");

    memset(&f, 0, sizeof f);
    build_print_f64(&f, ctx, false);
    u32 print_f64 = k_emit(m, &f, "k.print_f64");

    // the sprint family (format's value-producing twins) + sb_cat
    memset(&f, 0, sizeof f);
    build_print_i64(&f, ctx, true);
    u32 sprint_i64 = k_emit(m, &f, "k.sprint_i64");
    memset(&f, 0, sizeof f);
    build_print_u64(&f, ctx, true);
    u32 sprint_u64 = k_emit(m, &f, "k.sprint_u64");
    memset(&f, 0, sizeof f);
    build_fmt_f64_digits(&f, ctx, true);
    ctx.fmt_digits_sprint = k_emit(m, &f, "k.fmt_digits_sprint");
    memset(&f, 0, sizeof f);
    build_print_f64(&f, ctx, true);
    u32 sprint_f64 = k_emit(m, &f, "k.sprint_f64");

    // exports for testing (the program's own exports join later);
    // the memory export is a WASI command requirement (runtimes
    // refuse a module whose memory is not exported)
    struct { const char *name; u32 idx; } exps[] = {
        { "alloc", alloc }, { "retain", retain }, { "release", release },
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

    k_ids.alloc = alloc;
    k_ids.retain = retain;
    k_ids.release = release;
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

    // the comparison engines (B7.5): eq/hash with their step
    // dispatch types; k_ids.eq/eq_push/eq_fail/hash/h_* fill there
    kernel_eq_install(m, &ctx);
    k_ids.n = (u32)ALEN(m->funcs);
    return k_ids.n;
}
