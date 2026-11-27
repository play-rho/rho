// checktest_wr5w.c — the while-guard white-box family (the wr5
// file-size carve): the check-free seats (while_guard, while_signed,
// while_snapshot) with their fuzz twins and RNG statics, moved
// VERBATIM from checktest_wr5.c; the shared harness (sh/write_file)
// rides checktest_i.h with definitions in checktest_wr5.c —
// interp_i.h's own cross-TU pattern.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "rho.h"
#include "selftest.h"
#include "checktest_i.h"

void while_guard_check_free(void) {
    static char dbuf[] = "/tmp/wr5c2checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256], p3[256], p4[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    // the canonical shape: access, then the increment
    write_file(p1,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    // the write comes FIRST: the access may see i == len — the
    // check stays (compiled only, never run)
    write_file(p2,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    i += 1;\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    // the access inside an if branch: still before the increment
    write_file(p3,
        "fn sum(xs: []i32, take: bool) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    if take {\n"
        "      t += xs[i];\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v, true));\n"
        "  return 0;\n"
        "}\n");
    // a shadowing let stops the name from naming the guarded
    // binding — the check stays (compiled only, never run)
    write_file(p4,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    let i: usize = 0;\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    // W.R5 cut 3 flipped this row's expectation once (the signed
    // idiom with the canonical shape PROVED via the sign
    // induction); N1.0 slice 10 flipped it again (the demand for
    // usize exactly); W.R19 C1 flips it back — the index site
    // accepts any integer width with a checked conversion, the
    // conversion guard owning the negative induction at runtime
    char p5[256];
    snprintf(p5, sizeof p5, "%s/e.rho", dbuf);
    write_file(p5,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) as i32 {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    // p1/p3: no bounds-check message in the module (the guard
    // proved every access — the only index in each program)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s >/dev/null 2>&1", p1);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/c.wasm >/dev/null 2>&1", p3, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/c.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    // p2/p4/p5: the check stays
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/b.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/d.wasm >/dev/null 2>&1", p4, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/d.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    // p5: the signed idiom COMPILES again — W.R19 C1 re-opened the
    // index site to any integer width with a checked conversion
    // (the N1.0 slice-10 refusal is superseded; the sign
    // induction's safety rides the conversion and bounds guards)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/e.wasm >/dev/null 2>&1", p5, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
}

// W.R5 cut 3, slice-10 migrated: the signed idiom itself no
// longer compiles (the index site demands usize), so this is
// now the guard law's ORDER-rule matrix over the retyped
// shapes — the access is check-free exactly when no write to i
// or shadow of the names falls between the guard and it in
// statement order; the negative-init shape is the refusal pin
// (compiled only, never run)
void while_signed_check_free(void) {
    static char dbuf[] = "/tmp/wr5c3checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    // the free family: pre-loop const reset + if-branch access
    // (pre-loop writes never defeat the guard — it re-proves)
    char p1[256], p2[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    write_file(p1,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  i = 2;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p2,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    if t == 0 {\n"
        "      t += xs[i];\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    // the shape matrix: negative init (the refusal pin — the
    // type law now subsumes the whole negative class), non-+1
    // step, nested-loop write, deferred write, body shadow,
    // accumulating pre-loop write, write-first order
    char p3[256], p4[256], p5[256], p6[256], p7[256], p8[256], p9[256];
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    snprintf(p5, sizeof p5, "%s/e.rho", dbuf);
    snprintf(p6, sizeof p6, "%s/f.rho", dbuf);
    snprintf(p7, sizeof p7, "%s/g.rho", dbuf);
    snprintf(p8, sizeof p8, "%s/h.rho", dbuf);
    snprintf(p9, sizeof p9, "%s/i.rho", dbuf);
    write_file(p3,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i = -1;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) as i32 {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p4,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    t += xs[i];\n"
        "    i = i + 2;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p5,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    while t < 3 {\n"
        "      i += 1;\n"
        "    }\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p6,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    defer i = i + 1;\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p7,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    let i: usize = 1;\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p8,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  i = i + 3;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p9,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    i += 1;\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    // p1/p2: check-free (the guard held through the retyped
    // shapes; pre-loop writes never defeat it)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p1);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/b.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    // p3: the negative-init idiom COMPILES since W.R19 C1 re-opened
    // the index site to any integer width — and the wild negative
    // induction traps at the runtime conversion guard (the sign
    // class the slice-10 type law once policed now rides the
    // value-based guard)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/c.wasm >/dev/null 2>&1", p3, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p3);
    t_eq_i64((i64)sh(cmd), 101);
    // p4/p6/p8: FREE under the guard law — the +2 step, the
    // defer, and the pre-loop write all land AFTER the access
    // (the order rule; the sign induction's stricter write
    // discipline retired with the idiom)
    static const char *frees[] = { "d", "f", "h" };
    for (usize i = 0; i < sizeof frees / sizeof frees[0]; i++) {
        char src[256], out[256];
        snprintf(src, sizeof src, "%s/%s.rho", dbuf, frees[i]);
        snprintf(out, sizeof out, "%s/%s.wasm", dbuf, frees[i]);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1", src, out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 1);
    }
    // p5/p7/p9: the check stays — a nested-loop write, a body
    // shadow, or a write-first order falls between the guard
    // and the access
    static const char *keeps[] = { "e", "g", "i" };
    for (usize i = 0; i < sizeof keeps / sizeof keeps[0]; i++) {
        char src[256], out[256];
        snprintf(src, sizeof src, "%s/%s.rho", dbuf, keeps[i]);
        snprintf(out, sizeof out, "%s/%s.wasm", dbuf, keeps[i]);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1", src, out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 0);
    }
}

// W.R5 cut 2's dedicated fuzz row: random guard-loop programs,
// each built as a TWIN — `while i < len(s)` vs `while i < len(s)
// + 0`. The +0 form is semantically identical but defeats the
// syntactic guard matcher, so its build keeps every bounds
// check. Running both twins through the interpreter, stdout and
// exit must match: an unsound elimination would let one twin
// run past an access the other traps on. (Bodies always end
// with `i += 1` so every loop terminates; early writes and
// nested guards supply the trap-shaped variance.)
static u64 wr5f_seed = 0x5eed20261006ULL;
static u32 wr5f_next(u32 bound) {
    wr5f_seed = wr5f_seed * 6364136223846793005ULL
                + 1442695040888963407ULL;
    return (u32)((wr5f_seed >> 33) % bound);
}

void while_guard_fuzz(void) {
    static char dbuf[] = "/tmp/wr5fuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 slen = 1 + wr5f_next(5);          // 1..5 elements
        u32 iinit = wr5f_next(slen + 2);      // sometimes == len
        char body[512];
        usize bo = 0;
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    t += s[i];\n");
        u32 nmid = wr5f_next(3);
        for (u32 m = 0; m < nmid; m++) {
            u32 shape = wr5f_next(4);
            if (shape == 0) {
                // an early write: the following access keeps its
                // check (the sound-but-unproven shape)
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    i += %u;\n    t += s[i];\n",
                                      1 + wr5f_next(2));
            } else if (shape == 1) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    if t %% 2 == 0 {\n      t += s[i];\n    }\n");
            } else if (shape == 2) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    while j < len(s) {\n"
                        "      t += s[j];\n      j += 1;\n    }\n");
            } else {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    t += s[i];\n");
            }
        }
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    i += 1;\n");
        char prog[1024], twin[1024];
        char elems[64];
        usize eo = 0;
        for (u32 e = 0; e < slen; e++)
            eo += (usize)snprintf(elems + eo, sizeof elems - eo,
                                  "%s%u", e ? ", " : "",
                                  1 + wr5f_next(9));
        snprintf(prog, sizeof prog,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let mut i: usize = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        snprintf(twin, sizeof twin,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let mut i: usize = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) + 0 {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        write_file(pa, prog);
        write_file(pb, twin);
        char cmd[1024], ca[256], cb[256];
        snprintf(ca, sizeof ca, "%s/a.out", dbuf);
        snprintf(cb, sizeof cb, "%s/b.out", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pa, ca);
        int ra = sh(cmd);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pb, cb);
        int rb = sh(cmd);
        FILE *fa = fopen(ca, "rb"), *fb = fopen(cb, "rb");
        char bufb[256];
        bool same = ra == rb;
        while (same && fa && fb) {
            usize na = fread(bufb, 1, sizeof bufb, fa);
            usize nb2 = fread(body, 1, sizeof body, fb); // reuse body
            // (na/nb2 compared below; buffer roles swapped to
            // keep this within the two scratch buffers)
            if (memcmp(bufb, body, na < nb2 ? na : nb2) != 0
                || na != nb2) {
                same = false;
                break;
            }
            if (na == 0) break;
        }
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        if (!same) {
            bad++;
            if (bad == 1)
                t_ok(false, "twin divergence at round %u "
                     "(rc %d vs %d):\n%s", round, ra, rb, prog);
        }
    }
    t_ok(bad == 0, "%u/120 twin divergences", bad);
}

// W.R5 cut 3's dedicated fuzz row: the signed idiom as semantic
// twins — `while i < len(s) as i32` vs `while i < len(s) as i32
// + 0`. The +0 form is semantically identical but the rhs is a
// binop, not the cast form, so its build keeps every bounds
// check; stdout+exit must match across both twins (an unsound
// sign induction would let one twin run past an access the
// other traps on). Bodies always end with `i += 1` so every
// loop terminates.
// wr5fs_* rides checktest_i.h (if_guard_fuzz shares it)
// wr5fs_next rides checktest_i.h (if_guard_fuzz shares it)

void while_signed_guard_fuzz(void) {
    static char dbuf[] = "/tmp/wr5sfuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 slen = 1 + wr5fs_next(5);          // 1..5 elements
        u32 iinit = wr5fs_next(slen + 2);      // sometimes == len
        char body[512];
        usize bo = 0;
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    t += s[i];\n");
        u32 nmid = wr5fs_next(3);
        for (u32 m = 0; m < nmid; m++) {
            u32 shape = wr5fs_next(4);
            if (shape == 0) {
                // an early write: the following access keeps its
                // check (the sound-but-unproven shape)
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    i += %u;\n    t += s[i];\n",
                                      1 + wr5fs_next(2));
            } else if (shape == 1) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    if t %% 2 == 0 {\n      t += s[i];\n    }\n");
            } else if (shape == 2) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    while j < len(s) {\n"
                        "      t += s[j];\n      j += 1;\n    }\n");
            } else {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    t += s[i];\n");
            }
        }
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    i += 1;\n");
        char prog[1024], twin[1024];
        char elems[64];
        usize eo = 0;
        for (u32 e = 0; e < slen; e++)
            eo += (usize)snprintf(elems + eo, sizeof elems - eo,
                                  "%s%u", e ? ", " : "",
                                  1 + wr5fs_next(9));
        snprintf(prog, sizeof prog,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let mut i = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) as i32 {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        snprintf(twin, sizeof twin,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let mut i = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) as i32 + 0 {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        write_file(pa, prog);
        write_file(pb, twin);
        char cmd[1024], ca[256], cb[256];
        snprintf(ca, sizeof ca, "%s/a.out", dbuf);
        snprintf(cb, sizeof cb, "%s/b.out", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pa, ca);
        int ra = sh(cmd);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pb, cb);
        int rb = sh(cmd);
        FILE *fa = fopen(ca, "rb"), *fb = fopen(cb, "rb");
        char bufb[256];
        bool same = ra == rb;
        while (same && fa && fb) {
            usize na = fread(bufb, 1, sizeof bufb, fa);
            usize nb2 = fread(body, 1, sizeof body, fb);
            if (memcmp(bufb, body, na < nb2 ? na : nb2) != 0
                || na != nb2) {
                same = false;
                break;
            }
            if (na == 0) break;
        }
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        if (!same) {
            bad++;
            if (bad == 1)
                t_ok(false, "twin divergence at round %u "
                     "(rc %d vs %d):\n%s", round, ra, rb, prog);
        }
    }
    t_ok(bad == 0, "%u/120 twin divergences", bad);
}

// W.R5 cut 4: the snapshot form's proof matrix — `let n =
// len(s); ... while i < n` proves exactly what the call form
// proves when nothing between the snapshot and the while rebinds
// the measured binding and the snapshot is an immutable len
// call (compiled only, never run)
void while_snapshot_check_free(void) {
    static char dbuf[] = "/tmp/wr5c4checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    // the free family: the canonical snapshot; intervening
    // harmless lets between snapshot and loop
    char p1[256], p2[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    write_file(p1,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs);\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p2,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs);\n"
        "  let mut t = 0;\n"
        "  let mut i: usize = 0;\n"
        "  while i < n {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    // the keep family: a mut snapshot, a non-len init, a base
    // shadow between snapshot and loop, a base reassign, a body
    // shadow of n before the access, write-first order
    char p3[256], p4[256], p5[256], p6[256], p7[256], p8[256];
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    snprintf(p5, sizeof p5, "%s/e.rho", dbuf);
    snprintf(p6, sizeof p6, "%s/f.rho", dbuf);
    snprintf(p7, sizeof p7, "%s/g.rho", dbuf);
    snprintf(p8, sizeof p8, "%s/h.rho", dbuf);
    write_file(p3,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let mut n = len(xs);\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p4,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs) + 0;\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p5,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs);\n"
        "  let xs = [9, 9];\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p6,
        "fn sum(v: []i32, w: []i32) -> i32 {\n"
        "  let mut s = v;\n"
        "  let n = len(s);\n"
        "  s = w;\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    t += s[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let a = [1, 2, 3];\n"
        "  let b = [7];\n"
        "  printf(\"{}\\n\", sum(a, b));\n"
        "  return 0;\n"
        "}\n");
    write_file(p7,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs);\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    let n = 9;\n"
        "    t += xs[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p8,
        "fn sum(xs: []i32) -> i32 {\n"
        "  let n = len(xs);\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    i += 1;\n"
        "    t += xs[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum(v));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p1);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/b.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    static const struct { const char *tag; } keep[] = {
        { "c" }, { "d" }, { "e" }, { "f" }, { "g" }, { "h" },
    };
    for (usize i = 0; i < sizeof keep / sizeof keep[0]; i++) {
        char src[256], out[256];
        snprintf(src, sizeof src, "%s/%s.rho", dbuf, keep[i].tag);
        snprintf(out, sizeof out, "%s/%s.wasm", dbuf, keep[i].tag);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1", src, out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 0);
    }
}

// W.R5 cut 4's dedicated fuzz row: the snapshot as semantic
// twins — `let n = len(s)` vs `let n = len(s) + 0`. The +0 form
// is semantically identical but the snapshot's init is a binop,
// not the len call form, so its build keeps every bounds check;
// stdout+exit must match across both twins. Bodies always end
// with `i += 1` so every loop terminates.
static u64 wr5ft_seed = 0x5eed20261008ULL;
static u32 wr5ft_next(u32 bound) {
    wr5ft_seed = wr5ft_seed * 6364136223846793005ULL
                 + 1442695040888963407ULL;
    return (u32)((wr5ft_seed >> 33) % bound);
}

void while_snapshot_guard_fuzz(void) {
    static char dbuf[] = "/tmp/wr5tfuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 slen = 1 + wr5ft_next(5);          // 1..5 elements
        u32 iinit = wr5ft_next(slen + 2);      // sometimes == len
        char body[512];
        usize bo = 0;
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    t += s[i];\n");
        u32 nmid = wr5ft_next(3);
        for (u32 m = 0; m < nmid; m++) {
            u32 shape = wr5ft_next(4);
            if (shape == 0) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    i += %u;\n    t += s[i];\n",
                                      1 + wr5ft_next(2));
            } else if (shape == 1) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    if t %% 2 == 0 {\n      t += s[i];\n    }\n");
            } else if (shape == 2) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    while j < len(s) {\n"
                        "      t += s[j];\n      j += 1;\n    }\n");
            } else {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                                      "    t += s[i];\n");
            }
        }
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    i += 1;\n");
        char prog[1024], twin[1024];
        char elems[64];
        usize eo = 0;
        for (u32 e = 0; e < slen; e++)
            eo += (usize)snprintf(elems + eo, sizeof elems - eo,
                                  "%s%u", e ? ", " : "",
                                  1 + wr5ft_next(9));
        snprintf(prog, sizeof prog,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let n = len(s);\n"
            "  let mut i: usize = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < n {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        snprintf(twin, sizeof twin,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let n = len(s) + 0;\n"
            "  let mut i: usize = %u;\n"
            "  let mut j: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < n {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", elems, iinit, body);
        write_file(pa, prog);
        write_file(pb, twin);
        char cmd[1024], ca[256], cb[256];
        snprintf(ca, sizeof ca, "%s/a.out", dbuf);
        snprintf(cb, sizeof cb, "%s/b.out", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pa, ca);
        int ra = sh(cmd);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pb, cb);
        int rb = sh(cmd);
        FILE *fa = fopen(ca, "rb"), *fb = fopen(cb, "rb");
        char bufb[256];
        bool same = ra == rb;
        while (same && fa && fb) {
            usize na = fread(bufb, 1, sizeof bufb, fa);
            usize nb2 = fread(body, 1, sizeof body, fb);
            if (memcmp(bufb, body, na < nb2 ? na : nb2) != 0
                || na != nb2) {
                same = false;
                break;
            }
            if (na == 0) break;
        }
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        if (!same) {
            bad++;
            if (bad == 1)
                t_ok(false, "twin divergence at round %u "
                     "(rc %d vs %d):\n%s", round, ra, rb, prog);
        }
    }
    t_ok(bad == 0, "%u/120 twin divergences", bad);
}
