// emtest.c — the emitter battery (B6.3): compile-and-run programs
// judged by stdout and exit code, through the real CLI binary.

#include "selftest.h"

#include <sys/wait.h>
#include <unistd.h>

// Run `rho run <file>` (capture stdout); returns the exit code.
static int run_prog(const char *src, const char *extra_arg,
                    char *out_buf, usize out_cap, usize *out_len) {
    static int seq;
    static char dir[64];
    snprintf(dir, sizeof dir, "/tmp/rho-emtest-%d", ++seq);
    char cmd[128];
    snprintf(cmd, sizeof cmd, "mkdir -p %s", dir);
    system(cmd);
    char path[128];
    snprintf(path, sizeof path, "%s/main.rho", dir);
    FILE *f = fopen(path, "w");
    if (!f) return -1;
    fputs(src, f);
    fclose(f);

    // capture stdout and the exit code
    char pcap[128], full[384];
    snprintf(pcap, sizeof pcap, "%s/out.txt", dir);
    if (extra_arg)
        snprintf(full, sizeof full,
                 "./build/rho run %s %s >%s 2>/dev/null; echo $? >%s/code",
                 path, extra_arg, pcap, dir);
    else
        snprintf(full, sizeof full,
                 "./build/rho run %s >%s 2>/dev/null; echo $? >%s/code",
                 path, pcap, dir);
    int rc = system(full);
    (void)rc;

    if (out_buf && out_cap) {
        FILE *o = fopen(pcap, "rb");
        if (o) {
            *out_len = fread(out_buf, 1, out_cap - 1, o);
            out_buf[*out_len] = 0;
            fclose(o);
        } else {
            out_buf[0] = 0;
            *out_len = 0;
        }
    }
    int code = -1;
    char cpath[160];
    snprintf(cpath, sizeof cpath, "%s/code", dir);
    FILE *cf = fopen(cpath, "r");
    if (cf) {
        if (fscanf(cf, "%d", &code) != 1) code = -1;
        fclose(cf);
    }
    return code;
}

// Run capturing stderr instead (panic lines ride fd 2).
static int run_prog_err(const char *src, char *out_buf, usize out_cap,
                        usize *out_len) {
    static int seq;
    static char dir[64];
    snprintf(dir, sizeof dir, "/tmp/rho-emtest-e%d", ++seq);
    char cmd[128];
    snprintf(cmd, sizeof cmd, "mkdir -p %s", dir);
    system(cmd);
    char path[128], pcap[128], full[384];
    snprintf(path, sizeof path, "%s/main.rho", dir);
    FILE *f = fopen(path, "w");
    if (!f) return -1;
    fputs(src, f);
    fclose(f);
    snprintf(pcap, sizeof pcap, "%s/err.txt", dir);
    snprintf(full, sizeof full,
             "./build/rho run %s 2>%s >/dev/null; echo $? >%s/code",
             path, pcap, dir);
    (void)system(full);
    if (out_buf && out_cap) {
        FILE *o = fopen(pcap, "rb");
        if (o) {
            *out_len = fread(out_buf, 1, out_cap - 1, o);
            out_buf[*out_len] = 0;
            fclose(o);
        } else {
            out_buf[0] = 0;
            *out_len = 0;
        }
    }
    int code = -1;
    char cpath[160];
    snprintf(cpath, sizeof cpath, "%s/code", dir);
    FILE *cf = fopen(cpath, "r");
    if (cf) {
        if (fscanf(cf, "%d", &code) != 1) code = -1;
        fclose(cf);
    }
    return code;
}

static void hello(void) {
    char out[256];
    usize len = 0;
    int code = run_prog(
        "fn main() { printf(\"Hello, world!\\n\"); return; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "Hello, world!\n");
}

static void exit_codes(void) {
    char out[8];
    usize len = 0;
    int code = run_prog("fn main() -> i32 { return 7; }\n",
                        NULL, out, sizeof out, &len);
    t_eq_i64(code, 7);
    code = run_prog("fn main() -> i32 { return 0; }\n",
                    NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
}

static void arith_and_control(void) {
    char out[8];
    usize len = 0;
    // while: sum 1..10 = 55
    int code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut s = 0;\n"
        "  let mut i = 1;\n"
        "  while i <= 10 { s += i; i += 1; }\n"
        "  return s;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 55);
    // loop + break
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut i = 0;\n"
        "  loop {\n"
        "    i += 3;\n"
        "    if i > 20 { break; }\n"
        "  }\n"
        "  return i;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 21);
    // if/else value + &&/|| with observable short-circuiting
    code = run_prog(
        "struct C { n: i32 }\n"
        "fn C.bump(mut self) -> bool { self.n += 1; return true; }\n"
        "fn main() -> i32 {\n"
        "  let mut c = C { n: 0 };\n"
        "  let a = true || c.bump();\n"      // rhs must NOT run
        "  if a && c.n == 0 { return 5; }\n" // && rhs DID run (n read)
        "  return 6;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut r = 0;\n"
        "  if false && panic(\"must not run\") { return 1; }\n"
        "  if true || panic(\"must not run\") { r = 5; }\n"
        "  return r;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
    // i64 lane
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let big: i64 = 4000000000;\n"
        "  let d = big / 1000000000;\n"
        "  return d as i32;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 4);
    // f64 + as saturate
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let f = 2.5;\n"
        "  let g = f * 4.0;\n"
        "  return g as i32;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 10);
    // wrap: 2147483647 + 1 wraps to MIN
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let m: i32 = 2147483647;\n"
        "  let w = m + 1;\n"
        "  if w < 0 { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
}

static void panic_catalog(void) {
    char out[64];
    usize len = 0;
    // runtime /0 (comptime /0 is a compile error, not a panic)
    int code = run_prog(
        "fn main() -> i32 { let d = 0; return 5 / d; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
    // %0
    code = run_prog(
        "fn main() -> i32 { let d = 0; return 5 % d; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
    // MIN / -1 = MIN (defined, not a panic): (-2147483648)/(-1) < 0
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let m: i32 = -2147483648;\n"
        "  let n: i32 = -1;\n"
        "  let q = m / n;\n"
        "  if q < 0 { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
    // shifts mask: 1 << 33 shifts by 1
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let s: i32 = 1 << 33;\n"
        "  if s == 2 { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
}

static void calls_and_set(void) {
    char out[64];
    usize len = 0;
    int code = run_prog(
        "fn add(a: i32, b: i32) -> i32 { return a + b; }\n"
        "fn main() -> i32 { return add(20, 22); }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // user fn calling user fn + prelude assert passing
    code = run_prog(
        "fn twice(x: i32) -> i32 { return x * 2; }\n"
        "fn main() -> i32 {\n"
        "  assert(true);\n"
        "  return twice(twice(10));\n"
        "}\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 40);
    // assert(false) panics with the message
    code = run_prog(
        "fn main() -> i32 { assert(1 > 2); return 0; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
    // --set drives comptime pruning at emission
    code = run_prog(
        "const MODE: i32 = 0;\n"
        "fn main() -> i32 {\n"
        "  if MODE == 1 { return 1; }\n"
        "  return 2;\n"
        "}\n",
        "--set MODE=1", out, sizeof out, &len);
    t_eq_i64(code, 1);
}

// Labeled break/continue over nested loops, else-if chains as block
// tails, block values in let position.
static void control_shapes(void) {
    char out[8];
    usize len = 0;
    // labeled continue: outer sums 1..3 skipping evens via inner loop
    int code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut total = 0;\n"
        "  outer: loop {\n"
        "    total += 1;\n"
        "    if total > 6 { break; }\n"
        "    inner: while total < 100 {\n"
        "      total += 1;\n"
        "      if total % 2 == 0 { continue outer; }\n"
        "    }\n"
        "  }\n"
        "  return total;\n"
        "}\n", NULL, out, sizeof out, &len);
    // walk: t=1 -> inner: t=2 (even -> continue outer) -> t=3 -> inner
    // t=4 (continue outer) -> t=5 -> inner t=6 (continue outer) -> t=7
    // -> break. 7.
    t_eq_i64(code, 7);
    // labeled break from a nested while inside a loop
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut n = 0;\n"
        "  outer: while true {\n"
        "    while true { n += 5; break outer; }\n"
        "  }\n"
        "  return n;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
    // if/else-if/else chain as the block tail (expression position)
    code = run_prog(
        "fn pick(x: i32) -> i32 {\n"
        "  return if x < 0 { 0 - 1 } else if x == 0 { 0 } else { x + 1 };\n"
        "}\n"
        "fn main() -> i32 { return pick(41); }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // block tail value in let position + unary/bitwise battery
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let a = { let x = 6; let y = 7; x * y };\n"
        "  let b = !false && !!true;\n"
        "  let c = ~0 & 0xFF;\n"
        "  let d = 1 | 2 ^ 6;   // ^ (level 2) tighter than | (level 1): 1|4\n"
        "  let e = 1 << 10 >> 5;\n"
        "  if b && a == 42 && c == 255 && d == 5 && e == 32 { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
}

// printf routing over the scalar text kinds, in order.
static void printf_routing(void) {
    char out[256];
    usize len = 0;
    int code = run_prog(
        "fn main() {\n"
        "  printf(\"a={} b={} c={} s={} t={}\\n\", 1, -2, 3000000000 as i64, \"str\", true);\n"
        "  return;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "a=1 b=-2 c=3000000000 s=str t=true\n");
    // u64/usize lanes + multiple holes with no trailing text
    code = run_prog(
        "fn main() {\n"
        "  let big: u64 = 18446744073709551615;\n"
        "  printf(\"{} and {}\", big, 42);\n"
        "  return;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "18446744073709551615 and 42");
    // placeholder count mismatch is a compile error (exit 1)
    code = run_prog(
        "fn main() { printf(\"{} {}\", 1); return; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
    // prelude assert: pass and fail (panic -> 101)
    code = run_prog(
        "fn main() -> i32 { assert(2 > 1); return 3; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 3);
    code = run_prog(
        "fn main() -> i32 { assert(1 > 2); return 0; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
    // panic(expr) as the divergence expression
    code = run_prog(
        "fn main() -> i32 {\n"
        "  if true { panic(\"boom\"); }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
    // the panic line survives a prior number print (the prefix no
    // longer shares the number buffer)
    char err[128];
    usize elen = 0;
    code = run_prog_err(
        "fn main() -> i32 {\n"
        "  printf(\"{}\", 42);\n"
        "  panic(\"boom\");\n"
        "}\n", err, sizeof err, &elen);
    t_eq_i64(code, 101);
    t_eq_str(err, "panic: boom\n");
    // float text: exact, round-tripping, deterministic
    code = run_prog(
        "fn main() {\n"
        "  printf(\"|{}|{}|{}|{}|{}|{}|{}|{}|\\n\", 2.5, 0.1, 1.0, -42.75,"
        " 100.0, 0.5, 1e30 as f64, 5e-324 as f64);\n"
        "  return;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out,
             "|2.5|0.10000000000000001|1.0|-42.75|100.0|0.5|"
             "1e30|4.9406564584124654e-324|\n");
    // f32 promotes; inf/nan via computation (IEEE semantics)
    code = run_prog(
        "fn main() {\n"
        "  let f: f32 = 1.5;\n"
        "  let big: f64 = 1e308;\n"
        "  let z: f64 = 0.0;\n"
        "  printf(\"{} {} {} {}\\n\", f, big * 10.0, z / z, -big * 10.0);\n"
        "  return;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "1.5 inf nan -inf\n");
}

// The as-matrix over lanes (truncating ints, saturating float->int).
static void as_conversions(void) {
    char out[8];
    usize len = 0;
    int code = run_prog(
        "fn main() -> i32 {\n"
        "  let a: i64 = 5000000000;\n"
        "  if a as i32 == 705032704 { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let f: f64 = 3.9;\n"
        "  let g: f64 = -3.9;\n"
        "  let big: f64 = 1e30;\n"
        "  if f as i32 == 3 && g as i32 == -3 && big as i32 == 2147483647 {\n"
        "    return 2;\n"
        "  }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 2);
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let i: i32 = 7;\n"
        "  let d = i as f64 / 2.0;\n"
        "  let s = d as f32;\n"
        "  if d == 3.5 && s as f64 == 3.5 { return 4; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 4);
}

// B7.1: struct references — literals, field access/stores, methods,
// associated fns, aliasing, zero-safe defaults, rc reclamation at
// scale, defer LIFO on every exit path.
static void structs_and_rc(void) {
    char out[128];
    usize len = 0;
    int code = run_prog(
        "struct Pt { x: i32, y: i32 }\n"
        "fn Pt.mag2(self) -> i32 { return self.x * self.x + self.y * self.y; }\n"
        "fn Pt.zero() -> Pt { return Pt { x: 0, y: 0 }; }\n"
        "fn build(v: i32) -> Pt { return Pt { x: v, y: v }; }\n"
        "fn main() -> i32 {\n"
        "  let p = Pt { x: 3, y: 4 };\n"
        "  let q = p;\n"
        "  let mut z = Pt.zero();\n"
        "  z.x = p.mag2();\n"
        "  z.y = build(2).mag2();\n"
        "  if z.x != 25 || z.y != 8 || q.x != 3 { return 1; }\n"
        "  z.y += 10;\n"
        "  if z.y != 18 { return 2; }\n"
        "  return 100;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 100);
    // zero-safe omitted fields read zero; overwrite retires the old
    code = run_prog(
        "struct Node { v: i32 }\n"
        "struct Wrap { inner: Node, late: Node, n: i32 }\n"
        "fn main() -> i32 {\n"
        "  let a = Node { v: 1 };\n"
        "  let b = Node { v: 2 };\n"
        "  let mut w = Wrap { inner: a, late: b, n: 0 };\n"
        "  if w.n != 0 { return 1; }\n"
        "  w.late = a;\n"
        "  if w.late.v != 1 || w.inner.v != 1 { return 2; }\n"
        "  w.n = 5;\n"
        "  return w.n;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
    // rc reclamation at scale: 200k nested objects, both runtimes
    code = run_prog(
        "struct Node { v: i64 }\n"
        "struct Wrap { inner: Node, tag: i64 }\n"
        "fn main() -> i32 {\n"
        "  let mut total: i64 = 0;\n"
        "  let mut i: i64 = 0;\n"
        "  while i < 200000 {\n"
        "    let n = Node { v: i };\n"
        "    let w = Wrap { inner: n, tag: i };\n"
        "    total += w.inner.v + w.tag;\n"
        "    i += 1;\n"
        "  }\n"
        "  if total != 39999800000 { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    // defer LIFO at scope exit + through return
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut order = 0;\n"
        "  {\n"
        "    defer order += 1;\n"
        "    defer order += 10;\n"
        "  };\n"
        "  if order != 11 { return 1; }\n"
        "  {\n"
        "    defer order += 100;\n"
        "    return 7;\n"
        "  };\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 7);
    // printf of a struct's fields after heavy churn
    code = run_prog(
        "struct P { a: i32, b: f64, s: string }\n"
        "fn main() {\n"
        "  let mut i = 0;\n"
        "  while i < 1000 {\n"
        "    let p = P { a: i, b: 0.5, s: \"x\" };\n"
        "    if p.a < 0 { return; }\n"
        "    i += 1;\n"
        "  }\n"
        "  let q = P { a: 42, b: 2.5, s: \"hey\" };\n"
        "  printf(\"{} {} {}\\n\", q.a, q.b, q.s);\n"
        "  return;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "42 2.5 hey\n");
}

static void build_determinism(void) {
    // the same program builds byte-identically twice
    static char dir[64];
    snprintf(dir, sizeof dir, "/tmp/rho-emtest-det");
    system("rm -rf /tmp/rho-emtest-det && mkdir -p /tmp/rho-emtest-det");
    FILE *f = fopen("/tmp/rho-emtest-det/main.rho", "w");
    fputs("fn main() { printf(\"det\\n\"); return; }\n", f);
    fclose(f);
    int rc1 = system("./build/rho build /tmp/rho-emtest-det/main.rho "
                     "-o /tmp/rho-emtest-det/a.wasm 2>/dev/null");
    int rc2 = system("./build/rho build /tmp/rho-emtest-det/main.rho "
                     "-o /tmp/rho-emtest-det/b.wasm 2>/dev/null");
    (void)rc1; (void)rc2;
    int diff = system("cmp -s /tmp/rho-emtest-det/a.wasm "
                      "/tmp/rho-emtest-det/b.wasm");
    t_eq_i64((i64)diff, 0);
    // wasm-validate (external leg, dev dep): best-effort when present
    if (system("command -v wasm-validate >/dev/null 2>&1") == 0) {
        int bad = system("wasm-validate /tmp/rho-emtest-det/a.wasm "
                         "2>/dev/null");
        t_eq_i64((i64)bad, 0);
    }
}

// The external legs over a representative program set: wasm-validate
// every emitted binary, and (when wasmtime is present) run it there
// and require identical stdout + exit vs the in-process interpreter.
// The in-process legs are lenient by design — these legs are what
// catch writer/loader pairs that agree on the wrong bytes.
static void external_legs(void) {
    const char *progs[] = {
        "fn main() { printf(\"Hello, world!\\n\"); return; }\n",
        "fn main() -> i32 {\n"
        "  let mut s = 0;\n"
        "  let mut i = 1;\n"
        "  while i <= 10 { s += i; i += 1; }\n"
        "  printf(\"sum={}\\n\", s);\n"
        "  return s;\n"
        "}\n",
        "fn main() -> i32 {\n"
        "  let mut i = 0;\n"
        "  loop { i += 3; if i > 20 { break; } }\n"
        "  printf(\"i={}\\n\", i);\n"
        "  return i;\n"
        "}\n",
        "fn fib(n: i32) -> i32 { if n < 2 { return n; } "
        "return fib(n - 1) + fib(n - 2); }\n"
        "fn main() -> i32 { printf(\"fib={}\\n\", fib(15)); return 0; }\n",
        "fn main() -> i32 { let d = 0; printf(\"x\"); return 5 / d; }\n",
        "fn main() {\n"
        "  let a = 3 > 2 && 2 > 1;\n"
        "  printf(\"a={} n={}\\n\", a, 5 * 2);\n"
        "  return;\n"
        "}\n",
        // float text: exact rational digits, wasmtime must agree
        "fn main() {\n"
        "  printf(\"|{}|{}|{}|{}|{}\\n\", 2.5, 0.1, 1e308 * 10.0,"
        " 0.0 / 0.0, 5e-324 as f64);\n"
        "  return;\n"
        "}\n",
    };
    int want_exits[] = { 0, 55, 21, 0, 101, 0, 0 };
    const char *want_outs[] = {
        "Hello, world!\n", "sum=55\n", "i=21\n", "fib=610\n", "x",
        "a=true n=10\n",
        "|2.5|0.10000000000000001|inf|nan|4.9406564584124654e-324\n",
    };
    system("rm -rf /tmp/rho-emtest-ext && mkdir -p /tmp/rho-emtest-ext");
    bool have_validate
        = system("command -v wasm-validate >/dev/null 2>&1") == 0;
    bool have_wasmtime
        = system("command -v wasmtime >/dev/null 2>&1") == 0;
    for (usize i = 0; i < sizeof progs / sizeof progs[0]; i++) {
        char path[96], wasm[96];
        snprintf(path, sizeof path, "/tmp/rho-emtest-ext/p%zu.rho", i);
        snprintf(wasm, sizeof path, "/tmp/rho-emtest-ext/p%zu.wasm", i);
        FILE *f = fopen(path, "w");
        fputs(progs[i], f);
        fclose(f);
        char cmd[256];
        snprintf(cmd, sizeof cmd,
                 "./build/rho build %s -o %s 2>/dev/null", path, wasm);
        t_eq_i64((i64)system(cmd), 0);
        if (have_validate) {
            snprintf(cmd, sizeof cmd, "wasm-validate %s 2>/dev/null", wasm);
            t_eq_i64((i64)system(cmd), 0);
        }
        if (!have_wasmtime) continue;
        // wasmtime run: compare exit code and stdout with the in-process leg
        char wt_out[96], code_path[96];
        snprintf(wt_out, sizeof wt_out, "/tmp/rho-emtest-ext/w%zu.txt", i);
        snprintf(code_path, sizeof code_path, "/tmp/rho-emtest-ext/c%zu", i);
        snprintf(cmd, sizeof cmd,
                 "wasmtime run %s >%s 2>/dev/null; echo $? >%s",
                 wasm, wt_out, code_path);
        (void)system(cmd);
        int code = -1;
        FILE *cf = fopen(code_path, "r");
        if (cf) { if (fscanf(cf, "%d", &code) != 1) code = -1; fclose(cf); }
        t_eq_i64(code, want_exits[i]);
        char got[256];
        FILE *of = fopen(wt_out, "rb");
        usize n = 0;
        if (of) { n = fread(got, 1, sizeof got - 1, of); fclose(of); }
        got[n] = 0;
        t_eq_str(got, want_outs[i]);
    }
}

static Test tests[] = {
    { "hello", hello },
    { "exit_codes", exit_codes },
    { "arith_and_control", arith_and_control },
    { "panic_catalog", panic_catalog },
    { "calls_and_set", calls_and_set },
    { "control_shapes", control_shapes },
    { "structs_and_rc", structs_and_rc },
    { "printf_routing", printf_routing },
    { "as_conversions", as_conversions },
    { "build_determinism", build_determinism },
    { "external_legs", external_legs },
    { 0, 0 },
};

Suite emit_suite(void) {
    Suite s = { "emit", tests };
    return s;
}
