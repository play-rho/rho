// symtest.c — the symbols + determinism battery (B8.3): the
// byte-identical rebuild canary (tests/canary), the symbol policy
// (spec §7 — cli/app artifacts carry no names, lib artifacts keep
// pub top-level fn names, -g keeps every name), --emit-wat
// completeness, and the emission fixes this wave rode (forward
// calls, defer of calls, managed make-fills).

#include "selftest.h"

#include <sys/wait.h>
#include <unistd.h>

static int seq;

// Run a shell command, return its status (0 = success).
static int sh(const char *cmd) {
    int st = system(cmd);
    (void)st;
    return st;
}

static const char *freshdir(void) {
    static char dir[64];
    snprintf(dir, sizeof dir, "/tmp/rho-sym-%d-%d", (int)getpid(), ++seq);
    char cmd[80];
    snprintf(cmd, sizeof cmd, "mkdir -p %s", dir);
    (void)sh(cmd);
    return dir;
}

static void put(const char *dir, const char *rel, const char *src) {
    char p[256];
    snprintf(p, sizeof p, "%s/%s", dir, rel);
    FILE *f = fopen(p, "w");
    if (f) {
        fputs(src, f);
        fclose(f);
    }
}

// build twice into a/b and compare against the pinned canary
static void canary_byte_identical(void) {
    const char *d = freshdir();
    char cmd[512];
    snprintf(cmd, sizeof cmd,
             "./build/rho build tests/canary/seed.rho -o %s/a.wasm "
             "&& ./build/rho build tests/canary/seed.rho -o %s/b.wasm "
             ">%s/out 2>&1", d, d, d);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(cmd, sizeof cmd, "cmp -s %s/a.wasm %s/b.wasm", d, d);
    t_eq_i64((i64)sh(cmd), 0);
    // the committed canary: a fresh build must match byte-for-byte
    snprintf(cmd, sizeof cmd, "cmp -s %s/a.wasm tests/canary/seed.wasm",
             d);
    t_eq_i64((i64)sh(cmd), 0);
    // and the pinned digest
    snprintf(cmd, sizeof cmd,
             "shasum -a 256 tests/canary/seed.wasm | cut -d' ' -f1 "
             ">%s/got.sha", d);
    t_eq_i64((i64)sh(cmd), 0);
    char p[128], got[128] = "", want[128] = "";
    snprintf(p, sizeof p, "%s/got.sha", d);
    FILE *f = fopen(p, "r");
    if (f) {
        if (fscanf(f, "%127s", got) != 1) got[0] = 0;
        fclose(f);
    }
    f = fopen("tests/canary/seed.sha256", "r");
    if (f) {
        if (fscanf(f, "%127s", want) != 1) want[0] = 0;
        fclose(f);
    }
    t_ok(got[0] && want[0] && strcmp(got, want) == 0,
         "digest drift: got %s want %s", got, want);
}

// does the wasm carry <len><name> for fn `nm`? (name-section form)
static bool wasm_has_fn_name(const char *path, const char *nm) {
    FILE *f = fopen(path, "rb");
    if (!f) return false;
    static u8 buf[1 << 20];
    usize n = fread(buf, 1, sizeof buf, f);
    fclose(f);
    usize l = strlen(nm);
    for (usize i = 0; i + 1 + l <= n; i++)
        if (buf[i] == (u8)l && memcmp(buf + i + 1, nm, l) == 0)
            return true;
    return false;
}

static void symbol_policy(void) {
    const char *d = freshdir();
    // a lib: pub fn + private helper, no main
    put(d, "mylib.rho",
        "pub fn alpha_export(x: i32) -> i32 { return hidden_helper(x) * 2; }\n"
        "fn hidden_helper(x: i32) -> i32 { return x + 1; }\n");
    char cmd[512];
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s/mylib.rho -o %s/lib.wasm >%s/out 2>&1",
             d, d, d);
    t_eq_i64((i64)sh(cmd), 0);
    char p[160];
    snprintf(p, sizeof p, "%s/lib.wasm", d);
    t_ok(wasm_has_fn_name(p, "alpha_export"),
         "the lib keeps the pub fn name");
    t_ok(!wasm_has_fn_name(p, "hidden_helper"),
         "the lib minifies internals");

    // an app (with main): everything minified — no fn names at all
    put(d, "app.rho",
        "fn apphelper(x: i32) -> i32 { return x + 1; }\n"
        "fn main() -> i32 { return apphelper(6); }\n");
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s/app.rho -o %s/app.wasm >%s/out 2>&1",
             d, d, d);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(p, sizeof p, "%s/app.wasm", d);
    t_ok(!wasm_has_fn_name(p, "apphelper"),
         "the app artifact minifies everything");

    // -g keeps full names, and the artifact still validates/runs
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s/app.rho -o %s/g.wasm -g "
             ">%s/out 2>&1", d, d, d);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(p, sizeof p, "%s/g.wasm", d);
    t_ok(wasm_has_fn_name(p, "apphelper"), "-g keeps full names");
    if (sh("command -v wasm-validate >/dev/null 2>&1") == 0) {
        // wasm-validate takes one file at a time
        const char *arts[3] = { "lib.wasm", "app.wasm", "g.wasm" };
        for (int k = 0; k < 3; k++) {
            snprintf(cmd, sizeof cmd,
                     "wasm-validate %s/%s 2>/dev/null", d, arts[k]);
            t_eq_i64((i64)sh(cmd), 0);
        }
    }
}

static void emit_wat_complete(void) {
    // the WAT dump covers whole programs: the last fn is present
    // (no 64 KiB truncation), tables/elems/globals render
    const char *d = freshdir();
    char cmd[512];
    snprintf(cmd, sizeof cmd,
             "./build/rho build tests/canary/seed.rho -o %s/s.wasm "
             "--emit-wat >%s/out 2>&1", d, d);
    t_eq_i64((i64)sh(cmd), 0);
    char p[160];
    snprintf(p, sizeof p, "%s/s.wasm.wat", d);
    FILE *f = fopen(p, "rb");
    t_ok(f != NULL, "the WAT lands beside the output");
    static char wat[1 << 21];
    usize n = 0;
    if (f) {
        n = fread(wat, 1, sizeof wat - 1, f);
        fclose(f);
    }
    wat[n] = 0;
    t_ok(n > 50000, "the dump is whole (%zu bytes)", n);
    t_ok(strstr(wat, "(func $f") != NULL, "funcs render");
    t_ok(strstr(wat, "describe") != NULL, "user fn names survive");
    t_ok(strstr(wat, "(table ") != NULL, "the table renders");
    t_ok(strstr(wat, "(elem ") != NULL, "the element segments render");
    t_ok(strstr(wat, "(global ") != NULL, "statics render as globals");
    t_ok(strstr(wat, "call_indirect (type ") != NULL,
         "call_indirect carries its type");
    // the module's LAST line is the closing paren (not a truncation)
    t_ok(n >= 2 && wat[n - 2] == ')', "the dump closes itself");
}

static void forward_calls_emit(void) {
    // helpers declared after their callers, and generic calls from
    // free fns (not only main) — the one-pass emitter failed both
    const char *d = freshdir();
    char cmd[512];
    put(d, "fwd.rho",
        "fn main() -> i32 { return later(); }\n"
        "fn later() -> i32 { return 3; }\n");
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s/fwd.rho >%s/out 2>&1; "
             "echo $? >%s/code", d, d, d);
    (void)sh(cmd);
    int code = -1;
    char p[128];
    snprintf(p, sizeof p, "%s/code", d);
    FILE *f = fopen(p, "r");
    if (f) {
        if (fscanf(f, "%d", &code) != 1) code = -1;
        fclose(f);
    }
    t_eq_i64((i64)code, 3);

    put(d, "gen.rho",
        "fn id[T](x: T) -> T { return x; }\n"
        "fn callid() -> i32 { return id(7); }\n"
        "fn main() -> i32 { printf(\"{}\\n\", callid()); return 0; }\n");
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s/gen.rho >%s/out 2>&1", d, d);
    (void)sh(cmd);
    snprintf(p, sizeof p, "%s/out", d);
    char out[64] = "";
    f = fopen(p, "r");
    if (f) {
        if (fscanf(f, "%63s", out) != 1) out[0] = 0;
        fclose(f);
    }
    t_eq_str(out, "7");

    // a pub entry calling a later-declared private helper (the lib
    // shape that exposed the gap)
    put(d, "lib2.rho",
        "pub fn visible(x: i32) -> i32 { return helper(x) * 2; }\n"
        "fn helper(x: i32) -> i32 { return x + 1; }\n");
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s/lib2.rho -o %s/lib2.wasm "
             ">%s/out 2>&1", d, d, d);
    t_eq_i64((i64)sh(cmd), 0);
}

static void defer_call_and_assign(void) {
    // `defer f(...)` (a raw expression) and `defer x += e` (an
    // assignment) both replay — the expression form was a latent
    // B7.1 gap until B8.3
    const char *d = freshdir();
    put(d, "df.rho",
        "fn main() -> i32 {\n"
        "  let mut order = 0;\n"
        "  {\n"
        "    defer order += 1;\n"
        "    defer order += 10;\n"
        "  };\n"
        "  if order != 11 { return 1; }\n"
        "  defer printf(\"bye\\n\");\n"
        "  return 7;\n"
        "}\n");
    char cmd[512];
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s/df.rho >%s/out 2>&1; "
             "echo $? >%s/code", d, d, d);
    (void)sh(cmd);
    int code = -1;
    char p[128];
    snprintf(p, sizeof p, "%s/code", d);
    FILE *f = fopen(p, "r");
    if (f) {
        if (fscanf(f, "%d", &code) != 1) code = -1;
        fclose(f);
    }
    t_eq_i64((i64)code, 7);
    snprintf(p, sizeof p, "%s/out", d);
    char out[64] = "";
    f = fopen(p, "r");
    if (f) {
        if (fscanf(f, "%63s", out) != 1) out[0] = 0;
        fclose(f);
    }
    t_eq_str(out, "bye");
}

static void make_fill_managed_elements(void) {
    // make-fill with string elements stores the whole (ptr, len)
    // cell and shares +1s — the len half was zeroed until B8.3
    const char *d = freshdir();
    put(d, "mk.rho",
        "fn main() -> i32 {\n"
        "  let buf = make([]string, 2, \"ab\");\n"
        "  let e = buf[0];\n"
        "  printf(\"{} {}\\n\", len(e), len(buf[1]));\n"
        "  if e == \"ab\" { printf(\"eq\\n\"); } else { return 1; }\n"
        "  return 0;\n"
        "}\n");
    char cmd[512];
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s/mk.rho >%s/out 2>&1; "
             "echo $? >%s/code", d, d, d);
    (void)sh(cmd);
    int code = -1;
    char p[128];
    snprintf(p, sizeof p, "%s/code", d);
    FILE *f = fopen(p, "r");
    if (f) {
        if (fscanf(f, "%d", &code) != 1) code = -1;
        fclose(f);
    }
    t_eq_i64((i64)code, 0);
    snprintf(p, sizeof p, "%s/out", d);
    char out[128] = "";
    f = fopen(p, "r");
    if (f) {
        usize got = fread(out, 1, sizeof out - 1, f);
        out[got] = 0;
        fclose(f);
    }
    t_ok(strstr(out, "2 2") != NULL && strstr(out, "eq") != NULL,
         "managed fill cells: %s", out);
}

static void run_tolerates_name_section(void) {
    // the loader skips the custom section: a lib artifact (pub
    // names present) loads and runs in-process
    const char *d = freshdir();
    put(d, "lib3.rho",
        "pub fn pfn(x: i32) -> i32 { return x; }\n");
    char cmd[512];
    snprintf(cmd, sizeof cmd,
             "./build/rho run %s/lib3.rho >%s/out 2>&1; "
             "echo $? >%s/code", d, d, d);
    (void)sh(cmd);
    int code = -1;
    char p[128];
    snprintf(p, sizeof p, "%s/code", d);
    FILE *f = fopen(p, "r");
    if (f) {
        if (fscanf(f, "%d", &code) != 1) code = -1;
        fclose(f);
    }
    t_eq_i64((i64)code, 0);
}

// PERF P3 cut 1: the net-zero borrow-pair elision's white-box. Two
// shapes over one buffer-pair field: the hoisted handle whose uses
// are all borrow seats (the mark fires — the fn's body carries no
// k.sretain call), and the same shape in a fn that reassigns the
// field (the pair is load-bearing — the sretain survives). The
// count is read from --emit-wat, the alloc detector's own pattern.
static void p3_borrow_elision(void) {
    const char *d = freshdir();
    char src[600], p[256], cmd[700];
    snprintf(src, sizeof src,
             "struct T { xs: []i64, }\n"
             "fn elided(t: T, i: usize) -> i64 {\n"
             "  let xs = t.xs;\n"
             "  return xs[i];\n"
             "}\n"
             "fn T.keep_pair(mut self, f: T, i: usize) -> i64 {\n"
             "  let xs = self.xs;\n"
             "  self.xs = f.xs;\n"
             "  return xs[i];\n"
             "}\n"
             "fn main() -> i32 {\n"
             "  let mut a = T { xs: make([]i64, 4, 0) };\n"
             "  let b = T { xs: make([]i64, 4, 7) };\n"
             "  printf(\"{} {}\\n\", elided(a, 2), a.keep_pair(b, 3));\n"
             "  return 0;\n"
             "}\n");
    snprintf(p, sizeof p, "%s/p3.rho", d);
    FILE *f = fopen(p, "w");
    if (!f) { t_ok(0, "p3 probe source unwritable"); return; }
    fputs(src, f);
    fclose(f);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s/p3.rho -o %s/p3.wasm --emit-wat "
             ">%s/out 2>&1", d, d, d);
    t_eq_i64((i64)sh(cmd), 0);
    char wat[256], tmp[256];
    snprintf(wat, sizeof wat, "%s/p3.wasm.wat", d);
    // the sretain kernel's fn id, then per-fn body call counts
    snprintf(tmp, sizeof tmp, "%s/sid", d);
    // the fn DEFINITION line carries the name; the body's call rows
    // carry the raw index — extract the digits (the alloc detector's
    // substr shape) and end-anchor the count
    snprintf(cmd, sizeof cmd,
             "awk '/\\(func \\$f[0-9]+_k\\.sretain/{"
             "if(match($0,/\\$f[0-9]+/))"
             "{print substr($0,RSTART+2,RLENGTH-2)}}' %s | head -1 > %s",
             wat, tmp);
    (void)sh(cmd);
    char sid[64] = "";
    f = fopen(tmp, "r");
    if (f) {
        if (fscanf(f, "%63s", sid) != 1) sid[0] = 0;
        fclose(f);
    }
    t_ok(sid[0], "the sretain kernel fn is present");
    if (!sid[0]) return;
    static const char *fns[] = { "elided", "keep_pair" };
    for (int fi = 0; fi < 2; fi++) {
        snprintf(tmp, sizeof tmp, "%s/cnt", d);
        snprintf(cmd, sizeof cmd,
                 "awk '/func .*%s/{inf=1} "
                 "inf&&$0~/call %s$/{n++} "
                 "/^  \\)/{if(inf){print n+0; exit}}' %s > %s",
                 fns[fi], sid, wat, tmp);
        (void)sh(cmd);
        int n = -1;
        f = fopen(tmp, "r");
        if (f) {
            if (fscanf(f, "%d", &n) != 1) n = -1;
            fclose(f);
        }
        if (fi == 0)
            t_eq_i64(n, 0);
        else
            t_ok(n >= 1, "the reassigned fn keeps its pair (%d)", n);
    }
}

// PERF P8 lever 1 cut 3: the store receiver's borrow-pair elision's
// white-box. Three shapes over one scalar field: the loop stamping
// `x.n = v` with x a plain local (the mark fires — the fn's body
// carries no k.retain call for the receiver read AND no receiver
// release row; since the P8 stage-2 death-tail fold the body's ONLY
// k.release_dead rows are x's own param death through emit_cleanup
// — exactly two, the return path and the fallthrough), the same
// store through a field-chain receiver `a.t.n = v` (the chain's
// value is a temporary the store's pair must retire — both rows
// survive), and the CAPTURED shape `capstamp` (a closure literal
// captures the receiver mid-fn: the box takes its own +1 at the
// literal and the closure value's death releases it, so both rows
// survive there too — inside the closure body the binding loads
// from the box, never a frame slot, which is the elision's capture
// refusal). The counts read from --emit-wat, the p3 row's own
// pattern; the artifact's run pins the payload's behavior.
static void p3_store_pair_elision(void) {
    const char *d = freshdir();
    char src[1100], p[256], cmd[700];
    snprintf(src, sizeof src,
             "struct T { n: i64, }\n"
             "struct P { t: T, }\n"
             "fn stamp(mut x: T, v: i64) -> i64 {\n"
             "  let mut i: i64 = 0;\n"
             "  while i < 4 {\n"
             "    x.n = v;\n"
             "    i = i + 1;\n"
             "  }\n"
             "  return x.n;\n"
             "}\n"
             "fn chain(mut a: P, v: i64) -> i64 {\n"
             "  let mut i: i64 = 0;\n"
             "  while i < 4 {\n"
             "    a.t.n = v;\n"
             "    i = i + 1;\n"
             "  }\n"
             "  return a.t.n;\n"
             "}\n"
             "fn capstamp(mut x: T, v: i64) -> i64 {\n"
             "  let mut i: i64 = 0;\n"
             "  while i < 4 {\n"
             "    x.n = v;\n"
             "    i = i + 1;\n"
             "  }\n"
             "  let g = fn() -> i64 {\n"
             "    return x.n;\n"
             "  };\n"
             "  let mut m: i64 = 0;\n"
             "  while m < 4 {\n"
             "    x.n = m + 20;\n"
             "    m = m + 1;\n"
             "  }\n"
             "  return g() + x.n;\n"
             "}\n"
             "fn main() -> i32 {\n"
             "  let x = T { n: 0 };\n"
             "  let p = P { t: T { n: 0 } };\n"
             "  let x3 = T { n: 0 };\n"
             "  printf(\"{} {} {}\\n\", stamp(mut x, 5), chain(mut p, 9), "
             "capstamp(mut x3, 5));\n"
             "  return 0;\n"
             "}\n");
    snprintf(p, sizeof p, "%s/p3s.rho", d);
    FILE *f = fopen(p, "w");
    if (!f) { t_ok(0, "p3s probe source unwritable"); return; }
    fputs(src, f);
    fclose(f);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s/p3s.rho -o %s/p3s.wasm --emit-wat "
             ">%s/out 2>&1", d, d, d);
    t_eq_i64((i64)sh(cmd), 0);
    char wat[256], tmp[256];
    snprintf(wat, sizeof wat, "%s/p3s.wasm.wat", d);
    // the retain and release_dead kernel fn ids (the receiver pair's
    // two halves: the read's keep, the inline tail's death call)
    u32 rid = 0, did = 0;
    const char *kernels[2] = { "k.retain", "k.release_dead" };
    u32 *ids[2] = { &rid, &did };
    for (int ki = 0; ki < 2; ki++) {
        snprintf(tmp, sizeof tmp, "%s/sid", d);
        snprintf(cmd, sizeof cmd,
                 "awk '/\\(func \\$f[0-9]+_%s/{"
                 "if(match($0,/\\$f[0-9]+/))"
                 "{print substr($0,RSTART+2,RLENGTH-2)}}' %s | head -1 > %s",
                 kernels[ki], wat, tmp);
        (void)sh(cmd);
        char sid[64] = "";
        f = fopen(tmp, "r");
        if (f) {
            if (fscanf(f, "%63s", sid) != 1) sid[0] = 0;
            fclose(f);
        }
        t_ok(sid[0], "the %s kernel fn is present", kernels[ki]);
        if (sid[0]) *ids[ki] = (u32)atoi(sid);
    }
    if (!rid || !did) return;
    // per-fn body call counts: the elided stamp carries neither
    // half of the receiver pair; the chain store pays both; the
    // captured shape pays both too (the box's own +1 at the
    // literal, the closure value's death release)
    static const char *fns[] = { "stamp", "chain", "capstamp" };
    for (int fi = 0; fi < 3; fi++) {
        u32 cnt[2] = { 0, 0 };
        for (int ki = 0; ki < 2; ki++) {
            snprintf(tmp, sizeof tmp, "%s/cnt", d);
            snprintf(cmd, sizeof cmd,
                     "awk '/func .*%s/{inf=1} "
                     "inf&&$0~/call %u$/{n++} "
                     "/^  \\)/{if(inf){print n+0; exit}}' %s > %s",
                     fns[fi], *ids[ki], wat, tmp);
            (void)sh(cmd);
            f = fopen(tmp, "r");
            if (f) {
                if (fscanf(f, "%u", &cnt[ki]) != 1) cnt[ki] = 0;
                fclose(f);
            }
        }
        if (fi == 0) {
            // the pair's keep half stays elided; the release_dead
            // count is the P8 stage-2 death-tail fold's own param
            // death now (x: T dies twice through emit_cleanup — the
            // return path and the fallthrough — each through
            // emit_release_fast's inline body), not a receiver-pair
            // row: exactly the two death-seat rows, no pair tail
            t_eq_i64(cnt[0], 0);
            t_eq_i64(cnt[1], 2);
            t_ok(cnt[1] == 2,
                 "stamp's only release rows are the param death's (%u)",
                 cnt[1]);
        } else if (fi == 1) {
            t_ok(cnt[0] >= 1, "the chain receiver keeps its retain (%u)",
                 cnt[0]);
            t_ok(cnt[1] >= 1, "the chain receiver keeps its release (%u)",
                 cnt[1]);
        } else {
            t_ok(cnt[0] >= 1, "the captured receiver keeps its retain (%u)",
                 cnt[0]);
            t_ok(cnt[1] >= 1, "the captured shape keeps its release (%u)",
                 cnt[1]);
        }
    }
    // the payload's behavior: four stores each, both values land,
    // and the captured shape's read sees the post-capture stores
    // (23 through the box, 23 through the outer handle)
    // (the runner takes SOURCE, not the artifact)
    snprintf(cmd, sizeof cmd, "./build/rho run %s/p3s.rho >%s/run 2>&1",
             d, d);
    (void)sh(cmd);
    snprintf(tmp, sizeof tmp, "%s/run", d);
    f = fopen(tmp, "r");
    char out[64] = "";
    if (f) {
        usize got = fread(out, 1, sizeof out - 1, f);
        out[got] = 0;
        fclose(f);
    }
    t_ok(strstr(out, "5 9") != NULL, "the stamped fields read back: %s",
         out);
    t_ok(strstr(out, "9 46") != NULL, "the captured shape reads back: %s",
         out);
}

// PERF P8 lever 1, stage 2: the DEATH-TAIL INLINE FOLD's white-box.
// The enumerated slot-death seats (emit_cleanup's scope deaths /
// param deaths / fn-exit unwind, and the binding overwrite) release
// through the folded value-release: the buffer arm's k.srelease
// whole call becomes emit_srelease_fast's inline body (the pool
// guard, the header shift and the decrement are the site's own
// instructions; the death hand-off rides k.release_dead), the
// plain-handle arm's k.release becomes emit_release_fast, and the
// enum/agg walk's release lanes fold the same way (fold=true from
// these seats only). Per folded seat shape the fn body's WAT must
// carry ZERO whole-call k.release/k.srelease rows AND >=1
// k.release_dead row (the inline body's own call row). The refused
// shapes keep their whole calls: the stack-boxed discard
// (emit_discard_value's own seat) keeps its k.srelease row, and a
// Shared param's atomic twin keeps its whole k.atrelease row (built
// under the threads target — a WAT-only shape, never run). The
// artifact's run pins the payload's behavior.
static void p8_death_tail_fold(void) {
    const char *d = freshdir();
    char src[1600], p[256], cmd[700];
    snprintf(src, sizeof src,
             "struct T { n: i64, }\n"
             "enum Mood { Hot(string), Cold, }\n"
             "enum Opt2 { Nope, Yep(T), }\n"
             "enum Cell2 { Empty2, Full2(string), }\n"
             "fn strparam(s: string) -> i64 {\n"
             "  return len(s) as i64;\n"
             "}\n"
             "fn rcparam(t: T) -> i64 {\n"
             "  return t.n;\n"
             "}\n"
             "fn enumpayload(m: Mood) -> i64 {\n"
             "  return 7;\n"
             "}\n"
             "fn optpayload(o: Opt2) -> i64 {\n"
             "  return 5;\n"
             "}\n"
             "fn ow(init: Cell2) -> i64 {\n"
             "  let mut c = init;\n"
             "  let mut i: i64 = 0;\n"
             "  while i < 3 {\n"
             "    c = Cell2.Full2(\"w\");\n"
             "    i = i + 1;\n"
             "  }\n"
             "  return 9;\n"
             "}\n"
             "fn boxdeath() -> i64 {\n"
             "  let g = fn() -> i64 {\n"
             "    return 6;\n"
             "  };\n"
             "  return g();\n"
             "}\n"
             "fn disc() -> i32 {\n"
             "  \"a\" + \"b\";\n"
             "  return 3;\n"
             "}\n"
             "fn main() -> i32 {\n"
             "  let t = T { n: 2 };\n"
             "  printf(\"{} {} {} {} {} {} {}\\n\", strparam(\"abcd\"), "
             "rcparam(t), enumpayload(Mood.Cold), optpayload(Opt2.Nope), "
             "ow(Cell2.Empty2), boxdeath(), disc());\n"
             "  return 0;\n"
             "}\n");
    snprintf(p, sizeof p, "%s/p8.rho", d);
    FILE *f = fopen(p, "w");
    if (!f) { t_ok(0, "p8 probe source unwritable"); return; }
    fputs(src, f);
    fclose(f);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s/p8.rho -o %s/p8.wasm --emit-wat "
             ">%s/out 2>&1", d, d, d);
    t_eq_i64((i64)sh(cmd), 0);
    char wat[256], tmp[256];
    snprintf(wat, sizeof wat, "%s/p8.wasm.wat", d);
    // the counting kernel fn ids: the whole-call deaths the fold
    // removes (k.release, k.srelease), the inline body's own row
    // (k.release_dead) and the atomic twin the fold must refuse
    // (k.atrelease — absent on the plain profile, id 0 then)
    u32 rid = 0, sid = 0, did = 0;
    const char *kernels[3] = { "k.release", "k.srelease",
                               "k.release_dead" };
    u32 *ids[3] = { &rid, &sid, &did };
    for (int ki = 0; ki < 3; ki++) {
        snprintf(tmp, sizeof tmp, "%s/sid", d);
        snprintf(cmd, sizeof cmd,
                 "awk '/\\(func \\$f[0-9]+_%s/{"
                 "if(match($0,/\\$f[0-9]+/))"
                 "{print substr($0,RSTART+2,RLENGTH-2)}}' %s | head -1 > %s",
                 kernels[ki], wat, tmp);
        (void)sh(cmd);
        char sid2[64] = "";
        f = fopen(tmp, "r");
        if (f) {
            if (fscanf(f, "%63s", sid2) != 1) sid2[0] = 0;
            fclose(f);
        }
        t_ok(sid2[0], "the %s kernel fn is present", kernels[ki]);
        if (sid2[0]) *ids[ki] = (u32)atoi(sid2);
    }
    if (!rid || !sid || !did) return;
    // per-fn body call counts: every folded seat shape carries zero
    // whole-call death rows and at least one release_dead row (the
    // inline body's own); the discard shape keeps its whole srelease
    static const char *fns[] = { "strparam", "rcparam", "enumpayload",
                                 "optpayload", "ow", "boxdeath",
                                 "disc" };
    for (int fi = 0; fi < 7; fi++) {
        u32 rel = 0, srel = 0, dead = 0;
        u32 *cids[3] = { &rel, &srel, &dead };
        for (int ki = 0; ki < 3; ki++) {
            snprintf(tmp, sizeof tmp, "%s/cnt", d);
            snprintf(cmd, sizeof cmd,
                     "awk '/func \\$f[0-9]+_%s[ ,]/{inf=1} "
                     "inf&&$0~/call %u$/{n++} "
                     "/^  \\)/{if(inf){print n+0; exit}}' %s > %s",
                     fns[fi], *ids[ki], wat, tmp);
            (void)sh(cmd);
            f = fopen(tmp, "r");
            if (f) {
                if (fscanf(f, "%u", cids[ki]) != 1) *cids[ki] = 0;
                fclose(f);
            }
        }
        if (fi < 6) {
            t_eq_i64(rel, 0);
            t_eq_i64(srel, 0);
            t_ok(rel == 0 && srel == 0,
                 "%s: zero whole-call death rows (%u/%u)", fns[fi], rel,
                 srel);
            t_ok(dead >= 1, "%s: the inline death tail fires (%u)",
                 fns[fi], dead);
        } else {
            t_ok(srel >= 1,
                 "the stack-boxed discard keeps its whole srelease (%u)",
                 srel);
        }
    }
    // the refused Shared shape: a Shared param's scope death keeps
    // its whole atomic atrelease row (the threads profile's own
    // build; the shape is WAT-only — this host's shared-memory
    // artifacts do not run)
    snprintf(p, sizeof p, "%s/p8s.rho", d);
    f = fopen(p, "w");
    if (!f) { t_ok(0, "p8s probe source unwritable"); return; }
    fputs("struct S { v: i32, }\n"
          "fn shp(s: Shared[S]) -> i32 {\n"
          "  return s.get().v;\n"
          "}\n", f);
    fclose(f);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s/p8s.rho -o %s/p8s.wasm --emit-wat "
             "--target=wasm32/wasi-threads >%s/out2 2>&1", d, d, d);
    t_eq_i64((i64)sh(cmd), 0);
    snprintf(wat, sizeof wat, "%s/p8s.wasm.wat", d);
    snprintf(tmp, sizeof tmp, "%s/atid", d);
    snprintf(cmd, sizeof cmd,
             "awk '/\\(func \\$f[0-9]+_k\\.atrelease/{"
             "if(match($0,/\\$f[0-9]+/))"
             "{print substr($0,RSTART+2,RLENGTH-2)}}' %s | head -1 > %s",
             wat, tmp);
    (void)sh(cmd);
    char aid[64] = "";
    f = fopen(tmp, "r");
    if (f) {
        if (fscanf(f, "%63s", aid) != 1) aid[0] = 0;
        fclose(f);
    }
    t_ok(aid[0], "the atrelease kernel fn is present");
    if (!aid[0]) return;
    snprintf(tmp, sizeof tmp, "%s/acnt", d);
    snprintf(cmd, sizeof cmd,
             "awk '/func \\$f[0-9]+_shp[ ,]/{inf=1} "
             "inf&&$0~/call %s$/{n++} "
             "/^  \\)/{if(inf){print n+0; exit}}' %s > %s",
             aid, wat, tmp);
    (void)sh(cmd);
    f = fopen(tmp, "r");
    u32 arel = 0;
    if (f) {
        if (fscanf(f, "%u", &arel) != 1) arel = 0;
        fclose(f);
    }
    t_ok(arel >= 1, "the Shared param keeps its atomic atrelease (%u)",
         arel);
    // the payload's behavior: every folded seat answers and the
    // whole-call keep discards too (the runner takes SOURCE)
    snprintf(cmd, sizeof cmd, "./build/rho run %s/p8.rho >%s/run 2>&1",
             d, d);
    (void)sh(cmd);
    snprintf(tmp, sizeof tmp, "%s/run", d);
    f = fopen(tmp, "r");
    char out[96] = "";
    if (f) {
        usize got = fread(out, 1, sizeof out - 1, f);
        out[got] = 0;
        fclose(f);
    }
    t_ok(strstr(out, "4 2 7 5 9 6 3") != NULL,
         "the folded seats read back: %s", out);
}

// PERF P8 lever 1, stage 3: the fold's SECOND WAVE — the match
// scrutinee park and the index/slice pair tails join the death-tail
// fold. The stage-2 predicate (the released value's own slot IS the
// operand) carries to both: the scrutinee's park sb is the match's
// own slots (the divergence paths already fold through emit_cleanup
// since stage 2), and every pair tail releases a pair the seat
// itself parked (borrow_pair/park_pair's fresh slots; len()'s
// operand park). Per folded shape the fn body's WAT must carry ZERO
// whole-call k.release/k.srelease rows AND >=1 k.release_dead row.
// The kept shapes pin the refusal classes: the borrowed pair tail
// carries NO death at all (the elision's zero-death law — the fold
// must never mint one), the nested-index store's parked receiver
// dies folded while its old cell's MEMORY-BORNE retire keeps its
// whole srelease, and the managed-enum cell overwrite's old payload
// dies through the memory walk (whole, never folded). A stage-2
// finding this row also records honestly: the value-flow
// emit_index_store has no live callers (the assign seat rides the
// target flow, emit_index_store_target), so its three folded tails
// are interface-honest maintenance — the live store seat is pinned
// here through the target flow.
static void p8_death_tail_fold3(void) {
    const char *d = freshdir();
    char src[1600], p[256], cmd[700];
    snprintf(src, sizeof src,
             "enum Mood { Hot(string), Cold, }\n"
             "fn mk(i: i64) -> string {\n"
             "  return \"xy\";\n"
             "}\n"
             "fn scrut(m: Mood) -> i64 {\n"
             "  return match m {\n"
             "    Mood.Hot(s) => len(s) as i64,\n"
             "    Mood.Cold => 0,\n"
             "  };\n"
             "}\n"
             "fn ixtail() -> i64 {\n"
             "  return mk(1)[1] as i64;\n"
             "}\n"
             "fn sltail() -> i64 {\n"
             "  return len(mk(2)[0..2]) as i64;\n"
             "}\n"
             "fn lentail() -> i64 {\n"
             "  return len(mk(3)) as i64;\n"
             "}\n"
             "fn storenested() -> i64 {\n"
             "  let mut m: [][]string = make([][]string, 2, "
             "make([]string, 2, \"ab\"));\n"
             "  m[0][1] = \"z\";\n"
             "  return len(m[0][1]) as i64;\n"
             "}\n"
             "fn borrowread(s: string, i: i64) -> i64 {\n"
             "  return s[i as i32] as i64;\n"
             "}\n"
             "fn memwalk() -> i64 {\n"
             "  let mut ms: []Mood = make([]Mood, 2, Mood.Hot(\"w\"));\n"
             "  ms[0] = Mood.Cold;\n"
             "  return 4;\n"
             "}\n"
             "fn main() -> i32 {\n"
             "  printf(\"{} {} {} {} {} {} {}\\n\", "
             "scrut(Mood.Hot(\"abcd\")), ixtail(), sltail(), "
             "lentail(), storenested(), borrowread(\"abc\", 1), "
             "memwalk());\n"
             "  return 0;\n"
             "}\n");
    snprintf(p, sizeof p, "%s/p83.rho", d);
    FILE *f = fopen(p, "w");
    if (!f) { t_ok(0, "p83 probe source unwritable"); return; }
    fputs(src, f);
    fclose(f);
    snprintf(cmd, sizeof cmd,
             "./build/rho build %s/p83.rho -o %s/p83.wasm --emit-wat "
             ">%s/out 2>&1", d, d, d);
    t_eq_i64((i64)sh(cmd), 0);
    char wat[256], tmp[256];
    snprintf(wat, sizeof wat, "%s/p83.wasm.wat", d);
    u32 rid = 0, sid = 0, did = 0;
    const char *kernels[3] = { "k.release", "k.srelease",
                               "k.release_dead" };
    u32 *ids[3] = { &rid, &sid, &did };
    for (int ki = 0; ki < 3; ki++) {
        snprintf(tmp, sizeof tmp, "%s/sid", d);
        snprintf(cmd, sizeof cmd,
                 "awk '/\\(func \\$f[0-9]+_%s/{"
                 "if(match($0,/\\$f[0-9]+/))"
                 "{print substr($0,RSTART+2,RLENGTH-2)}}' %s | head -1 > %s",
                 kernels[ki], wat, tmp);
        (void)sh(cmd);
        char sid2[64] = "";
        f = fopen(tmp, "r");
        if (f) {
            if (fscanf(f, "%63s", sid2) != 1) sid2[0] = 0;
            fclose(f);
        }
        t_ok(sid2[0], "the %s kernel fn is present", kernels[ki]);
        if (sid2[0]) *ids[ki] = (u32)atoi(sid2);
    }
    if (!rid || !sid || !did) return;
    // per-fn body call counts. The folded shapes: scrut (the match
    // scrutinee park), ixtail (the index-read tail), sltail (the
    // slice tail), lentail (the len() operand tail), storenested
    // (the target-flow store tail over a parked nested-index
    // receiver). The kept shapes: borrowread (a borrowed pair tail
    // carries NO death at all), storenested's own whole srelease
    // (the old pair cell's memory-borne retire, exactly 1), memwalk
    // (the managed-enum cell overwrite's old payload rides the
    // memory walk — its whole srelease stays)
    static const char *fns[] = { "scrut", "ixtail", "sltail",
                                 "lentail", "storenested",
                                 "borrowread", "memwalk" };
    for (int fi = 0; fi < 7; fi++) {
        u32 rel = 0, srel = 0, dead = 0;
        u32 *cids[3] = { &rel, &srel, &dead };
        for (int ki = 0; ki < 3; ki++) {
            snprintf(tmp, sizeof tmp, "%s/cnt", d);
            snprintf(cmd, sizeof cmd,
                     "awk '/func \\$f[0-9]+_%s[ ,]/{inf=1} "
                     "inf&&$0~/call %u$/{n++} "
                     "/^  \\)/{if(inf){print n+0; exit}}' %s > %s",
                     fns[fi], *ids[ki], wat, tmp);
            (void)sh(cmd);
            f = fopen(tmp, "r");
            if (f) {
                if (fscanf(f, "%u", cids[ki]) != 1) *cids[ki] = 0;
                fclose(f);
            }
        }
        if (fi <= 3) {
            // the folded shapes: zero whole-call deaths + the inline
            // body's own release_dead row(s)
            t_ok(rel == 0 && srel == 0,
                 "%s: zero whole-call death rows (%u/%u)", fns[fi],
                 rel, srel);
            t_ok(dead >= 1, "%s: the inline death tail fires (%u)",
                 fns[fi], dead);
        } else if (fi == 4) {
            // the store tail folds, and the OLD pair cell's death
            // keeps its memory-borne whole call — exactly one (the
            // elem-address retire at the cell; never the fold's)
            t_ok(rel == 0 && srel == 1,
                 "storenested: the tail folds, the old cell stays "
                 "whole (%u/%u)", rel, srel);
            t_ok(dead >= 1, "storenested: the inline death tail "
                 "fires (%u)", dead);
        } else if (fi == 5) {
            // the borrowed pair tail: no death exists to fold — the
            // elision's zero-death law (a whole call here would mean
            // the fold minted a death the pair never owned)
            t_ok(rel == 0 && srel == 0,
                 "the borrowed pair tail carries no death at all "
                 "(%u/%u)", rel, srel);
        } else {
            // the memory walk: the old Hot cell's payload dies
            // through emit_enum_ref_walk_mem — its whole srelease
            // stays (the walk reads through an address; the
            // slot-borne predicate cannot carry it)
            t_ok(srel >= 1,
                 "the memory walk keeps its whole srelease (%u)",
                 srel);
        }
    }
    // the read-backs: every folded shape answers (scrut 4 = the
    // payload's len; ixtail 121 = 'y'; sltail/lentail 2; storenested
    // 1 = len("z"); borrowread 98 = 'b'; memwalk 4)
    snprintf(cmd, sizeof cmd, "./build/rho run %s/p83.rho >%s/run 2>&1",
             d, d);
    (void)sh(cmd);
    snprintf(tmp, sizeof tmp, "%s/run", d);
    f = fopen(tmp, "r");
    char out[96] = "";
    if (f) {
        usize got = fread(out, 1, sizeof out - 1, f);
        out[got] = 0;
        fclose(f);
    }
    t_ok(strstr(out, "4 121 2 2 1 98 4") != NULL,
         "the stage-3 seats read back: %s", out);
}

static Test tests[] = {
    { "canary byte-identical", canary_byte_identical },
    { "p3 borrow-pair elision", p3_borrow_elision },
    { "p3 store-pair elision", p3_store_pair_elision },
    { "p8 death-tail fold", p8_death_tail_fold },
    { "p8 death-tail fold stage 3", p8_death_tail_fold3 },
    { "symbol policy", symbol_policy },
    { "emit-wat completeness", emit_wat_complete },
    { "forward calls emit", forward_calls_emit },
    { "defer call + assign", defer_call_and_assign },
    { "make-fill managed elements", make_fill_managed_elements },
    { "run tolerates name section", run_tolerates_name_section },
    { NULL, NULL },
};

Suite sym_suite(void) {
    Suite s = { "sym", tests };
    return s;
}
