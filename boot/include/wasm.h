// wasm.h — the wasm32 module builder and binary serializer.
//
// The emitter builds WFunc bodies as raw instruction bytes through
// the op emitters below; the serializer writes the canonical section
// order with LEB128 encodings. Output is deterministic by
// construction (insertion order everywhere, no maps in the encoding).

#ifndef WASM_H
#define WASM_H

#include "rho.h"

typedef enum { VT_I32, VT_I64, VT_F32, VT_F64 } ValType;

// ------------------------------------------------------------ opcodes

enum {
  OP_UNREACHABLE = 0x00, OP_NOP = 0x01, OP_BLOCK = 0x02, OP_LOOP = 0x03,
  OP_IF = 0x04, OP_ELSE = 0x05, OP_END = 0x0B, OP_BR = 0x0C,
  OP_BR_IF = 0x0D, OP_BR_TABLE = 0x0E, OP_RETURN = 0x0F, OP_CALL = 0x10,
  OP_CALL_INDIRECT = 0x11, OP_DROP = 0x1A, OP_SELECT = 0x1B,
  OP_LOCAL_GET = 0x20, OP_LOCAL_SET = 0x21, OP_LOCAL_TEE = 0x22,
  OP_GLOBAL_GET = 0x23, OP_GLOBAL_SET = 0x24,

  OP_I32_LOAD = 0x28, OP_I64_LOAD = 0x29, OP_F32_LOAD = 0x2A,
  OP_F64_LOAD = 0x2B, OP_I32_LOAD8_S = 0x2C, OP_I32_LOAD8_U = 0x2D,
  OP_I32_LOAD16_S = 0x2E, OP_I32_LOAD16_U = 0x2F,
  OP_I32_STORE = 0x36, OP_I64_STORE = 0x37, OP_F32_STORE = 0x38,
  OP_F64_STORE = 0x39, OP_I32_STORE8 = 0x3A, OP_I32_STORE16 = 0x3B,

  OP_MEMORY_SIZE = 0x3F, OP_MEMORY_GROW = 0x40,

  OP_I32_CONST = 0x41, OP_I64_CONST = 0x42, OP_F32_CONST = 0x43,
  OP_F64_CONST = 0x44,

  OP_I32_EQZ = 0x45, OP_I32_EQ = 0x46, OP_I32_NE = 0x47, OP_I32_LT_S = 0x48,
  OP_I32_LT_U = 0x49, OP_I32_GT_S = 0x4A, OP_I32_GT_U = 0x4B,
  OP_I32_LE_S = 0x4C, OP_I32_LE_U = 0x4D, OP_I32_GE_S = 0x4E,
  OP_I32_GE_U = 0x4F,

  OP_I64_EQZ = 0x50, OP_I64_EQ = 0x51, OP_I64_NE = 0x52, OP_I64_LT_S = 0x53,
  OP_I64_LT_U = 0x54, OP_I64_GT_S = 0x55, OP_I64_GT_U = 0x56,
  OP_I64_LE_S = 0x57, OP_I64_LE_U = 0x58, OP_I64_GE_S = 0x59,
  OP_I64_GE_U = 0x5A,

  OP_F32_EQ = 0x5B, OP_F32_NE = 0x5C, OP_F32_LT = 0x5D, OP_F32_GT = 0x5E,
  OP_F32_LE = 0x5F, OP_F32_GE = 0x60,
  OP_F64_EQ = 0x61, OP_F64_NE = 0x62, OP_F64_LT = 0x63, OP_F64_GT = 0x64,
  OP_F64_LE = 0x65, OP_F64_GE = 0x66,

  OP_I32_ADD = 0x6A, OP_I32_SUB = 0x6B, OP_I32_MUL = 0x6C,
  OP_I32_DIV_S = 0x6D, OP_I32_DIV_U = 0x6E, OP_I32_REM_S = 0x6F,
  OP_I32_REM_U = 0x70, OP_I32_AND = 0x71, OP_I32_OR = 0x72,
  OP_I32_XOR = 0x73, OP_I32_SHL = 0x74, OP_I32_SHR_S = 0x75,
  OP_I32_SHR_U = 0x76, OP_I32_ROTL = 0x77, OP_I32_ROTR = 0x78,

  OP_I64_ADD = 0x7C, OP_I64_SUB = 0x7D, OP_I64_MUL = 0x7E,
  OP_I64_DIV_S = 0x7F, OP_I64_DIV_U = 0x80, OP_I64_REM_S = 0x81,
  OP_I64_REM_U = 0x82, OP_I64_AND = 0x83, OP_I64_OR = 0x84,
  OP_I64_XOR = 0x85, OP_I64_SHL = 0x86, OP_I64_SHR_S = 0x87,
  OP_I64_SHR_U = 0x88,

  OP_F32_ABS = 0x8B, OP_F32_NEG = 0x8C, OP_F32_CEIL = 0x8D,
  OP_F32_FLOOR = 0x8E, OP_F32_TRUNC = 0x8F, OP_F32_NEAREST = 0x90,
  OP_F32_SQRT = 0x91, OP_F32_ADD = 0x92, OP_F32_SUB = 0x93,
  OP_F32_MUL = 0x94, OP_F32_DIV = 0x95, OP_F32_MIN = 0x96,
  OP_F32_MAX = 0x97, OP_F32_COPYSIGN = 0x98,

  OP_F64_ABS = 0x99, OP_F64_NEG = 0x9A, OP_F64_CEIL = 0x9B,
  OP_F64_FLOOR = 0x9C, OP_F64_TRUNC = 0x9D, OP_F64_NEAREST = 0x9E,
  OP_F64_SQRT = 0x9F, OP_F64_ADD = 0xA0, OP_F64_SUB = 0xA1,
  OP_F64_MUL = 0xA2, OP_F64_DIV = 0xA3, OP_F64_MIN = 0xA4,
  OP_F64_MAX = 0xA5, OP_F64_COPYSIGN = 0xA6,

  OP_I32_WRAP_I64 = 0xA7, OP_I32_TRUNC_F32_S = 0xA8,
  OP_I32_TRUNC_F32_U = 0xA9, OP_I32_TRUNC_F64_S = 0xAA,
  OP_I32_TRUNC_F64_U = 0xAB,
  OP_I64_EXTEND_I32_S = 0xAC, OP_I64_EXTEND_I32_U = 0xAD,
  OP_I64_TRUNC_F32_S = 0xAE, OP_I64_TRUNC_F32_U = 0xAF,
  OP_I64_TRUNC_F64_S = 0xB0, OP_I64_TRUNC_F64_U = 0xB1,
  OP_F32_CONVERT_I32_S = 0xB2, OP_F32_CONVERT_I32_U = 0xB3,
  OP_F32_CONVERT_I64_S = 0xB4, OP_F32_CONVERT_I64_U = 0xB5,
  OP_F32_DEMOTE_F64 = 0xB6,
  OP_F64_CONVERT_I32_S = 0xB7, OP_F64_CONVERT_I32_U = 0xB8,
  OP_F64_CONVERT_I64_S = 0xB9, OP_F64_CONVERT_I64_U = 0xBA,
  OP_F64_PROMOTE_F32 = 0xBB,
  OP_I32_REINTERPRET_F32 = 0xBC, OP_I64_REINTERPRET_F64 = 0xBD,
  OP_F32_REINTERPRET_I32 = 0xBE, OP_F64_REINTERPRET_I64 = 0xBF,
};

// ------------------------------------------------------------ module

typedef struct WFunc {
  const char *name;    // diagnostic name (not serialized unless -g)
  ValType *params;
  size_t nparams;
  ValType *results;
  size_t nresults;
  ValType *locals;     // extra locals beyond params
  size_t nlocals;
  Buf body;            // raw instruction bytes
  uint32_t findex;     // filled by serializer (imports shift it)
  bool is_import;      // host (wasi) import
  const char *import_module, *import_field;
  uint32_t nctrl;      // open structured contexts (label math)
} WFunc;

typedef struct WGlobal {
  ValType ty;
  bool mutable_;
  bool has_init_bytes;
  const uint8_t *init_bytes; // serialized const expr (8 bytes LE form)
  size_t init_len;
} WGlobal;

typedef struct WDataSeg {
  uint32_t offset;
  const uint8_t *bytes;
  size_t len;
} WDataSeg;

typedef struct WElem {
  WFunc **fns;   // table slice entries (function references)
  size_t nfns;
  uint32_t base; // table index of the first entry
} WElem;

typedef struct WModule {
  Arena *ar;
  WFunc **funcs;
  size_t nfuncs, cap_funcs;
  WElem *elems;      // element segments (a funcref table)
  size_t nelems;
  // interned signature types (shared by the serializer and the
  // emitter's call_indirect type indices)
  struct TypeEnt *types;
  size_t ntypes;
  WGlobal *globals;
  size_t nglobals, cap_globals;
  WDataSeg *data;
  size_t ndata, cap_data;
  uint32_t mem_min_pages;
  // pooled string data (dedup by content hash)
  Map pool;        // Sym (bytes) -> (void*)(uintptr_t)offset+1
  uint32_t pool_top;
  struct WFunc *start; // _start
} WModule;

WModule *wmod_new(Arena *ar);
void welem_seg(WModule *m, WFunc **fns, size_t nfns, uint32_t base);
uint32_t wmod_intern_type(WModule *m, ValType *params, size_t np,
                          ValType *results, size_t nr);
WFunc *wfunc_new(WModule *m, const char *name, ValType *params, size_t np,
                 ValType *results, size_t nr);
WFunc *wfunc_import(WModule *m, const char *mod, const char *field,
                    ValType *params, size_t np, ValType *results, size_t nr);
uint32_t wglobal_new(WModule *m, ValType ty, bool mutable_, uint64_t init);
void wdata_seg(WModule *m, uint32_t offset, const void *bytes, size_t len);
// pooled string data: returns memory offset
uint32_t wpool_str(WModule *m, const char *bytes, size_t len);

// body emitters
void wop(WFunc *f, uint8_t op);
void wop_i32(WFunc *f, uint8_t op, int32_t v);
void wop_u32(WFunc *f, uint8_t op, uint32_t v);
void wop_i64(WFunc *f, uint8_t op, int64_t v);
void wop_f64(WFunc *f, uint8_t op, double v);
void wop_f32(WFunc *f, uint8_t op, float v);
void wlocal(WFunc *f, ValType ty); // append a local
void wbr(WFunc *f, uint32_t depth);
void wbr_if(WFunc *f, uint32_t depth);
void wblock(WFunc *f, uint8_t blocktype); // 0x40 = void
void wloop(WFunc *f);
void wif_void(WFunc *f);
void welse(WFunc *f);
void wend(WFunc *f);
void wcall(WFunc *f, WFunc *g);
void wcall_indirect(WFunc *f, uint32_t type_idx, uint32_t table);
void wget_local(WFunc *f, uint32_t i);
void wset_local(WFunc *f, uint32_t i);
void wtee_local(WFunc *f, uint32_t i);
void wret(WFunc *f);
void wdrop(WFunc *f);
void wunreachable(WFunc *f);
// raw LEB immediates straight into a body (kernel-internal use)
void w_leb_u32(WFunc *f, uint32_t v);
void w_leb_i32(WFunc *f, int32_t v);
void w_leb_i64(WFunc *f, int64_t v);
// memory op with full memarg (align, offset)
void wmem(WFunc *f, uint8_t op, uint32_t align, uint32_t offset);

// serialize to bytes (deterministic)
size_t wmod_serialize(WModule *m, Buf *out);
void wmod_set_start(WModule *m, WFunc *f);

#endif // WASM_H
