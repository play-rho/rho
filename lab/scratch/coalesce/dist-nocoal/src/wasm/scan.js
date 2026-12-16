/**
 * Opcode-aware walker over emitted Wasm function bodies.
 *
 * Used by the emitter to discover, mechanically, which runtime helpers each
 * emitted body calls: the demand-driven helper inclusion walks this call graph
 * instead of a hand-maintained one, so adding a helper or editing a body can
 * never silently desync the inclusion sets. A final validation pass re-scans
 * every included body and fails loudly when a call points at a helper that was
 * left out.
 *
 * Zero Node-only dependencies for browser compatibility.
 */
const OP_BLOCK = 0x02;
const OP_LOOP = 0x03;
const OP_IF = 0x04;
const OP_END = 0x0b;
const OP_CALL = 0x10;
const OP_CALL_INDIRECT = 0x11;
const OP_LOCAL_GET = 0x20;
const OP_LOCAL_SET = 0x21;
const OP_LOCAL_TEE = 0x22;
const OP_GLOBAL_GET = 0x23;
const OP_GLOBAL_SET = 0x24;
/** Load/store opcodes 0x28..0x3e share the two-u32 memarg immediate. */
const FIRST_MEMARG = 0x28;
const LAST_MEMARG = 0x3e;
const OP_MEMORY_SIZE = 0x3f;
const OP_MEMORY_GROW = 0x40;
const OP_I32_CONST = 0x41;
const OP_I64_CONST = 0x42;
const OP_F32_CONST = 0x43;
const OP_F64_CONST = 0x44;
/** `0xFC` prefix: bulk-memory sub-opcodes follow as a u32 immediate. */
const OP_PREFIX_0FC = 0xfc;
const SUB_MEMORY_COPY = 0x0a;
const SUB_MEMORY_FILL = 0x0b;
/** `0xFD` prefix: SIMD sub-opcodes follow as a u32 immediate. */
const OP_PREFIX_0FD = 0xfd;
function readU32(b, p) {
    let r = 0, s = 0;
    for (;;) {
        const x = b[p++];
        r |= (x & 0x7f) << s;
        if ((x & 0x80) === 0)
            break;
        s += 7;
    }
    return [r >>> 0, p];
}
/** Signed LEB128 (i32.const immediates and block types). */
function readS32(b, p) {
    let r = 0, s = 0;
    for (;;) {
        const x = b[p++];
        r |= (x & 0x7f) << s;
        s += 7;
        if ((x & 0x80) === 0) {
            if (s < 32 && (x & 0x40))
                r |= -1 << s;
            break;
        }
    }
    return [r, p];
}
/**
 * Walk one emitted body (locals declaration, then code) and return every
 * `call` target as an absolute function index. `call_indirect` targets are
 * table slots, not function indices, and are skipped. Throws when the body's
 * structure does not decode exactly to its end — the walker is a checksum of
 * the emitter's own instruction streaming.
 */
export function scanBodyCalls(body) {
    const b = body;
    let pc = 0;
    const [localGroups, afterLocals] = readU32(b, 0);
    pc = afterLocals;
    for (let g = 0; g < localGroups; g++) {
        const [, afterCount] = readU32(b, pc);
        pc = afterCount + 1; // count LEB, then one valtype byte
    }
    const calls = [];
    const end = b.length;
    while (pc < end) {
        const op = b[pc++];
        if (op === OP_BLOCK || op === OP_LOOP || op === OP_IF) {
            const [, next] = readS32(b, pc); // block type
            pc = next;
        }
        else if (op === OP_CALL) {
            const [target, next] = readU32(b, pc);
            pc = next;
            calls.push(target);
        }
        else if (op === OP_CALL_INDIRECT) {
            const [, afterType] = readU32(b, pc);
            pc = afterType + 1; // type index LEB, then table index byte
        }
        else if (op >= FIRST_MEMARG && op <= LAST_MEMARG) {
            // loads and stores: align + offset
            const [, afterAlign] = readU32(b, pc);
            const [, afterOffset] = readU32(b, afterAlign);
            pc = afterOffset;
        }
        else {
            switch (op) {
                case OP_END:
                    break;
                case OP_LOCAL_GET:
                case OP_LOCAL_SET:
                case OP_LOCAL_TEE:
                case OP_GLOBAL_GET:
                case OP_GLOBAL_SET:
                case 0x0c: // br
                case 0x0d: { // br_if
                    const [, next] = readU32(b, pc);
                    pc = next;
                    break;
                }
                case OP_MEMORY_SIZE:
                case OP_MEMORY_GROW: {
                    const [, next] = readU32(b, pc); // memory index
                    pc = next;
                    break;
                }
                case OP_I32_CONST: {
                    const [, next] = readS32(b, pc);
                    pc = next;
                    break;
                }
                case OP_I64_CONST: {
                    for (;;) {
                        const x = b[pc++];
                        if ((x & 0x80) === 0)
                            break;
                    }
                    break;
                }
                case OP_F32_CONST:
                    pc += 4;
                    break;
                case OP_F64_CONST:
                    pc += 8;
                    break;
                case OP_PREFIX_0FC: {
                    const [sub, next] = readU32(b, pc);
                    pc = next;
                    if (sub === SUB_MEMORY_COPY)
                        pc += 2; // dst + src memory indices
                    else if (sub === SUB_MEMORY_FILL)
                        pc += 1; // memory index
                    break;
                }
                case OP_PREFIX_0FD: {
                    // The SIMD space: sub-opcode u32, then the instruction's own
                    // immediates. Loads/stores take a memarg; the lane instructions
                    // (27..34) take one lane-index u32; v128.const (12) carries 16
                    // bytes; everything else the emitter writes is immediate-free.
                    const [sub, next] = readU32(b, pc);
                    pc = next;
                    if (sub === 0 || sub === 11) {
                        const [, afterAlign] = readU32(b, pc);
                        const [, afterOffset] = readU32(b, afterAlign);
                        pc = afterOffset;
                    }
                    else if (sub >= 21 && sub <= 34) {
                        const [, afterLane] = readU32(b, pc);
                        pc = afterLane;
                    }
                    else if (sub === 12) {
                        pc += 16;
                    }
                    else if (sub === 13) {
                        pc += 16; // i8x16.shuffle's lane mask
                    }
                    break;
                }
                default:
                    break; // every remaining opcode takes no immediate
            }
        }
    }
    if (pc !== end) {
        throw new Error("internal: runtime body scan did not end where the body does");
    }
    return calls;
}
//# sourceMappingURL=scan.js.map