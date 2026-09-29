// kernel.c — the reclaiming allocator, rc/weak glue, panic, printers
// as wasm functions (B6.2 core). Built through a small instruction
// builder; the block-header law: [rc][wrc][walker_id][size] then data.
//
// Reclamation: k_release decrements rc; at 0 the block is dead — if
// wrc is also 0 it goes on its size class's free list and is ZEROED
// on reuse (the fresh-zero law of spec §1.3). weak views count wrc
// the same way; the last view's release lets a dead block die.

#include "kernel.h"
#include "diag.h"

KernelIds k_ids;

// ---- builder -----------------------------------------------------------------------

#define KMAX 512

typedef struct {
    u32 class_of, panic, fd_write, proc_exit, alloc;
} KCtx;

typedef struct {
    WInstr code[KMAX];
    usize n;
    ValType params[8], results[2], locals[16];
    usize nparams, nresults, nlocals;
    const char *name;
} KFn;

static void k(KFn *f, WOp op, u64 imm) {
    if (f->n >= KMAX) return;
    memset(&f->code[f->n], 0, sizeof(WInstr));
    f->code[f->n].op = op;
    f->code[f->n].imm = imm;
    f->n++;
}

static void k_v(KFn *f, WOp op) {   // void-block control instruction
    if (f->n >= KMAX) return;
    memset(&f->code[f->n], 0, sizeof(WInstr));
    f->code[f->n].op = op;
    f->code[f->n].bt_void = true;
    f->n++;
}

// memory[addr] <- value (i32): addr then value are on the stack
#define K_MEM_STORE() k(f, OP_I32_STORE, 0)
#define K_MEM_LOAD()  k(f, OP_I32_LOAD, 0)
#define K_GC(idx)     k(f, OP_GLOBAL_GET, idx)

static u32 k_emit(WModule *m, KFn *f, const char *name) {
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
    // if class[idx] >= size + 16 { best = idx; break }
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 2); k(f, OP_I32_MUL, 0);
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
static u8 k_state[2048];

static void put_u32(u32 off, u32 v) {
    memcpy(k_state + off, &v, 4);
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
    k(f, OP_I32_CONST, 1024); k(f, OP_I32_CONST, 0);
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

static void build_retain(KFn *f) {
    f->nparams = 1;
    f->params[0] = VT_I32;
    f->n = 0;
    // mem[p] += 1
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 0); K_MEM_LOAD(); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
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
    // rc = mem[p] - 1; mem[p] = rc
    k(f, OP_LOCAL_GET, 0); K_MEM_LOAD(); k(f, OP_I32_CONST, 1);
    k(f, OP_I32_SUB, 0); k(f, OP_LOCAL_SET, 1);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1); K_MEM_STORE();
    // if rc != 0 return
    k(f, OP_LOCAL_GET, 1);
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // walker dispatch: walker_id = mem[p+8]; if != 0 call walkers[id]
    // (registered with the emitters; B7 carries the table)
    // if wrc == 0: free-list push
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
    f->n = 0;
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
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
    // local1 = cursor
    k(f, OP_I32_CONST, 1024); k(f, OP_LOCAL_SET, 2);
    // "panic: " from a data segment (1024+256 = scratch source at 1280)
    // copy loop: src = 1280, len = 7
    k(f, OP_I32_CONST, 1280); k(f, OP_LOCAL_SET, 3);
    k_v(f, OP_LOOP);
    k_v(f, OP_BLOCK);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 1280 + 7);
    k(f, OP_I32_GE_S, 0); k(f, OP_BR_IF, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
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
static void build_print_i64(KFn *f, KCtx ctx) {
    (void)ctx;
    f->nparams = 2;
    f->params[0] = VT_I32;   // fd
    f->params[1] = VT_I64;   // v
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
    // iovec at 1792 = (cursor, 1300-cursor); one write
    k(f, OP_LOCAL_GET, 4); k(f, OP_LOCAL_SET, 6);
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
static void build_print_u64(KFn *f, KCtx ctx) {
    (void)ctx;
    f->nparams = 2;
    f->params[0] = VT_I32;
    f->params[1] = VT_I64;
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

// ---- float printer (B6.3 refines): %.17g shortest-round-trip ----------

static void build_print_f64(KFn *f) {
    (void)f;
    // staged: the emitter wave provides format routing; the kernel's
    // shortest-round-trip float printer lands with B6.3's printf work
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

// k_strcat(a_ptr, a_len, b_ptr, b_len, out_len_ptr) -> block ptr:
// a fresh block [len: u32][bytes...].
static void build_strcat(KFn *f, KCtx ctx) {
    f->nparams = 5;
    for (int i = 0; i < 5; i++) f->params[i] = VT_I32;
    f->nresults = 1;
    f->results[0] = VT_I32;
    f->n = 0;
    f->nlocals = 3;
    for (int i = 0; i < 3; i++) f->locals[i] = VT_I32;
    // local5: block, local6: i
    // block = alloc(4 + alen + blen)
    k(f, OP_I32_CONST, 4);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_CALL, ctx.alloc); k(f, OP_LOCAL_SET, 5);
    // mem[block] = alen + blen; *out_len = same
    k(f, OP_LOCAL_GET, 5);
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE, 0);
    k(f, OP_LOCAL_GET, 4);
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_STORE, 0);
    // copy a: i = 0
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 6);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    // copy b at 4 + alen
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 6);
    k_v(f, OP_LOOP);
    k(f, OP_LOCAL_GET, 6); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_LT_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 6); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0);
    k(f, OP_I32_STORE8, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 6);
    k(f, OP_BR, 1);
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 5);
}

// ---- install ------------------------------------------------------------------------------

u32 kernel_install(WModule *m) {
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
    const u32 FD_WRITE = 0, PROC_EXIT = 1;

    // state: bump/end init + classes table in a data segment
    memset(k_state, 0, sizeof k_state);
    put_u32(K_OFF_BUMP, K_HEAP_BASE);
    put_u32(K_OFF_END, 65536);
    for (usize i = 0; i < K_NCLASS; i++)
        put_u32(16 + (u32)i * 4, K_CLASSES[i]);
    // "panic: " literal at 1280
    memcpy(k_state + 1280, "panic: ", 7);
    WData d = { .bytes = k_state, .len = 2048, .offset = 0 };
    APUSH(m->data, d);
    if (m->mem_min < 2) m->mem_min = 2;

    KCtx ctx = { .fd_write = FD_WRITE, .proc_exit = PROC_EXIT };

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

    memset(&f, 0, sizeof f);
    build_release(&f, ctx);
    u32 release = k_emit(m, &f, "k.release");

    memset(&f, 0, sizeof f);
    build_wretain(&f);
    u32 wretain = k_emit(m, &f, "k.wretain");

    memset(&f, 0, sizeof f);
    build_wrelease(&f, ctx);
    u32 wrelease = k_emit(m, &f, "k.wrelease");

    memset(&f, 0, sizeof f);
    build_print_i64(&f, ctx);
    u32 print_i64 = k_emit(m, &f, "k.print_i64");

    memset(&f, 0, sizeof f);
    build_print_u64(&f, ctx);
    u32 print_u64 = k_emit(m, &f, "k.print_u64");

    memset(&f, 0, sizeof f);
    build_strequal(&f);
    u32 strequal = k_emit(m, &f, "k.strequal");

    memset(&f, 0, sizeof f);
    build_strcat(&f, ctx);
    u32 strcat = k_emit(m, &f, "k.strcat");

    memset(&f, 0, sizeof f);
    build_print_f64(&f);
    u32 print_f64 = k_emit(m, &f, "k.print_f64");

    // exports for testing (the program's own exports join later);
    // the memory export is a WASI command requirement (runtimes
    // refuse a module whose memory is not exported)
    struct { const char *name; u32 idx; } exps[] = {
        { "alloc", alloc }, { "retain", retain }, { "release", release },
        { "wretain", wretain }, { "wrelease", wrelease }, { "panic", panic },
        { "print_i64", print_i64 }, { "print_u64", print_u64 },
        { "print_f64", print_f64 },
        { "strequal", strequal }, { "strcat", strcat },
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
    k_ids.wrelease = wrelease;
    k_ids.panic = panic;
    k_ids.print_i64 = print_i64;
    k_ids.print_u64 = print_u64;
    k_ids.print_f64 = print_f64;
    k_ids.strequal = strequal;
    k_ids.strcat = strcat;
    k_ids.n = (u32)ALEN(m->funcs);
    return k_ids.n;
}
