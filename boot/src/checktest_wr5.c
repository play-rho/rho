// checktest_wr5.c — the checker's file-fixture white-box family,
// cut from checktest.c at a pure seam (the file-size law's staged
// repayment): the W.R5 guard passes (for-access, while/signed/
// snapshot guards, if-guards, const-width, comptime-width), the
// W.3/W.R4 frame-slot + cmp-steps rows, pattern-shadow, and the
// shared sh()/write_file()/next() harness. Bodies VERBATIM; the
// sixteen roster seats lost static and ride selftest.h's split
// block (the check_suite table in checktest.c names them).
#include "selftest.h"
#include "check.h"
#include "check_i.h"
#include "mods.h"
#include "diag.h"
#include <unistd.h>
#include <stdio.h>

static int sh(const char *cmd) {
    int rc = system(cmd);
    if (rc == -1) return -1;
    return rc / 256;
}

// W.R5: the for desugar's own access carries its proof — the
// module bytes carry no 'index out of bounds' message; a MANUAL
// index keeps its check (the unproven-access law)
static void write_file(const char *path, const char *txt) {
    FILE *f = fopen(path, "w");
    if (!f) return;
    fputs(txt, f);
    fclose(f);
}

void for_access_check_free(void) {
    static char dbuf[] = "/tmp/wr5checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    write_file(p1,
        "fn sum2(xs: []i32) -> i32 {\n"
        "  let mut t = 0;\n"
        "  for x in xs {\n"
        "    t += x;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", sum2(v));\n"
        "  return 0;\n"
        "}\n");
    write_file(p2,
        "fn at(xs: []i32, i: usize) -> i32 {\n"
        "  return xs[i];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [1, 2, 3];\n"
        "  printf(\"{}\\n\", at(v, 1));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    // grep exit 1 = the message is absent (the check is gone)
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    // grep exit 0 = the message is present (the check stays)
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/b.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
}

// W.R4 T2: the eq/hash walkers ride the cmp_demand registry — a
// struct nobody compares or hashes emits NO step fns; a compared
// one emits its pair (built with -g so the names ride the module)
void cmp_steps_on_demand(void) {
    static char dbuf[] = "/tmp/wr4t2checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256], p3[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    write_file(p1,
        "struct S { name: string, n: i32 }\n"
        "fn main() -> i32 {\n"
        "  let a = S { name: \"x\", n: 1 };\n"
        "  printf(\"{}\\n\", a.n);\n"
        "  return 0;\n"
        "}\n");
    write_file(p2,
        "struct S { name: string, n: i32 }\n"
        "fn main() -> i32 {\n"
        "  let a = S { name: \"x\", n: 1 };\n"
        "  let b = S { name: \"y\", n: 2 };\n"
        "  if a == b { printf(\"eq {}\\n\", a.n); }\n"
        "  printf(\"{}\\n\", a.n);\n"
        "  return 0;\n"
        "}\n");
    write_file(p3,
        "struct S { name: string, n: i32 }\n"
        "fn main() -> i32 {\n"
        "  let a = S { name: \"x\", n: 1 };\n"
        "  printf(\"{}\\n\", a.hash() as i64);\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -g -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    // the never-used struct's walkers are absent (demand is empty)
    snprintf(cmd, sizeof cmd, "grep -q 'k.cmp.S' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd, "grep -q 'k.hash.S' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    // a compared struct emits its eq step
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -g -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'k.cmp.S' %s/b.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    // a hashed struct emits its hash step
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -g -o %s/c.wasm >/dev/null 2>&1", p3, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'k.hash.S' %s/c.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
}

// W.R5 cut 2: a `while i < len(s)` guard proves `s[i]` for the
// prefix of the body before any write to i or rebinding of s —
// the module bytes carry no bounds-check message there; a write
// BEFORE the access, or a shadowing let, keeps the check (the
// unproven-access law)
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
    // induction); N1.0 slice 10 ends the story: the signed idiom
    // no longer COMPILES — the index site demands usize exactly,
    // so the type law now subsumes the sign induction (the
    // refusal text is the row's own pin)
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
    // p5: the signed idiom is REFUSED (slice 10's window — the
    // build itself must fail with the index law's text)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/e.wasm >/dev/null 2>&1", p5, dbuf);
    t_eq_i64((i64)sh(cmd), 1);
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
    // p3: the negative-init idiom is REFUSED (slice 10 — the
    // type law subsumes the negative class the sign induction
    // once policed)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/c.wasm >/dev/null 2>&1", p3, dbuf);
    t_eq_i64((i64)sh(cmd), 1);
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
static u64 wr5fs_seed = 0x5eed20261007ULL;
static u32 wr5fs_next(u32 bound) {
    wr5fs_seed = wr5fs_seed * 6364136223846793005ULL
                 + 1442695040888963407ULL;
    return (u32)((wr5fs_seed >> 33) % bound);
}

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

// W.R5 cut 5: the if-guard form — `if i < len(t) [as i32]`
// proves t[i] in its remaining conjuncts and its then-branch.
// The usize call form proves everywhere (the type is the sign
// proof); the signed cast form rides a validated sign induction
// of an enclosing while — and the sign source is now ANY
// lhs-signed strict `<` guard (the method form included:
// entering the body pins i <= MAX-1 whatever the rhs evaluates
// to). Every shape without a sign source, with an
// induction-breaking write, or with a poisoning write before the
// access keeps its check.
void if_guard_check_free(void) {
    static char dbuf[] = "/tmp/wr5c5checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256], p3[256], p4[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    // the corpus shape: a usize if-guard inside a bound while
    // (the type is the sign proof — no induction rides)
    write_file(p1,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", get(v, 3));\n"
        "  return 0;\n"
        "}\n");
    // the conjunct form: the first conjunct proves the rest of
    // the condition and the then-branch
    write_file(p2,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) && ps[i] == 20 {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", get(v, 3));\n"
        "  return 0;\n"
        "}\n");
    // the usize direct form: no induction, the type is the proof
    write_file(p3,
        "fn get(ps: []i32) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  if i < len(ps) {\n"
        "    t += ps[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v));\n"
        "  return 0;\n"
        "}\n");
    // the else-if chain: each guard tests its own
    write_file(p4,
        "fn get(ps: []i32, n: usize, f: bool) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if f {\n"
        "      t += 1;\n"
        "    } else if i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", get(v, 3, false));\n"
        "  return 0;\n"
        "}\n");
    // the free tails (slice 10): a PARAM index (no anchor let —
    // the type is the proof), a region write before the while,
    // a +2 step after the access, and a nested-loop write BEFORE
    // the if — none defeat the one-shot guard; the keep family:
    // a +1 write inside the then-branch before the access, a
    // base rebind inside the then-branch, the guard as the
    // SECOND conjunct, and an else-branch access (the else
    // proves nothing)
    char q1[256], q2[256], q3[256], q4[256], q5[256], q6[256],
         q7[256], q8[256];
    snprintf(q1, sizeof q1, "%s/e.rho", dbuf);
    snprintf(q2, sizeof q2, "%s/f.rho", dbuf);
    snprintf(q3, sizeof q3, "%s/g.rho", dbuf);
    snprintf(q4, sizeof q4, "%s/h.rho", dbuf);
    snprintf(q5, sizeof q5, "%s/i.rho", dbuf);
    snprintf(q6, sizeof q6, "%s/j.rho", dbuf);
    snprintf(q7, sizeof q7, "%s/k.rho", dbuf);
    snprintf(q8, sizeof q8, "%s/l.rho", dbuf);
    write_file(q1,
        "fn get(ps: []i32, i: usize) -> i32 {\n"
        "  let mut t = 0;\n"
        "  if i < len(ps) {\n"
        "    t += ps[i];\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 0));\n"
        "  return 0;\n"
        "}\n");
    write_file(q2,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  i = i + 1;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1));\n"
        "  return 0;\n"
        "}\n");
    write_file(q3,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 2;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", get(v, 3));\n"
        "  return 0;\n"
        "}\n");
    write_file(q4,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      i += 1;\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1));\n"
        "  return 0;\n"
        "}\n");
    write_file(q5,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      let ps = [9, 9, 9, 9, 9];\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1));\n"
        "  return 0;\n"
        "}\n");
    write_file(q6,
        "fn get(ps: []i32, n: usize, f: bool) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if f && i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1, true));\n"
        "  return 0;\n"
        "}\n");
    write_file(q7,
        "fn get(ps: []i32, n: usize, m: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    let mut j: usize = 0;\n"
        "    while j < m {\n"
        "      i = i + 1;\n"
        "      j = j + 1;\n"
        "    }\n"
        "    if i < len(ps) {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1, 1));\n"
        "  return 0;\n"
        "}\n");
    write_file(q8,
        "fn get(ps: []i32, n: usize) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < n {\n"
        "    if i < len(ps) {\n"
        "      t += 1;\n"
        "    } else {\n"
        "      t += ps[i];\n"
        "    }\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10];\n"
        "  printf(\"{}\\n\", get(v, 1));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    // p1..p4, q1/q2/q3/q7: no bounds-check message (the guard
    // proved every access — each program's only index; slice 10
    // moved the param, region-write, +2-step, and nested-write
    // shapes HERE from the keep family: none of them falls
    // between a guard and its access)
    const char *frees[] = { p1, p2, p3, p4, q1, q2, q3, q7 };
    for (usize i = 0; i < 8; i++) {
        char out[256];
        snprintf(out, sizeof out, "%s/f%zu.wasm", dbuf, i);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1",
                 frees[i], out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 1);
    }
    // the free programs still RUN right (60 / 20 / 10 / 61)
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p1);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p2);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p3);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "./build/rho run %s >/dev/null 2>&1", p4);
    t_eq_i64((i64)sh(cmd), 0);
    // q4/q5/q6/q8: the check stays (compiled only, never run) —
    // a write, a base rebind, a second-conjunct guard, or an
    // else-branch access defeats the proof
    const char *keeps[] = { q4, q5, q6, q8 };
    for (usize i = 0; i < 4; i++) {
        char out[256];
        snprintf(out, sizeof out, "%s/k%zu.wasm", dbuf, i);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1",
                 keeps[i], out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 0);
    }
}

// W.R5 cut 5's dedicated fuzz row (slice-10 migrated to the
// usize forms): 120 random if-guard programs built as semantic
// twins — `if i < len(p)` (the matcher proves the guarded
// access) vs `if i < len(p) + 0` (the binop rhs defeats the
// matcher, every check stays). p is often SHORTER than s, so
// the if-guard genuinely guards; an unsound elimination
// diverges (stdout+exit must match).
void if_guard_fuzz(void) {
    static char dbuf[] = "/tmp/wr5c5fuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 slen = 1 + wr5fs_next(5);          // s: 1..5 elements
        u32 plen = 1 + wr5fs_next(4);          // p: 1..4 (often < s)
        char body[512], tbody[640];
        usize bo = 0;
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    if i < len(p) {\n"
                              "      t += p[i];\n"
                              "    }\n");
        u32 nmid = wr5fs_next(3);
        for (u32 m = 0; m < nmid; m++) {
            u32 shape = wr5fs_next(3);
            if (shape == 0) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    if t %% 2 == 0 {\n"
                        "      if i < len(p) {\n"
                        "        t += p[i];\n"
                        "      }\n"
                        "    }\n");
            } else if (shape == 1) {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    t += s[i];\n");
            } else {
                bo += (usize)snprintf(body + bo, sizeof body - bo,
                        "    if i < len(p) && p[i] %% 2 == 0 {\n"
                        "      t += 1;\n"
                        "    }\n");
            }
        }
        bo += (usize)snprintf(body + bo, sizeof body - bo,
                              "    i += 1;\n");
        // the twin body: every `len(p)` gains ` + 0` (the binop
        // rhs defeats the syntactic matcher — its build keeps
        // every check)
        {
            const char *src = body;
            usize ti = 0;
            while (*src && ti < sizeof tbody - 8) {
                if (strncmp(src, "len(p)", sizeof "len(p)" - 1) == 0) {
                    usize n = (usize)snprintf(tbody + ti,
                                              sizeof tbody - ti,
                                              "len(p) + 0");
                    ti += n;
                    src += sizeof "len(p)" - 1;
                } else {
                    tbody[ti++] = *src++;
                }
            }
            tbody[ti] = 0;
        }
        char selem[64], pelem[64];
        usize so = 0, po = 0;
        for (u32 e = 0; e < slen; e++)
            so += (usize)snprintf(selem + so, sizeof selem - so,
                                  "%s%u", e ? ", " : "",
                                  1 + wr5fs_next(9));
        for (u32 e = 0; e < plen; e++)
            po += (usize)snprintf(pelem + po, sizeof pelem - po,
                                  "%s%u", e ? ", " : "",
                                  1 + wr5fs_next(9));
        char prog[1200], twin[1320];
        snprintf(prog, sizeof prog,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let p = [%s];\n"
            "  let mut i: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", selem, pelem, body);
        snprintf(twin, sizeof twin,
            "fn main() -> i32 {\n"
            "  let s = [%s];\n"
            "  let p = [%s];\n"
            "  let mut i: usize = 0;\n"
            "  let mut t = 0;\n"
            "  while i < len(s) {\n"
            "%s"
            "  }\n"
            "  printf(\"{} {}\\n\", i as i32, t);\n"
            "  return 0;\n"
            "}\n", selem, pelem, tbody);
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

// defect 86: match-arm patterns BIND — a pattern binding a tracked
// name shadows it inside the arm, and the name-based W.R5 marker
// proved the SHADOW's accesses (a forged proof: the probe read
// garbage silently where the unshadowed twin trapped). Every walk
// now respects the bind: the mark walk poisons the bound name, the
// sign and snapshot scans refuse outright. A pattern binding a
// DIFFERENT name still proves the counter's accesses (precise,
// not blanket).
void pattern_shadow_keeps_check(void) {
    static char dbuf[] = "/tmp/d86checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256], p3[256], p4[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    // the shadow row (cut 2 form): the arm binds `i` — xs[i] in
    // the arm names the PAYLOAD (999), not the counter
    write_file(p1,
        "fn sum(xs: []i32, o: Option[usize]) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    match o {\n"
        "      Option.Some(i) => { t += xs[i]; },\n"
        "      Option.None => { t += 1; },\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", sum(v, Option.Some(999)));\n"
        "  return 0;\n"
        "}\n");
    // the shadow row (cut 3 form): the signed idiom no longer
    // compiles (slice 10) — the sign scan's refusal case is
    // subsumed by the index law itself; the row pins the
    // refusal
    write_file(p2,
        "fn sum(xs: []i32, o: Option[i32]) -> i32 {\n"
        "  let mut i = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) as i32 {\n"
        "    match o {\n"
        "      Option.Some(i) => { t += xs[i]; },\n"
        "      Option.None => { t += 1; },\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", sum(v, Option.Some(999)));\n"
        "  return 0;\n"
        "}\n");
    // the precision row: the arm binds k — xs[i] in the arm still
    // names the counter and still proves
    write_file(p3,
        "fn sum(xs: []i32, o: Option[usize]) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    match o {\n"
        "      Option.Some(k) => { t += xs[i]; },\n"
        "      Option.None => { t += 1; },\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", sum(v, Option.Some(9)));\n"
        "  return 0;\n"
        "}\n");
    // the or-pattern row: both alternatives bind the tracked name —
    // the PAT_OR recursion walks the same poison path (struct
    // patterns ride a later wave; when they land the field
    // subpatterns join here)
    write_file(p4,
        "enum E { A(usize), B(usize), N }\n"
        "fn sum(xs: []i32, e: E) -> i32 {\n"
        "  let mut i: usize = 0;\n"
        "  let mut t = 0;\n"
        "  while i < len(xs) {\n"
        "    match e {\n"
        "      E.A(i) | E.B(i) => { t += xs[i]; },\n"
        "      E.N => { t += 1; },\n"
        "    }\n"
        "    i += 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  printf(\"{}\\n\", sum(v, E.A(999)));\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    // p1: the check stays and the run traps (the unfixed compiler
    // printed garbage and exited 0)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/a.wasm >/dev/null 2>&1", p1, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/a.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s >/dev/null 2>&1", p1);
    t_eq_i64((i64)sh(cmd), 101);
    // p2: the signed form is REFUSED (slice 10 — the sign
    // scan's whole case load moved to the type law)
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/b.wasm >/dev/null 2>&1", p2, dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    // p3: precise — the counter's access still proves
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/c.wasm >/dev/null 2>&1", p3, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/c.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 1);
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s >/dev/null 2>&1", p3);
    t_eq_i64((i64)sh(cmd), 0);
    // p4: the or-pattern binds the name in both alternatives —
    // check stays and the run traps
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s -o %s/d.wasm >/dev/null 2>&1", p4, dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s/d.wasm", dbuf);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s >/dev/null 2>&1", p4);
    t_eq_i64((i64)sh(cmd), 101);
}

// W.R5 cut 6: the const-width window. A binding whose value has
// a checker-known length — make(T, N-literal, fill), a slice
// literal, a string literal — proves every CONSTANT-index
// access x[C] with C < N for as long as the name points at that
// value; only a let/assign/pattern-bind rebinds the name
// (defect 86's law), and unproven shapes keep the check.
void const_width_check_free(void) {
    static char dbuf[] = "/tmp/wr5c6checkXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char p1[256], p2[256], p3[256], p4[256];
    char p5[256], p6[256], p7[256];
    snprintf(p1, sizeof p1, "%s/a.rho", dbuf);
    snprintf(p2, sizeof p2, "%s/b.rho", dbuf);
    snprintf(p3, sizeof p3, "%s/c.rho", dbuf);
    snprintf(p4, sizeof p4, "%s/d.rho", dbuf);
    snprintf(p5, sizeof p5, "%s/e.rho", dbuf);
    snprintf(p6, sizeof p6, "%s/f.rho", dbuf);
    snprintf(p7, sizeof p7, "%s/g.rho", dbuf);
    // the make window: a load at the last valid index
    write_file(p1,
        "fn probe() -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  return buf[3];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // a slice literal's window
    write_file(p2,
        "fn probe() -> i32 {\n"
        "  let v = [10, 20, 30];\n"
        "  return v[2];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // a string literal's window (byte access)
    write_file(p3,
        "fn probe() -> i32 {\n"
        "  let s = \"abc\";\n"
        "  return s[1] as i32;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // the store side: a constant-index STORE drops its check too
    write_file(p4,
        "fn probe() -> i32 {\n"
        "  let mut buf = make([]i32, 4, 7);\n"
        "  buf[2] = 5;\n"
        "  return buf[2];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // intervening harmless lets keep the window open
    write_file(p5,
        "fn probe() -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  let harm = 3;\n"
        "  let harm2 = harm + 1;\n"
        "  return buf[1] + harm2;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // accesses inside nested ifs and whiles still prove
    write_file(p6,
        "fn probe() -> i32 {\n"
        "  let v = [1, 2];\n"
        "  let mut t = 0;\n"
        "  if t == 0 {\n"
        "    t += v[1];\n"
        "  }\n"
        "  let mut i = 0;\n"
        "  while i < 1 {\n"
        "    t += v[0];\n"
        "    i = i + 1;\n"
        "  }\n"
        "  return t;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    // a content write never rebinds the name
    write_file(p7,
        "fn probe() -> i32 {\n"
        "  let mut buf = make([]i32, 4, 7);\n"
        "  buf[0] = 9;\n"
        "  return buf[1];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    char cmd[1024];
    // the frees: no bounds-check message pooled in the module
    const char *frees[] = { p1, p2, p3, p4, p5, p6, p7 };
    for (usize i = 0; i < 7; i++) {
        char out[256];
        snprintf(out, sizeof out, "%s/f%zu.wasm", dbuf, i);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1",
                 frees[i], out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 1);
    }
    // the free programs still run right (7 / 30 / 98 / 5 / 11 / 3 / 7)
    for (usize i = 0; i < 7; i++) {
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >/dev/null 2>&1", frees[i]);
        t_eq_i64((i64)sh(cmd), 0);
    }
    // the keep family: index == width, a rebind by assign, a
    // nested-block shadow, a variable index, a dynamic count, a
    // param access, and a match-arm pattern binding the tracked
    // name (defect 86's law — the arm's SHORTER value would trap
    // if the outer window forged a proof)
    char q1[256], q2[256], q3[256], q4[256];
    char q5[256], q6[256], q7[256];
    snprintf(q1, sizeof q1, "%s/h.rho", dbuf);
    snprintf(q2, sizeof q2, "%s/i.rho", dbuf);
    snprintf(q3, sizeof q3, "%s/j.rho", dbuf);
    snprintf(q4, sizeof q4, "%s/k.rho", dbuf);
    snprintf(q5, sizeof q5, "%s/l.rho", dbuf);
    snprintf(q6, sizeof q6, "%s/m.rho", dbuf);
    snprintf(q7, sizeof q7, "%s/n.rho", dbuf);
    write_file(q1,
        "fn probe() -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  return buf[4];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    write_file(q2,
        "fn probe() -> i32 {\n"
        "  let mut buf = make([]i32, 4, 7);\n"
        "  buf = make([]i32, 1, 7);\n"
        "  return buf[2];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    write_file(q3,
        "fn probe(n: i32) -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  let mut t = 0;\n"
        "  if n > 0 {\n"
        "    let buf = make([]i32, 1, 7);\n"
        "    t += buf[2];\n"
        "  }\n"
        "  return t + buf[0];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe(4));\n"
        "  return 0;\n"
        "}\n");
    write_file(q4,
        "fn probe() -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  let i: usize = 2;\n"
        "  return buf[i];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    write_file(q5,
        "fn probe(n: i32) -> i32 {\n"
        "  let buf = make([]i32, n, 7);\n"
        "  return buf[0];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe(4));\n"
        "  return 0;\n"
        "}\n");
    write_file(q6,
        "fn g(v: []i32) -> i32 {\n"
        "  return v[0];\n"
        "}\n"
        "fn probe() -> i32 {\n"
        "  return g([11]);\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    write_file(q7,
        "fn probe(n: i32) -> i32 {\n"
        "  let buf = make([]i32, 4, 7);\n"
        "  match Option.Some([9]) {\n"
        "    Option.Some(buf) => {\n"
        "      return buf[2];\n"
        "    },\n"
        "    Option.None => {\n"
        "      return 0;\n"
        "    },\n"
        "  }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe(4));\n"
        "  return 0;\n"
        "}\n");
    // edge frees: an ESCAPED string literal's window rides the
    // COOKED length (a\nbc = 4 bytes, index 3 = 'c'), and a
    // width-1 slice literal proves its only index
    char r1[256], r2[256];
    snprintf(r1, sizeof r1, "%s/o.rho", dbuf);
    snprintf(r2, sizeof r2, "%s/p.rho", dbuf);
    write_file(r1,
        "fn probe() -> i32 {\n"
        "  let s = \"a\\nbc\";\n"
        "  return s[3] as i32;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  return probe();\n"
        "}\n");
    write_file(r2,
        "fn probe() -> i32 {\n"
        "  let v = [42];\n"
        "  return v[0];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  return probe();\n"
        "}\n");
    const char *frees2[] = { r1, r2 };
    for (usize i = 0; i < 2; i++) {
        char out[256];
        snprintf(out, sizeof out, "%s/g%zu.wasm", dbuf, i);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1",
                 frees2[i], out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 1);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >/dev/null 2>&1", frees2[i]);
        t_eq_i64((i64)sh(cmd), (i64)(int[]){99, 42}[i]);
    }
    // edge keep: a width-0 make never proves an access (its [0]
    // keeps the check and genuinely traps)
    char r3[256];
    snprintf(r3, sizeof r3, "%s/q.rho", dbuf);
    write_file(r3,
        "fn probe() -> i32 {\n"
        "  let buf = make([]i32, 0, 7);\n"
        "  return buf[0];\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}\\n\", probe());\n"
        "  return 0;\n"
        "}\n");
    {
        char out[256];
        snprintf(out, sizeof out, "%s/kq.wasm", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1", r3, out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >/dev/null 2>&1", r3);
        t_eq_i64((i64)sh(cmd), 101);
    }
    const char *keeps[] = { q1, q2, q3, q4, q5, q6, q7 };
    for (usize i = 0; i < 7; i++) {
        char out[256];
        snprintf(out, sizeof out, "%s/k%zu.wasm", dbuf, i);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s >/dev/null 2>&1",
                 keeps[i], out);
        t_eq_i64((i64)sh(cmd), 0);
        snprintf(cmd, sizeof cmd, "grep -q 'index out of bounds' %s", out);
        t_eq_i64((i64)sh(cmd), 0);
    }
    // the pattern-shadow keep genuinely traps at runtime (the
    // arm's value has width 1; the access at 2 must check)
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s >/dev/null 2>&1", q7);
    t_eq_i64((i64)sh(cmd), 101);
}

// W.R5 cut 6's dedicated fuzz row: random const-window programs
// built as semantic twins — `make([]i32, W, F)` (the literal
// count opens the window) vs `make([]i32, W + 0, F)` (the binop
// count defeats the matcher, every check stays). The probe
// index is sometimes OUT of bounds, so an unsound window that
// proved a C >= W access would run one twin past the trap the
// other still takes; stdout+exit must match.
static u64 wr5c6_seed = 0xc0ffee20261006ULL;
static u32 wr5c6_next(u32 bound) {
    wr5c6_seed = wr5c6_seed * 6364136223846793005ULL
                 + 1442695040888963407ULL;
    return (u32)((wr5c6_seed >> 33) % bound);
}

void const_width_fuzz(void) {
    static char dbuf[] = "/tmp/wr5c6fuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 width = 1 + wr5c6_next(5);          // 1..5 elements
        u32 idx = wr5c6_next(width + 2);        // sometimes >= width
        u32 fill = 1 + wr5c6_next(9);
        char mid[512];
        usize mo = 0;
        u32 nmid = wr5c6_next(3);
        for (u32 m = 0; m < nmid; m++) {
            u32 shape = wr5c6_next(4);
            if (shape == 0) {
                // a variable-index read: never provable, keeps
                // its check in both twins
                mo += (usize)snprintf(mid + mo, sizeof mid - mo,
                        "  let r = %u;\n  t += buf[r - 1];\n",
                        1 + wr5c6_next(width));
            } else if (shape == 1) {
                // a content write: never rebinds the name
                mo += (usize)snprintf(mid + mo, sizeof mid - mo,
                        "  buf[%u] = %u;\n",
                        wr5c6_next(width), 1 + wr5c6_next(9));
            } else if (shape == 2) {
                // a harmless intervening let keeps the window
                mo += (usize)snprintf(mid + mo, sizeof mid - mo,
                        "  let harm = %u;\n  t += harm;\n",
                        wr5c6_next(9));
            } else {
                // a REBIND closes the window: every access
                // after it keeps its check in both twins
                mo += (usize)snprintf(mid + mo, sizeof mid - mo,
                        "  buf = make([]i32, 1, %u);\n", fill);
            }
        }
        // the binding must be mut when any statement rebinds it
        // (a rebind) or stores through it (a content write —
        // rho stores require a mut binding)
        bool mutbuf = strstr(mid, "buf = ") != NULL
                      || strstr(mid, "buf[") != NULL;
        char prog[1024], twin[1024];
        snprintf(prog, sizeof prog,
            "fn main() -> i32 {\n"
            "  let %sbuf = make([]i32, %u, %u);\n"
            "  let mut t = 0;\n"
            "%s"
            "  t += buf[%u];\n"
            "  printf(\"{}\\n\", t);\n"
            "  return 0;\n"
            "}\n", mutbuf ? "mut " : "", width, fill, mid, idx);
        snprintf(twin, sizeof twin,
            "fn main() -> i32 {\n"
            "  let %sbuf = make([]i32, %u + 0, %u);\n"
            "  let mut t = 0;\n"
            "%s"
            "  t += buf[%u];\n"
            "  printf(\"{}\\n\", t);\n"
            "  return 0;\n"
            "}\n", mutbuf ? "mut " : "", width, fill, mid, idx);
        write_file(pa, prog);
        write_file(pb, twin);
        char cmd[600], ca[256], cb[256];
        snprintf(ca, sizeof ca, "%s/a.out", dbuf);
        snprintf(cb, sizeof cb, "%s/b.out", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pa, ca);
        int ra = sh(cmd);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pb, cb);
        int rb = sh(cmd);
        FILE *fa = fopen(ca, "rb"), *fb = fopen(cb, "rb");
        char bufa[256], bufb[256];
        bool same = ra == rb;
        while (same && fa && fb) {
            usize na = fread(bufa, 1, sizeof bufa, fa);
            usize nb = fread(bufb, 1, sizeof bufb, fb);
            if (na != nb || memcmp(bufa, bufb, na) != 0) same = false;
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

// defects 87/89: comptime-if conditions must fold at the
// operands' annotated width — a random type×value×op matrix run
// as SEMANTIC TWINS: the folded form (the comparison rides a
// comptime-if over annotated consts) vs the runtime form (the
// same values through fn params, defeating the fold). An i32-
// truncated or result-typed fold diverges from the runtime
// compare; stdout+exit must agree.
void comptime_width_fuzz(void) {
    static char dbuf[] = "/tmp/d879fuzzXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    static const char *tys[] = { "i8", "u8", "i16", "u16",
                                 "i32", "u32", "i64", "u64" };
    static const u32 bits_of[] = { 8, 8, 16, 16, 32, 32, 64, 64 };
    static const bool uns_of[] = { false, true, false, true,
                                   false, true, false, true };
    static const char *ops[] = { "<", "<=", ">", ">=", "==", "!=" };
    char pa[256], pb[256];
    snprintf(pa, sizeof pa, "%s/a.rho", dbuf);
    snprintf(pb, sizeof pb, "%s/b.rho", dbuf);
    u32 bad = 0;
    for (u32 round = 0; round < 120; round++) {
        u32 ti = wr5c6_next(8);
        u32 bits = bits_of[ti];
        bool uns = uns_of[ti];
        u64 mask = bits == 64 ? ~0ULL : ((1ULL << bits) - 1);
        u64 ra = ((u64)wr5c6_next(0x80000000) << 31)
                 ^ (u64)wr5c6_next(0x80000000) ^ wr5c6_next(7);
        u64 rb = ((u64)wr5c6_next(0x80000000) << 31)
                 ^ (u64)wr5c6_next(0x80000000) ^ wr5c6_next(7);
        u64 va = ra & mask, vb = rb & mask;
        const char *op = ops[wr5c6_next(6)];
        // defect 94's leg: the negated literal under an UNSIGNED
        // annotation wraps (the const FOLD vs the runtime LET —
        // pre-alignment self refused what boot wrapped; both now
        // read the same lane value)
        bool neg = uns && wr5c6_next(4) == 0;
        char ainit[32];
        if (neg)
            snprintf(ainit, sizeof ainit, "-%llu", (unsigned long long)va);
        else
            snprintf(ainit, sizeof ainit, "%llu", (unsigned long long)va);
        // the arithmetic leg: A + K rides the fold's width law
        u32 k = 0;
        if (wr5c6_next(2) == 0) k = 1 + wr5c6_next(7);
        // the cast leg: both operands cast to a second random
        // type — the fold's as-case (vt = the cast target) meets
        // the runtime truncation/extension. Generational buffers,
        // never copied back: each snprintf's sources are bounded
        // by the PREVIOUS generation's declared size, so the
        // musl-GCC truncation sums close (a copy-back growth
        // pattern cannot be sized shut)
        u32 tj = wr5c6_next(8);
        char lf0[32], lr0[32], rf0[32], rr0[32];
        char lf1[48], lr1[48], rf1[48], rr1[48];
        snprintf(lf0, sizeof lf0, "A");
        snprintf(lr0, sizeof lr0, "a");
        snprintf(rf0, sizeof rf0, "B");
        snprintf(rr0, sizeof rr0, "b");
        if (k) {
            snprintf(lf0, sizeof lf0, "A + %u", k);
            snprintf(lr0, sizeof lr0, "a + %u", k);
        }
        bool casted = wr5c6_next(2) == 0;
        if (casted) {
            snprintf(lf1, sizeof lf1, "(%s as %s)", lf0, tys[tj]);
            snprintf(lr1, sizeof lr1, "(%s as %s)", lr0, tys[tj]);
            snprintf(rf1, sizeof rf1, "%s as %s", rf0, tys[tj]);
            snprintf(rr1, sizeof rr1, "%s as %s", rr0, tys[tj]);
        }
        const char *lhs_fold = casted ? lf1 : lf0;
        const char *lhs_run = casted ? lr1 : lr0;
        const char *rhs_fold = casted ? rf1 : rf0;
        const char *rhs_run = casted ? rr1 : rr0;
        char prog[512], twin[512];
        if (uns) {
            snprintf(prog, sizeof prog,
                "const A: %s = %s;\n"
                "const B: %s = %llu;\n"
                "fn main() -> i32 {\n"
                "  if %s %s %s {\n"
                "    printf(\"1\\n\");\n"
                "  } else {\n"
                "    printf(\"0\\n\");\n"
                "  }\n"
                "  return 0;\n"
                "}\n", tys[ti], ainit,
                tys[ti], (unsigned long long)vb, lhs_fold, op, rhs_fold);
            if (neg) {
                // the runtime twin binds the negated literal as a
                // LET — the wrap law must agree with the fold
                snprintf(twin, sizeof twin,
                    "const B: %s = %llu;\n"
                    "fn cmp2(a: %s, b: %s) -> i32 {\n"
                    "  if %s %s %s {\n"
                    "    return 1;\n"
                    "  }\n"
                    "  return 0;\n"
                    "}\n"
                    "fn main() -> i32 {\n"
                    "  let a: %s = %s;\n"
                    "  printf(\"{}\\n\", cmp2(a, B));\n"
                    "  return 0;\n"
                    "}\n", tys[ti], (unsigned long long)vb,
                    tys[ti], tys[ti], lhs_run, op, rhs_run,
                    tys[ti], ainit);
            } else {
            snprintf(twin, sizeof twin,
                "const A: %s = %s;\n"
                "const B: %s = %llu;\n"
                "fn cmp2(a: %s, b: %s) -> i32 {\n"
                "  if %s %s %s {\n"
                "    return 1;\n"
                "  }\n"
                "  return 0;\n"
                "}\n"
                "fn main() -> i32 {\n"
                "  printf(\"{}\\n\", cmp2(A, B));\n"
                "  return 0;\n"
                "}\n", tys[ti], ainit,
                tys[ti], (unsigned long long)vb,
                tys[ti], tys[ti], lhs_run, op, rhs_run);
            }
        } else {
            i64 sa = (i64)va, sb = (i64)vb;
            if (bits < 64) {   // sign-extend the masked reading
                // the shifts ride SIGNED lanes: u64 >> would
                // zero-extend and the printed literal would go
                // out of range (round 4's 52171 under i16)
                u64 sh = 64 - bits;
                sa = (i64)((i64)(va << sh) >> sh);
                sb = (i64)((i64)(vb << sh) >> sh);
            }
            snprintf(prog, sizeof prog,
                "const A: %s = %lld;\n"
                "const B: %s = %lld;\n"
                "fn main() -> i32 {\n"
                "  if %s %s %s {\n"
                "    printf(\"1\\n\");\n"
                "  } else {\n"
                "    printf(\"0\\n\");\n"
                "  }\n"
                "  return 0;\n"
                "}\n", tys[ti], (long long)sa,
                tys[ti], (long long)sb, lhs_fold, op, rhs_fold);
            snprintf(twin, sizeof twin,
                "const A: %s = %lld;\n"
                "const B: %s = %lld;\n"
                "fn cmp2(a: %s, b: %s) -> i32 {\n"
                "  if %s %s %s {\n"
                "    return 1;\n"
                "  }\n"
                "  return 0;\n"
                "}\n"
                "fn main() -> i32 {\n"
                "  printf(\"{}\\n\", cmp2(A, B));\n"
                "  return 0;\n"
                "}\n", tys[ti], (long long)sa,
                tys[ti], (long long)sb,
                tys[ti], tys[ti], lhs_run, op, rhs_run);
        }
        write_file(pa, prog);
        write_file(pb, twin);
        char cmd[600], ca[256], cb[256];
        snprintf(ca, sizeof ca, "%s/a.out", dbuf);
        snprintf(cb, sizeof cb, "%s/b.out", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pa, ca);
        int r1 = sh(cmd);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >%s 2>/dev/null", pb, cb);
        int r2 = sh(cmd);
        FILE *fa = fopen(ca, "rb"), *fb = fopen(cb, "rb");
        char bufa[256], bufb[256];
        bool same = r1 == r2;
        while (same && fa && fb) {
            usize na = fread(bufa, 1, sizeof bufa, fa);
            usize nb = fread(bufb, 1, sizeof bufb, fb);
            if (na != nb || memcmp(bufa, bufb, na) != 0) same = false;
            if (na == 0) break;
        }
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        if (!same) {
            bad++;
            if (bad == 1)
                t_ok(false, "twin divergence at round %u "
                     "(rc %d vs %d):\n%s", round, r1, r2, prog);
        }
    }
    t_ok(bad == 0, "%u/120 twin divergences", bad);
}

// W.R3 boot sync: frame-slot allocation. A let of an
// all-single-slot-scalar-fields struct literal (1..8 fields)
// whose name is declared once fn-wide and whose EVERY later
// mention is a field read or a field store never allocates —
// each field parks in its own wasm local. The detector: the
// alloc call site inside main's WAT body (the kernel fn is
// always installed; the CALL is the proof).
static u32 fs_alloc_calls_in_main(const char *dbuf) {
    char cmd[700], p[256];
    snprintf(cmd, sizeof cmd,
             "awk '/\\(export \"alloc\"/{if(match($0,/\\(func [0-9]+/))"
             "{print substr($0,RSTART+6,RLENGTH-6)}}' %s/main.wat >%s/aidx",
             dbuf, dbuf);
    (void)sh(cmd);
    snprintf(p, sizeof p, "%s/aidx", dbuf);
    FILE *f = fopen(p, "r");
    char aidx[32] = "";
    if (f) {
        if (fscanf(f, "%31s", aidx) != 1) aidx[0] = 0;
        fclose(f);
    }
    if (!aidx[0]) return 999;
    snprintf(cmd, sizeof cmd,
             "awk '/\\(func .*main/{inmain=1} "
             "inmain&&/^  \\(func/&&!/main/{inmain=0} "
             "inmain&&$0~/call %s/{n++} END{print n+0}' "
             "%s/main.wat >%s/acnt", aidx, dbuf, dbuf);
    (void)sh(cmd);
    snprintf(p, sizeof p, "%s/acnt", dbuf);
    f = fopen(p, "r");
    u32 n = 999;
    if (f) {
        if (fscanf(f, "%u", &n) != 1) n = 999;
        fclose(f);
    }
    return n;
}

void frame_slot_check_free(void) {
    static char dbuf[] = "/tmp/wr3fscheckXXXXXX";
    if (!mkdtemp(dbuf)) { t_ok(false, "mkdtemp"); return; }
    char src[256], cmd[700];
    // frees — the loop-invariant read, the branch read, AND the
    // loop-carried read-modify-write + the branch-phi pair (wasm
    // locals are mutable: no phi debt on this side)
    const char *frees[] = {
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 1, y: 2 };\n"
        "  let mut t = 0;\n"
        "  let mut i = 0;\n"
        "  while i < 3 {\n"
        "    t += p.x;\n"
        "    i += 1;\n"
        "  }\n"
        "  return t + p.y;\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 7, y: 3 };\n"
        "  let c = 1;\n"
        "  if c > 0 {\n"
        "    return p.x;\n"
        "  }\n"
        "  return p.y;\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let mut p = P { x: 1, y: 2 };\n"
        "  let mut i = 0;\n"
        "  while i < 3 {\n"
        "    p.x += 1;\n"
        "    i += 1;\n"
        "  }\n"
        "  return p.x;\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let mut p = P { x: 1, y: 2 };\n"
        "  let c = 1;\n"
        "  if c > 0 {\n"
        "    p.x = 10;\n"
        "  } else {\n"
        "    p.x = 20;\n"
        "  }\n"
        "  return p.x;\n"
        "}\n",
    };
    for (usize i = 0; i < 4; i++) {
        snprintf(src, sizeof src, "%s/src%zu.rho", dbuf, i);
        write_file(src, frees[i]);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s/main.wasm --emit-wat "
                 ">/dev/null 2>&1 && mv %s/main.wasm.wat %s/main.wat",
                 src, dbuf, dbuf, dbuf);
        t_eq_i64((i64)sh(cmd), 0);
        t_eq_i64((i64)fs_alloc_calls_in_main(dbuf), 0);
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >/dev/null 2>&1", src);
        t_eq_i64((i64)sh(cmd), (i64)(int[]){5, 7, 4, 10}[i]);
    }
    // keeps — a call argument, a closure CAPTURE, a shadowing
    // let, a non-scalar field, a whole-value compare
    const char *keeps[] = {
        "struct P { x: i32, y: i32 }\n"
        "fn get(p: P) -> i32 { return p.x; }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 9, y: 2 };\n"
        "  let c = 1;\n"
        "  if c > 0 {\n"
        "    return get(p);\n"
        "  }\n"
        "  return 0;\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 5, y: 6 };\n"
        "  let f = fn() -> i32 { return p.x; };\n"
        "  return f();\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 1, y: 2 };\n"
        "  let mut t = 0;\n"
        "  if t == 0 {\n"
        "    let p = P { x: 5, y: 6 };\n"
        "    t += p.x;\n"
        "  }\n"
        "  return t + p.y;\n"
        "}\n",
        "struct P { x: i32, s: string }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 1, s: \"ab\" };\n"
        "  return p.x + len(p.s) as i32;\n"
        "}\n",
        "struct P { x: i32, y: i32 }\n"
        "impl Eq for P {\n"
        "  fn eq(self, other: P) -> bool { return self.x == other.x; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 1, y: 2 };\n"
        "  let q = P { x: 1, y: 2 };\n"
        "  if p == q {\n"
        "    return p.x;\n"
        "  }\n"
        "  return 0;\n"
        "}\n",
        // a defer mention: the cleanup emission runs while the
        // block's temps are live, so the defer's read rides them
        // — a FREE row asserted after this loop
        "struct P { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { x: 4, y: 2 };\n"
        "  defer printf(\"{}\\n\", p.x);\n"
        "  return p.y;\n"
        "}\n",
        // nine fields: past the 8-field cap, keeps the block
        "struct P { a: i32, b: i32, c: i32, d: i32, e: i32, f: i32,"
        " g: i32, h: i32, j: i32 }\n"
        "fn main() -> i32 {\n"
        "  let p = P { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1,"
        " h: 1, j: 1 };\n"
        "  return p.a + p.j;\n"
        "}\n",
    };
    for (usize i = 0; i < 7; i++) {
        snprintf(src, sizeof src, "%s/ksrc%zu.rho", dbuf, i);
        write_file(src, keeps[i]);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s/main.wasm --emit-wat "
                 ">/dev/null 2>&1 && mv %s/main.wasm.wat %s/main.wat",
                 src, dbuf, dbuf, dbuf);
        t_eq_i64((i64)sh(cmd), 0);
        // the defer row (5) eliminates — asserted after the loop
        if (i != 5)
            t_ok(fs_alloc_calls_in_main(dbuf) >= 1,
                 "keep %zu: alloc call vanished (%u)", i,
                 fs_alloc_calls_in_main(dbuf));
        snprintf(cmd, sizeof cmd,
                 "./build/rho run %s >/dev/null 2>&1", src);
        t_eq_i64((i64)sh(cmd), (i64)(int[]){9, 5, 7, 3, 1, 2, 2}[i]);
    }
    // the defer row (index 5) eliminates: assert it directly
    {
        snprintf(src, sizeof src, "%s/ksrc5.rho", dbuf);
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s/main.wasm --emit-wat "
                 ">/dev/null 2>&1 && mv %s/main.wasm.wat %s/main.wat",
                 src, dbuf, dbuf, dbuf);
        t_eq_i64((i64)sh(cmd), 0);
        t_eq_i64((i64)fs_alloc_calls_in_main(dbuf), 0);
    }
}

