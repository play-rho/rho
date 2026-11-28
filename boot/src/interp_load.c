// interp_load.c — the interpreter's loader, carved from
// interp.c (the 2,000-line law's staged repayment, session 127):
// the Rd readers, op_from_code's opcode table, rd_instrs,
// wasm_load, and resolve_targets — decode + code parse +
// control-target resolution, the whole load half of B6.1. The
// executor half stays in interp.c. A pure move: the lines
// verbatim, every seat static to this TU's loader family or
// published through wasm.h.
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <inttypes.h>
#include <sys/stat.h>
#include <dirent.h>
#include <poll.h>
#include <string.h>
#include <stdlib.h>
#include "wasm.h"
#include "diag.h"

// ---- the loader ----------------------------------------------------------------------

typedef struct {
    const u8 *b;
    usize p, n;
    bool bad;
} Rd;

static u8 rd_u8(Rd *r) {
    if (r->p >= r->n) { r->bad = true; return 0; }
    return r->b[r->p++];
}

static u64 rd_leb(Rd *r, u32 maxbits, bool *over) {
    u64 v = 0;
    u32 shift = 0;
    *over = false;
    for (;;) {
        u8 byte = rd_u8(r);
        if (r->bad) return 0;
        if (shift >= maxbits) { *over = true; }
        v |= (u64)(byte & 0x7F) << (shift & 63);
        if (!(byte & 0x80)) return v;
        shift += 7;
        if (shift > maxbits + 7) { r->bad = true; return 0; }
    }
}

static u64 rd_leb_u(Rd *r) {
    bool over;
    return rd_leb(r, 35, &over);
}

static i64 rd_leb_s(Rd *r) {
    i64 v = 0;
    u32 shift = 0;
    for (;;) {
        u8 byte = rd_u8(r);
        if (r->bad) return 0;
        v |= (i64)(byte & 0x7F) << (shift & 63);
        shift += 7;
        if (!(byte & 0x80)) {
            if (shift < 64 && (byte & 0x40)) v |= (i64)(~0ULL << shift);
            return v;
        }
        if (shift > 70) { r->bad = true; return 0; }
    }
}

static float rd_f32(Rd *r) {
    u32 bits = 0;
    for (int i = 0; i < 4; i++) bits |= (u32)rd_u8(r) << (8 * i);
    float f;
    memcpy(&f, &bits, 4);
    return f;
}

static double rd_f64(Rd *r) {
    u64 bits = 0;
    for (int i = 0; i < 8; i++) bits |= (u64)rd_u8(r) << (8 * i);
    double f;
    memcpy(&f, &bits, 8);
    return f;
}

static WOp op_from_code(u8 prefix, u8 code) {
    if (prefix == 0xFC) {
        switch (code) {
        case 0x00: return OP_I32_TRUNC_SAT_F32;
        case 0x02: return OP_I32_TRUNC_SAT_F64;
        case 0x04: return OP_I64_TRUNC_SAT_F32;
        case 0x06: return OP_I64_TRUNC_SAT_F64;
        // E2 (the spawn-state law): the passive-segment pair the
        // threads profile's _start prologue rides
        case 0x08: return OP_MEMORY_INIT;
        case 0x09: return OP_DATA_DROP;
        }
        return OP_NOP;
    }
    switch (code) {
    case 0x00: return OP_UNREACHABLE;
    case 0x01: return OP_NOP;
    case 0x02: return OP_BLOCK;
    case 0x03: return OP_LOOP;
    case 0x04: return OP_IF;
    case 0x05: return OP_ELSE;
    case 0x0B: return OP_END;
    case 0x0C: return OP_BR;
    case 0x0D: return OP_BR_IF;
    case 0x0E: return OP_BR_TABLE;
    case 0x0F: return OP_RETURN;
    case 0x10: return OP_CALL;
    case 0x11: return OP_CALL_INDIRECT;
    case 0x1A: return OP_DROP;
    case 0x1B: return OP_SELECT;
    case 0x20: return OP_LOCAL_GET;
    case 0x21: return OP_LOCAL_SET;
    case 0x22: return OP_LOCAL_TEE;
    case 0x23: return OP_GLOBAL_GET;
    case 0x24: return OP_GLOBAL_SET;
    case 0x28: return OP_I32_LOAD;
    case 0x29: return OP_I64_LOAD;
    case 0x2A: return OP_F32_LOAD;
    case 0x2B: return OP_F64_LOAD;
    case 0x2D: return OP_I32_LOAD8_U;
    case 0x2E: return OP_I32_LOAD16_S;
    case 0x2F: return OP_I32_LOAD16_U;
    case 0x3B: return OP_I32_STORE16;
    case 0x36: return OP_I32_STORE;
    case 0x37: return OP_I64_STORE;
    case 0x38: return OP_F32_STORE;
    case 0x39: return OP_F64_STORE;
    case 0x3A: return OP_I32_STORE8;
    // 0x3B above
    case 0x3F: return OP_MEMORY_SIZE;
    case 0x40: return OP_MEMORY_GROW;
    case 0x41: return OP_I32_CONST;
    case 0x42: return OP_I64_CONST;
    case 0x43: return OP_F32_CONST;
    case 0x44: return OP_F64_CONST;
    case 0x45: return OP_I32_EQZ;
    case 0x46: return OP_I32_EQ;
    case 0x47: return OP_I32_NE;
    case 0x48: return OP_I32_LT_S;
    case 0x49: return OP_I32_LT_U;
    case 0x4A: return OP_I32_GT_S;
    case 0x4B: return OP_I32_GT_U;
    case 0x4C: return OP_I32_LE_S;
    case 0x4D: return OP_I32_LE_U;
    case 0x4E: return OP_I32_GE_S;
    case 0x4F: return OP_I32_GE_U;
    case 0x54: return OP_I64_LT_U;
    case 0x56: return OP_I64_GT_U;
    case 0x58: return OP_I64_LE_U;
    case 0x5A: return OP_I64_GE_U;
    case 0x50: return OP_I64_EQZ;
    case 0x51: return OP_I64_EQ;
    case 0x52: return OP_I64_NE;
    case 0x53: return OP_I64_LT_S;
    case 0x55: return OP_I64_GT_S;
    case 0x57: return OP_I64_LE_S;
    case 0x59: return OP_I64_GE_S;
    case 0x5B: return OP_F32_EQ;
    case 0x5C: return OP_F32_NE;
    case 0x5D: return OP_F32_LT;
    case 0x5E: return OP_F32_GT;
    case 0x5F: return OP_F32_LE;
    case 0x60: return OP_F32_GE;
    case 0x61: return OP_F64_EQ;
    case 0x62: return OP_F64_NE;
    case 0x63: return OP_F64_LT;
    case 0x64: return OP_F64_GT;
    case 0x65: return OP_F64_LE;
    case 0x66: return OP_F64_GE;
    case 0x6A: return OP_I32_ADD;
    case 0x6B: return OP_I32_SUB;
    case 0x6C: return OP_I32_MUL;
    case 0x6D: return OP_I32_DIV_S;
    case 0x6F: return OP_I32_REM_S;
    case 0x6E: return OP_I32_DIV_U;
    case 0x70: return OP_I32_REM_U;
    case 0x71: return OP_I32_AND;
    case 0x72: return OP_I32_OR;
    case 0x73: return OP_I32_XOR;
    case 0x74: return OP_I32_SHL;
    case 0x75: return OP_I32_SHR_S;
    case 0x76: return OP_I32_SHR_U;
    case 0x7C: return OP_I64_ADD;
    case 0x7D: return OP_I64_SUB;
    case 0x7E: return OP_I64_MUL;
    case 0x7F: return OP_I64_DIV_S;
    case 0x80: return OP_I64_DIV_U;
    case 0x81: return OP_I64_REM_S;
    case 0x82: return OP_I64_REM_U;
    case 0x83: return OP_I64_AND;
    case 0x84: return OP_I64_OR;
    case 0x85: return OP_I64_XOR;
    case 0x86: return OP_I64_SHL;
    case 0x87: return OP_I64_SHR_S;
    case 0x88: return OP_I64_SHR_U;
    case 0x92: return OP_F32_ADD;
    case 0x93: return OP_F32_SUB;
    case 0x94: return OP_F32_MUL;
    case 0x95: return OP_F32_DIV;
    case 0xA0: return OP_F64_ADD;
    case 0xA1: return OP_F64_SUB;
    case 0xA2: return OP_F64_MUL;
    case 0xA3: return OP_F64_DIV;
    case 0x9F: return OP_F64_SQRT;
    case 0xA7: return OP_I32_WRAP_I64;
    case 0xAC: return OP_I64_EXTEND_I32_S;
    case 0xAD: return OP_I64_EXTEND_I32_U;
    case 0xB2: return OP_F32_CONVERT_S_I32;
    case 0xB3: return OP_F32_CONVERT_U_I32;
    case 0xB4: return OP_F32_CONVERT_S_I64;
    case 0xB5: return OP_F32_CONVERT_U_I64;
    case 0xB8: return OP_F64_CONVERT_U_I32;
    case 0xBA: return OP_F64_CONVERT_U_I64;
    case 0xB6: return OP_F32_DEMOTE_F64;
    case 0xB7: return OP_F64_CONVERT_S_I32;
    case 0xB9: return OP_F64_CONVERT_S_I64;
    case 0xBB: return OP_F64_PROMOTE_F32;
    case 0xBC: return OP_I32_REINTERPRET_F32;
    case 0xBD: return OP_I64_REINTERPRET_F64;
    case 0xBE: return OP_F32_REINTERPRET_I32;
    case 0xBF: return OP_F64_REINTERPRET_I64;
    }
    return OP_NOP;
}

static void rd_instrs(Rd *r, WInstr **out) {
    // flat list with END markers; stops after the function's final END
    u32 depth = 0;
    for (;;) {
        u8 first = rd_u8(r);
        if (r->bad) return;
        u8 prefix = 0, code = first;
        if (first == 0xFC || first == 0xFD || first == 0xFE) {
            prefix = first;
            code = rd_u8(r);
            if (r->bad) return;
        }
        WOp op = op_from_code(prefix, code);
        WInstr in;
        memset(&in, 0, sizeof in);
        in.op = op;
        if (prefix == 0xFD) {
            // W.0.2.3j: the SIMD family — one WOp carries the
            // subopcode (imm) and the lane immediate (t1); the
            // memarg forms read their align/offset pair
            in.op = OP_SIMD;
            in.imm = code;
            if (code == 0x1B || code == 0x1C || code == 0x1D
                || code == 0x1E || code == 0x1F || code == 0x20
                || code == 0x21 || code == 0x22) {
                in.t1 = rd_u8(r);
                if (r->bad) return;
            } else {
                in.t1 = 0xFFFFFFFFu;
                if (code <= 0x0B) {   // the load family + v128.store
                    rd_leb_u(r);      // align
                    rd_leb_u(r);      // offset
                    if (code == 0x0B) in.op = OP_SIMD_V128_STORE;
                    else if (code == 0x00) in.op = OP_SIMD_V128_LOAD;
                    else { /* other loads ride a later cut */ }
                }
            }
            APUSH(*out, in);
            continue;
        }
        if (prefix == 0xFC
            && (op == OP_MEMORY_INIT || op == OP_DATA_DROP)) {
            // E2 (the spawn-state law): memory.init reads TWO LEB
            // immediates in the shipped binary order — the data
            // segment index (kept in imm) first, then the memory
            // index (reserved 0); data.drop the segment index
            // alone. Without consuming both the stream would
            // desync (the pair appears in every threads module's
            // _start prologue; the loader validates, the
            // interpreter never executes the profile)
            in.imm = rd_leb_u(r);
            if (op == OP_MEMORY_INIT) rd_leb_u(r);
            if (r->bad) return;
            APUSH(*out, in);
            continue;
        }
        if (prefix == 0xFE) {
            // W.0.2.3h h4: the atomic family — subopcode in imm,
            // memarg offset in t1. An unseated subopcode or an
            // alignment above natural is a LOAD refusal (the
            // threads proposal's own validation law), never a
            // silent NOP
            if (!wasm_atomic_seated(code)) { r->bad = true; return; }
            u64 align = rd_leb_u(r);
            if (r->bad) return;
            if (align > atomic_natural_align(code)) {
                r->bad = true; return;
            }
            in.op = OP_ATOMIC;
            in.imm = code;
            in.t1 = (u32)rd_leb_u(r);   // memarg offset
            if (r->bad) return;
            APUSH(*out, in);
            continue;
        }
        switch (op) {
        case OP_BLOCK: case OP_LOOP: case OP_IF: {
            depth++;
            u8 bt = rd_u8(r);
            if (r->bad) return;
            if (bt == 0x40) in.bt_void = true;
            else in.bt = bt == 0x7F ? VT_I32 : bt == 0x7E ? VT_I64
                   : bt == 0x7D ? VT_F32 : bt == 0x7C ? VT_F64
                   : VT_V128;
            break;
        }
        case OP_BR: case OP_BR_IF: case OP_CALL: case OP_LOCAL_GET:
        case OP_LOCAL_SET: case OP_LOCAL_TEE: case OP_GLOBAL_GET:
        case OP_GLOBAL_SET:
            in.imm = rd_leb_u(r);
            break;
        case OP_CALL_INDIRECT:
            in.imm = rd_leb_u(r);   // type index
            rd_u8(r);               // table byte
            break;
        case OP_BR_TABLE: {
            u64 count = rd_leb_u(r);
            in.imm = count;
            for (u64 i = 0; i <= count && !r->bad; i++) {
                u32 t = (u32)rd_leb_u(r);
                APUSH(in.targets, t);
            }
            break;
        }
        case OP_I32_CONST: in.imm = (u64)(u32)(i32)rd_leb_s(r); break;
        case OP_I64_CONST: in.imm = (u64)rd_leb_s(r); break;
        case OP_F32_CONST: in.fimm = (double)rd_f32(r); break;
        case OP_F64_CONST: in.fimm = rd_f64(r); break;
        case OP_I32_LOAD8_U: case OP_I32_LOAD: case OP_I64_LOAD:
        case OP_F32_LOAD: case OP_F64_LOAD:
        case OP_I32_STORE8: case OP_I32_STORE: case OP_I64_STORE:
        case OP_F32_STORE: case OP_F64_STORE:
        case OP_I32_LOAD16_S: case OP_I32_LOAD16_U: case OP_I32_STORE16:
            in.imm = rd_leb_u(r);          // align (ignored)
            in.imm = rd_leb_u(r);          // offset
            break;
        case OP_MEMORY_SIZE: case OP_MEMORY_GROW:
            rd_u8(r);   // memory index
            break;
        case OP_ELSE:
            break;
        case OP_END:
            if (depth == 0) {
                APUSH(*out, in);
                return;
            }
            depth--;
            break;
        default:
            break;
        }
        APUSH(*out, in);
    }
}

static void resolve_targets(WInstr *code);

WModule *wasm_load(const u8 *bytes, usize len) {
    Rd r = { .b = bytes, .n = len };
    if (rd_u8(&r) != 0 || rd_u8(&r) != 'a' || rd_u8(&r) != 's'
        || rd_u8(&r) != 'm' || rd_u8(&r) != 1 || rd_u8(&r) != 0
        || rd_u8(&r) != 0 || rd_u8(&r) != 0) {
        diag_err(SPAN_NONE, "wasm: bad magic or version");
        return NULL;
    }
    WModule *m = wmod_new();
    u32 nimp = 0;
    while (!r.bad && r.p < r.n) {
        u8 id = rd_u8(&r);
        u64 size = rd_leb_u(&r);
        usize end = r.p + size;
        static int trace_load = -1;
        if (trace_load < 0) trace_load = getenv("RHO_TRACE_LOAD") ? 1 : 0;
        if (trace_load)
            fprintf(stderr, "[load] section %u size=%" PRIu64 "\n", id,
                    (u64)size);
        switch (id) {
        case 1: {   // types
            u64 count = rd_leb_u(&r);
            for (u64 i = 0; i < count && !r.bad; i++) {
                WType t = {0};
                u8 form = rd_u8(&r);
                (void)form;
                u64 np = rd_leb_u(&r);
                for (u64 k = 0; k < np && !r.bad; k++) {
                    u8 vt = rd_u8(&r);
                    ValType v = vt == 0x7F ? VT_I32 : vt == 0x7E ? VT_I64
                             : vt == 0x7D ? VT_F32 : vt == 0x7C ? VT_F64
                             : VT_V128;
                    APUSH(t.params, v);
                }
                u64 nr = rd_leb_u(&r);
                for (u64 k = 0; k < nr && !r.bad; k++) {
                    u8 vt = rd_u8(&r);
                    ValType v = vt == 0x7F ? VT_I32 : vt == 0x7E ? VT_I64
                             : vt == 0x7D ? VT_F32 : vt == 0x7C ? VT_F64
                             : VT_V128;
                    APUSH(t.results, v);
                }
                APUSH(m->types, t);
            }
            break;
        }
        case 2: {   // imports
            u64 count = rd_leb_u(&r);
            for (u64 i = 0; i < count && !r.bad; i++) {
                u64 n1 = rd_leb_u(&r);
                // host-import names live in PRIVATE malloc copies,
                // never the compiler arena (defect 103's isolation
                // probe: the arena-side originals corrupted under
                // suite load — if the corruption follows them here,
                // the writer is not the arena)
                char *mod = malloc(n1 + 1);
                for (u64 k = 0; k < n1; k++) mod[k] = (char)rd_u8(&r);
                mod[n1] = 0;
                u64 n2 = rd_leb_u(&r);
                char *nm = malloc(n2 + 1);
                for (u64 k = 0; k < n2; k++) nm[k] = (char)rd_u8(&r);
                nm[n2] = 0;
                u8 kind = rd_u8(&r);
                if (kind == 0x02) {
                    // W.R10: an imported memory — the interpreter is
                    // the host here (it already shims clock/random),
                    // so the limits ARE the module's memory
                    u8 lflags = rd_u8(&r);
                    (void)lflags;   // a max never changes the floor
                    u32 min = (u32)rd_leb_u(&r);
                    if (min > m->mem_min) m->mem_min = min;
                    continue;
                }
                if (kind != 0x00) { r.bad = true; break; }
                u32 ti = (u32)rd_leb_u(&r);
                WImport imp = { .module = mod, .name = nm, .typeidx = ti };
                APUSH(m->imports, imp);
            }
            nimp = (u32)ALEN(m->imports);
            break;
        }
        case 3: {   // function types
            u64 count = rd_leb_u(&r);
            for (u64 i = 0; i < count && !r.bad; i++) {
                WFunc f;
                memset(&f, 0, sizeof f);
                f.typeidx = (u32)rd_leb_u(&r);
                f.idx = nimp + (u32)ALEN(m->funcs);
                APUSH(m->funcs, f);
            }
            break;
        }
        case 4: {   // table (funcref, min) — size checked against elems
            u64 count = rd_leb_u(&r);
            (void)count;
            u8 reftype = rd_u8(&r);
            (void)reftype;
            u8 flags = rd_u8(&r);
            (void)flags;
            u32 tmin = (u32)rd_leb_u(&r);
            // one WElem slot holds the table; funcs arrive with section 9
            WElem e;
            memset(&e, 0, sizeof e);
            (void)tmin;
            APUSH(m->elems, e);
            break;
        }
        case 9: {   // elem segments: active at i32.const offsets
            u64 count = rd_leb_u(&r);
            u32 *all = NULL;
            for (u64 i = 0; i < count && !r.bad; i++) {
                u8 mode = rd_u8(&r);
                if (mode != 0x00) { r.bad = true; break; }
                u8 initop = rd_u8(&r);
                if (initop != 0x41) { r.bad = true; break; }
                i64 off = rd_leb_s(&r);
                u8 e2 = rd_u8(&r);
                if (e2 != 0x0B) { r.bad = true; break; }
                u64 n = rd_leb_u(&r);
                for (u64 k = 0; k < n && !r.bad; k++) {
                    u32 fi = (u32)rd_leb_u(&r);
                    APUSH(all, fi);
                }
                (void)off;
            }
            if (ALEN(m->elems)) {
                m->elems[0].func_idxs = all;
            } else {
                WElem e;
                memset(&e, 0, sizeof e);
                e.func_idxs = all;
                APUSH(m->elems, e);
            }
            break;
        }
        case 5: {   // memory
            u64 count = rd_leb_u(&r);
            (void)count;
            u8 flags = rd_u8(&r);
            // W.0.2.3h h4: the flags law (the writer's own): 0x00
            // min-only, 0x01 min+max, 0x03 shared (max required);
            // anything else (0x02 memory64 and friends) refuses
            if (flags != 0x00 && flags != 0x01 && flags != 0x03) {
                r.bad = true;
                break;
            }
            m->mem_min = (u32)rd_leb_u(&r);
            if (flags == 0x01 || flags == 0x03)
                m->mem_max = (u32)rd_leb_u(&r);
            m->mem_shared = flags == 0x03;
            break;
        }
        case 6: {   // globals
            u64 count = rd_leb_u(&r);
            for (u64 i = 0; i < count && !r.bad; i++) {
                WGlobal g;
                memset(&g, 0, sizeof g);
                u8 vt = rd_u8(&r);
                g.ty = vt == 0x7F ? VT_I32 : vt == 0x7E ? VT_I64
                     : vt == 0x7D ? VT_F32 : vt == 0x7C ? VT_F64
                     : VT_V128;
                g.mut = rd_u8(&r) == 1;
                u8 initop = rd_u8(&r);
                if (initop == 0x41) g.init = (u64)(u32)(i32)rd_leb_s(&r);
                else if (initop == 0x42) g.init = (u64)rd_leb_s(&r);
                else if (initop == 0x43) g.finit = (double)rd_f32(&r);
                else if (initop == 0x44) g.finit = rd_f64(&r);
                else r.bad = true;
                u8 e = rd_u8(&r);
                if (e != 0x0B) r.bad = true;
                APUSH(m->globals, g);
            }
            break;
        }
        case 7: {   // exports
            u64 count = rd_leb_u(&r);
            for (u64 i = 0; i < count && !r.bad; i++) {
                u64 n1 = rd_leb_u(&r);
                char *nm = arena_alloc(g_ar, n1 + 1, 1);
                for (u64 k = 0; k < n1; k++) nm[k] = (char)rd_u8(&r);
                nm[n1] = 0;
                u8 kind = rd_u8(&r);
                u32 idx = (u32)rd_leb_u(&r);
                WExport e = { .name = nm, .idx = idx,
                              .kind = kind == 0 ? EXP_FUNC
                                     : kind == 2 ? EXP_MEM : EXP_GLOBAL };
                APUSH(m->exports, e);
                if (kind == 0 && idx >= nimp && idx < nimp + ALEN(m->funcs))
                    m->funcs[idx - nimp].name = nm;
            }
            break;
        }
        case 10: {   // code
            u64 count = rd_leb_u(&r);
            for (u64 i = 0; i < count && !r.bad; i++) {
                u64 bsize = rd_leb_u(&r);
                usize bend = r.p + bsize;
                u64 groups = rd_leb_u(&r);
                for (u64 g2 = 0; g2 < groups && !r.bad; g2++) {
                    u64 cnt = rd_leb_u(&r);
                    u8 vt = rd_u8(&r);
                    ValType v = vt == 0x7F ? VT_I32 : vt == 0x7E ? VT_I64
                             : vt == 0x7D ? VT_F32 : vt == 0x7C ? VT_F64
                             : VT_V128;
                    for (u64 k = 0; k < cnt; k++) APUSH(m->funcs[i].locals, v);
                }
                rd_instrs(&r, &m->funcs[i].code);
                r.p = bend;
            }
            break;
        }
        case 11: {   // data
            u64 count = rd_leb_u(&r);
            for (u64 i = 0; i < count && !r.bad; i++) {
                u8 mode = rd_u8(&r);
                u32 off = 0;
                bool passive = false;
                if (mode == 0x01) {
                    // E2 (the spawn-state law): the threads
                    // profile's passive segments — applied by
                    // _start's memory.init prologue, never at load
                    passive = true;
                } else if (mode == 0x00) {
                    u8 initop = rd_u8(&r);
                    if (initop != 0x41) { r.bad = true; break; }
                    off = (u32)(i32)rd_leb_s(&r);
                    u8 e = rd_u8(&r);
                    if (e != 0x0B) { r.bad = true; break; }
                } else {
                    r.bad = true;
                    break;
                }
                u64 dlen = rd_leb_u(&r);
                u8 *seg_bytes = arena_alloc(g_ar, dlen + 1, 1);
                for (u64 k = 0; k < dlen; k++) seg_bytes[k] = rd_u8(&r);
                WData d = { .bytes = seg_bytes, .len = dlen, .offset = off,
                            .passive = passive };
                APUSH(m->data, d);
            }
            break;
        }
        case 12:   // datacount (E2: rides the passive-segment law)
            rd_leb_u(&r);
            break;
        default:
            if (id != 0) r.bad = true;   // 0 = custom (e.g. names)
            break;
        }
        if (r.p != end) {
            // tolerate exact section boundaries only
            if (r.p > end) { r.bad = true; }
            else r.p = end;
        }
    }
    if (r.bad) {
        diag_err(SPAN_NONE, "wasm: malformed binary");
        return NULL;
    }
    for (usize i = 0; i < ALEN(m->funcs); i++)
        resolve_targets(m->funcs[i].code);
    // structural validation: type indices in range, final END present
    for (usize i = 0; i < ALEN(m->funcs); i++) {
        if (m->funcs[i].typeidx >= ALEN(m->types)) {
            diag_err(SPAN_NONE, "wasm: func %zu references a missing type", i);
            return NULL;
        }
        if (!ALEN(m->funcs[i].code)
            || m->funcs[i].code[ALEN(m->funcs[i].code) - 1].op != OP_END) {
            diag_err(SPAN_NONE, "wasm: func %zu is missing its final end", i);
            return NULL;
        }
    }
    return m;
}

// ---- control-target resolution (load time) ------------------------------------------
//
// One pass with an open-block stack. Each open block records the BR
// pcs bound to it; closing patches them: loops jump to their own pc,
// blocks/ifs to after the END. IF.t2 = the false landing (else body,
// or after END when there is no else).

typedef struct {
    usize open_pc;
    bool is_loop;
    bool is_if;
    bool saw_else;
    usize else_pc;
    usize brs[64];
    u32 nbrs;
} OpenBlock;

static void resolve_targets(WInstr *code) {
    // F4b's find: the seat was 128 with NO push guard — the select
    // chain at the array law's own cap (128 arms ≈ 130 open blocks)
    // wrote past it and smashed the C-stack canary. 256 holds the
    // chain's deepest legal shape with margin; the push guards the
    // cap as a clean load refusal (the nbrs table stays 64/block —
    // a block with more branches drops the tail silently, the
    // standing law, never reached by generated code)
    OpenBlock stack[256];
    u32 sp = 0;
    usize n = ALEN(code);
    for (usize pc = 0; pc < n; pc++) {
        WInstr *in = &code[pc];
        switch (in->op) {
        case OP_BLOCK:
        case OP_LOOP:
        case OP_IF: {
            OpenBlock ob;
            memset(&ob, 0, sizeof ob);
            ob.open_pc = pc;
            ob.is_loop = in->op == OP_LOOP;
            ob.is_if = in->op == OP_IF;
            if (sp >= 256) {
                diag_err(SPAN_NONE, "wasm: block nesting exceeds the "
                         "loader's 256-frame target stack");
                return;
            }
            stack[sp++] = ob;
            break;
        }
        case OP_ELSE: {
            // the enclosing IF jumps here on false; the else body
            // continues the same open block
            if (sp) {
                OpenBlock *enc = &stack[sp - 1];
                if (enc->is_if && !enc->saw_else) {
                    enc->saw_else = true;
                    enc->else_pc = pc;
                    code[enc->open_pc].t2 = (u32)(pc + 1);
                }
            }
            break;
        }
        case OP_END: {
            if (!sp) break;   // the function's own END
            OpenBlock ob = stack[--sp];
            u32 after = (u32)(pc + 1);
            if (ob.is_if && !ob.saw_else) code[ob.open_pc].t2 = (u32)pc;
            code[ob.open_pc].t1 = ob.is_loop ? (u32)ob.open_pc : after;
            if (ob.else_pc) code[ob.else_pc].t1 = after;
            for (u32 i = 0; i < ob.nbrs; i++) {
                WInstr *br = &code[ob.brs[i]];
                br->t1 = ob.is_loop ? (u32)ob.open_pc : after;
            }
            break;
        }
        case OP_BR:
        case OP_BR_IF: {
            u64 depth = in->imm;
            if (depth >= sp) {
                in->t1 = UINT32_MAX;   // branch out of the function
            } else {
                OpenBlock *target = &stack[sp - 1 - depth];
                if (target->is_loop) {
                    in->t1 = (u32)target->open_pc;
                } else {
                    // bound to a block/if: patched when it closes
                    if (target->nbrs < 64) target->brs[target->nbrs++] = (u32)pc;
                }
            }
            break;
        }
        default:
            break;
        }
    }
}

