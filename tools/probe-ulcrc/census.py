#!/usr/bin/env python3
# tools/probe-ulcrc/census.py — the RC probe's STATIC census: parses
# each macho's LC_SYMTAB + __TEXT __text section, decodes every BL
# word (arm64 fixed 4-byte form: bits 31..26 = 100101, imm26
# sign-extended, target = pc + imm*4 — no instruction-stream
# ambiguity on this road), and counts the caller -> kernel edges for
# the RC + runner kernel families. The static census is the exact
# per-event law the sample's time share can only corroborate: a
# switch kernel with zero bl-to-release rows executes ZERO releases
# per switch, whatever the dynamic mix; the death path's rows are
# the per-death release/free count. usage:
#   python3 -I census.py <macho> [<macho> ...]
import struct
import sys

LC_SEGMENT_64 = 0x19
LC_SYMTAB = 0x2

KERNELS = [
    "k.release", "k.retain", "k.srelease", "k.sretain",
    "k.wrelease", "k.wretain", "k.release_dead",
    "k.alloc", "k.free",
    "k.task_switch", "k.task_spawn", "k.task_yield",
    "k.task_join", "k.task_death", "k.task_count",
]


def parse(path):
    b = open(path, "rb").read()
    magic, = struct.unpack_from("<I", b, 0)
    assert magic == 0xFEEDFACF, f"{path}: not a 64-bit macho"
    ncmds, = struct.unpack_from("<I", b, 16)
    off = 32
    text_addr = text_size = text_off = None
    seg_vmaddr = None
    syms = []
    for _ in range(ncmds):
        cmd, size = struct.unpack_from("<II", b, off)
        if cmd == LC_SEGMENT_64:
            nsect, = struct.unpack_from("<I", b, off + 64)
            s_vmaddr, = struct.unpack_from("<Q", b, off + 24)
            so = off + 72
            for si in range(nsect):
                sect = b[so:so + 80]
                sname = sect[0:16].rstrip(b"\0").decode()
                segname = sect[16:32].rstrip(b"\0").decode()
                saddr, ssize = struct.unpack_from("<QQ", sect, 32)
                soff, = struct.unpack_from("<I", sect, 48)
                if segname == "__TEXT" and sname == "__text":
                    text_addr, text_size, text_off = saddr, ssize, soff
                so += 80
            if b[off + 8:off + 24].startswith(b"__TEXT\0"):
                seg_vmaddr = s_vmaddr
        elif cmd == LC_SYMTAB:
            symoff, nsyms, stroff, strsize = struct.unpack_from(
                "<IIII", b, off + 8)
            strtab = b[stroff:stroff + strsize]
            for i in range(nsyms):
                n_strx, n_type, n_sect, n_desc, n_value = struct.unpack_from(
                    "<IBBHQ", b, symoff + i * 16)
                end = strtab.find(b"\0", n_strx)
                name = strtab[n_strx:end].decode(errors="replace")
                if name and (n_type & 0x0E) == 0x0E:  # N_SECT, any extent
                    syms.append((n_value, name))
        off += size
    assert text_addr is not None, f"{path}: no __text"
    syms.sort()
    return b, text_addr, text_size, text_off, syms, seg_vmaddr


def innermost(syms, pc):
    lo, hi = 0, len(syms)
    while lo < hi:
        mid = (lo + hi) // 2
        if syms[mid][0] <= pc:
            lo = mid + 1
        else:
            hi = mid
    if lo == 0:
        return None
    a, n = syms[lo - 1]
    if lo < len(syms) and syms[lo][0] <= pc:
        return None
    return n


def census(path):
    b, text_addr, text_size, text_off, syms, seg_vmaddr = parse(path)
    kset = set(KERNELS)
    edges = {}      # caller -> {kernel: count}
    totals = {}     # kernel -> whole-text count
    for o in range(0, text_size - 3, 4):
        w, = struct.unpack_from("<I", b, text_off + o)
        if (w & 0xFC000000) != 0x94000000:
            continue
        imm = w & 0x03FFFFFF
        if imm & 0x02000000:
            imm -= 0x04000000
        tgt = text_addr + o + imm * 4
        tname = innermost(syms, tgt)
        if tname is None or tname not in kset:
            # the wrapper mints land beside the kernels — name them
            if tname is None or not tname.startswith("k.taskw$"):
                continue
        caller = innermost(syms, text_addr + o) or "?"
        key = tname if tname in kset else tname.split("$")[-2] + "$N"
        edges.setdefault(caller, {})
        edges[caller][key] = edges[caller].get(key, 0) + 1
        totals[key] = totals.get(key, 0) + 1
    return edges, totals, len(syms)


def main():
    for path in sys.argv[1:]:
        edges, totals, nsym = census(path)
        print(f"=== {path} ({nsym} symbols) ===")
        for c in sorted(edges):
            d = edges[c]
            cells = " ".join(f"{k}:{d[k]}" for k in sorted(d))
            print(f"  {c}  ->  {cells}")
        print("  whole-text bl totals: " + "  ".join(
            f"{k}={totals[k]}" for k in sorted(totals)))


if __name__ == "__main__":
    main()
