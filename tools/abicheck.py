#!/usr/bin/env python3
"""abicheck.py — the wasm-side ABI conformance leg (W.0.2.3g,
plan §3.7's wasm cut): asserts the vtable-record law on an EMITTED
binary rather than a documentation promise.

Checks over a boot-built module:
  1. a data segment at K_VT_BASE (8192) sized 32*(1+nwalkers) —
     the records region, all-zero record 0 first;
  2. every record i>0 carries i in its drop seat (word 2) — the
     walker table index the old header word held;
  3. every later data segment (the string pool) starts at or past
     the records' end — the pool shifted law.

Usage: tools/abicheck.py prog.wasm [nwalkers]
Exits 1 with a named failure; prints the record count on success.
"""

import sys

K_VT_BASE = 8192
K_VT_REC = 32


def uleb(d, i):
    r = s = 0
    while True:
        b = d[i]
        i += 1
        r |= (b & 127) << s
        if not (b & 128):
            return r, i
        s += 7


def main() -> int:
    if len(sys.argv) < 2:
        print("abicheck: usage: abicheck.py prog.wasm [nwalkers]")
        return 1
    d = open(sys.argv[1], "rb").read()
    i = 8
    segs = []
    while i < len(d):
        sid = d[i]
        i += 1
        size, i = uleb(d, i)
        if sid == 11:
            body = d[i:i + size]
            j = 0
            n, j = uleb(body, j)
            for _ in range(n):
                flag, j = uleb(body, j)
                assert body[j] == 0x41, "not an i32.const offset"
                j += 1
                off, j = uleb(body, j)   # offsets here are small positives
                assert body[j] == 0x0B, "init expr not ended"
                j += 1
                ln, j = uleb(body, j)
                segs.append((off, body[j:j + ln]))
                j += ln
            break
        i += size
    if not segs:
        print("abicheck FAIL: no data section")
        return 1
    recs = [s for s in segs if s[0] == K_VT_BASE]
    if not recs:
        print("abicheck FAIL: no vtable records segment at 8192")
        return 1
    rbytes = recs[0][1]
    if len(rbytes) % K_VT_REC != 0:
        print("abicheck FAIL: records region not a multiple of 32")
        return 1
    nrec = len(rbytes) // K_VT_REC
    if nrec < 1:
        print("abicheck FAIL: no records at all")
        return 1
    # record 0 is the all-zero record
    if any(rbytes[0:K_VT_REC]):
        print("abicheck FAIL: record 0 is not the zero record")
        return 1
    # record i's drop seat (word 2) is i
    for r in range(1, nrec):
        at = r * K_VT_REC + 8
        got = (rbytes[at] | rbytes[at + 1] << 8
               | rbytes[at + 2] << 16 | rbytes[at + 3] << 24)
        if got != r:
            print(f"abicheck FAIL: record {r} drop seat holds {got}")
            return 1
    # the pool segments start past the records
    end = K_VT_BASE + len(rbytes)
    for off, _ in segs:
        if off != K_VT_BASE and off < end and off != 0:
            print(f"abicheck FAIL: data segment at {off} overlaps records")
            return 1
    if len(sys.argv) > 2 and int(sys.argv[2]) + 1 != nrec:
        print(f"abicheck FAIL: want {int(sys.argv[2]) + 1} records, got {nrec}")
        return 1
    print(f"abicheck: {nrec} records, drop seats hold their ids, pool past "
          f"{end}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
