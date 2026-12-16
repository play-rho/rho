/**
 * Mid-level IR for rho.
 *
 * Design: every value lives in an IR local slot (mirrored 1:1 by a Wasm local).
 * Instructions either produce into a slot, consume a slot (ownership transfer),
 * borrow a slot (read without taking ownership), or manage reference counts.
 * Heap-typed slots carry owned references; the dedicated `rc-insert` pass makes
 * ownership explicit by inserting `Dup` / `Drop` style instructions which are
 * then verified by `verifyRcBalance`.
 *
 * Heap object layout (little endian):
 *   +0  strong_rc: u32
 *   +4  weak_rc:   u32
 *   +8  type_tag:  u32   (0 = string, otherwise the struct/enum type id)
 *   +12 payload:
 *     - struct fields (each aligned)
 *     - enum: variant_tag: u32 at +12, payload slots packed from +16
 *       (each slot aligned by its wasm type)
 *     - string: len: u32 at +12, cap: u32 at +16, UTF-8 bytes at +20
 */
/**
 * Absolute base offset of the string literal pool in linear memory.
 *
 * The memory below it belongs to the runtime, laid out like this:
 *
 *       32..45  stdio scratch: one iovec (32..40), the count fd_write wrote
 *               or fd_read read (40..44), and the newline byte print emits
 *               (44..45). Lives between a call into the module and the host
 *               call it makes. Both syscalls share the cells because a single
 *              -threaded module never makes them at the same time.
 *      64..1084 working area of the number formatter (see wasm/fmt_float.ts)
 *    2048..2056 raw hash-table key staging (see wasm/emit.ts)
 *      2056..2088 direct print staging: an integer's digits (at most 20 plus a
 *               sign) or a char's UTF-8 bytes, then the optional newline, so
 *               one fd_write carries the whole line (see wasm/emit.ts)
 *      2560..2568 stdin queue state: the count of bytes readLine has not
 *               consumed yet (2560) and the end-of-input flag (2564)
 *    2688..3712 stdin queue byte buffer, 1024 bytes (see wasm/emit.ts)
 *    3712..3840 free-list head table: one LIFO head word per size class,
 *               32 classes — the fine band (8-byte steps 16..56, 16-byte
 *               steps 64..128, then 160/192/224) plus powers of two 256 B ..
 *               32 MiB (see wasm/emit.ts)
 *    3840..3864 trap record: written only when a checked runtime failure
 *               (out-of-bounds access, integer division fault, call-depth
 *               overflow, failed assertion) is about to trap —
 *               layout below (see TRAP_RECORD_ADDR)
 *    3864..3876 drop-stack state: the disposal walk's stack base address
 *               (0 = never reserved), live entry count and entry capacity
 *               (see wasm/emit.ts)
 *    3876..3904 reserved for future trap-record fields
 *    3904..4096 source name: a u32 byte count, then the UTF-8 bytes of the
 *               entry source path the compiler was given (no trailing NUL).
 *               A path longer than the 188-byte capacity, or no path at all,
 *               leaves the count 0 (the memory zero-initializes, so a module
 *               that emits no segment reads the same). See TRAP_SOURCE_NAME.
 *
 * The stdio scratch and the formatter area live between a call into the module
 * and the host call it makes; the stdin queue is the one runtime area that
 * persists across calls: `readLine` fills it from WASI fd 0 and consumes it
 * line by line, so bytes arriving in one chunk stay available to later calls.
 */
export const STRING_POOL_BASE = 4096;
/**
 * Base address of the trap record, a small fixed region every host can read
 * after a wasm trap to learn what failed and where. The pending flag is the
 * kind word itself: 0 means nothing is pending, a nonzero kind means the
 * record was fully written just before the `unreachable` that trapped. The
 * word order below is written index/length/offset-first and kind last, so a
 * host that reads kind != 0 sees a complete record.
 *
 *   +0  kind:   0 = none pending, 1 = index out of bounds, 2 = out of memory,
 *               3 = integer division fault, 4 = call-depth overflow,
 *               5 = assertion failure (future kinds share the shape: one kind
 *               word, three operands, and the message pointer/length pair)
 *   +4  index:  i32 — the offending index as the bits the program computed
 *               (a negative index reads back negative through Int32); for
 *               kind 2, the allocation size that did not fit, in bytes; for
 *               kind 3, the DIVISOR's low 32 bits (i64 divisors ride their
 *               low word — a 0 divisor still reads 0); for kind 4, the depth
 *               limit the check compared against
 *   +8  length: u32 — the collection length the check compared against; for
 *               kind 3, the DIVIDEND's low 32 bits; for kind 4, the depth
 *               the counter reached when the check fired (limit + 1)
 *  +12  offset: u32 — 0-based byte offset of the failing access in the source
 *               the compiler was given (the composite source for multi-file
 *               programs); 0 = the compiler did not know the site's span
 *               (kind 2 always reads that way — allocation sites live in
 *               shared runtime helpers)
 *  +16  msgPtr: u32 — for kind 5, the absolute linear-memory address of the
 *               failed assertion's message bytes (inside the static string
 *               pool, so they stay valid after the trap); 0 for every other
 *               kind
 *  +20  msgLen: u32 — for kind 5, the message's byte length; 0 otherwise
 *
 * The record is write-on-trap: nothing resets it during a run. `main`'s
 * prologue stores kind 0 at entry, so a host that calls main again never sees
 * a stale record, and a host that inspects the record after a trap sees the
 * trap that ended that call. A host resolves the offset to a file:line:col
 * against the source it compiled (the compiler has no source text at emit
 * time, so line/col are the host's job — `offsetToLineCol` in span.ts).
 */
export const TRAP_RECORD_ADDR = 3840;
/** Record size in bytes (six u32 words: kind, index, length, offset, msgPtr, msgLen). */
export const TRAP_RECORD_SIZE = 24;
/** Trap kinds. Zero is "nothing pending"; the writer stores the kind last. */
export const TRAP_KIND_NONE = 0;
export const TRAP_KIND_INDEX_OOB = 1;
/**
 * Out of memory: the allocator's grow path filled the record just before
 * trapping. The record's `index` field carries the allocation size that did
 * not fit, in bytes; `length` and `offset` stay 0 (an allocation has no
 * source position today — the trap sites live in shared runtime helpers).
 */
export const TRAP_KIND_OOM = 2;
/**
 * Integer division fault: a plain `/` or `%` on i32/i64 (byte division
 * included, lowered as i32) was about to execute `div_s`/`rem_s` with a
 * divisor that makes the instruction trap — zero, or (for `/` only) the
 * signed-overflow pair MIN / -1. The check lives at every site the constant-
 * divisor strength reduction did not reduce away (reduced sites are provably
 * trap-free and carry no check). The record's `index` carries the divisor's
 * low 32 bits (`0` for a zero divisor, `-1` for the overflow pair), `length`
 * the dividend's low 32 bits, `offset` the division site's source offset.
 */
export const TRAP_KIND_DIV_FAULT = 3;
/**
 * Call-depth overflow: a function prologue bumped g_frame_depth past the
 * build's depth limit just before trapping. `index` carries the limit,
 * `length` the depth the counter reached (limit + 1), and `offset` the source
 * offset of the ENTRY function's declaration — the function whose prologue
 * discovered the overflow, which for runaway recursion is the recursive
 * function itself. `msgPtr`/`msgLen` stay 0.
 */
export const TRAP_KIND_DEPTH = 4;
/**
 * Assertion failure: `assert`/`debug_assert` saw a false condition (or
 * `unreachable` was reached). `index` and `length` stay 0, `offset` names the
 * builtin call site, and `msgPtr`/`msgLen` carry the absolute address and
 * byte length of the message inside the static string pool — the pool is
 * immortal, so a host may read the bytes any time after the trap.
 */
export const TRAP_KIND_ASSERT = 5;
/**
 * Extern result allocation failure: an `extern` whose result is a rich value
 * (string, Bytes, Array[byte] — see wasm/abiwrappers.ts) came back 0, the
 * one value no heap object can occupy. The host could not allocate the
 * result through the module's `rho_abi_alloc` (or chose to report failure
 * with a nullish return under the generated glue). The record carries no
 * operands: `index` and `length` stay 0, `offset` names the extern call
 * site, and `msgPtr`/`msgLen` stay 0. The zero-check lives at every call
 * site of such an extern — an i32 result of 0 is an ordinary value and
 * never checked.
 */
export const TRAP_KIND_EXTERN = 6;
/**
 * Base address of the source-name region (see the layout table above): a u32
 * byte count at TRAP_SOURCE_NAME, then that many UTF-8 bytes of the entry
 * source path. Capacity is TRAP_SOURCE_NAME_CAPACITY bytes; longer paths are
 * reported as count 0 (unknown), and so is a compile that got no path.
 */
export const TRAP_SOURCE_NAME = 3904;
export const TRAP_SOURCE_NAME_CAPACITY = 188;
export function isHeapLocal(local) {
    return local.heap;
}
/** Whether an instruction consumes (takes ownership of) the given operand. */
export function instrConsumes(instr, operand) {
    switch (instr.k) {
        case "binop":
            return operand === instr.lhs || operand === instr.rhs;
        case "unop":
            return operand === instr.src;
        case "convert":
        case "reinterpret":
            return operand === instr.src;
        case "call":
            // A borrowed receiver is only read, never taken over.
            if (instr.borrowRecv === true && operand === instr.args[0])
                return false;
            // Same for a fully-borrowed call: the callee reads every heap argument.
            if (instr.borrowArgs === true)
                return false;
            return instr.args.includes(operand);
        case "storeLocal":
            return operand === instr.src;
        case "declareLocal":
            return instr.init !== undefined && operand === instr.init;
        case "allocStruct":
            return instr.fields.some((f) => f.src === operand);
        case "allocEnum":
            return instr.payloads.some((p) => p.src === operand);
        case "allocClosure":
            return instr.captures.some((c) => c.src === operand);
        case "allocDyn":
            return operand === instr.payload;
        case "callIndirect":
            return operand === instr.callee || instr.args.includes(operand);
        case "return":
            return instr.src !== undefined && operand === instr.src;
        case "if":
            return operand === instr.cond;
        case "while":
            return operand === instr.cond;
        default:
            return false;
    }
}
//# sourceMappingURL=ir.js.map