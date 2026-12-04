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
// carries no k.retain call for the receiver read AND no inlined
// release tail, i.e. no k.release_dead row), the same store
// through a field-chain receiver `a.t.n = v` (the chain's value is
// a temporary the store's pair must retire — both rows survive),
// and the CAPTURED shape `capstamp` (a closure literal captures
// the receiver mid-fn: the box takes its own +1 at the literal and
// the closure value's death releases it, so both rows survive
// there too — inside the closure body the binding loads from the
// box, never a frame slot, which is the elision's capture refusal).
// The counts read from --emit-wat, the p3 row's own pattern; the
// artifact's run pins the payload's behavior.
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
            t_eq_i64(cnt[0], 0);
            t_eq_i64(cnt[1], 0);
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

static Test tests[] = {
    { "canary byte-identical", canary_byte_identical },
    { "p3 borrow-pair elision", p3_borrow_elision },
    { "p3 store-pair elision", p3_store_pair_elision },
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
