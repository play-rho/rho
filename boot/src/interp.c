// interp.c — the in-process wasm interpreter (B6.1): binary loader,
// validator, flat-frame executor with wasi host calls.
//
// Law: never host-C recursion per frame — the call stack is an array
// of frames in a flat arena; execution is one loop. The call-depth
// cap's trip is the defined `panic: stack overflow`. Instruction
// fuel caps total work (time-capped tests).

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

#include <math.h>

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
        case OP_F32_CONST: in.fimm = rd_f32(r); break;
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
                else if (initop == 0x43) g.finit = rd_f32(&r);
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
                if (mode != 0x00) { r.bad = true; break; }
                u8 initop = rd_u8(&r);
                if (initop != 0x41) { r.bad = true; break; }
                u32 off = (u32)(i32)rd_leb_s(&r);
                u8 e = rd_u8(&r);
                if (e != 0x0B) { r.bad = true; break; }
                u64 dlen = rd_leb_u(&r);
                u8 *bytes = arena_alloc(g_ar, dlen + 1, 1);
                for (u64 k = 0; k < dlen; k++) bytes[k] = rd_u8(&r);
                WData d = { .bytes = bytes, .len = dlen, .offset = off };
                APUSH(m->data, d);
            }
            break;
        }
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
    OpenBlock stack[128];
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

// ---- the executor -------------------------------------------------------------------

#define MAX_DEPTH 2048
#define MEM_PAGES_MAX (64 * 1024)  // the wasm32 ceiling (4 GiB)

typedef struct {
    u64 *vals;      // value stack base (arena)
    usize top, cap;
} VStack;

typedef struct {
    u32 func;
    WInstr *code;
    usize pc;
    u64 *locals;           // params + locals (from the locals pool)
    usize nlocals;
    usize lpool_mark;      // unwind point for the pool
    // block stack: label per entry — target pc + stack heights
    struct { usize pc; usize height; bool is_loop; u32 arity; } labels[64];
    u32 nlabels;
    usize base;            // value-stack height at frame entry
} Frame;

typedef struct {
    WModule *m;
    u8 *mem;
    usize mem_pages;
    u64 *globals;
    u32 *ftable;        // function index table (call_indirect)
    usize nftable;
    u32 nimp;           // cached ALEN(m->imports): both call paths
                        // compare against it on EVERY call, and ALEN
                        // is an out-of-line call (arr_len_, other TU)
    u8 *lpool;          // locals pool (bump; frames unwind their mark)
    usize ltop, lcap;
    VStack vs;
    Frame frames[MAX_DEPTH];
    u32 nframes;
    u64 fuel;
    bool trapped;
    int exit_code;
    bool exited;
    // W.0.2.3j: the v128 pool — a v128 value rides the u64 value
    // stack as an INDEX into this pair array (one slot per value,
    // every arity walk stays width-1)
    u64 *vpool;
    usize vpool_n, vpool_cap;
} Exe;

static double f64_of(u64 v);
static float f32_of(u64 v);
static void push_f64(Exe *x, double d);
static void push_f32(Exe *x, float f);

__attribute__((always_inline)) static inline void push(Exe *x, u64 v) {
    if (x->vs.top == x->vs.cap) {
        // grow in place when top of arena, else reallocate
        usize ncap = x->vs.cap ? x->vs.cap * 2 : 1024;
        x->vs.vals = arena_grow(g_ar, x->vs.vals, x->vs.cap * 8, ncap * 8, 16);
        x->vs.cap = ncap;
    }
    x->vs.vals[x->vs.top++] = v;
}

static void trap(Exe *x, const char *why);

static u64 pop(Exe *x) {
    if (x->vs.top == 0) {
        trap(x, "stack underflow");
        return 0;
    }
    return x->vs.vals[--x->vs.top];
}

// the load/store bounds checks park the faulting address here just
// before trapping (diagnostics; one interpreter per process)
static u64 g_oob_addr;
static bool g_oob_hit;

// RHO_TRACE_HOST, read once for both host-call sites (call_import
// sits on EVERY host call — the getenv-was-hot lesson again)
static int g_trace_host = -1;

static void trap(Exe *x, const char *why) {
    if (!x->trapped) {
        x->trapped = true;
        static int trap_debug = -1;
        if (trap_debug < 0) trap_debug = getenv("RHO_TRAP_DEBUG") ? 1 : 0;
        if (trap_debug && x->nframes > 0) {
            Frame *f = &x->frames[x->nframes - 1];
            diag_err(SPAN_NONE,
                     "wasm trap: %s [fn #%u pc %zu depth %u mem %zu pages]",
                     why, f->func, f->pc, x->nframes, x->mem_pages);
            // diagnostics only: the faulting address when the trap is
            // an OOB access, then the call path that reached it,
            // topmost frame first (fn # -> WFunc.name, in-process
            // modules carry every display name from emit)
            if (g_oob_hit)
                fprintf(stderr, "[oob addr 0x%llx mem end 0x%llx]\n",
                        (unsigned long long)g_oob_addr,
                        (unsigned long long)x->mem_pages * 65536ULL);
            usize nimp = ALEN(x->m->imports);
            u32 show = x->nframes < 24 ? x->nframes : 24;
            for (u32 i = 0; i < show; i++) {
                Frame *fr = &x->frames[x->nframes - 1 - i];
                const char *nm = fr->func >= nimp
                    ? x->m->funcs[fr->func - nimp].name : NULL;
                fprintf(stderr, "  bt[%u] fn #%u pc %zu %s\n",
                        i, fr->func, fr->pc, nm ? nm : "?");
            }
        } else {
            diag_err(SPAN_NONE, "wasm trap: %s", why);
        }
    }
}

// the load/store bounds checks park the faulting address here just
// before trapping (diagnostics; one interpreter per process)
static void trap_oob(Exe *x, u64 a) {
    g_oob_addr = a;
    g_oob_hit = true;
    trap(x, "out of bounds memory access");
}

// capture mode (the test runner): fds 1 and 2 append into growable
// buffers instead of the process streams, so a test's stdout and
// its panic line are compared, never leaked
static bool cap_on = false;
static char *cap_buf[2];
static usize cap_len[2], cap_cap[2];

static void cap_append(u64 fd, const u8 *p, usize len) {
    if (fd != 1 && fd != 2) return;
    usize i = (usize)fd - 1;
    if (cap_len[i] + len + 1 > cap_cap[i]) {
        cap_cap[i] = (cap_len[i] + len + 1) * 2 + 64;
        cap_buf[i] = realloc(cap_buf[i], cap_cap[i]);
    }
    memcpy(cap_buf[i] + cap_len[i], p, len);
    cap_len[i] += len;
    cap_buf[i][cap_len[i]] = 0;
}

// the defined panic line (spec §3): exactly `panic: <message>` on
// fd 2 — capture-aware so the test runner's goldens see it too
static void panic_line(const char *msg) {
    char line[128];
    int n = snprintf(line, sizeof line, "panic: %s\n", msg);
    if (n < 0) return;
    if (cap_on) cap_append(2, (const u8 *)line, (usize)n);
    else fwrite(line, 1, (usize)n, stderr);
}

// wasi host: fd_write(fd, iovs, iovs_len, nwritten_ptr) -> errno
static u32 host_fd_write(Exe *x, u64 fd, u64 iovs, u64 iovs_len, u64 nwr) {
    u64 written = 0;
    if (fd != 1 && fd != 2) {
        // a real descriptor (std.io files): plain write(2)
        for (u64 i = 0; i < iovs_len; i++) {
            u64 iovec = iovs + i * 8;
            if (iovec + 8 > (u64)x->mem_pages * 65536ULL) return 8;
            u32 ptr, len;
            memcpy(&ptr, x->mem + iovec, 4);
            memcpy(&len, x->mem + iovec + 4, 4);
            if ((u64)ptr + len > (u64)x->mem_pages * 65536ULL) return 8;
            ssize_t n = write((int)fd, x->mem + ptr, len);
            if (n < 0) {
                if (g_trace_host < 0)
                    g_trace_host = getenv("RHO_TRACE_HOST") ? 1 : 0;
                if (g_trace_host)
                    fprintf(stderr, "[host] write(%" PRIu64 ") failed: %s\n",
                            fd, strerror(errno));
                if (nwr + 4 <= (u64)x->mem_pages * 65536ULL) {
                    u32 z = 0;
                    memcpy(x->mem + nwr, &z, 4);
                }
                return 8;
            }
            written += (u64)n;
        }
        if (nwr + 4 <= (u64)x->mem_pages * 65536ULL)
            memcpy(x->mem + nwr, &written, 4);
        return 0;
    }
    FILE *out = fd == 2 ? stderr : stdout;
    for (u64 i = 0; i < iovs_len; i++) {
        u64 iovec = iovs + i * 8;
        if (iovec + 8 > x->mem_pages * 65536ULL) return 8;
        u32 ptr, len;
        memcpy(&ptr, x->mem + iovec, 4);
        memcpy(&len, x->mem + iovec + 4, 4);
        if ((u64)ptr + len > x->mem_pages * 65536ULL) return 8;
        if (cap_on && (fd == 1 || fd == 2)) {
            cap_append(fd, x->mem + ptr, len);
        } else {
            fwrite(x->mem + ptr, 1, len, out);
        }
        written += len;
    }
    if (nwr + 4 <= (u64)x->mem_pages * 65536ULL)
        memcpy(x->mem + nwr, &(u32){ (u32)written }, 4);
    fflush(out);
    return 0;
}

// ---- the 0.2.2 fs shim helpers -------------------------------------------------------
//
// preview1 filetype law: unknown 0, block 1, char 2, directory 3,
// regular 4, socket_dgram 5, socket_stream 6, symlink 7 (fifo and
// other exotics fold to unknown — nothing pins them)
static u8 wasi_filetype(mode_t m) {
    if (S_ISDIR(m)) return 3;
    if (S_ISREG(m)) return 4;
    if (S_ISLNK(m)) return 7;
    if (S_ISCHR(m)) return 2;
    if (S_ISBLK(m)) return 1;
    if (S_ISSOCK(m)) return 6;
    return 0;
}

static u8 wasi_dirent_type(u8 dt) {
    switch (dt) {
    case DT_DIR: return 3;
    case DT_REG: return 4;
    case DT_LNK: return 7;
    case DT_BLK: return 1;
    case DT_SOCK: return 6;
    case DT_FIFO:
    case DT_CHR: return 2;
    default: return 0;
    }
}

// the 64-byte preview1 filestat: dev, ino, filetype u8 + pad,
// nlink, size, atim/mtim/ctim (whole seconds — the nanosecond
// halves never leave the host; goldens never pin times)
static void put_filestat(u8 *out, const struct stat *st) {
    memset(out, 0, 64);
    u64 v;
    v = (u64)st->st_dev;
    memcpy(out + 0, &v, 8);
    v = (u64)st->st_ino;
    memcpy(out + 8, &v, 8);
    out[16] = wasi_filetype(st->st_mode);
    v = (u64)st->st_nlink;
    memcpy(out + 24, &v, 8);
    v = (u64)st->st_size;
    memcpy(out + 32, &v, 8);
#ifdef __APPLE__
    v = (u64)st->st_atimespec.tv_sec;
    memcpy(out + 40, &v, 8);
    v = (u64)st->st_mtimespec.tv_sec;
    memcpy(out + 48, &v, 8);
    v = (u64)st->st_ctimespec.tv_sec;
    memcpy(out + 56, &v, 8);
#else
    v = (u64)st->st_atime;
    memcpy(out + 40, &v, 8);
    v = (u64)st->st_mtime;
    memcpy(out + 48, &v, 8);
    v = (u64)st->st_ctime;
    memcpy(out + 56, &v, 8);
#endif
}

// the three-lane path mutators: kind 0 mkdir, 1 unlink, 2 rmdir
// (dirfd is the preopen 3 = cwd, resolved by the host's cwd — the
// path_open shim's law)
static u32 host_path_op(Exe *x, u64 *args, usize nargs, void *unused,
                        int kind, u64 unused2) {
    (void)unused;
    (void)unused2;
    if (nargs != 3 || args[2] > 4096
        || args[1] + args[2] > (u64)x->mem_pages * 65536ULL) return 8;
    char path[4097];
    memcpy(path, x->mem + args[1], (size_t)args[2]);
    path[args[2]] = 0;
    int rc = kind == 0 ? mkdir(path, 0755)
            : kind == 1 ? unlink(path)
                        : rmdir(path);
    if (rc == 0) return 0;
    return errno == ENOENT ? 44
           : errno == EEXIST ? 20
           : errno == ENOTEMPTY ? 55
           : errno == ENOTDIR ? 54
           : errno == EISDIR ? 31
           : errno == EACCES ? 2 : 29;
}

static bool call_import(Exe *x, u32 imp_idx, usize nargs, u64 *args,
                        u64 *result, bool *has_result) {
    WImport *imp = &x->m->imports[imp_idx];
    if (g_trace_host < 0) g_trace_host = getenv("RHO_TRACE_HOST") ? 1 : 0;
    if (g_trace_host) {
        fprintf(stderr, "[host] %s.%s(%" PRIu64 ", %" PRIu64 ", %" PRIu64 ", %" PRIu64 ")\n",
                imp->module, imp->name,
                nargs > 0 ? args[0] : 0, nargs > 1 ? args[1] : 0,
                nargs > 2 ? args[2] : 0, nargs > 3 ? args[3] : 0);
    }
    if (strcmp(imp->module, "wasi_snapshot_preview1") == 0) {
        if (strcmp(imp->name, "fd_write") == 0 && nargs == 4) {
            *result = host_fd_write(x, args[0], args[1], args[2], args[3]);
            *has_result = true;
            return true;
        }
        if (strcmp(imp->name, "proc_exit") == 0 && nargs == 1) {
            x->exited = true;
            x->exit_code = (int)(i32)(u32)args[0];
            return true;
        }
        // W.R10: the user-import host shims — deterministic answers
        // so the floor can pin programs that call them (the real
        // clock under wasmtime differs; only rc/resolution pin)
        if (strcmp(imp->name, "clock_time_get") == 0 && nargs == 3) {
            // (clock_id, precision, out_ptr): write timestamp=1,
            // resolution=1 — deterministic; rc 0
            if (args[2] + 16 <= (u64)x->mem_pages * 65536ULL) {
                u64 one = 1;
                memcpy(x->mem + args[2], &one, 8);
                memcpy(x->mem + args[2] + 8, &one, 8);
            }
            *result = 0;
            *has_result = true;
            return true;
        }
        if (strcmp(imp->name, "random_get") == 0 && nargs == 2) {
            // (buf, len): fill with a pinned non-random pattern
            for (u64 i = 0; i < args[1]
                 && args[0] + i < (u64)x->mem_pages * 65536ULL; i++)
                x->mem[args[0] + i] = (u8)(0xA5 ^ (i & 0xFF));
            *result = 0;
            *has_result = true;
            return true;
        }
        // fd_read(fd, iovs, iovs_len, nread_ptr) -> errno (std.io)
        if (strcmp(imp->name, "fd_read") == 0 && nargs == 4) {
            u64 got = 0;
            u32 err = 0;
            for (u64 i = 0; i < args[2]; i++) {
                u64 iovec = args[1] + i * 8;
                if (iovec + 8 > (u64)x->mem_pages * 65536ULL) {
                    err = 8;
                    break;
                }
                u32 ptr, len;
                memcpy(&ptr, x->mem + iovec, 4);
                memcpy(&len, x->mem + iovec + 4, 4);
                if ((u64)ptr + len > (u64)x->mem_pages * 65536ULL) {
                    err = 8;
                    break;
                }
                ssize_t n = read((int)args[0], x->mem + ptr, len);
                if (n < 0) {
                    err = 8;   // e.g. EISDIR: read on a directory fd
                    break;
                }
                memcpy(x->mem + iovec, &ptr, 4);   // iov update unused
                got += (u64)n;
                if ((usize)n < len) break;
            }
            // nread is written even on error (got may be 0) — the
            // kernel tail drops the errno and folds to n = 0, and a
            // stale scratch cell would fake a count
            if (args[3] + 4 <= (u64)x->mem_pages * 65536ULL)
                memcpy(x->mem + args[3], &got, 4);
            // every exit sets the errno result — a raw `return 8`
            // leaves the import's result lane unset and the caller's
            // stack underflows (defect 24)
            *result = err;
            *has_result = true;
            return true;
        }
        // path_open(dirfd, dirflags, path, path_len, oflags,
        //           rights_base, rights_inh, fdflags, fd_ptr)
        //     -> errno (std.io; the preopen dirfd 3 maps to the
        //     host cwd; wasmtime 40's nine-lane linkage verified
        //     empirically — the fd-out pointer is the LAST lane)
        // 0.2.2: oflags bit1 (DIRECTORY) and fdflags bit2 (APPEND)
        // are honored for the std.fs extern route — the kernel
        // tail's 9/0 oflags lanes keep their historical behavior
        if (strcmp(imp->name, "path_open") == 0 && (nargs == 8 || nargs == 9)) {
            u64 fd_out = nargs == 9 ? args[8] : args[7];
            u64 fdflags = nargs == 9 ? args[7] : 0;
            u32 fd = (u32)~0u;
            if (args[3] > 4096
                || args[2] + args[3] > (u64)x->mem_pages * 65536ULL) {
                *result = 8;
                *has_result = true;
                return true;
            }
            char path[4097];
            memcpy(path, x->mem + args[2], args[3]);
            path[args[3]] = 0;
            u32 oflags = (u32)args[4];
            bool write = (oflags & 1) || (fdflags & 4);   // creat or append
            int flags = write ? O_WRONLY : O_RDONLY;
            if (oflags & 1) flags |= O_CREAT;
            // preview1's own bit law: TRUNC is bit 3 (the kernel tail
            // passes 9 = creat|trunc; std.fs appends with creat alone)
            if (oflags & 8) flags |= O_TRUNC;
            if (oflags & 2) flags |= O_DIRECTORY;
            if (oflags & 4) flags |= O_EXCL;
            if (fdflags & 4) flags |= O_APPEND;
            int host = open(path, flags, 0644);
            if (host < 0) {
                *result = errno == ENOENT ? 44
                    : errno == EISDIR ? 31
                    : errno == ENOTDIR ? 54
                    : errno == EPERM ? 63
                    : errno == EACCES ? 2 : 29;
            } else {
                fd = (u32)host;
                *result = 0;
                if (fd_out + 4 <= (u64)x->mem_pages * 65536ULL)
                    memcpy(x->mem + fd_out, &fd, 4);
            }
            *has_result = true;
            return true;
        }
        // fd_close(fd) -> errno
        if (strcmp(imp->name, "fd_close") == 0 && nargs == 1) {
            close((int)args[0]);
            *result = 0;
            *has_result = true;
            return true;
        }
        // ---- the std.fs / std.process syscall shims (0.2.2) -----------------------
        // fd_seek(fd, offset:i64, whence, newoffset_ptr) -> errno
        // (whence: 0 set, 1 cur, 2 end; preview1's law)
        if (strcmp(imp->name, "fd_seek") == 0 && nargs == 4) {
            static const int wh[3] = { SEEK_SET, SEEK_CUR, SEEK_END };
            int w = args[2] < 3 ? wh[args[2]] : SEEK_SET;
            off_t r = lseek((int)args[0], (off_t)(i64)args[1], w);
            if (r < 0) {
                *result = 8;
            } else {
                u64 pos = (u64)r;
                if (args[3] + 8 <= (u64)x->mem_pages * 65536ULL)
                    memcpy(x->mem + args[3], &pos, 8);
                *result = 0;
            }
            *has_result = true;
            return true;
        }
        // fd_tell(fd, offset_ptr) -> errno
        if (strcmp(imp->name, "fd_tell") == 0 && nargs == 2) {
            off_t r = lseek((int)args[0], 0, SEEK_CUR);
            if (r < 0) {
                *result = 8;
            } else {
                u64 pos = (u64)r;
                if (args[1] + 8 <= (u64)x->mem_pages * 65536ULL)
                    memcpy(x->mem + args[1], &pos, 8);
                *result = 0;
            }
            *has_result = true;
            return true;
        }
        // fd_fdstat_get(fd, buf) -> errno — 24 bytes: filetype u8,
        // flags u16, rights_base u64, rights_inh u64 (rights stay 0:
        // the interp shim is deterministic, never a rights oracle)
        if (strcmp(imp->name, "fd_fdstat_get") == 0 && nargs == 2) {
            struct stat st;
            memset(&st, 0, sizeof st);
            if (args[1] + 24 > (u64)x->mem_pages * 65536ULL
                || fstat((int)args[0], &st) != 0) {
                *result = 8;
            } else {
                memset(x->mem + args[1], 0, 24);
                u16 zero16 = 0;
                memcpy(x->mem + args[1] + 2, &zero16, 2);
                x->mem[args[1]] = wasi_filetype(st.st_mode);
                *result = 0;
            }
            *has_result = true;
            return true;
        }
        // path_filestat_get(fd, flags, path, path_len, buf) -> errno
        // (the 64-byte filestat: dev, ino, filetype, nlink, size,
        // atim/mtim/ctim — seconds only, never pinned by goldens)
        if (strcmp(imp->name, "path_filestat_get") == 0 && nargs == 5) {
            if (args[3] > 4096
                || args[2] + args[3] > (u64)x->mem_pages * 65536ULL
                || args[4] + 64 > (u64)x->mem_pages * 65536ULL) {
                *result = 8;
                *has_result = true;
                return true;
            }
            char path[4097];
            memcpy(path, x->mem + args[2], args[3]);
            path[args[3]] = 0;
            struct stat st;
            if (stat(path, &st) != 0) {
                *result = 44;
            } else {
                put_filestat(x->mem + args[4], &st);
                *result = 0;
            }
            *has_result = true;
            return true;
        }
        // fd_filestat_get(fd, buf) -> errno
        if (strcmp(imp->name, "fd_filestat_get") == 0 && nargs == 2) {
            struct stat st;
            if (args[1] + 64 > (u64)x->mem_pages * 65536ULL
                || fstat((int)args[0], &st) != 0) {
                *result = 8;
            } else {
                put_filestat(x->mem + args[1], &st);
                *result = 0;
            }
            *has_result = true;
            return true;
        }
        // fd_readdir(fd, buf, buf_len, cookie:i64, bufused_ptr) -> errno
        // (preview1 dirent layout: d_next u64, d_ino u64, d_namlen
        // u32, d_type u8, name at 24; entry k carries d_next = k so
        // the resume cookie is the count consumed; . and .. skipped)
        if (strcmp(imp->name, "fd_readdir") == 0 && nargs == 5) {
            if (args[1] + args[2] > (u64)x->mem_pages * 65536ULL
                || args[4] + 4 > (u64)x->mem_pages * 65536ULL) {
                *result = 8;
                *has_result = true;
                return true;
            }
            int dupfd = dup((int)args[0]);
            // rewind BEFORE fdopendir: the dup inherits the fd's
            // mid-directory position (page 1 read ahead), and the
            // cookie skip below walks from the START — without the
            // rewind the two skips compound (fs3's 128-of-200)
            if (dupfd >= 0) lseek(dupfd, 0, SEEK_SET);
            DIR *d = dupfd >= 0 ? fdopendir(dupfd) : NULL;
            if (!d) {
                if (dupfd >= 0) close(dupfd);
                *result = 8;
                *has_result = true;
                return true;
            }
            u64 skip = args[3];     // entries with d_next <= cookie
            u64 wrote = 0, next = args[3];
            struct dirent *de;
            while ((de = readdir(d)) != NULL) {
                if (strcmp(de->d_name, ".") == 0
                    || strcmp(de->d_name, "..") == 0) continue;
                if (skip > 0) {
                    skip--;
                    continue;
                }
                u64 namlen = strlen(de->d_name);
                // tight pack, no tail padding — wasmtime's own
                // layout (the caller recomputes the stride from
                // d_namlen; there is no d_reclen field)
                u64 entlen = 24 + namlen;
                if (wrote + entlen > args[2]) {
                    if (wrote == 0) {
                        // nothing fit at all: NOSPC, nothing consumed
                        closedir(d);
                        *result = 51;
                        *has_result = true;
                        return true;
                    }
                    break;
                }
                next++;
                memcpy(x->mem + args[1] + wrote, &next, 8);      // d_next
                u64 ino = (u64)de->d_ino;
                memcpy(x->mem + args[1] + wrote + 8, &ino, 8);   // d_ino
                u32 nl = (u32)namlen;
                memcpy(x->mem + args[1] + wrote + 16, &nl, 4);   // d_namlen
                u8 ty = wasi_dirent_type(de->d_type);
                memcpy(x->mem + args[1] + wrote + 20, &ty, 1);  // d_type
                memset(x->mem + args[1] + wrote + 21, 0, 3);    // pad
                memcpy(x->mem + args[1] + wrote + 24, de->d_name, namlen);
                wrote += entlen;
            }
            closedir(d);
            u32 w32 = (u32)wrote;
            memcpy(x->mem + args[4], &w32, 4);
            *result = 0;
            *has_result = true;
            return true;
        }
        // path_create_directory(fd, path, path_len) -> errno
        if (strcmp(imp->name, "path_create_directory") == 0 && nargs == 3) {
            *result = host_path_op(x, args, nargs, NULL, 0, 0);
            *has_result = true;
            return true;
        }
        // path_rename(fd, old, old_len, new_fd, new, new_len) -> errno
        if (strcmp(imp->name, "path_rename") == 0 && nargs == 6) {
            char oldp[4097], newp[4097];
            if (args[2] > 4096 || args[1] + args[2] > (u64)x->mem_pages * 65536ULL
                || args[5] > 4096
                || args[4] + args[5] > (u64)x->mem_pages * 65536ULL) {
                *result = 8;
                *has_result = true;
                return true;
            }
            memcpy(oldp, x->mem + args[1], args[2]);
            oldp[args[2]] = 0;
            memcpy(newp, x->mem + args[4], args[5]);
            newp[args[5]] = 0;
            *result = rename(oldp, newp) == 0 ? 0
                : (errno == ENOENT ? 44 : 29);
            *has_result = true;
            return true;
        }
        // path_unlink_file(fd, path, path_len) -> errno
        if (strcmp(imp->name, "path_unlink_file") == 0 && nargs == 3) {
            *result = host_path_op(x, args, nargs, NULL, 1, 0);
            *has_result = true;
            return true;
        }
        // path_remove_directory(fd, path, path_len) -> errno
        if (strcmp(imp->name, "path_remove_directory") == 0 && nargs == 3) {
            *result = host_path_op(x, args, nargs, NULL, 2, 0);
            *has_result = true;
            return true;
        }
        // args_sizes_get(argc_ptr, bufsize_ptr) -> errno — the
        // deterministic shim: interpreted runs see NO argv (the
        // goldens stay machine-independent; external runtimes see
        // the real argv — the same never-pin law as the clock)
        if (strcmp(imp->name, "args_sizes_get") == 0 && nargs == 2) {
            if (args[0] + 4 <= (u64)x->mem_pages * 65536ULL) {
                u32 z = 0;
                memcpy(x->mem + args[0], &z, 4);
            }
            if (args[1] + 4 <= (u64)x->mem_pages * 65536ULL) {
                u32 z = 0;
                memcpy(x->mem + args[1], &z, 4);
            }
            *result = 0;
            *has_result = true;
            return true;
        }
        if (strcmp(imp->name, "args_get") == 0 && nargs == 2) {
            *result = 0;
            *has_result = true;
            return true;
        }
        // environ_sizes_get(envc_ptr, bufsize_ptr) -> errno — the
        // deterministic empty-environ shim (same law as args)
        if (strcmp(imp->name, "environ_sizes_get") == 0 && nargs == 2) {
            if (args[0] + 4 <= (u64)x->mem_pages * 65536ULL) {
                u32 z = 0;
                memcpy(x->mem + args[0], &z, 4);
            }
            if (args[1] + 4 <= (u64)x->mem_pages * 65536ULL) {
                u32 z = 0;
                memcpy(x->mem + args[1], &z, 4);
            }
            *result = 0;
            *has_result = true;
            return true;
        }
        if (strcmp(imp->name, "environ_get") == 0 && nargs == 2) {
            *result = 0;
            *has_result = true;
            return true;
        }
        // poll_oneoff(in, out, nsubscriptions, nevents_ptr) -> errno
        // (single-threaded: fd_read readiness via poll(2), a clock
        // subscription caps the wait at its timeout; subscriptions
        // the buffer cannot hold are EINVAL)
        if (strcmp(imp->name, "poll_oneoff") == 0 && nargs == 4) {
            u64 mem_end = (u64)x->mem_pages * 65536ULL;
            if (args[0] + args[2] * 48 > mem_end
                || args[1] + args[2] * 32 > mem_end
                || args[3] + 4 > mem_end) {
                *result = 28;
                *has_result = true;
                return true;
            }
            struct pollfd pfds[64];
            u32 n = (u32)args[2];
            u32 nfds = 0;
            i64 timeout_ns = -1;
            bool have_clock = false;
            for (u32 i = 0; i < n && i < 64; i++) {
                u64 sub = args[0] + (u64)i * 48;
                u32 tag;
                memcpy(&tag, x->mem + sub + 8, 4);
                if (tag == 0) {
                    u64 t;
                    memcpy(&t, x->mem + sub + 24, 8);
                    if (!have_clock || (i64)t < timeout_ns)
                        timeout_ns = (i64)t;
                    have_clock = true;
                } else if (tag == 1 && nfds < 64) {
                    i32 fd;
                    memcpy(&fd, x->mem + sub + 16, 4);
                    // the stdio pipes never report ready (the self
                    // VFS's law, machine-independent goldens): fd
                    // 0/1/2's host shape varies — a tty sits idle,
                    // docker's /dev/null is ALWAYS readable — so
                    // the shim answers the law, not the host
                    if (fd >= 0 && fd < 3) continue;
                    pfds[nfds].fd = fd;
                    pfds[nfds].events = POLLIN;
                    pfds[nfds].revents = 0;
                    nfds++;
                }
            }
            int tmo_ms = have_clock
                         ? (int)(timeout_ns / 1000000) : -1;
            if (tmo_ms < 0) tmo_ms = 0;   // a 0-timeout clock waits 0
            int rc = poll(pfds, (nfds_t)nfds, tmo_ms);
            (void)rc;
            u32 wrote = 0;
            for (u32 i = 0; i < n; i++) {
                u64 sub = args[0] + (u64)i * 48;
                u32 tag;
                memcpy(&tag, x->mem + sub + 8, 4);
                bool ready = false;
                if (tag == 0) {
                    ready = true;   // the clock fired (0-timeout law)
                } else if (tag == 1) {
                    i32 sfd;
                    memcpy(&sfd, x->mem + sub + 16, 4);
                    for (u32 k = 0; k < nfds; k++) {
                        if (pfds[k].fd == sfd
                            && (pfds[k].revents & POLLIN)) {
                            ready = true;
                            break;
                        }
                    }
                }
                if (!ready) continue;
                u64 ev = args[1] + (u64)wrote * 32;
                memset(x->mem + ev, 0, 32);
                memcpy(x->mem + ev, x->mem + sub, 8);   // userdata
                u16 ty = tag == 0 ? 0 : 1;
                memcpy(x->mem + ev + 10, &ty, 2);
                wrote++;
            }
            memcpy(x->mem + args[3], &wrote, 4);
            *result = 0;
            *has_result = true;
            return true;
        }
    }
    // name the import: the suite flake (an intermittent trap under
    // fork-load, not reproducible standalone) is undiagnosable
    // without it
    char ibuf[160];
    snprintf(ibuf, sizeof ibuf, "unknown host import %s.%s",
             imp->module, imp->name);
    trap(x, ibuf);
    return false;
}

static int trace_on = -1;

// the shared branch dispatch: unwind to the label's stack height,
// carry the arity-wide result row, jump. br_table dispatches
// through it WITHOUT touching the decoded instruction cache —
// re-entering the site with a different index must re-select the
// target (the old in-place BR swap froze the first choice)
static bool do_br(Exe *x, u32 depth) {
    Frame *f = &x->frames[x->nframes - 1];
    if (depth >= f->nlabels) return false;   // out of the fn body: return
    usize li = f->nlabels - 1 - depth;
    u32 arity = f->labels[li].arity;
    // the branch's carried values may be an aggregate row of
    // any width (an enum's uniform slot row) — keep is sized
    // to the arity, never capped
    u64 *keep = arity > 8
                ? arena_alloc(g_ar, sizeof(u64) * arity, 8)
                : NULL;
    u64 inline_keep[8];
    if (!keep) keep = inline_keep;
    for (u32 k = 0; k < arity; k++)
        keep[k] = x->vs.vals[x->vs.top - arity + k];
    x->vs.top = f->base + f->labels[li].height;
    for (u32 k = 0; k < arity; k++) push(x, keep[k]);
    f->pc = f->labels[li].pc;
    f->nlabels = li;   // the target re-opens itself (loop instr)
    return true;
}

// ---- W.0.2.3j: the SIMD family ---------------------------------------------------------
//
// A v128 value is an index into Exe's pool (two u64s = 16 bytes,
// little-endian lanes: i32x4 lanes 0..3 live in lo,lo,hi,hi; i64x2
// lane 0 is lo; f32/f64 lanes are their bits).

static void push_v128(Exe *x, u64 lo, u64 hi) {
    if (x->vpool_n == x->vpool_cap) {
        usize ncap = x->vpool_cap ? x->vpool_cap * 2 : 256;
        x->vpool = arena_grow(g_ar, x->vpool, x->vpool_cap * 16,
                              ncap * 16, 16);
        x->vpool_cap = ncap;
    }
    x->vpool[x->vpool_n * 2] = lo;
    x->vpool[x->vpool_n * 2 + 1] = hi;
    push(x, (u64)x->vpool_n);
    x->vpool_n++;
}

static void v128_at(Exe *x, u64 idx, u64 *lo, u64 *hi) {
    *lo = x->vpool[idx * 2];
    *hi = x->vpool[idx * 2 + 1];
}

static u32 lane32(u64 lo, u64 hi, int l) {
    return l < 2 ? (u32)(lo >> (32 * l)) : (u32)(hi >> (32 * (l - 2)));
}

static u64 mk2lane64(u32 a, u32 b) {
    return (u64)a | ((u64)b << 32);
}

static bool step_simd(Exe *x, u64 sub, u32 lane) {
    u64 a, b, alo, ahi, blo, bhi;
    u32 l32[4];
    switch (sub) {
    case 0x11:   // i32x4.splat
        a = pop(x) & 0xFFFFFFFFu;
        push_v128(x, mk2lane64((u32)a, (u32)a), mk2lane64((u32)a, (u32)a));
        return true;
    case 0x12:   // i64x2.splat
        a = pop(x);
        push_v128(x, a, a);
        return true;
    case 0x13: { // f32x4.splat (bits)
        u32 f = (u32)pop(x);
        u64 p = mk2lane64(f, f);
        push_v128(x, p, p);
        return true;
    }
    case 0x14:   // f64x2.splat (bits)
        a = pop(x);
        push_v128(x, a, a);
        return true;
    case 0x1B:   // i32x4.extract_lane
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        push(x, lane32(alo, ahi, (int)lane));
        return true;
    case 0x1D:   // i64x2.extract_lane
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        push(x, lane == 0 ? alo : ahi);
        return true;
    case 0x1F: { // f32x4.extract_lane (bits)
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        push(x, lane32(alo, ahi, (int)lane));
        return true;
    }
    case 0x21:   // f64x2.extract_lane (bits)
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        push(x, lane == 0 ? alo : ahi);
        return true;
    case 0x1C: { // i32x4.replace_lane
        u32 v = (u32)pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        l32[0] = lane32(alo, ahi, 0);
        l32[1] = lane32(alo, ahi, 1);
        l32[2] = lane32(alo, ahi, 2);
        l32[3] = lane32(alo, ahi, 3);
        l32[lane] = v;
        push_v128(x, mk2lane64(l32[0], l32[1]), mk2lane64(l32[2], l32[3]));
        return true;
    }
    case 0x1E: { // i64x2.replace_lane
        u64 v = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        if (lane == 0) alo = v; else ahi = v;
        push_v128(x, alo, ahi);
        return true;
    }
    case 0x20: { // f32x4.replace_lane (bits)
        u32 v = (u32)pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        l32[0] = lane32(alo, ahi, 0);
        l32[1] = lane32(alo, ahi, 1);
        l32[2] = lane32(alo, ahi, 2);
        l32[3] = lane32(alo, ahi, 3);
        l32[lane] = v;
        push_v128(x, mk2lane64(l32[0], l32[1]), mk2lane64(l32[2], l32[3]));
        return true;
    }
    case 0x22: { // f64x2.replace_lane (bits)
        u64 v = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        if (lane == 0) alo = v; else ahi = v;
        push_v128(x, alo, ahi);
        return true;
    }
    case 0xAE: case 0xB1: case 0xB5:   // i32x4 add/sub/mul
    case 0xCE: case 0xD1: case 0xD5: { // i64x2 add/sub/mul
        bool w64 = sub == 0xCE || sub == 0xD1 || sub == 0xD5;
        b = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        v128_at(x, b, &blo, &bhi);
        if (w64) {
            u64 r0, r1;
            if (sub == 0xCE) { r0 = alo + blo; r1 = ahi + bhi; }
            else if (sub == 0xD1) { r0 = alo - blo; r1 = ahi - bhi; }
            else { r0 = alo * blo; r1 = ahi * bhi; }
            push_v128(x, r0, r1);
        } else {
            u32 p0 = lane32(alo, ahi, 0), p1 = lane32(alo, ahi, 1);
            u32 p2 = lane32(alo, ahi, 2), p3 = lane32(alo, ahi, 3);
            u32 q0 = lane32(blo, bhi, 0), q1 = lane32(blo, bhi, 1);
            u32 q2 = lane32(blo, bhi, 2), q3 = lane32(blo, bhi, 3);
            u32 r0, r1, r2, r3;
            if (sub == 0xAE) {
                r0 = p0 + q0; r1 = p1 + q1; r2 = p2 + q2; r3 = p3 + q3;
            } else if (sub == 0xB1) {
                r0 = p0 - q0; r1 = p1 - q1; r2 = p2 - q2; r3 = p3 - q3;
            } else {
                r0 = p0 * q0; r1 = p1 * q1; r2 = p2 * q2; r3 = p3 * q3;
            }
            push_v128(x, mk2lane64(r0, r1), mk2lane64(r2, r3));
        }
        return true;
    }
    case 0xE4: case 0xE5: case 0xE6: { // f32x4 add/sub/mul
        b = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        v128_at(x, b, &blo, &bhi);
        for (int k = 0; k < 4; k++) {
            u32 p = lane32(alo, ahi, k), q = lane32(blo, bhi, k);
            float fp, fq;
            memcpy(&fp, &p, 4);
            memcpy(&fq, &q, 4);
            float fr = sub == 0xE4 ? fp + fq : sub == 0xE5 ? fp - fq
                                                       : fp * fq;
            memcpy(&l32[k], &fr, 4);
        }
        push_v128(x, mk2lane64(l32[0], l32[1]), mk2lane64(l32[2], l32[3]));
        return true;
    }
    case 0xF0: case 0xF1: case 0xF2: { // f64x2 add/sub/mul
        b = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        v128_at(x, b, &blo, &bhi);
        u64 outs[2];
        u64 al[2] = { alo, ahi }, bl[2] = { blo, bhi };
        for (int k = 0; k < 2; k++) {
            double p, q;
            memcpy(&p, &al[k], 8);
            memcpy(&q, &bl[k], 8);
            double r = sub == 0xF0 ? p + q : sub == 0xF1 ? p - q : p * q;
            memcpy(&outs[k], &r, 8);
        }
        push_v128(x, outs[0], outs[1]);
        return true;
    }
    case 0x4E: case 0x50: case 0x51: { // v128 and/or/xor
        b = pop(x);
        a = pop(x);
        v128_at(x, a, &alo, &ahi);
        v128_at(x, b, &blo, &bhi);
        if (sub == 0x4E) push_v128(x, alo & blo, ahi & bhi);
        else if (sub == 0x50) push_v128(x, alo | blo, ahi | bhi);
        else push_v128(x, alo ^ blo, ahi ^ bhi);
        return true;
    }
    default:
        trap(x, "wasm: unhandled SIMD subopcode");
        return false;
    }
}

static bool step(Exe *x) {
    static void *const dispatch[] = {
    [OP_UNREACHABLE] = &&L_OP_UNREACHABLE,
    [OP_NOP] = &&L_OP_NOP,
    [OP_BLOCK] = &&L_OP_BLOCK,
    [OP_LOOP] = &&L_OP_LOOP,
    [OP_IF] = &&L_OP_IF,
    [OP_ELSE] = &&L_OP_ELSE,
    [OP_END] = &&L_OP_END,
    [OP_BR] = &&L_OP_BR,
    [OP_BR_IF] = &&L_OP_BR_IF,
    [OP_BR_TABLE] = &&L_OP_BR_TABLE,
    [OP_RETURN] = &&L_OP_RETURN,
    [OP_CALL] = &&L_OP_CALL,
    [OP_CALL_INDIRECT] = &&L_OP_CALL_INDIRECT,
    [OP_DROP] = &&L_OP_DROP,
    [OP_SELECT] = &&L_OP_SELECT,
    [OP_LOCAL_GET] = &&L_OP_LOCAL_GET,
    [OP_LOCAL_SET] = &&L_OP_LOCAL_SET,
    [OP_LOCAL_TEE] = &&L_OP_LOCAL_TEE,
    [OP_GLOBAL_GET] = &&L_OP_GLOBAL_GET,
    [OP_GLOBAL_SET] = &&L_OP_GLOBAL_SET,
    [OP_I32_CONST] = &&L_OP_I32_CONST,
    [OP_I64_CONST] = &&L_OP_I64_CONST,
    [OP_F32_CONST] = &&L_OP_F32_CONST,
    [OP_F64_CONST] = &&L_OP_F64_CONST,
    [OP_I32_LOAD8_U] = &&L_OP_I32_LOAD8_U,
    [OP_I32_LOAD8_S] = &&L_BAD,
    [OP_I32_LOAD16_S] = &&L_OP_I32_LOAD16_S,
    [OP_I32_LOAD16_U] = &&L_OP_I32_LOAD16_U,
    [OP_I32_LOAD] = &&L_OP_I32_LOAD,
    [OP_I64_LOAD] = &&L_OP_I64_LOAD,
    [OP_F32_LOAD] = &&L_OP_F32_LOAD,
    [OP_F64_LOAD] = &&L_OP_F64_LOAD,
    [OP_I32_STORE8] = &&L_OP_I32_STORE8,
    [OP_I32_STORE16] = &&L_OP_I32_STORE16,
    [OP_I32_STORE] = &&L_OP_I32_STORE,
    [OP_I64_STORE] = &&L_OP_I64_STORE,
    [OP_F32_STORE] = &&L_OP_F32_STORE,
    [OP_F64_STORE] = &&L_OP_F64_STORE,
    [OP_MEMORY_SIZE] = &&L_OP_MEMORY_SIZE,
    [OP_MEMORY_GROW] = &&L_OP_MEMORY_GROW,
    [OP_I32_EQZ] = &&L_OP_I32_EQZ,
    [OP_I32_EQ] = &&L_OP_I32_EQ,
    [OP_I32_NE] = &&L_OP_I32_NE,
    [OP_I32_LT_S] = &&L_OP_I32_LT_S,
    [OP_I32_LT_U] = &&L_OP_I32_LT_U,
    [OP_I32_GT_S] = &&L_OP_I32_GT_S,
    [OP_I32_GT_U] = &&L_OP_I32_GT_U,
    [OP_I32_LE_S] = &&L_OP_I32_LE_S,
    [OP_I32_LE_U] = &&L_OP_I32_LE_U,
    [OP_I32_GE_S] = &&L_OP_I32_GE_S,
    [OP_I32_GE_U] = &&L_OP_I32_GE_U,
    [OP_I32_DIV_U] = &&L_OP_I32_DIV_U,
    [OP_I32_REM_U] = &&L_OP_I32_REM_U,
    [OP_I64_EQZ] = &&L_OP_I64_EQZ,
    [OP_I64_EQ] = &&L_OP_I64_EQ,
    [OP_I64_NE] = &&L_OP_I64_NE,
    [OP_I64_LT_S] = &&L_OP_I64_LT_S,
    [OP_I64_LT_U] = &&L_OP_I64_LT_U,
    [OP_I64_GT_S] = &&L_OP_I64_GT_S,
    [OP_I64_GT_U] = &&L_OP_I64_GT_U,
    [OP_I64_LE_S] = &&L_OP_I64_LE_S,
    [OP_I64_LE_U] = &&L_OP_I64_LE_U,
    [OP_I64_GE_S] = &&L_OP_I64_GE_S,
    [OP_I64_GE_U] = &&L_OP_I64_GE_U,
    [OP_I64_DIV_U] = &&L_OP_I64_DIV_U,
    [OP_I64_REM_U] = &&L_OP_I64_REM_U,
    [OP_F32_EQ] = &&L_OP_F32_EQ,
    [OP_F32_NE] = &&L_OP_F32_NE,
    [OP_F32_LT] = &&L_OP_F32_LT,
    [OP_F32_GT] = &&L_OP_F32_GT,
    [OP_F32_LE] = &&L_OP_F32_LE,
    [OP_F32_GE] = &&L_OP_F32_GE,
    [OP_F64_EQ] = &&L_OP_F64_EQ,
    [OP_F64_NE] = &&L_OP_F64_NE,
    [OP_F64_LT] = &&L_OP_F64_LT,
    [OP_F64_GT] = &&L_OP_F64_GT,
    [OP_F64_LE] = &&L_OP_F64_LE,
    [OP_F64_GE] = &&L_OP_F64_GE,
    [OP_I32_ADD] = &&L_OP_I32_ADD,
    [OP_I32_SUB] = &&L_OP_I32_SUB,
    [OP_I32_MUL] = &&L_OP_I32_MUL,
    [OP_I32_DIV_S] = &&L_OP_I32_DIV_S,
    [OP_I32_REM_S] = &&L_OP_I32_REM_S,
    [OP_I32_AND] = &&L_OP_I32_AND,
    [OP_I32_OR] = &&L_OP_I32_OR,
    [OP_I32_XOR] = &&L_OP_I32_XOR,
    [OP_I32_SHL] = &&L_OP_I32_SHL,
    [OP_I32_SHR_S] = &&L_OP_I32_SHR_S,
    [OP_I32_SHR_U] = &&L_OP_I32_SHR_U,
    [OP_I64_ADD] = &&L_OP_I64_ADD,
    [OP_I64_SUB] = &&L_OP_I64_SUB,
    [OP_I64_MUL] = &&L_OP_I64_MUL,
    [OP_I64_DIV_S] = &&L_OP_I64_DIV_S,
    [OP_I64_REM_S] = &&L_OP_I64_REM_S,
    [OP_I64_AND] = &&L_OP_I64_AND,
    [OP_I64_OR] = &&L_OP_I64_OR,
    [OP_I64_XOR] = &&L_OP_I64_XOR,
    [OP_I64_SHL] = &&L_OP_I64_SHL,
    [OP_I64_SHR_S] = &&L_OP_I64_SHR_S,
    [OP_I64_SHR_U] = &&L_OP_I64_SHR_U,
    [OP_F32_ADD] = &&L_OP_F32_ADD,
    [OP_F32_SUB] = &&L_OP_F32_SUB,
    [OP_F32_MUL] = &&L_OP_F32_MUL,
    [OP_F32_DIV] = &&L_OP_F32_DIV,
    [OP_F64_ADD] = &&L_OP_F64_ADD,
    [OP_F64_SUB] = &&L_OP_F64_SUB,
    [OP_F64_MUL] = &&L_OP_F64_MUL,
    [OP_F64_DIV] = &&L_OP_F64_DIV,
    [OP_F32_CONVERT_S_I32] = &&L_OP_F32_CONVERT_S_I32,
    [OP_F64_CONVERT_S_I32] = &&L_OP_F64_CONVERT_S_I32,
    [OP_F64_CONVERT_S_I64] = &&L_OP_F64_CONVERT_S_I64,
    [OP_F32_CONVERT_U_I32] = &&L_OP_F32_CONVERT_U_I32,
    [OP_F64_CONVERT_U_I32] = &&L_OP_F64_CONVERT_U_I32,
    [OP_F64_CONVERT_U_I64] = &&L_OP_F64_CONVERT_U_I64,
    [OP_I32_TRUNC_SAT_F32] = &&L_OP_I32_TRUNC_SAT_F32,
    [OP_I32_TRUNC_SAT_F64] = &&L_OP_I32_TRUNC_SAT_F64,
    [OP_I64_TRUNC_SAT_F32] = &&L_OP_I64_TRUNC_SAT_F32,
    [OP_I64_TRUNC_SAT_F64] = &&L_OP_I64_TRUNC_SAT_F64,
    [OP_F32_DEMOTE_F64] = &&L_OP_F32_DEMOTE_F64,
    [OP_F64_PROMOTE_F32] = &&L_OP_F64_PROMOTE_F32,
    [OP_I32_WRAP_I64] = &&L_OP_I32_WRAP_I64,
    [OP_I64_EXTEND_I32_S] = &&L_OP_I64_EXTEND_I32_S,
    [OP_I64_EXTEND_I32_U] = &&L_OP_I64_EXTEND_I32_U,
    [OP_I32_REINTERPRET_F32] = &&L_OP_I32_REINTERPRET_F32,
    [OP_I64_REINTERPRET_F64] = &&L_OP_I64_REINTERPRET_F64,
    [OP_F32_REINTERPRET_I32] = &&L_OP_F32_REINTERPRET_I32,
    [OP_F64_REINTERPRET_I64] = &&L_OP_F64_REINTERPRET_I64,
    [OP_SIMD] = &&L_OP_SIMD,
    [OP_SIMD_V128_LOAD] = &&L_OP_SIMD_V128_LOAD,
    [OP_SIMD_V128_STORE] = &&L_OP_SIMD_V128_STORE,
    [OP_F32_CONVERT_S_I64] = &&L_OP_F32_CONVERT_S_I64,
    [OP_F32_CONVERT_U_I64] = &&L_OP_F32_CONVERT_U_I64,
    [OP_ATOMIC] = &&L_OP_ATOMIC,
    };
next_instr: ;
    Frame *f = &x->frames[x->nframes - 1];
    WInstr *in = &f->code[f->pc++];
    if (trace_on < 0) trace_on = getenv("RHO_TRACE_WASM") ? 1 : 0;
    if (trace_on && x->vs.top < 900)
        fprintf(stderr, "[w] fn=%u pc=%zu op=%d imm=%" PRIu64 " top=%zu labels=%u\n",
                f->func, f->pc - 1, (int)in->op,
                (u64)in->imm, x->vs.top, f->nlabels);
    if (--x->fuel == 0) {
        trap(x, "instruction budget exhausted");
        return false;
    }
    u64 a, b;
    goto *dispatch[in->op];
    L_OP_UNREACHABLE:
        trap(x, "unreachable executed");
        return false;
    L_OP_NOP:
        goto next_instr;
    L_OP_BLOCK: L_OP_LOOP: {
        u32 arity = in->bt_void ? 0 : 1;
        f->labels[f->nlabels].pc = in->t1;   // branch target (loop: itself)
        f->labels[f->nlabels].height = x->vs.top - f->base;
        f->labels[f->nlabels].is_loop = in->op == OP_LOOP;
        f->labels[f->nlabels].arity = arity;
        f->nlabels++;
        goto next_instr;
    }
    L_OP_IF: {
        u64 cond = pop(x);
        u32 arity = in->bt_void ? 0 : 1;
        // both arms share the after-END branch target; the false arm
        // jumps to t2 (else body or after END) and opens the label too
        f->labels[f->nlabels].pc = in->t1;
        f->labels[f->nlabels].height = x->vs.top - f->base;
        f->labels[f->nlabels].is_loop = false;
        f->labels[f->nlabels].arity = arity;
        f->nlabels++;
        if (!cond) f->pc = in->t2;
        goto next_instr;
    }
    L_OP_ELSE:
        // the then-arm completed: leave the block (past END)
        if (f->nlabels) f->nlabels--;
        f->pc = in->t1;
        goto next_instr;
    L_OP_END:
        // the function body is an implicit block: the END that finds
        // no open label completes the function
        if (f->nlabels == 0) return false;
        f->nlabels--;
        goto next_instr;
    L_OP_BR: L_OP_BR_IF: {
        if (in->op == OP_BR_IF) {
            u64 cond = pop(x);
            if (!cond) goto next_instr;
        }
        if (in->t1 == UINT32_MAX) return false;   // branch = return
        return do_br(x, (u32)in->imm);
    }
    L_OP_RETURN:
        return false;
    L_OP_CALL: {
        u32 target = (u32)in->imm;
        u32 nimp = x->nimp;   // cached at Exe init (was ALEN per call)
        if (target < nimp) {
            WType *t = &x->m->types[x->m->imports[target].typeidx];
            usize np = ALEN(t->params);
            // sized for the widest import signature (preview1
            // path_open carries nine lanes)
            u64 args[16];
            for (usize k = 0; k < np && k < 16; k++)
                args[np - 1 - k] = pop(x);
            u64 result = 0;
            bool has_result = false;
            if (!call_import(x, target, np, args, &result, &has_result))
                return false;
            if (x->exited) return false;
            if (has_result) push(x, result);
            goto next_instr;
        }
        WFunc *fn = &x->m->funcs[target - nimp];
        WType *t = &x->m->types[fn->typeidx];
        usize np = ALEN(t->params);
        if (x->nframes >= MAX_DEPTH) {
            x->trapped = true;
            x->exited = true;
            x->exit_code = 101;   // panic: stack overflow
            panic_line("stack overflow");
            return false;
        }
        Frame *nf = &x->frames[x->nframes];
        // no whole-Frame memset (~1.6KB incl. labels[64]): every
        // field but nlabels is explicitly assigned below, and the
        // labels law makes zeroing labels[] redundant — a slot is
        // written in full before nlabels++ makes it visible, and
        // do_br reads only slots < nlabels (the dispatch head reads
        // code[pc], so pc must be assigned — the direct path always
        // did)
        nf->nlabels = 0;
        nf->func = target;
        nf->code = fn->code;
        nf->pc = 0;
        nf->nlocals = np + ALEN(fn->locals);
        nf->lpool_mark = x->ltop;
        nf->locals = (u64 *)(x->lpool + x->ltop);
        x->ltop += (nf->nlocals + 1) * 8;
        if (x->ltop > x->lcap) { trap(x, "locals pool exhausted"); return false; }
        // defect 107: wasm locals start at ZERO — the lpool is
        // recycled stack, and a stale non-param local (an emitter
        // walker's un-initialized loop counter) reads garbage that
        // skips the whole loop (the emitted code was always right;
        // wasmtime agreed)
        for (usize k = np; k < nf->nlocals; k++) nf->locals[k] = 0;
        for (usize k = 0; k < np; k++)
            nf->locals[k] = x->vs.vals[x->vs.top - np + k];
        x->vs.top -= np;
        nf->base = x->vs.top;
        x->nframes++;
        goto next_instr;
    }
    L_OP_CALL_INDIRECT: {
        u64 ti = pop(x);
        if (ti >= x->nftable) {
            trap(x, "undefined table element");
            return false;
        }
        u32 target = x->ftable[ti];
        u32 nimp2 = x->nimp;   // cached at Exe init (was ALEN per call)
        if (target < nimp2 || target - nimp2 >= ALEN(x->m->funcs)) {
            trap(x, "table element is not a module function");
            return false;
        }
        WFunc *fn = &x->m->funcs[target - nimp2];
        WType *t = &x->m->types[fn->typeidx];
        usize np = ALEN(t->params);
        if (x->nframes >= MAX_DEPTH) {
            x->trapped = true;
            x->exited = true;
            x->exit_code = 101;
            panic_line("stack overflow");
            return false;
        }
        Frame *nf = &x->frames[x->nframes];
        // same no-memset law as the direct path; NOTE nf->pc is NOT
        // among the assignments below — the old memset was its only
        // zeroing, and the dispatch head (f->code[f->pc++]) reads pc
        // before anything writes it, so the zero must be explicit here
        nf->nlabels = 0;
        nf->pc = 0;
        nf->func = target;
        nf->code = fn->code;
        nf->nlocals = np + ALEN(fn->locals);
        nf->lpool_mark = x->ltop;
        nf->locals = (u64 *)(x->lpool + x->ltop);
        x->ltop += (nf->nlocals + 1) * 8;
        if (x->ltop > x->lcap) { trap(x, "locals pool exhausted"); return false; }
        // defect 107: same zero-law on the indirect path (the
        // kernel's walker dispatch lands here)
        for (usize k = np; k < nf->nlocals; k++) nf->locals[k] = 0;
        for (usize k = 0; k < np; k++)
            nf->locals[k] = x->vs.vals[x->vs.top - np + k];
        x->vs.top -= np;
        nf->base = x->vs.top;
        x->nframes++;
        goto next_instr;
    }
    L_OP_DROP:
        pop(x);
        goto next_instr;
    L_OP_SELECT: {
        u64 cond = pop(x);
        u64 b2 = pop(x);
        u64 a2 = pop(x);
        push(x, cond ? a2 : b2);
        goto next_instr;
    }
    L_OP_LOCAL_GET:
        if (trace_on > 0)
            fprintf(stderr, "[lget] fn=%u idx=%" PRIu64 " =%" PRIu64 "\n", f->func,
                    (u64)in->imm,
                    (u64)f->locals[in->imm]);
        push(x, f->locals[in->imm]);
        goto next_instr;
    L_OP_LOCAL_SET:
        f->locals[in->imm] = pop(x);
        if (trace_on > 0)
            fprintf(stderr, "[lset] fn=%u idx=%" PRIu64 " =%" PRIu64 "\n", f->func,
                    (u64)in->imm,
                    (u64)f->locals[in->imm]);
        goto next_instr;
    L_OP_LOCAL_TEE:
        f->locals[in->imm] = x->vs.vals[x->vs.top - 1];
        goto next_instr;
    L_OP_GLOBAL_GET:
        push(x, x->globals[in->imm]);
        goto next_instr;
    L_OP_GLOBAL_SET:
        x->globals[in->imm] = pop(x);
        goto next_instr;
    L_OP_I32_CONST: push(x, in->imm); goto next_instr;
    L_OP_I64_CONST: push(x, in->imm); goto next_instr;
    L_OP_F32_CONST: {
        float fl = (float)in->fimm;
        u32 bits;
        memcpy(&bits, &fl, 4);
        push(x, bits);
        goto next_instr;
    }
    L_OP_F64_CONST: {
        u64 bits;
        memcpy(&bits, &in->fimm, 8);
        push(x, bits);
        goto next_instr;
    }
    L_OP_SIMD_V128_LOAD: {
        u64 a = pop(x);
        if (a + 16 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u64 lo = 0, hi = 0;
        for (int k = 0; k < 8; k++) lo |= (u64)x->mem[a + k] << (8 * k);
        for (int k = 0; k < 8; k++) hi |= (u64)x->mem[a + 8 + k] << (8 * k);
        push_v128(x, lo, hi);
        goto next_instr;
    }
    L_OP_SIMD_V128_STORE: {
        u64 vi = pop(x);
        u64 a = pop(x);
        if (a + 16 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u64 lo = x->vpool[vi * 2], hi = x->vpool[vi * 2 + 1];
        for (int k = 0; k < 8; k++) x->mem[a + k] = (u8)(lo >> (8 * k));
        for (int k = 0; k < 8; k++) x->mem[a + 8 + k] = (u8)(hi >> (8 * k));
        goto next_instr;
    }
    L_OP_SIMD:
        { if (step_simd(x, in->imm, in->t1)) goto next_instr; return false; }
    L_OP_I32_LOAD8_U: {
        a = pop(x);
        if (a >= x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        push(x, x->mem[a]);
        goto next_instr;
    }
    L_OP_I32_LOAD16_S: {
        a = pop(x);
        if (a + 2 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u16 v;
        memcpy(&v, x->mem + a, 2);
        push(x, (u64)(i64)(i16)v);
        goto next_instr;
    }
    L_OP_I32_LOAD16_U: {
        a = pop(x);
        if (a + 2 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u16 v;
        memcpy(&v, x->mem + a, 2);
        push(x, v);
        goto next_instr;
    }
    L_OP_I32_LOAD: {
        a = pop(x);
        if (a + 4 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u32 v = 0;
        for (int k = 0; k < 4; k++) v |= (u32)x->mem[a + k] << (8 * k);
        push(x, v);
        goto next_instr;
    }
    L_OP_I64_LOAD: {
        a = pop(x);
        if (a + 8 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u64 v = 0;
        for (int k = 0; k < 8; k++) v |= (u64)x->mem[a + k] << (8 * k);
        push(x, v);
        goto next_instr;
    }
    L_OP_F32_LOAD: {
        a = pop(x);
        if (a + 4 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u32 v = 0;
        for (int k = 0; k < 4; k++) v |= (u32)x->mem[a + k] << (8 * k);
        push(x, v);
        goto next_instr;
    }
    L_OP_F64_LOAD: {
        a = pop(x);
        if (a + 8 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        u64 v = 0;
        for (int k = 0; k < 8; k++) v |= (u64)x->mem[a + k] << (8 * k);
        push(x, v);
        goto next_instr;
    }
    L_OP_I32_STORE8: {
        u64 v = pop(x) & 0xFF;
        a = pop(x);
        if (a >= x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        x->mem[a] = (u8)v;
        goto next_instr;
    }
    L_OP_I32_STORE16: {
        u64 v = pop(x) & 0xFFFF;
        a = pop(x);
        if (a + 2 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        memcpy(x->mem + a, &v, 2);
        goto next_instr;
    }
    L_OP_I32_STORE: {
        u64 v = pop(x) & 0xFFFFFFFF;
        a = pop(x);
        if (a + 4 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        memcpy(x->mem + a, &v, 4);
        goto next_instr;
    }
    L_OP_F32_STORE: {
        u64 v = pop(x);
        a = pop(x);
        if (a + 4 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        memcpy(x->mem + a, &v, 4);
        goto next_instr;
    }
    L_OP_I64_STORE: L_OP_F64_STORE: {
        u64 v = pop(x);
        a = pop(x);
        if (a + 8 > x->mem_pages * 65536ULL) { trap_oob(x, a); return false; }
        memcpy(x->mem + a, &v, 8);
        goto next_instr;
    }
    L_OP_ATOMIC: {
        // W.0.2.3h h4: the atomic family, single-threaded fold.
        // loads/stores/rmw are their plain twins (no other thread
        // exists, so sequential consistency is trivial); notify
        // wakes NOTHING (0 — no waiters can exist); wait compares
        // the cell against the expected value and answers 1
        // (not-equal) or 2 (timed-out) — a matching wait would
        // deadlock forever, and the deterministic fold is the
        // immediate timeout: no wall clock, no sleeping (the
        // clock/random shims' own law — the answer IS the contract)
        u64 sub = in->imm;
        a = in->t1 == 0xFFFFFFFFu ? 0 : in->t1;   // memarg offset
        switch (sub) {
        case 0x00: {   // memory.atomic.notify: addr, count
            pop(x);   // count (no waiters exist single-threaded)
            a += pop(x);
            if (a >= x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            push(x, 0);
            goto next_instr;
        }
        case 0x01: {   // wait32: addr, expected(i32), timeout(i64)
            u64 timeout = pop(x);
            (void)timeout;
            u32 expected = (u32)pop(x);
            a += pop(x);
            if (a + 4 > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            u32 v = 0;
            for (int k = 0; k < 4; k++)
                v |= (u32)x->mem[a + k] << (8 * k);
            push(x, v != expected ? 1 : 2);
            goto next_instr;
        }
        case 0x02: {   // wait64: addr, expected(i64), timeout(i64)
            u64 timeout = pop(x);
            (void)timeout;
            u64 expected = pop(x);
            a += pop(x);
            if (a + 8 > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            u64 v = 0;
            for (int k = 0; k < 8; k++)
                v |= (u64)x->mem[a + k] << (8 * k);
            push(x, v != expected ? 1 : 2);
            goto next_instr;
        }
        case 0x10: case 0x11: {   // atomic loads
            a += pop(x);
            usize w = sub == 0x11 ? 8 : 4;
            if (a + w > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            u64 v = 0;
            for (usize k = 0; k < w; k++)
                v |= (u64)x->mem[a + k] << (8 * k);
            push(x, v);
            goto next_instr;
        }
        case 0x17: case 0x18: {   // atomic stores
            u64 v = pop(x);
            a += pop(x);
            usize w = sub == 0x18 ? 8 : 4;
            if (a + w > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            memcpy(x->mem + a, &v, w);
            goto next_instr;
        }
        case 0x1E: case 0x1F:     // rmw.add
        case 0x25: case 0x26: {   // rmw.sub
            u64 v = pop(x);
            a += pop(x);
            usize w = (sub == 0x1F || sub == 0x26) ? 8 : 4;
            if (a + w > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            u64 old = 0;
            for (usize k = 0; k < w; k++)
                old |= (u64)x->mem[a + k] << (8 * k);
            u64 nv = (sub == 0x1E || sub == 0x1F) ? old + v : old - v;
            memcpy(x->mem + a, &nv, w);
            push(x, old);
            goto next_instr;
        }
        case 0x48: case 0x49: {   // rmw.cmpxchg: addr, expected, repl
            u64 repl = pop(x);
            u64 expected = pop(x);
            a += pop(x);
            usize w = sub == 0x49 ? 8 : 4;
            if (w == 4) {
                repl &= 0xFFFFFFFF;
                expected &= 0xFFFFFFFF;
            }
            if (a + w > x->mem_pages * 65536ULL) {
                trap_oob(x, a); return false;
            }
            u64 old = 0;
            for (usize k = 0; k < w; k++)
                old |= (u64)x->mem[a + k] << (8 * k);
            if (old == expected) memcpy(x->mem + a, &repl, w);
            push(x, old);
            goto next_instr;
        }
        default:
            trap(x, "unimplemented atomic subopcode");
            return false;
        }
    }
    L_OP_MEMORY_SIZE:
        push(x, (unsigned)x->mem_pages);
        goto next_instr;
    L_OP_MEMORY_GROW: {
        u64 delta = pop(x);
        if (x->mem_pages + delta > MEM_PAGES_MAX) {
            push(x, (u64)(i64)-1);
            goto next_instr;
        }
        u32 old = x->mem_pages;
        u8 *nm2 = realloc(x->mem, (x->mem_pages + delta) * 65536);
        if (!nm2 && delta) {
            push(x, (u64)(i64)-1);
            goto next_instr;
        }
        if (delta) {
            memset(nm2 + x->mem_pages * 65536, 0, delta * 65536);
            x->mem = nm2;
            x->mem_pages += (u32)delta;
        }
        push(x, old);
        goto next_instr;
    }
    // 32-bit integer ops (wrap the u64 lanes)
    #define I32_BIN(op_expr) do { \
        b = pop(x); a = pop(x); \
        push(x, (u32)(op_expr)); \
        goto next_instr; \
    } while (0)
    L_OP_I32_ADD: I32_BIN(a + b);
    L_OP_I32_SUB: I32_BIN(a - b);
    L_OP_I32_MUL: I32_BIN(a * b);
    L_OP_I32_DIV_S: {
        b = pop(x); a = pop(x);
        i32 va = (i32)(u32)a, vb2 = (i32)(u32)b;
        if (vb2 == 0) { trap(x, "integer divide by zero"); return false; }
        if (va == INT32_MIN && vb2 == -1) { push(x, (u32)INT32_MIN); goto next_instr; }
        push(x, (u32)(va / vb2));
        goto next_instr;
    }
    L_OP_I32_REM_S: {
        b = pop(x); a = pop(x);
        i32 va = (i32)(u32)a, vb2 = (i32)(u32)b;
        if (vb2 == 0) { trap(x, "integer divide by zero"); return false; }
        if (va == INT32_MIN && vb2 == -1) { push(x, 0); goto next_instr; }
        push(x, (u32)(va % vb2));
        goto next_instr;
    }
    L_OP_I32_DIV_U: {
        b = pop(x); a = pop(x);
        if (!b) { trap(x, "integer divide by zero"); return false; }
        push(x, (u32)a / (u32)b);
        goto next_instr;
    }
    L_OP_I32_REM_U: {
        b = pop(x); a = pop(x);
        if (!b) { trap(x, "integer divide by zero"); return false; }
        push(x, (u32)a % (u32)b);
        goto next_instr;
    }
    L_OP_I32_AND: I32_BIN(a & b);
    L_OP_I32_OR: I32_BIN(a | b);
    L_OP_I32_XOR: I32_BIN(a ^ b);
    L_OP_I32_SHL: I32_BIN(a << (b & 31));
    L_OP_I32_SHR_S: {
        b = pop(x); a = pop(x);
        push(x, (u32)((i32)(u32)a >> (b & 31)));
        goto next_instr;
    }
    L_OP_I32_SHR_U: {
        b = pop(x); a = pop(x);
        push(x, (u32)a >> (b & 31));
        goto next_instr;
    }
    L_OP_I32_EQZ: push(x, (u32)(u32)pop(x) == 0 ? 1 : 0); goto next_instr;
    L_OP_I32_EQ: { b = pop(x); a = pop(x); push(x, (u32)a == (u32)b ? 1 : 0); goto next_instr; }
    L_OP_I32_NE: { b = pop(x); a = pop(x); push(x, (u32)a != (u32)b ? 1 : 0); goto next_instr; }
    L_OP_I32_LT_S: { b = pop(x); a = pop(x); push(x, (i32)(u32)a < (i32)(u32)b ? 1 : 0); goto next_instr; }
    L_OP_I32_LT_U: { b = pop(x); a = pop(x); push(x, (u32)a < (u32)b ? 1 : 0); goto next_instr; }
    L_OP_I32_GT_U: { b = pop(x); a = pop(x); push(x, (u32)a > (u32)b ? 1 : 0); goto next_instr; }
    L_OP_I32_LE_U: { b = pop(x); a = pop(x); push(x, (u32)a <= (u32)b ? 1 : 0); goto next_instr; }
    L_OP_I32_GE_U: { b = pop(x); a = pop(x); push(x, (u32)a >= (u32)b ? 1 : 0); goto next_instr; }
    L_OP_I32_GT_S: { b = pop(x); a = pop(x); push(x, (i32)(u32)a > (i32)(u32)b ? 1 : 0); goto next_instr; }
    L_OP_I32_LE_S: { b = pop(x); a = pop(x); push(x, (i32)(u32)a <= (i32)(u32)b ? 1 : 0); goto next_instr; }
    L_OP_I32_GE_S: { b = pop(x); a = pop(x); push(x, (i32)(u32)a >= (i32)(u32)b ? 1 : 0); goto next_instr; }
    // 64-bit
    L_OP_I64_ADD: { b = pop(x); a = pop(x); push(x, a + b); goto next_instr; }
    L_OP_I64_SUB: { b = pop(x); a = pop(x); push(x, a - b); goto next_instr; }
    L_OP_I64_MUL: { b = pop(x); a = pop(x); push(x, a * b); goto next_instr; }
    L_OP_I64_DIV_S: {
        b = pop(x); a = pop(x);
        if (b == 0) { trap(x, "integer divide by zero"); return false; }
        if ((i64)a == INT64_MIN && (i64)b == -1) { push(x, a); goto next_instr; }
        push(x, (u64)((i64)a / (i64)b));
        goto next_instr;
    }
    L_OP_I64_REM_S: {
        b = pop(x); a = pop(x);
        if (b == 0) { trap(x, "integer divide by zero"); return false; }
        if ((i64)a == INT64_MIN && (i64)b == -1) { push(x, 0); goto next_instr; }
        push(x, (u64)((i64)a % (i64)b));
        goto next_instr;
    }
    L_OP_I64_DIV_U: {
        b = pop(x); a = pop(x);
        if (!b) { trap(x, "integer divide by zero"); return false; }
        push(x, a / b);
        goto next_instr;
    }
    L_OP_I64_REM_U: {
        b = pop(x); a = pop(x);
        if (!b) { trap(x, "integer divide by zero"); return false; }
        push(x, a % b);
        goto next_instr;
    }
    L_OP_I64_AND: { b = pop(x); a = pop(x); push(x, a & b); goto next_instr; }    L_OP_I64_OR: { b = pop(x); a = pop(x); push(x, a | b); goto next_instr; }
    L_OP_I64_XOR: { b = pop(x); a = pop(x); push(x, a ^ b); goto next_instr; }
    L_OP_I64_SHL: { b = pop(x); a = pop(x); push(x, a << (b & 63)); goto next_instr; }
    L_OP_I64_SHR_S: { b = pop(x); a = pop(x); push(x, (u64)((i64)a >> (b & 63))); goto next_instr; }
    L_OP_I64_SHR_U: { b = pop(x); a = pop(x); push(x, a >> (b & 63)); goto next_instr; }
    L_OP_I64_EQZ: push(x, pop(x) == 0 ? 1 : 0); goto next_instr;
    L_OP_I64_EQ: { b = pop(x); a = pop(x); push(x, a == b ? 1 : 0); goto next_instr; }
    L_OP_I64_NE: { b = pop(x); a = pop(x); push(x, a != b ? 1 : 0); goto next_instr; }
    L_OP_I64_LT_S: { b = pop(x); a = pop(x); push(x, (i64)a < (i64)b ? 1 : 0); goto next_instr; }
    L_OP_I64_GT_S: { b = pop(x); a = pop(x); push(x, (i64)a > (i64)b ? 1 : 0); goto next_instr; }
    L_OP_I64_LE_S: { b = pop(x); a = pop(x); push(x, (i64)a <= (i64)b ? 1 : 0); goto next_instr; }
    L_OP_I64_GE_S: { b = pop(x); a = pop(x); push(x, (i64)a >= (i64)b ? 1 : 0); goto next_instr; }
    L_OP_I64_LT_U: { b = pop(x); a = pop(x); push(x, a < b ? 1 : 0); goto next_instr; }
    L_OP_I64_GT_U: { b = pop(x); a = pop(x); push(x, a > b ? 1 : 0); goto next_instr; }
    L_OP_I64_LE_U: { b = pop(x); a = pop(x); push(x, a <= b ? 1 : 0); goto next_instr; }
    L_OP_I64_GE_U: { b = pop(x); a = pop(x); push(x, a >= b ? 1 : 0); goto next_instr; }
    // floats (bit patterns in the lanes; convert on entry)
    #define F64_OF(v) f64_of(v)
    L_OP_F64_ADD: { b = pop(x); a = pop(x); push_f64(x, f64_of(a) + f64_of(b)); goto next_instr; }
    L_OP_F64_SUB: { b = pop(x); a = pop(x); push_f64(x, f64_of(a) - f64_of(b)); goto next_instr; }
    L_OP_F64_MUL: { b = pop(x); a = pop(x); push_f64(x, f64_of(a) * f64_of(b)); goto next_instr; }
    L_OP_F64_DIV: { b = pop(x); a = pop(x); push_f64(x, f64_of(a) / f64_of(b)); goto next_instr; }
    L_OP_F64_EQ: { b = pop(x); a = pop(x); push(x, f64_of(a) == f64_of(b) ? 1 : 0); goto next_instr; }
    L_OP_F64_NE: { b = pop(x); a = pop(x); push(x, f64_of(a) != f64_of(b) ? 1 : 0); goto next_instr; }
    L_OP_F64_LT: { b = pop(x); a = pop(x); push(x, f64_of(a) < f64_of(b) ? 1 : 0); goto next_instr; }
    L_OP_F64_GT: { b = pop(x); a = pop(x); push(x, f64_of(a) > f64_of(b) ? 1 : 0); goto next_instr; }
    L_OP_F64_LE: { b = pop(x); a = pop(x); push(x, f64_of(a) <= f64_of(b) ? 1 : 0); goto next_instr; }
    L_OP_F64_GE: { b = pop(x); a = pop(x); push(x, f64_of(a) >= f64_of(b) ? 1 : 0); goto next_instr; }
    // conversions
    L_OP_I32_WRAP_I64: push(x, pop(x) & 0xFFFFFFFF); goto next_instr;
    L_OP_I64_EXTEND_I32_S: push(x, (u64)(i64)(i32)(u32)pop(x)); goto next_instr;
    L_OP_I64_EXTEND_I32_U: push(x, (u64)(u32)pop(x)); goto next_instr;
    L_OP_I32_REINTERPRET_F32: {
        float f = f32_of(pop(x));
        u32 bits;
        memcpy(&bits, &f, 4);
        push(x, bits);
        goto next_instr;
    }
    L_OP_I64_REINTERPRET_F64: {
        double d = f64_of(pop(x));
        u64 bits;
        memcpy(&bits, &d, 8);
        push(x, bits);
        goto next_instr;
    }
    L_OP_F32_REINTERPRET_I32: {
        u32 bits = (u32)pop(x);
        float f;
        memcpy(&f, &bits, 4);
        push_f32(x, f);
        goto next_instr;
    }
    L_OP_F64_REINTERPRET_I64: {
        u64 bits = pop(x);
        double d;
        memcpy(&d, &bits, 8);
        push_f64(x, d);
        goto next_instr;
    }
    L_OP_F64_CONVERT_S_I32: push_f64(x, (double)(i32)(u32)pop(x)); goto next_instr;
    L_OP_F64_CONVERT_S_I64: push_f64(x, (double)(i64)pop(x)); goto next_instr;
    L_OP_F32_CONVERT_S_I32: { float fr = (float)(i32)(u32)pop(x); push_f32(x, fr); goto next_instr; }
    L_OP_F32_CONVERT_U_I32: { float fr = (float)(u32)pop(x); push_f32(x, fr); goto next_instr; }
    L_OP_F32_CONVERT_S_I64: { float fr = (float)(i64)pop(x); push_f32(x, fr); goto next_instr; }
    L_OP_F32_CONVERT_U_I64: { float fr = (float)pop(x); push_f32(x, fr); goto next_instr; }
    L_OP_F64_CONVERT_U_I32: push_f64(x, (double)(u32)pop(x)); goto next_instr;
    L_OP_F64_CONVERT_U_I64: push_f64(x, (double)pop(x)); goto next_instr;
    L_OP_F32_DEMOTE_F64: { float fr = (float)f64_of(pop(x)); push_f32(x, fr); goto next_instr; }
    L_OP_F64_PROMOTE_F32: push_f64(x, (double)f32_of(pop(x))); goto next_instr;
    L_OP_I32_TRUNC_SAT_F32: L_OP_I32_TRUNC_SAT_F64: {
        double d = in->op == OP_I32_TRUNC_SAT_F32 ? (double)f32_of(pop(x))
                                                  : f64_of(pop(x));
        if (isnan(d)) push(x, 0);
        else if (d >= 2147483647.0) push(x, (u32)INT32_MAX);
        else if (d <= -2147483648.0) push(x, (u32)INT32_MIN);
        else push(x, (u32)(i32)trunc(d));
        goto next_instr;
    }
    L_OP_I64_TRUNC_SAT_F32: L_OP_I64_TRUNC_SAT_F64: {
        double d = in->op == OP_I64_TRUNC_SAT_F32 ? (double)f32_of(pop(x))
                                                  : f64_of(pop(x));
        if (isnan(d)) push(x, 0);
        else if (d >= 9223372036854775807.0) push(x, (u64)INT64_MAX);
        else if (d <= -9223372036854775808.0) push(x, (u64)INT64_MIN);
        else push(x, (u64)(i64)trunc(d));
        goto next_instr;
    }
    L_OP_F32_EQ: L_OP_F32_NE: L_OP_F32_LT: L_OP_F32_GT:
    L_OP_F32_LE: L_OP_F32_GE:
    L_OP_F32_ADD: L_OP_F32_SUB: L_OP_F32_MUL: L_OP_F32_DIV: {
        // route f32 pairs through f64 lanes (round via float each op)
        b = pop(x); a = pop(x);
        float fa = f32_of(a), fb2 = f32_of(b);
        switch (in->op) {
        case OP_F32_ADD: push_f32(x, fa + fb2); goto next_instr;
        case OP_F32_SUB: push_f32(x, fa - fb2); goto next_instr;
        case OP_F32_MUL: push_f32(x, fa * fb2); goto next_instr;
        case OP_F32_DIV: push_f32(x, fa / fb2); goto next_instr;
        case OP_F32_EQ: push(x, fa == fb2 ? 1 : 0); goto next_instr;
        case OP_F32_NE: push(x, fa != fb2 ? 1 : 0); goto next_instr;
        case OP_F32_LT: push(x, fa < fb2 ? 1 : 0); goto next_instr;
        case OP_F32_GT: push(x, fa > fb2 ? 1 : 0); goto next_instr;
        case OP_F32_LE: push(x, fa <= fb2 ? 1 : 0); goto next_instr;
        default: push(x, fa >= fb2 ? 1 : 0); goto next_instr;
        }
    }
    L_OP_BR_TABLE: {
        u64 v = pop(x);
        u64 count = in->imm;
        u64 which = v < count ? v : count;
        // dispatch through the shared branch law; a target depth out
        // of the label stack is a return, which do_br reports itself
        return do_br(x, in->targets[which]);
    }
    L_BAD:
        trap(x, "unimplemented opcode");
        return false;
}

static double f64_of(u64 v) {
    double d;
    memcpy(&d, &v, 8);
    return d;
}

static float f32_of(u64 v) {
    u32 u = (u32)v;
    float f;
    memcpy(&f, &u, 4);
    return f;
}

static void push_f64(Exe *x, double d) {
    u64 bits;
    memcpy(&bits, &d, 8);
    push(x, bits);
}

static void push_f32(Exe *x, float f) {
    u32 bits;
    memcpy(&bits, &f, 4);
    push(x, bits);
}

// run an export with fds 1/2 captured (the test runner's
// isolation: nothing leaks to the process streams; the goldens and
// the panic line compare the buffers). exit -1 normalizes to 0.
bool wasm_run_capture(WModule *m, const char *export_name, u64 fuel,
                      char **out1, usize *len1,
                      char **out2, usize *len2, int *exit_code,
                      u32 *heap_bump) {
    cap_on = true;
    cap_len[0] = cap_len[1] = 0;
    if (cap_buf[0]) cap_buf[0][0] = 0;
    if (cap_buf[1]) cap_buf[1][0] = 0;
    WRun run;
    bool ok = wasm_run(m, export_name, NULL, 0, fuel, &run);
    cap_on = false;
    static char empty[] = "";
    if (out1) {
        *out1 = strdup(cap_buf[0] ? cap_buf[0] : empty);
        if (len1) *len1 = cap_len[0];
    }
    if (out2) {
        *out2 = strdup(cap_buf[1] ? cap_buf[1] : empty);
        if (len2) *len2 = cap_len[1];
    }
    if (exit_code) *exit_code = run.exit_code < 0 ? 0 : run.exit_code;
    if (heap_bump) *heap_bump = run.heap_bump;
    return ok;
}

bool wasm_run(WModule *m, const char *export_name, const u64 *args,
              usize nargs, u64 fuel, WRun *out) {
    memset(out, 0, sizeof *out);
    out->exit_code = -1;
    u32 nimp = (u32)ALEN(m->imports);
    u32 target = UINT32_MAX;
    for (usize i = 0; i < ALEN(m->exports); i++)
        if (m->exports[i].kind == EXP_FUNC
            && strcmp(m->exports[i].name, export_name) == 0)
            target = m->exports[i].idx;
    if (target == UINT32_MAX) {
        diag_err(SPAN_NONE, "wasm: no export '%s'", export_name);
        return false;
    }
    if (target < nimp || target - nimp >= ALEN(m->funcs)) {
        diag_err(SPAN_NONE, "wasm: export '%s' is not a module function",
                 export_name);
        return false;
    }
    WFunc *fn = &m->funcs[target - nimp];
    WType *t = &m->types[fn->typeidx];
    if (nargs && nargs != ALEN(t->params)) {
        diag_err(SPAN_NONE, "wasm: '%s' takes %zu args, got %zu",
                 export_name, ALEN(t->params), nargs);
        return false;
    }

    Exe x;
    memset(&x, 0, sizeof x);
    x.m = m;
    x.nimp = nimp;
    x.mem_pages = m->mem_min ? m->mem_min : 1;
    x.mem = calloc(x.mem_pages, 65536);
    x.globals = arena_alloc(g_ar, (ALEN(m->globals) + 1) * 8, 16);
    for (usize i = 0; i < ALEN(m->globals); i++)
        x.globals[i] = m->globals[i].ty == VT_F32 || m->globals[i].ty == VT_F64
                       ? 0 : m->globals[i].init;
    // float globals via bit pattern
    for (usize i = 0; i < ALEN(m->globals); i++) {
        if (m->globals[i].ty == VT_F64) {
            u64 bits;
            memcpy(&bits, &m->globals[i].finit, 8);
            x.globals[i] = bits;
        } else if (m->globals[i].ty == VT_F32) {
            float fl = (float)m->globals[i].finit;
            u32 bits;
            memcpy(&bits, &fl, 4);
            x.globals[i] = bits;
        }
    }
    if (ALEN(m->elems) && m->elems[0].func_idxs) {
        x.ftable = m->elems[0].func_idxs;
        x.nftable = ALEN(m->elems[0].func_idxs);
    }
    for (usize i = 0; i < ALEN(m->data); i++) {
        if ((u64)m->data[i].offset + m->data[i].len
            > x.mem_pages * 65536ULL) {
            diag_err(SPAN_NONE, "wasm: data segment out of bounds");
            free(x.mem);
            return false;
        }
        memcpy(x.mem + m->data[i].offset, m->data[i].bytes, m->data[i].len);
    }
    x.fuel = fuel ? fuel : UINT64_MAX;
    // 64 MiB of locals pool: the frame depth is hard-capped at
    // MAX_DEPTH (2048), so the pool only ever needs MAX_DEPTH
    // frames' worth of (nlocals + 1) * 8 bytes. The 1 MiB birth
    // constant sized B6-era frames; the self compiler's grown
    // check walk (the N1.x ring's full-graph probe) stacks
    // ~100-local frames ~1600 deep and trapped here — an
    // accommodation in the RHO_FUEL family (capacity follows
    // the tree, the trap contract stays for true runaways).
    x.lcap = 1 << 26;
    x.lpool = malloc(x.lcap);
    x.ltop = 0;

    Frame *f = &x.frames[0];
    memset(f, 0, sizeof *f);
    f->func = target;
    f->code = fn->code;
    f->nlocals = ALEN(t->params) + ALEN(fn->locals);
    f->lpool_mark = 0;
    f->locals = (u64 *)x.lpool;
    x.ltop = (f->nlocals + 1) * 8;
    for (usize k = 0; k < nargs; k++) f->locals[k] = args[k];
    x.nframes = 1;

    while (x.nframes > 0) {
        if (!step(&x)) {
            if (x.trapped || x.exited) break;
            // function return: move results down
            Frame *done = &x.frames[x.nframes - 1];
            x.ltop = done->lpool_mark;   // unwind the locals pool
            WType *rt = &m->types[m->funcs[done->func - nimp].typeidx];
            // env knobs on per-call paths are read ONCE per process
            // (the trace_on law): a getenv in this return path was a
            // locked linear scan of the environment on EVERY function
            // return — 33% of a selfrun battery's samples
            static int check_stack = -1;
            if (check_stack < 0)
                check_stack = getenv("RHO_CHECK_STACK") ? 1 : 0;
            if (check_stack)
                fprintf(stderr, "[ret] fn=%u top=%zu base=%zu nr=%zu\n",
                        done->func, x.vs.top, done->base, ALEN(rt->results));
            // a fn's result row may carry any width (an enum's
            // uniform slot row — defect 30: the fixed keep[8]
            // silently dropped lane 9 of IrOp's widened row)
            usize nr = ALEN(rt->results);
            u64 *keep = nr > 8
                        ? arena_alloc(g_ar, sizeof(u64) * nr, 8)
                        : NULL;
            u64 inline_keep[8];
            if (!keep) keep = inline_keep;
            usize nr_kept = nr;
            for (u32 k = 0; k < nr_kept; k++)
                keep[k] = x.vs.vals[x.vs.top - nr + k];
            x.vs.top = done->base;
            x.nframes--;
            if (x.nframes == 0) {
                for (u32 k = 0; k < nr_kept; k++)
                    push(&x, keep[k]);
                out->results = arena_alloc(g_ar, sizeof(u32) * 8, 16);
                for (u32 k = 0; k < nr_kept && k < 8; k++)
                    out->results[out->nresults++] = (u32)keep[k];
                break;
            }
            for (u32 k = 0; k < nr_kept; k++)
                push(&x, keep[k]);
        }
    }
    static int dump_mem = -1;
    if (dump_mem < 0) dump_mem = getenv("RHO_DUMP_MEM") ? 1 : 0;
    if (dump_mem) {
        fprintf(stderr, "[mem 1280..1308]");
        for (int i = 1280; i < 1308; i++)
            fprintf(stderr, "%c", x.mem[i] >= 32 && x.mem[i] < 127 ? x.mem[i] : '.');
        fprintf(stderr, "| [1792..1800]");
        for (int i = 1792; i < 1800; i++)
            fprintf(stderr, "%02x", x.mem[i]);
        fprintf(stderr, "\n");
    }
    out->steps = fuel ? fuel - x.fuel : 0;
    out->overflow = false;
    // W.weak cut 1 (spec §12's // probe: law): the heap-bump state
    // word, read before the instance's memory dies — the runner's
    // allocation-count witness (the kernel's state data segment
    // seeds it at K_HEAP_BASE, so a run that never allocates still
    // reports the base)
    memcpy(&out->heap_bump, x.mem, 4);
    free(x.mem);
    free(x.lpool);
    if (x.exited) {
        out->exit_code = x.exit_code;
        if (x.exit_code == 101) out->overflow = true;
        return true;   // proc_exit is a defined stop, any code
    }
    if (x.trapped) return false;
    return true;
}
