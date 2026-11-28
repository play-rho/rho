// kernel_eq.c — the eq/hash comparison engines (B7.5): iterative
// slot-walker dispatch so comparison depth never consumes the call
// stack (type-system §10), with grey/black memo tables for DAG
// sharing and the defined cycle panics ("eq cycle", "hash cycle").
//
// The emitters register per-type STEP fns in table 0 (ids continue
// the walker space). Eq steps (a_ptr, b_ptr) compare inline slots
// themselves (failing through k.eq_fail) and push managed pairs via
// k.eq_push. Hash steps (ptr, phase) run one slot per call — phase
// 255 returns the slot count, phase i folds slot i's bytes into the
// top frame's FNV accumulator (k.h_* helpers) or pushes a managed
// child (k.h_push); the engine folds each completed child's subhash
// into its parent at the exact declaration-order position (the byte
// law), so sharing never influences a result and equal structures
// hash identically whatever their sharing shape.

#include "kernel_i.h"
#include "check_i.h"

// state word offsets within each engine's block
#define ES_SP     0
#define ES_SBASE  4
#define ES_STOP   8
#define ES_MBASE 12
#define ES_MCAP  16
#define ES_MFILL 20
#define ES_RUN   24   // u64
#define ES_RESULT 32  // eq only

#define EQ_ENT   16   // {step, a, b}
#define HASH_FR  32   // step@0 ptr@4 memoent@8 nslots@16 next@20 acc@24
#define MEMO_ENT 24
// eq memo:   {stamp u64@0, a@8, b@12, color@16}
// hash memo: {stamp u64@0, addr@8, color@12, subhash u64@16}

// Declare wasm local `abs` (params occupy 0..np-1; k_emit appends
// f->locals after the params, so the array slot is abs-np).
static void loc(KFn *f, int abs, ValType t, int np) {
    f->locals[abs - np] = t;
    if (abs - np + 1 > (int)f->nlocals) f->nlocals = abs - np + 1;
}

static void k_mix2(KFn *f, int dst, int la, int lb) {
    k(f, OP_LOCAL_GET, la); k(f, OP_I32_CONST, 0x9E3779B1);
    k(f, OP_I32_MUL, 0);
    k(f, OP_LOCAL_GET, lb); k(f, OP_I32_CONST, 0x85EBCA77);
    k(f, OP_I32_MUL, 0);
    k(f, OP_I32_XOR, 0);
    k(f, OP_LOCAL_SET, dst);
}

static void k_ld(KFn *f, u32 off, u32 word) {   // push mem[off+word]
    k(f, OP_I32_CONST, off + word); K_MEM_LOAD();
}
// push a state-word address — wasm stores take [addr, value], so a
// state store is: k_sa(...); <push value>; K_MEM_STORE()
static void k_sa(KFn *f, u32 off, u32 word) {
    k(f, OP_I32_CONST, off + word);
}
// store the current stack-top into a state word via a scratch local
// (for values computed before the address)
static void k_pop_st(KFn *f, u32 off, u32 word, int ltmp, int np) {
    loc(f, ltmp, VT_I32, np);
    k(f, OP_LOCAL_SET, ltmp);
    k_sa(f, off, word);
    k(f, OP_LOCAL_GET, ltmp);
    K_MEM_STORE();
}

// ---- scratch init ------------------------------------------------------------------
// locals: np=0 -> local 0 = block ptr
static void build_scratch(KFn *f, u32 off, u32 stack_bytes, u32 ent,
                          u32 alloc) {
    f->n = 0;
    loc(f, 0, VT_I32, 0);
    k_ld(f, off, ES_SBASE);
    k_v(f, OP_IF);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_I32_CONST, stack_bytes); k(f, OP_CALL, alloc);
    k(f, OP_I32_CONST, K_HDR_BYTES); k(f, OP_I32_ADD, 0); k(f, OP_LOCAL_SET, 0);
    k_sa(f, off, ES_SBASE); k(f, OP_LOCAL_GET, 0); K_MEM_STORE();
    k_sa(f, off, ES_STOP);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, stack_bytes); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k_sa(f, off, ES_SP);
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, ent); k(f, OP_I32_SUB, 0);
    K_MEM_STORE();
    k(f, OP_I32_CONST, 128 * MEMO_ENT); k(f, OP_CALL, alloc);
    k(f, OP_I32_CONST, K_HDR_BYTES); k(f, OP_I32_ADD, 0); k(f, OP_LOCAL_SET, 0);
    k_sa(f, off, ES_MBASE); k(f, OP_LOCAL_GET, 0); K_MEM_STORE();
    k_sa(f, off, ES_MCAP); k(f, OP_I32_CONST, 128); K_MEM_STORE();
    k_sa(f, off, ES_MFILL); k(f, OP_I32_CONST, 0); K_MEM_STORE();
}

// ---- memo probe --------------------------------------------------------------------
// eq: params (a,b); hash: params (addr). Result: entry addr or 0.
// locals: np+0=h np+1=idx np+2=entry np+3=cap np+4=stamp(i64) np+5=run(i64)
static void build_memo_find(KFn *f, u32 off, bool two_keys, int np) {
    int L_h = np, L_idx = np + 1, L_ent = np + 2, L_cap = np + 3,
        L_stamp = np + 4, L_run = np + 5, L_steps = np + 6;
    loc(f, L_h, VT_I32, np); loc(f, L_idx, VT_I32, np);
    loc(f, L_ent, VT_I32, np); loc(f, L_cap, VT_I32, np);
    loc(f, L_stamp, VT_I64, np); loc(f, L_run, VT_I64, np);
    loc(f, L_steps, VT_I32, np);
    if (two_keys) k_mix2(f, L_h, 0, 1);
    else {
        k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 0x9E3779B1);
        k(f, OP_I32_MUL, 0); k(f, OP_LOCAL_SET, L_h);
    }
    k_ld(f, off, ES_MCAP); k(f, OP_LOCAL_SET, L_cap);
    k(f, OP_LOCAL_GET, L_h);
    k(f, OP_LOCAL_GET, L_h); k(f, OP_I32_CONST, 16); k(f, OP_I32_SHR_U, 0);
    k(f, OP_I32_XOR, 0);
    k(f, OP_LOCAL_GET, L_cap); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_AND, 0); k(f, OP_LOCAL_SET, L_idx);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, L_steps);
    k_v(f, OP_LOOP);
    k_ld(f, off, ES_MBASE);
    k(f, OP_LOCAL_GET, L_idx); k(f, OP_I32_CONST, MEMO_ENT); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_LOCAL_SET, L_ent);
    k(f, OP_LOCAL_GET, L_ent); k(f, OP_I64_LOAD, 0); k(f, OP_LOCAL_SET, L_stamp);
    k(f, OP_LOCAL_GET, L_stamp); k(f, OP_I64_CONST, 0); k(f, OP_I64_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_I32_CONST, off + ES_RUN); k(f, OP_I64_LOAD, 0);
    k(f, OP_LOCAL_SET, L_run);
    k(f, OP_LOCAL_GET, L_stamp); k(f, OP_LOCAL_GET, L_run); k(f, OP_I64_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, L_ent); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 0); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);   // IF (key matches)
    if (two_keys) {
        k(f, OP_LOCAL_GET, L_ent); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
        K_MEM_LOAD();
        k(f, OP_LOCAL_GET, 1); k(f, OP_I32_EQ, 0);
        k_v(f, OP_IF);
    }
    k(f, OP_LOCAL_GET, L_ent); k(f, OP_RETURN, 0);
    if (two_keys) {   // close IF(b), IF(a), IF(stamp==run)
        k(f, OP_END, 0); k(f, OP_END, 0); k(f, OP_END, 0);
    } else {          // close IF(a), IF(stamp==run)
        k(f, OP_END, 0); k(f, OP_END, 0);
    }
    // a saturated table (fill drift can mask the grow trigger)
    // holds the key nowhere: after cap probes the whole table was
    // seen — a defined miss, never an endless probe
    k(f, OP_LOCAL_GET, L_steps); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, L_steps);
    k(f, OP_LOCAL_GET, L_steps); k(f, OP_LOCAL_GET, L_cap);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, 0); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, L_idx); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, L_cap); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_AND, 0); k(f, OP_LOCAL_SET, L_idx);
    k(f, OP_BR, 0);
    k(f, OP_END, 0);
    k(f, OP_UNREACHABLE, 0);   // the probe loop only exits by return
}

// ---- memo grow ---------------------------------------------------------------------
// Double the table; keep entries whose stamp is the current run or
// whose color is grey (pending in a suspended outer run — dropping
// grey would break that run's cycle detection).
// locals (np=0): 0=old_base 1=old_cap 2=new_base 3=i 4=src 5=idx
//                6=h 7=dst 8=run(i64) 9=stamp(i64) 10=ka 11=kb
static void build_memo_grow(KFn *f, u32 off, bool two_keys, u32 alloc) {
    f->n = 0;
    for (int i = 0; i <= 11; i++) loc(f, i, i == 8 || i == 9 ? VT_I64 : VT_I32, 0);
    u32 color_off = two_keys ? 16 : 12;
    k_ld(f, off, ES_MBASE); k(f, OP_LOCAL_SET, 0);
    k_ld(f, off, ES_MCAP); k(f, OP_LOCAL_SET, 1);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 2); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_CONST, MEMO_ENT); k(f, OP_I32_MUL, 0);
    k(f, OP_CALL, alloc);
    k(f, OP_I32_CONST, K_HDR_BYTES); k(f, OP_I32_ADD, 0); k(f, OP_LOCAL_SET, 2);
    k_sa(f, off, ES_MBASE); k(f, OP_LOCAL_GET, 2); K_MEM_STORE();
    k_sa(f, off, ES_MCAP);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_CONST, 2); k(f, OP_I32_MUL, 0);
    K_MEM_STORE();
    k_sa(f, off, ES_MFILL); k(f, OP_I32_CONST, 0); K_MEM_STORE();
    k(f, OP_I32_CONST, off + ES_RUN); k(f, OP_I64_LOAD, 0);
    k(f, OP_LOCAL_SET, 8);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 3);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 1); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 3);
    k(f, OP_I32_CONST, MEMO_ENT); k(f, OP_I32_MUL, 0); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I64_LOAD, 0); k(f, OP_LOCAL_SET, 9);
    // keep = stamp != 0 && (stamp == run || color == grey(1))
    k(f, OP_LOCAL_GET, 9); k(f, OP_I64_EQZ, 0);
    k_t(f, OP_IF, VT_I32);
    k(f, OP_I32_CONST, 0);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 9); k(f, OP_LOCAL_GET, 8); k(f, OP_I64_EQ, 0);
    k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, color_off); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_EQ, 0);
    k(f, OP_I32_OR, 0);
    k(f, OP_END, 0);
    k_v(f, OP_IF);
    // hash the key(s) into the new table
    k(f, OP_LOCAL_GET, 4); K_MEM_LOAD(); k(f, OP_LOCAL_SET, 10);
    if (two_keys) {
        k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
        K_MEM_LOAD(); k(f, OP_LOCAL_SET, 11);
        k_mix2(f, 6, 10, 11);
    } else {
        k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 0x9E3779B1);
        k(f, OP_I32_MUL, 0); k(f, OP_LOCAL_SET, 6);
    }
    k(f, OP_LOCAL_GET, 6);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 16); k(f, OP_I32_SHR_U, 0);
    k(f, OP_I32_XOR, 0);
    k_ld(f, off, ES_MCAP); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_AND, 0); k(f, OP_LOCAL_SET, 5);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 5);
    k(f, OP_I32_CONST, MEMO_ENT); k(f, OP_I32_MUL, 0); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 7);
    k(f, OP_LOCAL_GET, 7); k(f, OP_I64_LOAD, 0); k(f, OP_I64_EQZ, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, 5); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k_ld(f, off, ES_MCAP); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_AND, 0); k(f, OP_LOCAL_SET, 5);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // copy the entry
    k(f, OP_LOCAL_GET, 7); k(f, OP_LOCAL_GET, 9); k(f, OP_I64_STORE, 0);
    k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 10); K_MEM_STORE();
    if (two_keys) {
        k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_GET, 11); K_MEM_STORE();
        k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
        K_MEM_LOAD(); K_MEM_STORE();
    } else {
        k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
        K_MEM_LOAD(); K_MEM_STORE();
        k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_GET, 4); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
        k(f, OP_I64_LOAD, 0); k(f, OP_I64_STORE, 0);
    }
    k_ld(f, off, ES_MFILL); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k_pop_st(f, off, ES_MFILL, 11, 0);
    k(f, OP_END, 0);   // keep-if
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
}

// ---- memo grey insert ----------------------------------------------------------------
// Claim a slot for the key (any empty or stale non-grey slot),
// coloring it grey. Result: the entry addr.
// locals: np+0=h np+1=idx np+2=entry np+3=cap np+4=run(i64) np+5=stamp(i64)
static void build_memo_grey(KFn *f, u32 off, bool two_keys, int np,
                            u32 grow_fn) {
    int L_h = np, L_idx = np + 1, L_ent = np + 2, L_cap = np + 3,
        L_run = np + 4, L_stamp = np + 5, L_steps = np + 7;
    loc(f, L_h, VT_I32, np); loc(f, L_idx, VT_I32, np);
    loc(f, L_ent, VT_I32, np); loc(f, L_cap, VT_I32, np);
    loc(f, L_run, VT_I64, np); loc(f, L_stamp, VT_I64, np);
    loc(f, L_steps, VT_I32, np);
    u32 color_off = two_keys ? 16 : 12;
    k_ld(f, off, ES_MFILL); k(f, OP_I32_CONST, 2); k(f, OP_I32_MUL, 0);
    k_ld(f, off, ES_MCAP); k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_CALL, grow_fn);
    k(f, OP_END, 0);
    if (two_keys) k_mix2(f, L_h, 0, 1);
    else {
        k(f, OP_LOCAL_GET, 0); k(f, OP_I32_CONST, 0x9E3779B1);
        k(f, OP_I32_MUL, 0); k(f, OP_LOCAL_SET, L_h);
    }
    k_v(f, OP_LOOP);   // retry: re-seed the probe after a saturation grow
    k_ld(f, off, ES_MCAP); k(f, OP_LOCAL_SET, L_cap);
    k(f, OP_LOCAL_GET, L_h);
    k(f, OP_LOCAL_GET, L_h); k(f, OP_I32_CONST, 16); k(f, OP_I32_SHR_U, 0);
    k(f, OP_I32_XOR, 0);
    k(f, OP_LOCAL_GET, L_cap); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_AND, 0); k(f, OP_LOCAL_SET, L_idx);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, L_steps);
    k(f, OP_I32_CONST, off + ES_RUN); k(f, OP_I64_LOAD, 0);
    k(f, OP_LOCAL_SET, L_run);
    k_v(f, OP_LOOP);
    k_ld(f, off, ES_MBASE);
    k(f, OP_LOCAL_GET, L_idx); k(f, OP_I32_CONST, MEMO_ENT); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_ADD, 0); k(f, OP_LOCAL_SET, L_ent);
    k(f, OP_LOCAL_GET, L_ent); k(f, OP_I64_LOAD, 0); k(f, OP_LOCAL_SET, L_stamp);
    // claimable: stamp == 0, or stale (stamp != run) and not grey
    k(f, OP_LOCAL_GET, L_stamp); k(f, OP_I64_EQZ, 0);
    k(f, OP_LOCAL_GET, L_stamp); k(f, OP_LOCAL_GET, L_run);
    k(f, OP_I64_NE, 0);
    k(f, OP_LOCAL_GET, L_ent); k(f, OP_I32_CONST, color_off); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_NE, 0);
    k(f, OP_I32_AND, 0);
    k(f, OP_I32_OR, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, L_ent); k(f, OP_LOCAL_GET, L_run); k(f, OP_I64_STORE, 0);
    k(f, OP_LOCAL_GET, L_ent); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 0); K_MEM_STORE();
    if (two_keys) {
        k(f, OP_LOCAL_GET, L_ent); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
        k(f, OP_LOCAL_GET, 1); K_MEM_STORE();
    }
    k(f, OP_LOCAL_GET, L_ent); k(f, OP_I32_CONST, color_off); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 1); K_MEM_STORE();
    // occupancy, not claims: only a fresh (empty) slot grows the
    // fill — claiming a stale slot trades occupants, and counting
    // those pushed the table into spurious grows until the size
    // arithmetic crossed the i32 ceiling (defect 74's trap)
    k(f, OP_LOCAL_GET, L_stamp); k(f, OP_I64_EQZ, 0);
    k_v(f, OP_IF);
    k_ld(f, off, ES_MFILL); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k_pop_st(f, off, ES_MFILL, np + 6, np);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, L_ent); k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // a saturated table (fill drift can mask the load-factor
    // trigger) still must hand out a slot: after cap probes every
    // slot is current-run or grey — grow (which recounts fill and
    // drops stale) and re-seed the probe
    k(f, OP_LOCAL_GET, L_steps); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, L_steps);
    k(f, OP_LOCAL_GET, L_steps); k(f, OP_LOCAL_GET, L_cap);
    k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_CALL, grow_fn);
    k(f, OP_BR, 1);   // the retry loop
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, L_idx); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, L_cap); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_AND, 0); k(f, OP_LOCAL_SET, L_idx);
    k(f, OP_BR, 0);
    k(f, OP_END, 0);   // probe loop
    k(f, OP_END, 0);   // retry loop
    k(f, OP_UNREACHABLE, 0);   // the probe loop only exits by return
}

// ---- stack growth ---------------------------------------------------------------------
// Ensure room for one more entry of `esz` bytes; copies the live
// region into a double-size block when full and adjusts state sp.
// l0/l1/l2: locals (l0=old_base, l1=src, l2=new_base)
static void emit_stack_grow(KFn *f, u32 off, u32 esz, u32 alloc,
                            int np, int l0, int l1, int l2, int ltmp) {
    loc(f, l0, VT_I32, np); loc(f, l1, VT_I32, np); loc(f, l2, VT_I32, np);
    k_ld(f, off, ES_SP); k(f, OP_I32_CONST, esz); k(f, OP_I32_ADD, 0);
    k_ld(f, off, ES_STOP); k(f, OP_I32_GT_U, 0);
    k_v(f, OP_IF);
    k_ld(f, off, ES_SBASE); k(f, OP_LOCAL_SET, l0);
    // new = alloc((top-base)*2) + HDR
    k_ld(f, off, ES_STOP);
    k(f, OP_LOCAL_GET, l0); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 2); k(f, OP_I32_MUL, 0);
    k(f, OP_CALL, alloc);
    k(f, OP_I32_CONST, K_HDR_BYTES); k(f, OP_I32_ADD, 0); k(f, OP_LOCAL_SET, l2);
    k_sa(f, off, ES_SBASE); k(f, OP_LOCAL_GET, l2); K_MEM_STORE();
    k_sa(f, off, ES_STOP);
    k(f, OP_LOCAL_GET, l2);
    k_ld(f, off, ES_STOP); k(f, OP_LOCAL_GET, l0); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, 2); k(f, OP_I32_MUL, 0);
    k(f, OP_I32_ADD, 0); K_MEM_STORE();
    // copy words [base .. sp+esz-4], high to low (dest > src)
    k_ld(f, off, ES_SP); k(f, OP_I32_CONST, esz - 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, l1);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, l1); k(f, OP_LOCAL_GET, l0); k(f, OP_I32_LT_U, 0);
    k(f, OP_BR_IF, 1);
    k(f, OP_LOCAL_GET, l2);
    k(f, OP_LOCAL_GET, l1); k(f, OP_LOCAL_GET, l0); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, l1); K_MEM_LOAD(); K_MEM_STORE();
    k(f, OP_LOCAL_GET, l1); k(f, OP_I32_CONST, 4); k(f, OP_I32_SUB, 0);
    k(f, OP_LOCAL_SET, l1);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // sp += (new_base - old_base)
    k_ld(f, off, ES_SP);
    k(f, OP_LOCAL_GET, l2); k(f, OP_LOCAL_GET, l0); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_ADD, 0); k_pop_st(f, off, ES_SP, ltmp, np);
    k(f, OP_END, 0);
}

// ---- the pure fold helpers ---------------------------------------------------------------
// Each folds one value's bytes into an accumulator: (acc, v) -> acc'.
// The byte law (type-system §15): integers/floats little-endian bit
// patterns, floats normalized (-0.0 folds as +0.0), bool one byte,
// string content bytes. Steps and top-level sites share them.

static void emit_fold_i64(KFn *f, int lv, int nbytes, int l_acc) {
    for (int i = 0; i < nbytes; i++) {
        k(f, OP_LOCAL_GET, l_acc);
        k(f, OP_LOCAL_GET, lv);
        k(f, OP_I64_CONST, 8 * i); k(f, OP_I64_SHR_U, 0);
        k(f, OP_I64_CONST, 0xFF); k(f, OP_I64_AND, 0);
        k(f, OP_I64_XOR, 0);
        k(f, OP_I64_CONST, K_FNV_PRIME); k(f, OP_I64_MUL, 0);
        k(f, OP_LOCAL_SET, l_acc);
    }
}

// k.fnv_i32(acc, v) — locals: 2 tmp(i64)
static void build_fnv_i32(KFn *f) {
    f->nparams = 2; f->params[0] = VT_I64; f->params[1] = VT_I32;
    f->nresults = 1; f->results[0] = VT_I64;
    f->n = 0;
    loc(f, 2, VT_I64, 2);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I64_EXTEND_I32_U, 0); k(f, OP_LOCAL_SET, 2);
    emit_fold_i64(f, 2, 4, 0);
    k(f, OP_LOCAL_GET, 0);
}

// k.fnv_bool(acc, v) — one byte
static void build_fnv_bool(KFn *f) {
    f->nparams = 2; f->params[0] = VT_I64; f->params[1] = VT_I32;
    f->nresults = 1; f->results[0] = VT_I64;
    f->n = 0;
    loc(f, 2, VT_I64, 2);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I64_EXTEND_I32_U, 0); k(f, OP_LOCAL_SET, 2);
    emit_fold_i64(f, 2, 1, 0);
    k(f, OP_LOCAL_GET, 0);
}

// k.fnv_i64(acc, v) — the 64-lane mix (P6's hash-function cut,
// landed on the hashwalk measurement: the byte fold's 24-op
// decomposition moved the bench's worst cell ~6% on the WAT probe,
// and the mix folds better than the truncated byte chain besides).
// One xor chains the caller's accumulator, then three multiply-shift
// rounds give the avalanche. Hash VALUES move (Map iteration order
// is not spec'd); the (acc, v) fold signature and the byte lanes'
// own shapes stay.
static void build_fnv_i64(KFn *f) {
    f->nparams = 2; f->params[0] = VT_I64; f->params[1] = VT_I64;
    f->nresults = 1; f->results[0] = VT_I64;
    f->n = 0;
    loc(f, 2, VT_I64, 2);
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 1);
    k(f, OP_I64_XOR, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, 30); k(f, OP_I64_SHR_U, 0);
    k(f, OP_I64_XOR, 0);
    k(f, OP_I64_CONST, K_MIX64_A); k(f, OP_I64_MUL, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, 27); k(f, OP_I64_SHR_U, 0);
    k(f, OP_I64_XOR, 0);
    k(f, OP_I64_CONST, K_MIX64_B); k(f, OP_I64_MUL, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 2);
    k(f, OP_I64_CONST, 31); k(f, OP_I64_SHR_U, 0);
    k(f, OP_I64_XOR, 0);
    k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 2);
}

// k.fnv_f32(acc, v) — normalize -0.0 to +0.0, then the 4 pattern bytes.
static void build_fnv_f32(KFn *f) {
    f->nparams = 2; f->params[0] = VT_I64; f->params[1] = VT_F32;
    f->nresults = 1; f->results[0] = VT_I64;
    f->n = 0;
    loc(f, 2, VT_I64, 2);
    k(f, OP_LOCAL_GET, 1); k(f, OP_F32_CONST, 0);
    k(f, OP_F32_EQ, 0);
    k_t(f, OP_IF, VT_I32);
    k(f, OP_I32_CONST, 0);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I32_REINTERPRET_F32, 0);
    k(f, OP_END, 0);
    k(f, OP_I64_EXTEND_I32_U, 0); k(f, OP_LOCAL_SET, 2);
    emit_fold_i64(f, 2, 4, 0);
    k(f, OP_LOCAL_GET, 0);
}

// k.fnv_f64(acc, v) — normalize, then the 8 pattern bytes.
static void build_fnv_f64(KFn *f) {
    f->nparams = 2; f->params[0] = VT_I64; f->params[1] = VT_F64;
    f->nresults = 1; f->results[0] = VT_I64;
    f->n = 0;
    loc(f, 2, VT_I64, 2);
    k(f, OP_LOCAL_GET, 1); k(f, OP_F64_CONST, 0);
    k(f, OP_F64_EQ, 0);
    k_t(f, OP_IF, VT_I64);
    k(f, OP_I64_CONST, 0);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_I64_REINTERPRET_F64, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_SET, 2);
    emit_fold_i64(f, 2, 8, 0);
    k(f, OP_LOCAL_GET, 0);
}

// k.fnv_str(acc, ptr, len) — fold content bytes. locals: 3 i
static void build_fnv_str(KFn *f) {
    f->nparams = 3;
    f->params[0] = VT_I64; f->params[1] = VT_I32; f->params[2] = VT_I32;
    f->nresults = 1; f->results[0] = VT_I64;
    f->n = 0;
    loc(f, 3, VT_I32, 3);
    k(f, OP_I32_CONST, 0); k(f, OP_LOCAL_SET, 3);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 2); k(f, OP_I32_GE_S, 0);
    k(f, OP_BR_IF, 1);
    // acc = (acc ^ byte) * PRIME
    k(f, OP_LOCAL_GET, 0);
    k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LOAD8_U, 0); k(f, OP_I64_EXTEND_I32_U, 0);
    k(f, OP_I64_XOR, 0);
    k(f, OP_I64_CONST, K_FNV_PRIME); k(f, OP_I64_MUL, 0); k(f, OP_LOCAL_SET, 0);
    k(f, OP_LOCAL_GET, 3); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 3);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 0);
}

// ---- eq: fail / push / engine ----------------------------------------------------------

// k.eq_fail()
static void build_eq_fail(KFn *f) {
    f->n = 0;
    k_sa(f, K_OFF_EQ, ES_RESULT); k(f, OP_I32_CONST, 0); K_MEM_STORE();
}

// k.eq_push(step, a, b) — locals: 3=old_base 4=src 5=new_base
static void build_eq_push(KFn *f, u32 scratch_fn, u32 alloc) {
    f->nparams = 3;
    f->params[0] = VT_I32; f->params[1] = VT_I32; f->params[2] = VT_I32;
    f->n = 0;
    loc(f, 3, VT_I32, 3); loc(f, 4, VT_I32, 3); loc(f, 5, VT_I32, 3);
    k_ld(f, K_OFF_EQ, ES_SBASE); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF); k(f, OP_CALL, scratch_fn); k(f, OP_END, 0);
    emit_stack_grow(f, K_OFF_EQ, EQ_ENT, alloc, 3, 3, 4, 5, 6);
    // sp += 16; write the entry
    k_ld(f, K_OFF_EQ, ES_SP); k(f, OP_I32_CONST, EQ_ENT); k(f, OP_I32_ADD, 0);
    k_pop_st(f, K_OFF_EQ, ES_SP, 6, 3);
    k_ld(f, K_OFF_EQ, ES_SP); k(f, OP_LOCAL_GET, 0); K_MEM_STORE();
    k_ld(f, K_OFF_EQ, ES_SP); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 1); K_MEM_STORE();
    k_ld(f, K_OFF_EQ, ES_SP); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); K_MEM_STORE();
}

// k.eq(step, a, b) -> i32 — the eq engine.
// params: step,a,b; locals: 3=saved_sp 4=saved_base 5=nested_base
// 6=saved_run(i64) 7=saved_res 8=estep 9=ea 10=eb 11=entry 12=res
static void build_eq(KFn *f, KCtx *ctx, u32 scratch_fn, u32 find_fn,
                     u32 grey_fn, u32 push_fn) {
    f->nparams = 3;
    f->params[0] = VT_I32; f->params[1] = VT_I32; f->params[2] = VT_I32;
    f->nresults = 1; f->results[0] = VT_I32;
    f->n = 0;
    for (int i = 3; i <= 13; i++) loc(f, i, VT_I32, 3);
    loc(f, 6, VT_I64, 3);
    k_ld(f, K_OFF_EQ, ES_SBASE); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF); k(f, OP_CALL, scratch_fn); k(f, OP_END, 0);
    // save the outer run's state
    k_ld(f, K_OFF_EQ, ES_SP); k(f, OP_LOCAL_SET, 3);
    k_ld(f, K_OFF_EQ, ES_SBASE); k(f, OP_LOCAL_SET, 4);
    k_ld(f, K_OFF_EQ, ES_RESULT); k(f, OP_LOCAL_SET, 7);
    // fresh run: the counter is global and monotonic (never restored)
    // so a finished run's stamps can never alias a later run's
    k(f, OP_I32_CONST, K_OFF_EQ + ES_RUN);
    k(f, OP_I32_CONST, K_OFF_EQ + ES_RUN); k(f, OP_I64_LOAD, 0);
    k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_I64_STORE, 0);
    k_sa(f, K_OFF_EQ, ES_RESULT); k(f, OP_I32_CONST, 1); K_MEM_STORE();
    // this run's bottom marker as an OFFSET above sbase — the stack
    // region may move (grow) mid-run, so an absolute nested_base
    // would go stale
    k(f, OP_LOCAL_GET, 3); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, EQ_ENT); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 5);
    // initial push (state sp still == saved_sp = the bottom - 16)
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1); k(f, OP_LOCAL_GET, 2);
    k(f, OP_CALL, push_fn);
    K_BLOCK_LOOP(f);
    // fail fast
    k_ld(f, K_OFF_EQ, ES_RESULT); k(f, OP_I32_EQZ, 0);
    k(f, OP_BR_IF, 1);
    // empty for this run: sp < sbase + bottom-offset
    k_ld(f, K_OFF_EQ, ES_SP);
    k_ld(f, K_OFF_EQ, ES_SBASE); k(f, OP_LOCAL_GET, 5); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LT_U, 0);
    k(f, OP_BR_IF, 1);
    // pop (estep, ea, eb)
    k_ld(f, K_OFF_EQ, ES_SP); K_MEM_LOAD(); k(f, OP_LOCAL_SET, 8);
    k_ld(f, K_OFF_EQ, ES_SP); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_LOCAL_SET, 9);
    k_ld(f, K_OFF_EQ, ES_SP); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_LOCAL_SET, 10);
    k_ld(f, K_OFF_EQ, ES_SP); k(f, OP_I32_CONST, EQ_ENT); k(f, OP_I32_SUB, 0);
    k_pop_st(f, K_OFF_EQ, ES_SP, 13, 3);
    // a sentinel entry (step 0) black-marks the pair whose children
    // have all settled — the pair stays grey while any descendant
    // may still re-probe it, which is exactly the cycle window
    k(f, OP_LOCAL_GET, 8); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 9); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 2); K_MEM_STORE();
    k(f, OP_BR, 1);   // the loop (br 0 would only leave this IF)
    k(f, OP_END, 0);
    // memo: grey -> cycle panic; black -> skip
    k(f, OP_LOCAL_GET, 9); k(f, OP_LOCAL_GET, 10);
    k(f, OP_CALL, find_fn); k(f, OP_LOCAL_SET, 11);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_MSG_EQCYCLE); k(f, OP_I32_CONST, 8);
    k(f, OP_CALL, ctx->panic); k(f, OP_UNREACHABLE, 0);
    k(f, OP_END, 0);
    k(f, OP_BR, 1);   // black: next entry (loop label)
    k(f, OP_END, 0);
    // fresh pair: grey-mark, push the black-marking sentinel, THEN
    // run the step — the step's pairs land above the sentinel, so it
    // pops only after every descendant of this pair has settled, and
    // the pair stays grey through that whole window (the cycle check)
    k(f, OP_LOCAL_GET, 9); k(f, OP_LOCAL_GET, 10);
    k(f, OP_CALL, grey_fn); k(f, OP_LOCAL_SET, 11);
    k(f, OP_I32_CONST, 0);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_CONST, 0);
    k(f, OP_CALL, push_fn);
    k(f, OP_LOCAL_GET, 9); k(f, OP_LOCAL_GET, 10); k(f, OP_LOCAL_GET, 8);
    k(f, OP_CALL_INDIRECT, ctx->eq_step_type);
    k(f, OP_BR, 0);   // next entry
    K_END_BLOCK_LOOP(f);
    // an aborted run's grey pairs would sit unclaimable forever
    // (the grow pass keeps grey for SUSPENDED runs) — walk this
    // run's stack interval and empty exactly the entries this run
    // grey-marked. Defect 80: a SENTINEL slot (step 0) carries the
    // grey entry's ADDRESS at +4 — empty it directly; a plain
    // slot's pair was never grey-marked (greying happens at pop),
    // so the legacy find() path is a no-op safety net. The old
    // walk called find() on every slot — sentinels hold (addr, 0),
    // never a pair key, so EVERY abort leaked its greys and the
    // memo fill drifted +1/run into superlinear probing.
    k_ld(f, K_OFF_EQ, ES_SBASE); k(f, OP_LOCAL_GET, 5); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 9);
    K_BLOCK_LOOP(f);
    k(f, OP_LOCAL_GET, 9);
    k_ld(f, K_OFF_EQ, ES_SP);
    k(f, OP_I32_GT_S, 0);
    k(f, OP_BR_IF, 1);
    // sentinel (step word 0): entry = load(slot+4)
    k(f, OP_LOCAL_GET, 9); k(f, OP_I32_LOAD, 0);
    k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 9); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_SET, 11);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I64_LOAD, 0);
    k(f, OP_I64_CONST, 0); k(f, OP_I64_NE, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I64_CONST, 0); k(f, OP_I64_STORE, 0);
    k_sa(f, K_OFF_EQ, ES_MFILL);
    k_ld(f, K_OFF_EQ, ES_MFILL); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    K_MEM_STORE();
    k(f, OP_END, 0);
    k(f, OP_ELSE, 0);
    // plain slot: the legacy find path
    k(f, OP_LOCAL_GET, 9); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 9); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD();
    k(f, OP_CALL, find_fn); k(f, OP_LOCAL_SET, 11);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF); k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 11); k(f, OP_I64_CONST, 0); k(f, OP_I64_STORE, 0);
    k_sa(f, K_OFF_EQ, ES_MFILL);
    k_ld(f, K_OFF_EQ, ES_MFILL); k(f, OP_I32_CONST, 1); k(f, OP_I32_SUB, 0);
    K_MEM_STORE();
    k(f, OP_END, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 9); k(f, OP_I32_CONST, EQ_ENT); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 9);
    k(f, OP_BR, 0);
    K_END_BLOCK_LOOP(f);
    // restore the outer state (sp adjusts if the region grew)
    k_ld(f, K_OFF_EQ, ES_RESULT); k(f, OP_LOCAL_SET, 12);
    k(f, OP_LOCAL_GET, 3);
    k_ld(f, K_OFF_EQ, ES_SBASE); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_ADD, 0); k_pop_st(f, K_OFF_EQ, ES_SP, 13, 3);
    k_sa(f, K_OFF_EQ, ES_RESULT); k(f, OP_LOCAL_GET, 7); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 12);
}

// ---- hash: push / engine --------------------------------------------------------------

// k.h_push(step, ptr) — locals: 2=entry 3=old_base 4=src 5=new_base
static void build_h_push(KFn *f, KCtx *ctx, u32 scratch_fn, u32 find_fn,
                         u32 grey_fn, u32 h_i64_fn) {
    f->nparams = 2;
    f->params[0] = VT_I32; f->params[1] = VT_I32;
    f->n = 0;
    loc(f, 2, VT_I32, 2); loc(f, 3, VT_I32, 2); loc(f, 4, VT_I32, 2);
    loc(f, 5, VT_I32, 2);
    k_ld(f, K_OFF_HASH, ES_SBASE); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF); k(f, OP_CALL, scratch_fn); k(f, OP_END, 0);
    // memo: black -> fold the cached subhash into the pusher frame
    k(f, OP_LOCAL_GET, 1); k(f, OP_CALL, find_fn); k(f, OP_LOCAL_SET, 2);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF);
    k(f, OP_ELSE, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_MSG_HASHCYCLE); k(f, OP_I32_CONST, 10);
    k(f, OP_CALL, ctx->panic); k(f, OP_UNREACHABLE, 0);
    k(f, OP_END, 0);
    // fold the cached subhash into the pusher frame's accumulator
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_I32_CONST, 24); k(f, OP_I32_ADD, 0);
    k(f, OP_I64_LOAD, 0);
    k(f, OP_LOCAL_GET, 2); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    k(f, OP_I64_LOAD, 0);
    k(f, OP_CALL, h_i64_fn);
    loc(f, 7, VT_I64, 2);   // 6 belongs to stack-grow's scratch
    k(f, OP_LOCAL_SET, 7);
    // defect 46: the store side dereferenced nothing — k_sa wrote
    // the fold into the state block's +24 word (the run id),
    // clobbering it; the load side was right. Every shared-
    // substructure black-hit lost its fold AND corrupted later
    // memo probes (stale stamps read empty). The frame pointer
    // comes through the state load, exactly like the load side.
    k_ld(f, K_OFF_HASH, ES_SP);
    k(f, OP_I32_CONST, 24); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 7); k(f, OP_I64_STORE, 0);
    k(f, OP_RETURN, 0);
    k(f, OP_END, 0);
    // fresh node: grey-mark, push the frame
    k(f, OP_LOCAL_GET, 1); k(f, OP_CALL, grey_fn); k(f, OP_LOCAL_SET, 2);
    emit_stack_grow(f, K_OFF_HASH, HASH_FR, ctx->alloc, 2, 3, 4, 5, 6);
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_I32_CONST, HASH_FR); k(f, OP_I32_ADD, 0);
    k_pop_st(f, K_OFF_HASH, ES_SP, 6, 2);
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_LOCAL_GET, 0); K_MEM_STORE();
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 1); K_MEM_STORE();
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 2); K_MEM_STORE();
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0); K_MEM_STORE();
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_I32_CONST, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 255); K_MEM_STORE();
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_I32_CONST, 24); k(f, OP_I32_ADD, 0);
    k(f, OP_I64_CONST, K_FNV_OFFSET); k(f, OP_I64_STORE, 0);
}

// k.hash(step, ptr) -> i64 — the hash engine.
// params: step,ptr; locals: 2=saved_sp 3=saved_base 4=nested_base
// 5=saved_run(i64) 6=entry 7=phase 8=sub(i64) 9=res(i64) 10=frame
static void build_hash(KFn *f, KCtx *ctx, u32 scratch_fn, u32 find_fn,
                       u32 push_fn, u32 h_i64_fn) {
    f->nparams = 2;
    f->params[0] = VT_I32; f->params[1] = VT_I32;
    f->nresults = 1; f->results[0] = VT_I64;
    f->n = 0;
    for (int i = 2; i <= 11; i++) loc(f, i, VT_I32, 2);
    loc(f, 5, VT_I64, 2); loc(f, 8, VT_I64, 2); loc(f, 9, VT_I64, 2);
    k(f, OP_I64_CONST, 0); k(f, OP_LOCAL_SET, 9);
    k_ld(f, K_OFF_HASH, ES_SBASE); k(f, OP_I32_EQZ, 0);
    k_v(f, OP_IF); k(f, OP_CALL, scratch_fn); k(f, OP_END, 0);
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_LOCAL_SET, 2);
    k_ld(f, K_OFF_HASH, ES_SBASE); k(f, OP_LOCAL_SET, 3);
    k(f, OP_I32_CONST, K_OFF_HASH + ES_RUN);
    k(f, OP_I32_CONST, K_OFF_HASH + ES_RUN); k(f, OP_I64_LOAD, 0);
    k(f, OP_I64_CONST, 1); k(f, OP_I64_ADD, 0);
    k(f, OP_I64_STORE, 0);
    // root memo: black -> the cached subhash; grey -> cycle
    k(f, OP_LOCAL_GET, 1); k(f, OP_CALL, find_fn); k(f, OP_LOCAL_SET, 6);
    k(f, OP_LOCAL_GET, 6);   // nonzero = memo hit
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 1); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_I32_CONST, K_MSG_HASHCYCLE); k(f, OP_I32_CONST, 10);
    k(f, OP_CALL, ctx->panic); k(f, OP_UNREACHABLE, 0);
    k(f, OP_END, 0);
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    k(f, OP_I64_LOAD, 0); k(f, OP_LOCAL_SET, 9);
    k(f, OP_ELSE, 0);
    // fresh root: the run's bottom as an OFFSET above sbase (the
    // stack region may move mid-run)
    k(f, OP_LOCAL_GET, 2); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_CONST, HASH_FR); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_SET, 4);
    k(f, OP_LOCAL_GET, 0); k(f, OP_LOCAL_GET, 1);
    k(f, OP_CALL, push_fn);
    K_BLOCK_LOOP(f);
    k_ld(f, K_OFF_HASH, ES_SP);
    k_ld(f, K_OFF_HASH, ES_SBASE); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LT_U, 0);
    k(f, OP_BR_IF, 1);
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_LOCAL_SET, 10);
    // phase 255 = INIT: ask the step for its slot count
    k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 20); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 255); k(f, OP_I32_EQ, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_CONST, 255);
    k(f, OP_LOCAL_GET, 10); K_MEM_LOAD();
    k(f, OP_CALL_INDIRECT, ctx->hash_step_type);
    // store [addr, value]: the result parks first (a value computed
    // before the address cannot ride the stack through the addr push)
    loc(f, 12, VT_I32, 2);
    k(f, OP_LOCAL_SET, 12);
    k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 12); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 0); K_MEM_STORE();
    k(f, OP_END, 0);
    // all slots done: black-mark, fold into the parent (or finish)
    k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 20); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD();
    k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_I32_GE_S, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 24); k(f, OP_I32_ADD, 0);
    k(f, OP_I64_LOAD, 0); k(f, OP_LOCAL_SET, 8);
    k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 8); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_LOCAL_SET, 6);   // memo entry
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 12); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_CONST, 2); K_MEM_STORE();
    k(f, OP_LOCAL_GET, 6); k(f, OP_I32_CONST, 16); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 8); k(f, OP_I64_STORE, 0);
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_I32_CONST, HASH_FR); k(f, OP_I32_SUB, 0);
    k_pop_st(f, K_OFF_HASH, ES_SP, 11, 2);
    k_ld(f, K_OFF_HASH, ES_SP);
    k_ld(f, K_OFF_HASH, ES_SBASE); k(f, OP_LOCAL_GET, 4); k(f, OP_I32_ADD, 0);
    k(f, OP_I32_LT_U, 0);
    k_v(f, OP_IF);
    k(f, OP_LOCAL_GET, 8); k(f, OP_LOCAL_SET, 9);
    k(f, OP_BR, 3);   // done: out of if, loop, block (to restore)
    k(f, OP_END, 0);
    // fold the child's subhash into the (now-top) parent frame
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_I32_CONST, 24); k(f, OP_I32_ADD, 0);
    k(f, OP_I64_LOAD, 0);
    k(f, OP_LOCAL_GET, 8);
    k(f, OP_CALL, h_i64_fn);
    k(f, OP_LOCAL_SET, 8);
    k_ld(f, K_OFF_HASH, ES_SP); k(f, OP_I32_CONST, 24); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 8); k(f, OP_I64_STORE, 0);
    k(f, OP_ELSE, 0);
    // run slot i (increment first; the step folds or pushes)
    k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 20); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_LOCAL_SET, 7);
    k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 20); k(f, OP_I32_ADD, 0);
    k(f, OP_LOCAL_GET, 7); k(f, OP_I32_CONST, 1); k(f, OP_I32_ADD, 0);
    K_MEM_STORE();
    k(f, OP_LOCAL_GET, 10); k(f, OP_I32_CONST, 4); k(f, OP_I32_ADD, 0);
    K_MEM_LOAD(); k(f, OP_LOCAL_GET, 7);
    k(f, OP_LOCAL_GET, 10); K_MEM_LOAD();
    k(f, OP_CALL_INDIRECT, ctx->hash_step_type);
    k(f, OP_DROP, 0);
    k(f, OP_END, 0);
    k(f, OP_BR, 0);   // next frame
    K_END_BLOCK_LOOP(f);
    k(f, OP_END, 0);   // close the root-memo if (both branches)
    // restore (all exits converge here)
    k(f, OP_LOCAL_GET, 2);
    k_ld(f, K_OFF_HASH, ES_SBASE); k(f, OP_LOCAL_GET, 3); k(f, OP_I32_SUB, 0);
    k(f, OP_I32_ADD, 0); k_pop_st(f, K_OFF_HASH, ES_SP, 11, 2);
    k(f, OP_LOCAL_GET, 9);
}

u32 kernel_eq_install_f(WModule *m, KCtx *ctx, bool floats) {
    u32 before = (u32)ALEN(m->imports) + (u32)ALEN(m->funcs);

    // the step dispatch types
    {
        WType t;
        memset(&t, 0, sizeof t);
        ValType *ps = NULL;
        ValType v = VT_I32;
        APUSH(ps, v); APUSH(ps, v);
        t.params = ps;
        APUSH(m->types, t);
        ctx->eq_step_type = (u32)ALEN(m->types) - 1;
    }
    {
        WType t;
        memset(&t, 0, sizeof t);
        ValType *ps = NULL, *rs = NULL;
        ValType v = VT_I32;
        APUSH(ps, v); APUSH(ps, v);
        t.params = ps;
        APUSH(rs, v);
        t.results = rs;
        APUSH(m->types, t);
        ctx->hash_step_type = (u32)ALEN(m->types) - 1;
    }

    KFn f;

    memset(&f, 0, sizeof f);
    build_scratch(&f, K_OFF_EQ, 2048, EQ_ENT, ctx->alloc);
    u32 eq_scratch = k_emit(m, &f, "k.eq_scratch");

    memset(&f, 0, sizeof f);
    f.nparams = 2; f.params[0] = VT_I32; f.params[1] = VT_I32;
    f.nresults = 1; f.results[0] = VT_I32;
    build_memo_find(&f, K_OFF_EQ, true, 2);
    u32 eq_find = k_emit(m, &f, "k.eq_memo_find");

    memset(&f, 0, sizeof f);
    build_memo_grow(&f, K_OFF_EQ, true, ctx->alloc);
    u32 eq_grow = k_emit(m, &f, "k.eq_memo_grow");

    memset(&f, 0, sizeof f);
    f.nparams = 2; f.params[0] = VT_I32; f.params[1] = VT_I32;
    f.nresults = 1; f.results[0] = VT_I32;
    build_memo_grey(&f, K_OFF_EQ, true, 2, eq_grow);
    u32 eq_grey = k_emit(m, &f, "k.eq_memo_grey");

    memset(&f, 0, sizeof f);
    build_eq_fail(&f);
    k_ids.eq_fail = k_emit(m, &f, "k.eq_fail");

    memset(&f, 0, sizeof f);
    build_fnv_i64(&f);
    u32 fnv_i64 = k_emit(m, &f, "k.fnv_i64");
    k_ids.fnv_i64 = fnv_i64;

    memset(&f, 0, sizeof f);
    build_eq_push(&f, eq_scratch, ctx->alloc);
    u32 eq_push = k_emit(m, &f, "k.eq_push");
    k_ids.eq_push = eq_push;

    memset(&f, 0, sizeof f);
    build_scratch(&f, K_OFF_HASH, 2048, HASH_FR, ctx->alloc);
    u32 hash_scratch = k_emit(m, &f, "k.hash_scratch");

    memset(&f, 0, sizeof f);
    f.nparams = 1; f.params[0] = VT_I32;
    f.nresults = 1; f.results[0] = VT_I32;
    build_memo_find(&f, K_OFF_HASH, false, 1);
    u32 hash_find = k_emit(m, &f, "k.hash_memo_find");

    memset(&f, 0, sizeof f);
    build_memo_grow(&f, K_OFF_HASH, false, ctx->alloc);
    u32 hash_grow = k_emit(m, &f, "k.hash_memo_grow");

    memset(&f, 0, sizeof f);
    f.nparams = 1; f.params[0] = VT_I32;
    f.nresults = 1; f.results[0] = VT_I32;
    build_memo_grey(&f, K_OFF_HASH, false, 1, hash_grow);
    u32 hash_grey = k_emit(m, &f, "k.hash_memo_grey");

    memset(&f, 0, sizeof f);
    build_fnv_bool(&f);
    k_ids.fnv_bool = k_emit(m, &f, "k.fnv_bool");

    memset(&f, 0, sizeof f);
    build_fnv_i32(&f);
    k_ids.fnv_i32 = k_emit(m, &f, "k.fnv_i32");

    memset(&f, 0, sizeof f);
    build_fnv_f32(&f);
    // W.R4: the float hash lanes install only when a float flowed
    k_ids.fnv_f32 = floats ? k_emit(m, &f, "k.fnv_f32") : 0;

    memset(&f, 0, sizeof f);
    build_fnv_f64(&f);
    k_ids.fnv_f64 = floats ? k_emit(m, &f, "k.fnv_f64") : 0;

    memset(&f, 0, sizeof f);
    build_fnv_str(&f);
    k_ids.fnv_str = k_emit(m, &f, "k.fnv_str");

    memset(&f, 0, sizeof f);
    build_h_push(&f, ctx, hash_scratch, hash_find, hash_grey, fnv_i64);
    u32 h_push = k_emit(m, &f, "k.h_push");
    k_ids.h_push = h_push;

    memset(&f, 0, sizeof f);
    build_eq(&f, ctx, eq_scratch, eq_find, eq_grey, eq_push);
    k_ids.eq = k_emit(m, &f, "k.eq");

    memset(&f, 0, sizeof f);
    build_hash(&f, ctx, hash_scratch, hash_find, h_push, fnv_i64);
    k_ids.hash = k_emit(m, &f, "k.hash");

    return (u32)ALEN(m->imports) + (u32)ALEN(m->funcs) - before;
}

u32 kernel_eq_install(WModule *m, KCtx *ctx) {
    return kernel_eq_install_f(m, ctx, true);
}
