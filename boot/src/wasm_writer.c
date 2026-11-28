// wasm_writer.c — the module model, binary serializer, WAT printer.

#include "wasm.h"
#include "diag.h"

#include <stdarg.h>
#include <string.h>

WModule *wmod_new(void) {
    WModule *m = arena_alloc(g_ar, sizeof *m, 16);
    memset(m, 0, sizeof *m);
    m->name = "module";
    return m;
}

// ---- the buffer ------------------------------------------------------------------

void wbuf_u8(WBuf *b, u8 v) {
    if (b->len + 1 > b->cap) {
        usize ncap = b->cap ? b->cap * 2 : 256;
        while (ncap < b->len + 1) ncap *= 2;
        b->buf = arena_grow(g_ar, b->buf, b->cap, ncap, 16);
        b->cap = ncap;
    }
    b->buf[b->len++] = v;
}

void wbuf_leb(WBuf *b, u64 v) {
    do {
        u8 byte = v & 0x7F;
        v >>= 7;
        if (v) byte |= 0x80;
        wbuf_u8(b, byte);
    } while (v);
}

void wbuf_leb_s(WBuf *b, i64 v) {
    bool more = true;
    while (more) {
        u8 byte = v & 0x7F;
        v >>= 7;
        if ((v == 0 && !(byte & 0x40)) || (v == -1 && (byte & 0x40))) more = false;
        else byte |= 0x80;
        wbuf_u8(b, byte);
    }
}

void wbuf_bytes(WBuf *b, const void *p, usize n) {
    for (usize i = 0; i < n; i++) wbuf_u8(b, ((const u8 *)p)[i]);
}

void wbuf_str(WBuf *b, const char *s) {
    usize n = strlen(s);
    wbuf_leb(b, n);
    wbuf_bytes(b, s, n);
}

static void wbuf_f32(WBuf *b, float f) {
    u32 bits;
    memcpy(&bits, &f, 4);
    for (int i = 0; i < 4; i++) wbuf_u8(b, (u8)(bits >> (8 * i)));
}

static void wbuf_f64(WBuf *b, double f) {
    u64 bits;
    memcpy(&bits, &f, 8);
    for (int i = 0; i < 8; i++) wbuf_u8(b, (u8)(bits >> (8 * i)));
}

// ---- opcode encoding ---------------------------------------------------------------

// W.0.2.3h h4: the natural alignment (log2 bytes) of one seated
// atomic subopcode — i64 lanes and wait64 align at 8 (3), the
// i32 family and notify/wait32 at 4 (2). Pinned against
// wat2wasm --enable-threads (2026-10-18).
u8 atomic_natural_align(u64 sub) {
    switch (sub) {
    case 0x11: case 0x18: case 0x1F: case 0x26: case 0x34:
    case 0x49: case 0x02:
        return 3;
    default:
        return 2;
    }
}

// the seated subopcode set (the loader refuses anything else — a
// named refusal, never a silent NOP)
bool wasm_atomic_seated(u64 sub) {
    switch (sub) {
    case 0x00: case 0x01: case 0x02:
    case 0x10: case 0x11:
    case 0x17: case 0x18:
    case 0x1E: case 0x1F:
    case 0x25: case 0x26:
    case 0x34:
    case 0x48: case 0x49:
        return true;
    default:
        return false;
    }
}

static u8 opcode_of(WOp op, u8 *prefix) {
    *prefix = 0;
    switch (op) {
    case OP_SIMD: case OP_SIMD_V128_LOAD: case OP_SIMD_V128_STORE:
    case OP_ATOMIC:
    case OP_MEMORY_INIT: case OP_DATA_DROP: case OP_DATA_INIT_ALL:
        return 0xFF;   // W.0.2.3j / W.0.2.3h h4 / E2: serialized by
                      // write_instr's own path (0xFD/0xFE/0xFC +
                      // LEB subopcode) or expanded at the code-loop
                      // (the DATA_INIT_ALL marker)
    case OP_UNREACHABLE: return 0x00;
    case OP_NOP: return 0x01;
    case OP_BLOCK: return 0x02;
    case OP_LOOP: return 0x03;
    case OP_IF: return 0x04;
    case OP_ELSE: return 0x05;
    case OP_END: return 0x0B;
    case OP_BR: return 0x0C;
    case OP_BR_IF: return 0x0D;
    case OP_BR_TABLE: return 0x0E;
    case OP_RETURN: return 0x0F;
    case OP_CALL: return 0x10;
    case OP_CALL_INDIRECT: return 0x11;
    case OP_DROP: return 0x1A;
    case OP_SELECT: return 0x1B;
    case OP_LOCAL_GET: return 0x20;
    case OP_LOCAL_SET: return 0x21;
    case OP_LOCAL_TEE: return 0x22;
    case OP_GLOBAL_GET: return 0x23;
    case OP_GLOBAL_SET: return 0x24;
    case OP_I32_LOAD8_U: return 0x2D;
    case OP_I32_LOAD8_S: return 0x2C;
    case OP_I32_LOAD16_S: return 0x2E;
    case OP_I32_LOAD16_U: return 0x2F;
    case OP_I32_LOAD: return 0x28;
    case OP_I64_LOAD: return 0x29;
    case OP_F32_LOAD: return 0x2A;
    case OP_F64_LOAD: return 0x2B;
    case OP_I32_STORE8: return 0x3A;
    case OP_I32_STORE16: return 0x3B;
    case OP_I32_STORE: return 0x36;
    case OP_I64_STORE: return 0x37;
    case OP_F32_STORE: return 0x38;
    case OP_F64_STORE: return 0x39;
    case OP_MEMORY_SIZE: return 0x3F;
    case OP_MEMORY_GROW: return 0x40;
    case OP_I32_CONST: return 0x41;
    case OP_I64_CONST: return 0x42;
    case OP_F32_CONST: return 0x43;
    case OP_F64_CONST: return 0x44;
    case OP_I32_EQZ: return 0x45;
    case OP_I32_EQ: return 0x46;
    case OP_I32_NE: return 0x47;
    case OP_I32_LT_S: return 0x48;
    case OP_I32_LT_U: return 0x49;
    case OP_I32_GT_U: return 0x4B;
    case OP_I32_LE_U: return 0x4D;
    case OP_I32_GE_U: return 0x4F;
    case OP_I32_GT_S: return 0x4A;
    case OP_I32_LE_S: return 0x4C;
    case OP_I32_GE_S: return 0x4E;
    case OP_I64_EQZ: return 0x50;
    case OP_I64_EQ: return 0x51;
    case OP_I64_NE: return 0x52;
    case OP_I64_LT_S: return 0x53;
    case OP_I64_GT_S: return 0x55;
    case OP_I64_LE_S: return 0x57;
    case OP_I64_LT_U: return 0x54;
    case OP_I64_GT_U: return 0x56;
    case OP_I64_LE_U: return 0x58;
    case OP_I64_GE_U: return 0x5A;
    case OP_I64_GE_S: return 0x59;
    case OP_F32_EQ: return 0x5B;
    case OP_F32_NE: return 0x5C;
    case OP_F32_LT: return 0x5D;
    case OP_F32_GT: return 0x5E;
    case OP_F32_LE: return 0x5F;
    case OP_F32_GE: return 0x60;
    case OP_F64_EQ: return 0x61;
    case OP_F64_NE: return 0x62;
    case OP_F64_LT: return 0x63;
    case OP_F64_GT: return 0x64;
    case OP_F64_LE: return 0x65;
    case OP_F64_GE: return 0x66;
    case OP_I32_ADD: return 0x6A;
    case OP_I32_SUB: return 0x6B;
    case OP_I32_MUL: return 0x6C;
    case OP_I32_DIV_S: return 0x6D;
    case OP_I32_DIV_U: return 0x6E;
    case OP_I32_REM_S: return 0x6F;
    case OP_I32_REM_U: return 0x70;
    case OP_I32_AND: return 0x71;
    case OP_I32_OR: return 0x72;
    case OP_I32_XOR: return 0x73;
    case OP_I32_SHL: return 0x74;
    case OP_I32_SHR_S: return 0x75;
    case OP_I32_SHR_U: return 0x76;
    case OP_I64_ADD: return 0x7C;
    case OP_I64_SUB: return 0x7D;
    case OP_I64_MUL: return 0x7E;
    case OP_I64_DIV_S: return 0x7F;
    case OP_I64_DIV_U: return 0x80;
    case OP_I64_REM_S: return 0x81;
    case OP_I64_REM_U: return 0x82;
    case OP_I64_AND: return 0x83;
    case OP_I64_OR: return 0x84;
    case OP_I64_XOR: return 0x85;
    case OP_I64_SHL: return 0x86;
    case OP_I64_SHR_S: return 0x87;
    case OP_I64_SHR_U: return 0x88;
    case OP_F32_ADD: return 0x92;
    case OP_F32_SUB: return 0x93;
    case OP_F32_MUL: return 0x94;
    case OP_F32_DIV: return 0x95;
    case OP_F64_ADD: return 0xA0;
    case OP_F64_SUB: return 0xA1;
    case OP_F64_MUL: return 0xA2;
    case OP_F64_DIV: return 0xA3;
    // f64.sqrt — 0x9F, the spec's own seat ahead of the binary add
    case OP_F64_SQRT: return 0x9F;
    case OP_I32_WRAP_I64: return 0xA7;
    case OP_I64_EXTEND_I32_S: return 0xAC;
    case OP_I64_EXTEND_I32_U: return 0xAD;
    case OP_F32_DEMOTE_F64: return 0xB6;
    case OP_F32_CONVERT_S_I32: return 0xB2;
    case OP_F32_CONVERT_U_I32: return 0xB3;
    // f32.convert_i64_s/u — 0xB4/0xB5, pinned against wat2wasm
    // (the spec's own order: the f32 convert band precedes demote)
    case OP_F32_CONVERT_S_I64: return 0xB4;
    case OP_F32_CONVERT_U_I64: return 0xB5;
    case OP_F64_CONVERT_U_I32: return 0xB8;
    case OP_F64_CONVERT_U_I64: return 0xBA;
    case OP_F64_CONVERT_S_I32: return 0xB7;
    case OP_F64_PROMOTE_F32: return 0xBB;
    case OP_F64_CONVERT_S_I64: return 0xB9;
    case OP_I32_REINTERPRET_F32: return 0xBC;
    case OP_I64_REINTERPRET_F64: return 0xBD;
    case OP_F32_REINTERPRET_I32: return 0xBE;
    case OP_F64_REINTERPRET_I64: return 0xBF;
    case OP_I32_TRUNC_SAT_F32: *prefix = 0xFC; return 0x00;
    case OP_I32_TRUNC_SAT_F64: *prefix = 0xFC; return 0x02;
    case OP_I64_TRUNC_SAT_F32: *prefix = 0xFC; return 0x04;
    case OP_I64_TRUNC_SAT_F64: *prefix = 0xFC; return 0x06;
    }
    return 0xFF;
}

static u8 valtype_code(ValType t) {
    switch (t) {
    case VT_I32: return 0x7F;
    case VT_I64: return 0x7E;
    case VT_F32: return 0x7D;
    case VT_F64: return 0x7C;
    case VT_V128: return 0x7B;   // W.0.2.3j
    }
    return 0x7F;
}

static void write_instr(WBuf *b, WInstr *in) {
    if (in->op == OP_SIMD) {
        // W.0.2.3j: the 0xFD prefix + LEB subopcode; the lane
        // immediate (extract/replace) rides t1
        wbuf_u8(b, 0xFD);
        wbuf_leb(b, in->imm);
        if (in->t1 != 0xFFFFFFFFu) wbuf_u8(b, (u8)in->t1);
        return;
    }
    if (in->op == OP_SIMD_V128_LOAD || in->op == OP_SIMD_V128_STORE) {
        wbuf_u8(b, 0xFD);
        wbuf_leb(b, in->op == OP_SIMD_V128_LOAD ? 0x00 : 0x0B);
        wbuf_leb(b, 4);   // align: log2(16), the natural
        wbuf_leb(b, 0);   // offset
        return;
    }
    if (in->op == OP_ATOMIC) {
        // W.0.2.3h h4: the threads family — 0xFE + LEB subopcode
        // (imm), then the memarg: natural alignment by lane width
        // (pinned against wat2wasm: i32/notify/wait32 align 2,
        // i64/wait64 align 3) and the offset immediate (t1)
        wbuf_u8(b, 0xFE);
        wbuf_leb(b, in->imm);
        wbuf_leb(b, atomic_natural_align(in->imm));
        wbuf_leb(b, in->t1 == 0xFFFFFFFFu ? 0 : in->t1);
        return;
    }
    if (in->op == OP_MEMORY_INIT || in->op == OP_DATA_DROP) {
        // E2 (the spawn-state law): the bulk-memory pair — 0xFC +
        // subopcode. memory.init takes TWO LEB immediates in the
        // shipped binary order: the DATA segment index (imm)
        // first, then the memory index — reserved 0, one memory
        // (pinned against wat2wasm: `(memory.init 1)` emits
        // fc 08 01 00); data.drop the segment index alone
        wbuf_u8(b, 0xFC);
        wbuf_leb(b, in->op == OP_MEMORY_INIT ? 0x08 : 0x09);
        wbuf_leb(b, in->imm);
        if (in->op == OP_MEMORY_INIT) wbuf_leb(b, 0);
        return;
    }
    u8 prefix;
    u8 op = opcode_of(in->op, &prefix);
    if (prefix) wbuf_u8(b, prefix);
    wbuf_u8(b, op);
    switch (in->op) {
    case OP_BLOCK: case OP_LOOP: case OP_IF:
        wbuf_u8(b, in->bt_void ? 0x40 : valtype_code(in->bt));
        break;
    case OP_BR: case OP_BR_IF:
        wbuf_leb(b, in->imm);
        break;
    case OP_CALL_INDIRECT:
        wbuf_leb(b, in->imm);   // type index
        wbuf_u8(b, 0x00);       // table 0
        break;
    case OP_BR_TABLE: {
        wbuf_leb(b, in->imm);
        for (usize i = 0; i <= in->imm; i++)
            wbuf_leb(b, in->targets[i]);
        break;
    }
    case OP_CALL:
        wbuf_leb(b, in->imm);
        break;
    case OP_LOCAL_GET: case OP_LOCAL_SET: case OP_LOCAL_TEE:
    case OP_GLOBAL_GET: case OP_GLOBAL_SET:
        wbuf_leb(b, in->imm);
        break;
    case OP_I32_LOAD8_U: case OP_I32_LOAD8_S: case OP_I32_LOAD: case OP_I64_LOAD:
    case OP_F32_LOAD: case OP_F64_LOAD:
    case OP_I32_STORE8: case OP_I32_STORE: case OP_I64_STORE:
    case OP_F32_STORE: case OP_F64_STORE:
    case OP_I32_LOAD16_S: case OP_I32_LOAD16_U: case OP_I32_STORE16:
        wbuf_leb(b, 0);   // align (natural)
        wbuf_leb(b, 0);   // offset (emitter may bake offsets later)
        break;
    case OP_MEMORY_SIZE: case OP_MEMORY_GROW:
        wbuf_u8(b, 0x00);   // memory index
        break;
    case OP_I32_CONST:
        wbuf_leb_s(b, (i64)(i32)(u32)in->imm);
        break;
    case OP_I64_CONST:
        wbuf_leb_s(b, (i64)in->imm);
        break;
    case OP_F32_CONST:
        wbuf_f32(b, (float)in->fimm);
        break;
    case OP_F64_CONST:
        wbuf_f64(b, in->fimm);
        break;
    default:
        break;
    }
}

// ---- section plumbing ----------------------------------------------------------------

static void write_section(WBuf *out, u8 id, WBuf *sec) {
    wbuf_u8(out, id);
    wbuf_leb(out, sec->len);
    wbuf_bytes(out, sec->buf, sec->len);
}

// Test hook: the spec bytes of one opcode (prefix 0 = single byte).
// Pinned by the wasmtest opcode table against the wasm spec.
bool wasm_op_bytes(WOp op, u8 *prefix, u8 *code) {
    *prefix = 0;
    *code = opcode_of(op, prefix);
    return *code != 0xFF;
}

WBuf *wasm_write(WModule *m) {
    WBuf *out = arena_alloc(g_ar, sizeof *out, 16);
    memset(out, 0, sizeof *out);
    wbuf_bytes(out, "\0asm", 4);
    wbuf_u8(out, 1); wbuf_u8(out, 0); wbuf_u8(out, 0); wbuf_u8(out, 0);

    // type section
    if (ALEN(m->types)) {
        WBuf s = {0};
        wbuf_leb(&s, ALEN(m->types));
        for (usize i = 0; i < ALEN(m->types); i++) {
            wbuf_u8(&s, 0x60);
            wbuf_leb(&s, ALEN(m->types[i].params));
            for (usize k = 0; k < ALEN(m->types[i].params); k++)
                wbuf_u8(&s, valtype_code(m->types[i].params[k]));
            wbuf_leb(&s, ALEN(m->types[i].results));
            for (usize k = 0; k < ALEN(m->types[i].results); k++)
                wbuf_u8(&s, valtype_code(m->types[i].results[k]));
        }
        write_section(out, 1, &s);
    }

    // import section
    if (ALEN(m->imports) || (m->import_memory && m->mem_min)) {
        WBuf s = {0};
        wbuf_leb(&s, ALEN(m->imports) + (m->import_memory && m->mem_min ? 1 : 0));
        for (usize i = 0; i < ALEN(m->imports); i++) {
            wbuf_str(&s, m->imports[i].module);
            wbuf_str(&s, m->imports[i].name);
            wbuf_u8(&s, 0x00);   // func import
            wbuf_leb(&s, m->imports[i].typeidx);
        }
        // W.R10: the imported memory rides last — kind 0x02 keeps
        // every func import's index fixed; memory index 0 is the
        // import either way (there is no defined memory then)
        if (m->import_memory && m->mem_min) {
            wbuf_str(&s, m->import_module ? m->import_module : "env");
            wbuf_str(&s, "memory");
            wbuf_u8(&s, 0x02);   // memory import
            // W.0.2.3h h4 (§27-6): the SHARED import — wasmtime's
            // wasi-threads child threads share ONLY a host-provided
            // memory (a module-DEFINED memory gives every thread
            // its own copy: probed live — the child's atomic store
            // never became visible). The shared flag requires the
            // max, the defined-memory law's own shape
            if (m->mem_shared) {
                if (!m->mem_max) {
                    diag_err(SPAN_NONE,
                             "wasm: a shared memory requires a max "
                             "(the threads profile's law)");
                    return NULL;
                }
                wbuf_u8(&s, 0x03);
                wbuf_leb(&s, m->mem_min);
                wbuf_leb(&s, m->mem_max);
            } else if (m->mem_max) {
                wbuf_u8(&s, 0x01);
                wbuf_leb(&s, m->mem_min);
                wbuf_leb(&s, m->mem_max);
            } else {
                wbuf_u8(&s, 0x00);   // no max
                wbuf_leb(&s, m->mem_min);
            }
        }
        write_section(out, 2, &s);
    }

    // function section
    if (ALEN(m->funcs)) {
        WBuf s = {0};
        wbuf_leb(&s, ALEN(m->funcs));
        for (usize i = 0; i < ALEN(m->funcs); i++)
            wbuf_leb(&s, m->funcs[i].typeidx);
        write_section(out, 3, &s);
    }

    // table section (one funcref table sized by the elem segments)
    usize table_size = 0;
    for (usize i = 0; i < ALEN(m->elems); i++)
        table_size += ALEN(m->elems[i].func_idxs);
    if (table_size) {
        WBuf s = {0};
        wbuf_leb(&s, 1);
        wbuf_u8(&s, 0x70);   // funcref
        wbuf_u8(&s, 0x00);   // no max
        wbuf_leb(&s, table_size);
        write_section(out, 4, &s);
    }

    // memory section (one memory, min pages) — skipped when the
    // memory rides the import section (W.R10 --import-memory)
    if (m->mem_min && !m->import_memory) {
        // W.0.2.3h h4: the flags law — 0x00 min-only (default),
        // 0x01 min+max, 0x03 shared (max REQUIRED: every engine
        // refuses a shared memory without one). Pinned against
        // wat2wasm's `(memory 1 4 shared)` output: 05 04 01 03 01 04
        if (m->mem_shared && !m->mem_max) {
            diag_err(SPAN_NONE,
                     "wasm: a shared memory requires a max (the "
                     "threads profile's law)");
            return NULL;   // the buffer is arena-owned, never freed
        }
        WBuf s = {0};
        wbuf_leb(&s, 1);
        if (m->mem_shared) {
            wbuf_u8(&s, 0x03);
            wbuf_leb(&s, m->mem_min);
            wbuf_leb(&s, m->mem_max);
        } else if (m->mem_max) {
            wbuf_u8(&s, 0x01);
            wbuf_leb(&s, m->mem_min);
            wbuf_leb(&s, m->mem_max);
        } else {
            wbuf_u8(&s, 0x00);   // no max
            wbuf_leb(&s, m->mem_min);
        }
        write_section(out, 5, &s);
    }

    // global section
    if (ALEN(m->globals)) {
        WBuf s = {0};
        wbuf_leb(&s, ALEN(m->globals));
        for (usize i = 0; i < ALEN(m->globals); i++) {
            wbuf_u8(&s, valtype_code(m->globals[i].ty));
            wbuf_u8(&s, m->globals[i].mut ? 0x01 : 0x00);
            switch (m->globals[i].ty) {
            case VT_F32:
                wbuf_u8(&s, 0x43);
                wbuf_f32(&s, (float)m->globals[i].finit);
                break;
            case VT_F64:
                wbuf_u8(&s, 0x44);
                wbuf_f64(&s, m->globals[i].finit);
                break;
            case VT_I32:
                wbuf_u8(&s, 0x41);
                wbuf_leb_s(&s, (i64)(i32)(u32)m->globals[i].init);
                break;
            default:
                wbuf_u8(&s, 0x42);
                wbuf_leb_s(&s, (i64)m->globals[i].init);
                break;
            }
            wbuf_u8(&s, 0x0B);   // end of init expr
        }
        write_section(out, 6, &s);
    }

    // export section
    if (ALEN(m->exports)) {
        WBuf s = {0};
        wbuf_leb(&s, ALEN(m->exports));
        for (usize i = 0; i < ALEN(m->exports); i++) {
            wbuf_str(&s, m->exports[i].name);
            wbuf_u8(&s, m->exports[i].kind == EXP_FUNC ? 0x00
                       : m->exports[i].kind == EXP_MEM ? 0x02 : 0x03);
            wbuf_leb(&s, m->exports[i].idx);
        }
        write_section(out, 7, &s);
    }

    // elem section (active, table 0, offset 0, in order)
    if (table_size) {
        WBuf s = {0};
        wbuf_leb(&s, ALEN(m->elems));
        u32 elem_off = 0;
        for (usize i = 0; i < ALEN(m->elems); i++) {
            wbuf_u8(&s, 0x00);   // active
            wbuf_u8(&s, 0x41);   // i32.const
            wbuf_leb_s(&s, (i64)(i32)elem_off);
            wbuf_u8(&s, 0x0B);
            wbuf_leb(&s, ALEN(m->elems[i].func_idxs));
            for (usize k = 0; k < ALEN(m->elems[i].func_idxs); k++)
                wbuf_leb(&s, m->elems[i].func_idxs[k]);
            elem_off += (u32)ALEN(m->elems[i].func_idxs);
        }
        write_section(out, 9, &s);
    }

    // E2 (the spawn-state law): the DataCount section — REQUIRED
    // by the spec when memory.init/data.drop appear (the shared
    // profile's passive segments), and it precedes the code
    // section by law
    if (m->mem_shared && ALEN(m->data)) {
        WBuf s = {0};
        wbuf_leb(&s, ALEN(m->data));
        write_section(out, 12, &s);
    }

    // code section
    if (ALEN(m->funcs)) {
        WBuf s = {0};
        wbuf_leb(&s, ALEN(m->funcs));
        for (usize i = 0; i < ALEN(m->funcs); i++) {
            WBuf body = {0};
            // local declarations: vec of (count, type) runs — the
            // group count prefixes the runs
            ValType *ls = m->funcs[i].locals;
            usize k = 0;
            usize ngroups = 0;
            for (; k < ALEN(ls); ngroups++) {
                usize j = k;
                while (j < ALEN(ls) && ls[j] == ls[k]) j++;
                k = j;
            }
            wbuf_leb(&body, ngroups);
            k = 0;
            while (k < ALEN(ls)) {
                usize j = k;
                while (j < ALEN(ls) && ls[j] == ls[k]) j++;
                wbuf_leb(&body, j - k);
                wbuf_u8(&body, valtype_code(ls[k]));
                k = j;
            }
            for (usize pc = 0; pc < ALEN(m->funcs[i].code); pc++) {
                // E2 (the spawn-state law): the marker expands
                // HERE, against the final segment table — the
                // per-segment (dst=offset, src=0, len) init + drop
                if (m->funcs[i].code[pc].op == OP_DATA_INIT_ALL) {
                    for (usize di = 0; di < ALEN(m->data); di++) {
                        wbuf_u8(&body, 0x41);
                        wbuf_leb_s(&body,
                                   (i64)(i32)m->data[di].offset);
                        wbuf_u8(&body, 0x41);
                        wbuf_leb_s(&body, 0);
                        wbuf_u8(&body, 0x41);
                        wbuf_leb_s(&body, (i64)m->data[di].len);
                        wbuf_u8(&body, 0xFC);
                        wbuf_leb(&body, 0x08);
                        wbuf_leb(&body, di);
                        wbuf_leb(&body, 0);
                        wbuf_u8(&body, 0xFC);
                        wbuf_leb(&body, 0x09);
                        wbuf_leb(&body, di);
                    }
                    continue;
                }
                write_instr(&body, &m->funcs[i].code[pc]);
            }
            wbuf_leb(&s, body.len);
            wbuf_bytes(&s, body.buf, body.len);
        }
        write_section(out, 10, &s);
    }

    // data section
    if (ALEN(m->data)) {
        // E2 (the spawn-state law): the SHARED profile serializes
        // every segment PASSIVE + a DataCount section — a wasi
        // threads host re-instantiates the module per child over
        // the shared memory, and active segments re-apply at each
        // instantiation (the kernel state words reset under the
        // parent's live heap; the allocator then hands out
        // addresses inside live blocks). Passive segments apply
        // once, from _start's memory.init prologue — the child
        // instance never runs _start. The DataCount section (id
        // 12) is REQUIRED by the spec when memory.init/data.drop
        // appear, and precedes the code section
        bool passive = m->mem_shared;
        WBuf s = {0};
        wbuf_leb(&s, ALEN(m->data));
        for (usize i = 0; i < ALEN(m->data); i++) {
            if (passive) {
                wbuf_u8(&s, 0x01);   // passive
            } else {
                wbuf_u8(&s, 0x00);   // active, memory 0
                wbuf_u8(&s, 0x41);   // i32.const
                wbuf_leb_s(&s, (i64)(i32)m->data[i].offset);
                wbuf_u8(&s, 0x0B);   // end
            }
            wbuf_leb(&s, m->data[i].len);
            wbuf_bytes(&s, m->data[i].bytes, m->data[i].len);
        }
        write_section(out, 11, &s);
    }

    // name section — the symbol policy (spec §7) as a custom
    // section (id 0) at the end: `-g` keeps every fn name; a lib
    // artifact (main-less entry) keeps pub top-level fn names and
    // minifies internals; cli/app artifacts carry none. Function
    // indexes are absolute (imports included).
    {
        WFunc *named = NULL;
        usize nnames = 0;
        for (usize i = 0; i < ALEN(m->funcs); i++) {
            WFunc *f = &m->funcs[i];
            if (!f->name) continue;
            if (m->debug_names || (m->lib_artifact && f->pub_name)) {
                APUSH(named, *f);
                nnames++;
            }
        }
        if (nnames) {
            WBuf content = {0};
            wbuf_leb(&content, nnames);
            for (usize i = 0; i < nnames; i++) {
                wbuf_leb(&content, named[i].idx);
                wbuf_str(&content, named[i].name);
            }
            WBuf sub = {0};
            wbuf_u8(&sub, 1);   // subsection: function names
            wbuf_leb(&sub, content.len);
            wbuf_bytes(&sub, content.buf, content.len);
            WBuf s = {0};
            wbuf_str(&s, "name");
            wbuf_bytes(&s, sub.buf, sub.len);   // no outer count —
            // subsections concatenate (wasm binary spec, "name")
            write_section(out, 0, &s);
        }
    }
    return out;
}

// ---- WAT -------------------------------------------------------------------------------

static const char *vt_name(ValType t) {
    switch (t) {
    case VT_I32: return "i32";
    case VT_I64: return "i64";
    case VT_F32: return "f32";
    case VT_F64: return "f64";
    case VT_V128: return "v128";
    }
    return "?";
}

static const char *wat_op(WOp op) {
    switch (op) {
    case OP_UNREACHABLE: return "unreachable";
    case OP_NOP: return "nop";
    case OP_BLOCK: return "block";
    case OP_LOOP: return "loop";
    case OP_IF: return "if";
    case OP_ELSE: return "else";
    case OP_END: return "end";
    case OP_BR: return "br";
    case OP_BR_IF: return "br_if";
    case OP_BR_TABLE: return "br_table";
    case OP_RETURN: return "return";
    case OP_CALL: return "call";
    case OP_CALL_INDIRECT: return "call_indirect";
    case OP_DROP: return "drop";
    case OP_SELECT: return "select";
    case OP_LOCAL_GET: return "local.get";
    case OP_LOCAL_SET: return "local.set";
    case OP_LOCAL_TEE: return "local.tee";
    case OP_GLOBAL_GET: return "global.get";
    case OP_GLOBAL_SET: return "global.set";
    case OP_I32_CONST: return "i32.const";
    case OP_I64_CONST: return "i64.const";
    case OP_F32_CONST: return "f32.const";
    case OP_F64_CONST: return "f64.const";
    case OP_I32_LOAD8_U: return "i32.load8_u";
    case OP_I32_LOAD8_S: return "i32.load8_s";
    case OP_I32_LOAD16_S: return "i32.load16_s";
    case OP_I32_LOAD16_U: return "i32.load16_u";
    case OP_I32_STORE16: return "i32.store16";
    case OP_I32_LOAD: return "i32.load";
    case OP_I64_LOAD: return "i64.load";
    case OP_F32_LOAD: return "f32.load";
    case OP_F64_LOAD: return "f64.load";
    case OP_I32_STORE8: return "i32.store8";
    case OP_I32_STORE: return "i32.store";
    case OP_I64_STORE: return "i64.store";
    case OP_F32_STORE: return "f32.store";
    case OP_F64_STORE: return "f64.store";
    case OP_MEMORY_SIZE: return "memory.size";
    case OP_MEMORY_GROW: return "memory.grow";
    case OP_I32_EQZ: return "i32.eqz";
    case OP_I32_EQ: return "i32.eq";
    case OP_I32_NE: return "i32.ne";
    case OP_I32_LT_S: return "i32.lt_s";
    case OP_I32_LT_U: return "i32.lt_u";
    case OP_I32_GT_U: return "i32.gt_u";
    case OP_I32_LE_U: return "i32.le_u";
    case OP_I32_GE_U: return "i32.ge_u";
    case OP_I32_GT_S: return "i32.gt_s";
    case OP_I32_LE_S: return "i32.le_s";
    case OP_I32_GE_S: return "i32.ge_s";
    case OP_I64_EQZ: return "i64.eqz";
    case OP_I64_EQ: return "i64.eq";
    case OP_I64_NE: return "i64.ne";
    case OP_I64_LT_S: return "i64.lt_s";
    case OP_I64_GT_S: return "i64.gt_s";
    case OP_I64_LE_S: return "i64.le_s";
    case OP_I64_LT_U: return "i64.lt_u";
    case OP_I64_GT_U: return "i64.gt_u";
    case OP_I64_LE_U: return "i64.le_u";
    case OP_I64_GE_U: return "i64.ge_u";
    case OP_I64_GE_S: return "i64.ge_s";
    case OP_F32_EQ: return "f32.eq";
    case OP_F32_NE: return "f32.ne";
    case OP_F32_LT: return "f32.lt";
    case OP_F32_GT: return "f32.gt";
    case OP_F32_LE: return "f32.le";
    case OP_F32_GE: return "f32.ge";
    case OP_F64_EQ: return "f64.eq";
    case OP_F64_NE: return "f64.ne";
    case OP_F64_LT: return "f64.lt";
    case OP_F64_GT: return "f64.gt";
    case OP_F64_LE: return "f64.le";
    case OP_F64_GE: return "f64.ge";
    case OP_I32_ADD: return "i32.add";
    case OP_I32_SUB: return "i32.sub";
    case OP_I32_MUL: return "i32.mul";
    case OP_I32_DIV_S: return "i32.div_s";
    case OP_I32_REM_S: return "i32.rem_s";
    case OP_I32_AND: return "i32.and";
    case OP_I32_OR: return "i32.or";
    case OP_I32_XOR: return "i32.xor";
    case OP_I32_SHL: return "i32.shl";
    case OP_I32_SHR_S: return "i32.shr_s";
    case OP_I64_ADD: return "i64.add";
    case OP_I64_SUB: return "i64.sub";
    case OP_I64_MUL: return "i64.mul";
    case OP_I64_DIV_S: return "i64.div_s";
    case OP_I64_REM_S: return "i64.rem_s";
    case OP_I64_AND: return "i64.and";
    case OP_I64_OR: return "i64.or";
    case OP_I64_XOR: return "i64.xor";
    case OP_I64_SHL: return "i64.shl";
    case OP_I32_SHR_U: return "i32.shr_u";
    case OP_I64_SHR_S: return "i64.shr_s";
    case OP_I64_SHR_U: return "i64.shr_u";
    case OP_F32_ADD: return "f32.add";
    case OP_F32_SUB: return "f32.sub";
    case OP_F32_MUL: return "f32.mul";
    case OP_F32_DIV: return "f32.div";
    case OP_F64_ADD: return "f64.add";
    case OP_F64_SUB: return "f64.sub";
    case OP_F64_MUL: return "f64.mul";
    case OP_F64_DIV: return "f64.div";
    case OP_F64_SQRT: return "f64.sqrt";
    case OP_F32_CONVERT_S_I32: return "f32.convert_i32_s";
    case OP_F32_CONVERT_U_I32: return "f32.convert_i32_u";
    case OP_F32_CONVERT_S_I64: return "f32.convert_i64_s";
    case OP_F32_CONVERT_U_I64: return "f32.convert_i64_u";
    case OP_F64_CONVERT_U_I32: return "f64.convert_i32_u";
    case OP_F64_CONVERT_U_I64: return "f64.convert_i64_u";
    case OP_F64_CONVERT_S_I32: return "f64.convert_i32_s";
    case OP_F64_CONVERT_S_I64: return "f64.convert_i64_s";
    case OP_I32_TRUNC_SAT_F32: return "i32.trunc_sat_f32_s";
    case OP_I32_TRUNC_SAT_F64: return "i32.trunc_sat_f64_s";
    case OP_I64_TRUNC_SAT_F32: return "i64.trunc_sat_f32_s";
    case OP_I64_TRUNC_SAT_F64: return "i64.trunc_sat_f64_s";
    case OP_F32_DEMOTE_F64: return "f32.demote_f64";
    case OP_F64_PROMOTE_F32: return "f64.promote_f32";
    case OP_I32_WRAP_I64: return "i32.wrap_i64";
    case OP_I64_EXTEND_I32_S: return "i64.extend_i32_s";
    case OP_I64_EXTEND_I32_U: return "i64.extend_i32_u";
    case OP_I32_REINTERPRET_F32: return "i32.reinterpret_f32";
    case OP_I64_REINTERPRET_F64: return "i64.reinterpret_f64";
    case OP_F32_REINTERPRET_I32: return "f32.reinterpret_i32";
    case OP_F64_REINTERPRET_I64: return "f64.reinterpret_i64";
    case OP_I32_DIV_U: return "i32.div_u";
    case OP_I32_REM_U: return "i32.rem_u";
    case OP_I64_DIV_U: return "i64.div_u";
    case OP_I64_REM_U: return "i64.rem_u";
    default: return "?op";
    }
}

// A debug dump of the whole module (--emit-wat): every binary
// section is represented — types, imports, table + elements, funcs
// with sanitized unique ids ($f<idx>_<name>), globals, memory,
// exports, data — with no size cap (the arena grows; the old fixed
// 64 KiB buffer truncated real programs mid-fn).

// W.0.2.3h h4: the wat text names of the seated atomic subopcodes
static const char *wat_atomic(u64 sub) {
    switch (sub) {
    case 0x00: return "memory.atomic.notify";
    case 0x01: return "memory.atomic.wait32";
    case 0x02: return "memory.atomic.wait64";
    case 0x10: return "i32.atomic.load";
    case 0x11: return "i64.atomic.load";
    case 0x17: return "i32.atomic.store";
    case 0x18: return "i64.atomic.store";
    case 0x1E: return "i32.atomic.rmw.add";
    case 0x1F: return "i64.atomic.rmw.add";
    case 0x25: return "i32.atomic.rmw.sub";
    case 0x26: return "i64.atomic.rmw.sub";
    // W.0.2.3h h4 (§27-6): the join mask's completion mark — the
    // spawn entry's own seat (pinned against wat2wasm: fe 34)
    case 0x33: return "i32.atomic.rmw.or";
    case 0x34: return "i64.atomic.rmw.or";
    case 0x48: return "i32.atomic.rmw.cmpxchg";
    case 0x49: return "i64.atomic.rmw.cmpxchg";
    default: return "?atomic";
    }
}

static void wat_cat(WBuf *b, const char *fmt, ...) {
    va_list ap, ap2;
    va_start(ap, fmt);
    va_copy(ap2, ap);
    int n = vsnprintf(NULL, 0, fmt, ap);
    va_end(ap);
    if (n > 0) {
        char *tmp = malloc((usize)n + 1);
        vsnprintf(tmp, (usize)n + 1, fmt, ap2);
        wbuf_bytes(b, tmp, (usize)n);
        free(tmp);
    }
    va_end(ap2);
}

// legal id characters past alnum: !#$%&'*+-./:<=>?@\^_`|~ —
// anything else (a method's '.', impl prefixes, spaces) maps to '_'
static const char *wat_fn_id(usize i, const char *name) {
    if (!name) name = "f";
    usize n = strlen(name);
    char *out = arena_alloc(g_ar, n + 24, 1);
    int w = snprintf(out, n + 24, "f%zu_", i);
    for (usize k = 0; k < n && (usize)w < n + 23; k++) {
        char c = name[k];
        bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
                  || (c >= '0' && c <= '9') || c == '_'
                  || strchr("!#$%&'*+-./:<=>?@\\^`|~", c);
        out[w++] = ok ? c : '_';
    }
    out[w] = 0;
    return out;
}

const char *wasm_wat(WModule *m) {
    WBuf b = {0};

    // the fn ids resolve table indexes for the elem dump
    usize table_size = 0;
    for (usize i = 0; i < ALEN(m->elems); i++)
        table_size += ALEN(m->elems[i].func_idxs);

    wat_cat(&b, "(module $%s\n", m->name);
    for (usize i = 0; i < ALEN(m->types); i++) {
        wat_cat(&b, "  (type $t%zu (func (param", i);
        for (usize k = 0; k < ALEN(m->types[i].params); k++)
            wat_cat(&b, " %s", vt_name(m->types[i].params[k]));
        wat_cat(&b, ") (result");
        for (usize k = 0; k < ALEN(m->types[i].results); k++)
            wat_cat(&b, " %s", vt_name(m->types[i].results[k]));
        wat_cat(&b, ")))\n");
    }
    for (usize i = 0; i < ALEN(m->imports); i++)
        wat_cat(&b, "  (import \"%s\" \"%s\" (func $imp%zu "
                "(type $t%u)))\n",
                m->imports[i].module, m->imports[i].name, i,
                m->imports[i].typeidx);
    // the imported memory renders as the memory-shaped import
    if (m->import_memory && m->mem_min)
        wat_cat(&b, "  (import \"%s\" \"memory\" (memory %u))\n",
                m->import_module ? m->import_module : "env", m->mem_min);
    if (table_size) wat_cat(&b, "  (table %zu funcref)\n", table_size);
    for (usize i = 0; i < ALEN(m->funcs); i++) {
        WFunc *f = &m->funcs[i];
        wat_cat(&b, "  (func $%s (type $t%u)",
                wat_fn_id(i + ALEN(m->imports), f->name), f->typeidx);
        if (ALEN(f->locals)) {
            wat_cat(&b, " (local");
            for (usize k = 0; k < ALEN(f->locals); k++)
                wat_cat(&b, " %s", vt_name(f->locals[k]));
            wat_cat(&b, ")");
        }
        wat_cat(&b, "\n");
        for (usize pc = 0; pc < ALEN(f->code); pc++) {
            WInstr *in = &f->code[pc];
            switch (in->op) {
            case OP_I32_CONST:
                wat_cat(&b, "    i32.const %d\n", (i32)(u32)in->imm);
                break;
            case OP_I64_CONST:
                wat_cat(&b, "    i64.const %lld\n",
                        (long long)in->imm);
                break;
            case OP_F64_CONST:
                wat_cat(&b, "    f64.const %.17g\n", in->fimm);
                break;
            case OP_F32_CONST:
                // f32-truncate before the print; the explicit (double)
                // marks the varargs widening as deliberate
                wat_cat(&b, "    f32.const %.9g\n",
                        (double)(float)in->fimm);
                break;
            case OP_LOCAL_GET: case OP_LOCAL_SET: case OP_LOCAL_TEE:
            case OP_GLOBAL_GET: case OP_GLOBAL_SET: case OP_CALL:
            case OP_BR: case OP_BR_IF:
                wat_cat(&b, "    %s %llu\n", wat_op(in->op),
                        (unsigned long long)in->imm);
                break;
            case OP_CALL_INDIRECT:
                wat_cat(&b, "    call_indirect (type $t%llu)\n",
                        (unsigned long long)in->imm);
                break;
            case OP_BR_TABLE:
                wat_cat(&b, "    br_table");
                for (usize t = 0; t <= in->imm; t++)
                    wat_cat(&b, " %u", in->targets[t]);
                wat_cat(&b, " %u\n", in->targets[in->imm]);
                break;
            case OP_BLOCK: wat_cat(&b, "    block\n"); break;
            case OP_LOOP: wat_cat(&b, "    loop\n"); break;
            case OP_IF: wat_cat(&b, "    if\n"); break;
            case OP_ELSE: wat_cat(&b, "    else\n"); break;
            case OP_END: wat_cat(&b, "    end\n"); break;
            case OP_ATOMIC:
                // W.0.2.3h h4: the wat name rides the subopcode
                wat_cat(&b, "    %s\n", wat_atomic(in->imm));
                break;
            default: wat_cat(&b, "    %s\n", wat_op(in->op)); break;
            }
        }
        wat_cat(&b, "  )\n");
    }
    for (usize i = 0; i < ALEN(m->elems); i++) {
        u32 off = 0;
        for (usize k = 0; k < i; k++)
            off += (u32)ALEN(m->elems[k].func_idxs);
        wat_cat(&b, "  (elem (i32.const %u) func", off);
        for (usize k = 0; k < ALEN(m->elems[i].func_idxs); k++)
            wat_cat(&b, " %u", m->elems[i].func_idxs[k]);
        wat_cat(&b, ")\n");
    }
    for (usize i = 0; i < ALEN(m->globals); i++) {
        WGlobal *g = &m->globals[i];
        wat_cat(&b, "  (global (;%zu;) (%s %s) (", i,
                g->mut ? "mut" : "const", vt_name(g->ty));
        switch (g->ty) {
        case VT_F32:
            wat_cat(&b, "f32.const %.9g", (double)(float)g->finit);
            break;
        case VT_F64:
            wat_cat(&b, "f64.const %.17g", g->finit);
            break;
        case VT_I32:
            wat_cat(&b, "i32.const %d", (i32)(u32)g->init);
            break;
        default:
            wat_cat(&b, "i64.const %lld", (long long)g->init);
            break;
        }
        wat_cat(&b, "))\n");
    }
    if (m->mem_min && !m->import_memory) {
        if (m->mem_shared)
            wat_cat(&b, "  (memory %u %u shared)\n",
                    m->mem_min, m->mem_max);
        else if (m->mem_max)
            wat_cat(&b, "  (memory %u %u)\n", m->mem_min, m->mem_max);
        else
            wat_cat(&b, "  (memory %u)\n", m->mem_min);
    }
    for (usize i = 0; i < ALEN(m->exports); i++)
        wat_cat(&b, "  (export \"%s\" (%s %u))\n",
                m->exports[i].name,
                m->exports[i].kind == EXP_FUNC ? "func"
                : m->exports[i].kind == EXP_MEM ? "memory" : "global",
                m->exports[i].idx);
     for (usize i = 0; i < ALEN(m->data); i++) {
         if (m->mem_shared)
             // the spawn-state law's passive form (applied by
             // _start's memory.init prologue, never at load)
             wat_cat(&b, "  (data \"…%zu bytes passive\")\n",
                     m->data[i].len);
         else
             wat_cat(&b, "  (data (i32.const %u) \"…%zu bytes\")\n",
                     m->data[i].offset, m->data[i].len);
     }
    wat_cat(&b, ")\n");
    return (const char *)b.buf;
}
