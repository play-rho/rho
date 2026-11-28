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
    char cmd[512];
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
    char cmd[512];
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

// defect 18: only PLAIN fns ride as values — anchors, generics,
// and variadics refuse with the named diagnostic (emit stage)
static void fn_value_refusals(void) {
    char err[512];
    usize len = 0;
    (void)run_prog_err(
        "fn ident[T](x: T) -> T { return x; }\n"
        "fn main() -> i32 { let f = ident; return 0; }\n",
        err, sizeof err, &len);
    t_ok(strstr(err, "cannot be taken as a value") != NULL,
         "generic as value refuses: %.200s", err);
    (void)run_prog_err(
        "fn main() -> i32 { let p = printf; return 0; }\n",
        err, sizeof err, &len);
    t_ok(strstr(err, "cannot be taken as a value") != NULL,
         "anchor as value refuses: %.200s", err);
    (void)run_prog_err(
        "fn sum(rest: i32...) -> i32 { return 0; }\n"
        "fn main() -> i32 { let f = sum; return 0; }\n",
        err, sizeof err, &len);
    t_ok(strstr(err, "cannot be taken as a value") != NULL,
         "variadic as value refuses: %.200s", err);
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
        "  'outer: loop {\n"
        "    total += 1;\n"
        "    if total > 6 { break; }\n"
        "    'inner: while total < 100 {\n"
        "      total += 1;\n"
        "      if total % 2 == 0 { continue 'outer; }\n"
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
        "  'outer: while true {\n"
        "    while true { n += 5; break 'outer; }\n"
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

// B3 (W.R19): the sigil labels, the value-carrying break and the
// loop expression — the emit shapes judged by behavior (the value
// lanes, the pair lanes, the overwrite defense, the diverging form)
static void b3_loop_expr(void) {
    char out[128];
    usize len = 0;
    // the loop's value is its break's: an i32 round trip
    int code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut i = 0;\n"
        "  let x: i32 = 'l: loop {\n"
        "    i += 1;\n"
        "    if i == 5 { break 'l i * 2; }\n"
        "  };\n"
        "  return x;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 10);
    // a pair-lane loop value (string = ptr+len): the break's value
    // parks in both slots and the let owns it
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut n = 0;\n"
        "  let s = 'pick: loop {\n"
        "    n += 1;\n"
        "    if n > 2 { break 'pick \"done\"; }\n"
        "  };\n"
        "  printf(\"{} {}\\n\", s, n);\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "done 3") != NULL, "the string loop value renders: %s", out);
    // the labeled while keeps its unit target (sigil'd form)
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut n = 0;\n"
        "  'top: while true {\n"
        "    n += 1;\n"
        "    if n == 4 { break 'top; }\n"
        "  }\n"
        "  return n;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 4);
    // a loop expression as the fn's return tail
    code = run_prog(
        "fn f() -> i64 {\n"
        "  return 'r: loop { break 'r 42 as i64; };\n"
        "}\n"
        "fn main() -> i32 { return f() as i32; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // a diverging loop (no breaks) types unit and refuses the value
    // seat at check — here it compiles as a statement and the code
    // after it stays reachable through the loop's own exit-free law
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut n = 0;\n"
        "  'spin: loop {\n"
        "    n += 1;\n"
        "    if n == 3 { break 'spin; }\n"
        "  }\n"
        "  return n;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 3);
}

// B3's sharp shapes (the session's edge sweep): a loop expression
// as a fn argument, nested value-loops breaking to each, and a
// loop expression as a match arm's value
static void b3_edge_shapes(void) {
    char out[64];
    usize len = 0;
    int code = run_prog(
        "fn take(x: i32) -> i32 { return x; }\n"
        "fn main() -> i32 {\n"
        "  let outer = 'o: loop {\n"
        "    let inner = 'i: loop {\n"
        "      break 'i take('a: loop { break 'a 7; });\n"
        "    };\n"
        "    if inner == 7 { break 'o inner * 2; }\n"
        "  };\n"
        "  printf(\"{}\\n\", outer);\n"
        "  return 0;\n"
        "}\n", out, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "14") != NULL, "the nested loop-expr chain answers 14: %s", out);
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let o: Option[i32] = Option.Some(3);\n"
        "  let mut hits = 0;\n"
        "  let v = match o {\n"
        "    Option.Some(n) => 'a: loop {\n"
        "      hits += 1;\n"
        "      if hits == 2 { break 'a n * 10; }\n"
        "    },\n"
        "    Option.None => 0,\n"
        "  };\n"
        "  printf(\"{} {}\\n\", v, hits);\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "30 2") != NULL, "the match-arm loop value answers 30 2: %s", out);
}

// B6 (W.R19): the generic Drop hook fires at the instance's death
// (the walker seats the instantiated method; the T-carrying field
// solves the instance)
static void b6_generic_drop(void) {
    char out[64];
    usize len = 0;
    int code = run_prog(
        "struct Wrap[T] {\n"
        "  pub v: T,\n"
        "}\n"
        "impl[T: Show] Drop for Wrap[T] {\n"
        "  fn drop(mut self) {\n"
        "    printf(\"drop {}\\n\", self.v);\n"
        "  }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let w = Wrap { v: 5 };\n"
        "  printf(\"alive\\n\");\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_ok(strstr(out, "alive") != NULL && strstr(out, "drop 5") != NULL,
         "the generic hook fires at death: %s", out);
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
        "fn main() -> i32 {\n"
        "  let f: f32 = 1.5;\n"
        "  let big: f64 = 1e308;\n"
        "  let z: f64 = 0.0;\n"
        "  printf(\"{} {} {} {}\\n\", f, big * 10.0, z / z, -big * 10.0);\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "1.5 inf nan -inf\n");
    // f32 promotes EXACTLY: the promoted value rides the 17-digit
    // printer (not %.9g) — the digit law behind the old corpus's
    // explained tails; compound /= stays IEEE (never a panic)
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut x = 1.0;\n"
        "  x /= 0.0;\n"
        "  printf(\"{}|{}|{}|{}\\n\", x, 0.1 as f32, 1e-40 as f32,\n"
        "         16777217.0 as f32);\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out,
             "inf|0.10000000149011612|9.9999461011147596e-41|16777216.0\n");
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

// B7.2: enums — all three variant forms, tag dispatch, match with
// binders/guards/or-patterns, match and if as multi-slot values,
// Option/Result + '?', enum == and as i32, 8-byte payloads, nested
// enums, struct fields of enum type.
static void enums_and_match(void) {
    char out[128];
    usize len = 0;
    // dispatch over the three forms; first-match order
    int code = run_prog(
        "enum Shape { Dot, Circle(i32), Rect(i32, i32) }\n"
        "fn main() -> i32 {\n"
        "  match Shape.Circle(5) {\n"
        "    Shape.Dot => { return 1; },\n"
        "    Shape.Circle(r) => { return r; },\n"
        "    Shape.Rect(w, h) => { return w * h; },\n"
        "  }\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
    code = run_prog(
        "enum Shape { Dot, Circle(i32), Rect(i32, i32) }\n"
        "fn main() -> i32 {\n"
        "  match Shape.Rect(3, 6) {\n"
        "    Shape.Dot => { return 1; },\n"
        "    Shape.Circle(r) => { return r; },\n"
        "    Shape.Rect(w, h) => { return w * h; },\n"
        "  }\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 18);
    // unit variants as values, == / != with payloads, as i32 tag
    code = run_prog(
        "enum Shape { Dot, Circle(i32) }\n"
        "fn main() -> i32 {\n"
        "  let a = Shape.Dot;\n"
        "  let b = Shape.Circle(3);\n"
        "  let mut n = 0;\n"
        "  match b { Shape.Circle(r) => { n = r; }, Shape.Dot => { n = 0; }, }\n"
        "  if a == Shape.Dot && b != Shape.Dot { n += 10; }\n"
        "  if b == Shape.Circle(3) { n += 100; }\n"
        "  if (b as i32) == 1 && (a as i32) == 0 { n += 7; }\n"
        "  return n;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 120);
    // guards see or-pattern binders; failing guards fall to later arms
    code = run_prog(
        "enum Shape { Dot, Circle(i32), Rect(i32, i32) }\n"
        "fn main() -> i32 {\n"
        "  match Shape.Circle(4) {\n"
        "    Shape.Circle(r) | Shape.Rect(r, 0) if r > 2 && r < 10 => { return 40 + r; },\n"
        "    Shape.Dot | Shape.Rect(1, 1) => { return 2; },\n"
        "    _ => { return 3; },\n"
        "  }\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 44);
    // or-pattern alternatives that match through their own binder
    code = run_prog(
        "enum Shape { Dot, Circle(i32), Rect(i32, i32) }\n"
        "fn main() -> i32 {\n"
        "  match Shape.Rect(3, 0) {\n"
        "    Shape.Circle(r) | Shape.Rect(r, 0) if r == 3 => { return 100 + r; },\n"
        "    _ => { return 3; },\n"
        "  }\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 103);
    // match as an expression (multi-slot arms) + if over enum values
    code = run_prog(
        "enum Op { Add(i32, i32), Const(i32) }\n"
        "fn eval(o: Op) -> i32 {\n"
        "  return match o { Op.Add(a, b) => { a + b }, Op.Const(v) => { v }, };\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let mut n = eval(Op.Add(20, 22));\n"
        "  let picked = if n == 42 { Op.Const(5) } else { Op.Add(1, 1) };\n"
        "  n += eval(picked);\n"
        "  return n;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 47);
    // 8-byte payloads: i64/f64 lanes, zero-fill, exact round-trips
    code = run_prog(
        "enum Mixed { Small(i32), Big(i64), Exact(f64), Word(string) }\n"
        "fn main() -> i32 {\n"
        "  let b = Mixed.Big(5000000000);\n"
        "  let e = Mixed.Exact(2.5);\n"
        "  let mut n = 0;\n"
        "  match b { Mixed.Big(v) => { n = (v / 1000000000) as i32; }, _ => { n = -1; }, }\n"
        "  match e { Mixed.Exact(x) => { if x == 2.5 { n += 10; } }, _ => { n = -2; }, }\n"
        "  return n;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 15);
    // a string payload (borrowed pair slots) flows through match
    code = run_prog(
        "enum Word { Nothing, Str(string) }\n"
        "fn main() {\n"
        "  match Word.Str(\"hey\") {\n"
        "    Word.Str(s) => { printf(\"s={}\\n\", s); },\n"
        "    Word.Nothing => { printf(\"none\\n\"); },\n"
        "  }\n"
        "  return;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "s=hey\n");
    // nested enums as payloads
    code = run_prog(
        "enum Inner { IA(i32), IB }\n"
        "enum Outer { X(Inner, i32), Y }\n"
        "fn main() -> i32 {\n"
        "  match Outer.X(Inner.IA(9), 2) {\n"
        "    Outer.X(Inner.IA(v), k) => { return v * k; },\n"
        "    Outer.X(Inner.IB, k) => { return k; },\n"
        "    Outer.Y => { return -1; },\n"
        "  }\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 18);
    // struct fields of enum type: init, match, reassignment, zero-safe
    code = run_prog(
        "enum State { Idle, Running(i32), Failed(string) }\n"
        "struct Job { id: i32, state: State }\n"
        "fn main() -> i32 {\n"
        "  let mut j = Job { id: 1, state: State.Running(7) };\n"
        "  match j.state {\n"
        "    State.Idle => { return 0; },\n"
        "    State.Running(n) => { if n != 7 { return 1; } },\n"
        "    State.Failed(msg) => { return 2; },\n"
        "  }\n"
        "  j.state = State.Idle;\n"
        "  if j.state == State.Idle { return 100; }\n"
        "  return 5;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 100);
    // Option/Result + '?' on both channels (generic instantiation via
    // the annotated consumer)
    code = run_prog(
        "fn half(t: i32) -> i32? {\n"
        "  if t % 2 == 1 { return Option.None; }\n"
        "  return Option.Some(t / 2);\n"
        "}\n"
        "fn total(a: i32, b: i32) -> i32? {\n"
        "  let x = half(a)?;\n"
        "  let y = half(b)?;\n"
        "  return Option.Some(x + y);\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  match total(10, 4) { Option.Some(v) => { return v; }, Option.None => { return 0; }, }\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 7);
    code = run_prog(
        "fn parse(k: i32) -> Result[i32, string] {\n"
        "  if k == 1 { return Result.Ok(7); }\n"
        "  return Result.Err(\"bad\");\n"
        "}\n"
        "fn run(k: i32) -> Result[i32, string] {\n"
        "  let v = parse(k)?;\n"
        "  return Result.Ok(v * 10);\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  match run(1) { Result.Ok(n) => { printf(\"ok {}\\n\", n); }, "
        "Result.Err(e) => { printf(\"{}\\n\", e); }, }\n"
        "  match run(9) { Result.Ok(n) => { printf(\"ok {}\\n\", n); }, "
        "Result.Err(e) => { printf(\"{}\\n\", e); }, }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "ok 70\nbad\n");
    // multi-slot if values (the pair-if B7.1 latent bug)
    code = run_prog(
        "fn main() {\n"
        "  let s = if true { \"a\" } else { \"b\" };\n"
        "  printf(\"{}\\n\", s);\n"
        "  return;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "a\n");
    // B7.5 lifted laws: mixed float/int payload slots compare by the
    // LIVE variant's own lanes (tag first), and managed payloads
    // (struct references) ride the engine steps
    code = run_prog(
        "enum Mix { I(i64), F(f64) }\n"
        "fn main() -> i32 {\n"
        "  if Mix.I(1) == Mix.F(1.0) { return 1; }\n"
        "  if Mix.F(-0.0) == Mix.F(0.0) { return 42; }\n"
        "  return 0;\n"
        "}\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    code = run_prog(
        "struct P { x: i32 }\n"
        "enum Bad { Ref(P), No }\n"
        "fn main() -> i32 {\n"
        "  let a = Bad.Ref(P { x: 1 });\n"
        "  let b = Bad.Ref(P { x: 1 });\n"
        "  let c = Bad.Ref(P { x: 2 });\n"
        "  if a == b && a != c && a != Bad.No { return 7; }\n"
        "  return 0;\n"
        "}\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 7);
    // free inference landed (B7.5 part 2): a payload-bearing bare
    // ctor infers its instance; only payload-less variants still
    // need the annotation
    code = run_prog(
        "fn main() -> i32 { let o = Option.Some(3); return 0; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    code = run_prog(
        "fn main() -> i32 { let o = Option.None; return 0; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
}

// The integer width/signedness law (corpus 040/042/043/048/051/052/
// 054/t11): narrow lanes wrap at their width, unsigned ints compare/
// divide/shift logically, `as` truncates two's complement, unsigned
// -> float converts read their bits unsigned, and comptime folds
// compare signed (never as u64 bit patterns).
static void int_width_law(void) {
    char out[128];
    usize len = 0;
    // narrow arithmetic wraps at the operand's width
    int code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut a: i8 = 127;\n"
        "  a += 1;\n"
        "  let mut b: u8 = 255;\n"
        "  b += 1;\n"
        "  let mut c: i16 = 32767;\n"
        "  c = c + 1;\n"
        "  if a == -128 && b == 0 && c == -32768 { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
    // MIN / -1 = MIN at every width (the mul path wraps back)
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let d: i8 = -128;\n"
        "  let m1: i8 = -1;\n"
        "  let q = d / m1;\n"
        "  let r = d % m1;\n"
        "  if q == -128 && r == 0 { return 2; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 2);
    // as truncates/extends two's complement, both signednesses
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let x: i32 = 300;\n"
        "  if x as i8 == 44 && x as u8 == 44 && x as i16 == 300 {\n"
        "    let neg: i32 = -1;\n"
        "    if neg as u32 == 4294967295 {\n"
        "      let big: u64 = 18446744073709551615;\n"
        "      if big as i64 == -1 { return 3; }\n"
        "    }\n"
        "  }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 3);
    // unsigned compares, div, shifts are logical
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let a: u32 = 4000000000;\n"
        "  let b: u64 = 18446744073709551615;\n"
        "  let mut ok = 0;\n"
        "  if a > 1 { ok += 1; }\n"
        "  if b > 1 { ok += 2; }\n"
        "  if a / 1000000000 == 4 { ok += 4; }\n"
        "  let s: u32 = 2147483648;\n"
        "  if s >> 31 == 1 { ok += 8; }\n"
        "  let t: i32 = -2147483648;\n"
        "  if t >> 31 == -1 { ok += 16; }\n"
        "  return ok;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 31);
    // unsigned -> float reads the bits unsigned
    code = run_prog(
        "fn main() {\n"
        "  let big: u64 = 18446744073709551615;\n"
        "  let w: u32 = 4000000000;\n"
        "  printf(\"{} {}\\n\", big as f64, w as f64);\n"
        "  return;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "18446744073709552000.0 4000000000.0\n");
    // narrow shift counts mask by the left width
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let one: i8 = 1;\n"
        "  let s: i8 = one << 9;\n"
        "  if s == 2 { return 4; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 4);
    // comptime folds compare signed: the classic (-51) >= 24 trap
    code = run_prog(
        "fn main() -> i32 {\n"
        "  if ((-51) >= 24) { return 0; }\n"
        "  if ((-3) < (-51)) { return 0; }\n"
        "  if ((-1) == (0 - 1)) { return 5; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
    // string + concatenates (B7.3): fresh counted blocks
    code = run_prog(
        "fn main() -> i32 { let s = \"a\" + \"b\"; "
        "if s == \"ab\" && len(s) == 2 { return 1; } return 0; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
}

// B7.3: strings & slices — counted buffer values, concat chains,
// the amortized append, len/indexing/slicing with bounds panics,
// make (both forms), slice literals, content equality, and the
// counting law over buffer-typed values (struct fields included).
static void strings_and_slices(void) {
    char out[160];
    usize len = 0;
    // concat: pairwise, chains, all-literal pool fold
    int code = run_prog(
        "fn main() -> i32 {\n"
        "  let a = \"a\" + \"b\";\n"
        "  if a == \"ab\" && len(a) == 2 { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
    code = run_prog(
        "fn mk() -> string { return \"b\"; }\n"
        "fn main() -> i32 {\n"
        "  let b = \"x\" + mk() + \"y\" + \"z\";\n"
        "  if b == \"xbyz\" && len(b) == 4 { return 2; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 2);
    // the amortized append: both statement shapes grow a buffer
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut s = \"\";\n"
        "  let mut i = 0;\n"
        "  while i < 100 { s += \"xy\"; i += 1; }\n"
        "  if len(s) != 200 { return 1; }\n"
        "  if s[0] != 120 || s[199] != 121 { return 2; }\n"
        "  return 3;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 3);
    code = run_prog(
        "fn build(tag: string) -> string { return \"[\" + tag + \"]\"; }\n"
        "fn main() -> i32 {\n"
        "  let mut s = \"\";\n"
        "  let mut i = 0;\n"
        "  while i < 500 { s = s + build(\"mid\"); i += 1; }\n"
        "  if len(s) != 2500 { return 1; }\n"
        "  if s[0] != 91 || s[2499] != 93 { return 2; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    // byte indexing and slicing with the bounds panics
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let s = \"abcdef\";\n"
        "  let sub = s[1..4];\n"
        "  if s[0] == 97 && len(sub) == 3 && sub[2] == 100 { return 4; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 4);
    code = run_prog(
        "fn main() -> i32 { let s = \"abc\"; return s[3] as i32; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
    code = run_prog(
        "fn main() -> i32 { let s = \"abc\"; let t = s[2..1]; return 0; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
    // open-ended slicing
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let s = \"abcdef\";\n"
        "  if s[..2] == \"ab\" && s[4..] == \"ef\" && s[..] == s { return 5; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
    // make: the zeroed form (zero-safe) and the filled form (shared)
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let xs = make([]i32, 3, 7);\n"
        "  let ys = make([]i32, 2);\n"
        "  let zs = [1, 2, 3];\n"
        "  let mut sum = 0;\n"
        "  let mut i: usize = 0;\n"
        "  while i < len(xs) { sum += xs[i]; i += 1; }\n"
        "  if ys[0] != 0 || ys[1] != 0 { return 1; }\n"
        "  if zs[0] + zs[1] + zs[2] != 6 { return 2; }\n"
        "  if len(zs) != 3 { return 3; }\n"
        "  return sum;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 21);
    // element stores through indices; compound assigns
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let mut xs = make([]i32, 3, 7);\n"
        "  xs[1] = 40;\n"
        "  xs[2] += 2;\n"
        "  return xs[0] + xs[1] + xs[2];\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 56);
    // zeroed make over a non-zero-safe element refuses (spec 1.3)
    code = run_prog(
        "struct P { x: i32 }\n"
        "fn main() -> i32 { let xs = make([]P, 2); return 0; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
    // slices of slices: contents and element widths
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let xs = [10, 20, 30, 40];\n"
        "  let ys = xs[1..3];\n"
        "  if len(ys) == 2 && ys[0] == 20 && ys[1] == 30 { return 6; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 6);
    // content == across equal/different buffers and literals
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let a = \"ab\" + \"cd\";\n"
        "  let b = \"abc\" + \"d\";\n"
        "  if a == b && a == \"abcd\" && !(a != b) { return 7; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 7);
    // struct fields of string type: walkers release them at death
    code = run_prog(
        "struct Named { name: string, n: i32 }\n"
        "fn main() -> i32 {\n"
        "  let mut i = 0;\n"
        "  while i < 5000 {\n"
        "    let p = Named { name: \"hey\" + \"you\", n: i };\n"
        "    if len(p.name) != 6 { return 1; }\n"
        "    i += 1;\n"
        "  }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    // managed slice elements ride the family walkers (B7.5):
    // literals own their cells' +1s, indexing peeks with +1, stores
    // follow the overwrite law, fills share with per-cell +1s,
    // slicing retains per element, and the block's death releases
    // all through the kind's family walker
    code = run_prog(
        "struct P { x: i32 }\n"
        "fn main() -> i32 {\n"
        "  let seed = P{x: 9};\n"
        "  let mut a = make([]P, 3, seed);\n"
        "  if a[2].x != 9 { return 1; }\n"
        "  let b = P{x: 5};\n"
        "  a[1] = b;\n"
        "  if a[1].x != 5 { return 2; }\n"
        "  let sub = a[0..2];\n"
        "  if len(sub) != 2 || sub[0].x != 9 { return 3; }\n"
        "  let xs = [P{x: 1}, P{x: 2}];\n"
        "  if xs[1].x != 2 { return 4; }\n"
        "  let mut n = 0;\n"
        "  while n < 3000 {\n"
        "    let ys = [P{x: n}];\n"
        "    if ys[0].x != n { return 5; }\n"
        "    n += 1;\n"
        "  }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    // printf over a concatenated value (the +1 releases after write)
    code = run_prog(
        "fn main() {\n"
        "  printf(\"{} {}\\n\", \"a\" + \"b\", len(\"abc\"));\n"
        "  return;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "ab 3\n");
    // format(): every text kind renders into a string VALUE
    code = run_prog(
        "fn main() {\n"
        "  let s = format(\"{} and {} = {} plus {} {}\\n\", 1, -2, 3.5, \"str\", true);\n"
        "  printf(\"{}\", s);\n"
        "  return;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "1 and -2 = 3.5 plus str true\n");
    // format composes: builder results feed further concatenation
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let a = format(\"x{}y\", 7);\n"
        "  let b = \"[\" + a + \"]\";\n"
        "  if len(a) == 3 && a == \"x7y\" && b == \"[x7y]\" { return 8; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 8);
    // format across the float surface (exact rational digits)
    code = run_prog(
        "fn main() {\n"
        "  printf(\"|{}|{}|{}|\\n\", format(\"{}\", 0.1),"
        " format(\"{}\", 1e30 as f64), format(\"{}\", 0.0 / 0.0));\n"
        "  return;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "|0.10000000000000001|1e30|nan|\n");
}

// B7.4: closures and fn values — counted capture boxes, table
// dispatch, variadic calls (fresh rest slices), and self tail calls
// (TCO: deep recursion at O(1) frames).
static void closures_and_calls(void) {
    char out[64];
    usize len = 0;
    // capture-free fn value through a param
    int code = run_prog(
        "fn apply(f: fn(i32) -> i32, v: i32) -> i32 { return f(v); }\n"
        "fn main() -> i32 {\n"
        "  let inc = fn(a: i32) -> i32 { return a + 1; };\n"
        "  return apply(inc, 41);\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // captures: scalars and buffers, by value (+1 per managed)
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let k = 10;\n"
        "  let addk = fn(a: i32) -> i32 { return a + k; };\n"
        "  let s = \"hey\";\n"
        "  let cat = fn(t: string) -> string { return s + t; };\n"
        "  if addk(5) == 15 && cat(\"!\") == \"hey!\" { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 1);
    // closures returned from functions (the box outlives the frame)
    code = run_prog(
        "fn make_adder(k: i32) -> fn(i32) -> i32 {\n"
        "  return fn(a: i32) -> i32 { return a + k; };\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let f = make_adder(7);\n"
        "  let g = make_adder(100);\n"
        "  if f(1) == 8 && g(1) == 101 { return 2; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 2);
    // variadic calls: the rest rides a fresh counted slice
    code = run_prog(
        "fn join(sep: string, parts: string...) -> string {\n"
        "  let mut s = \"\";\n"
        "  let mut i: usize = 0;\n"
        "  while i < len(parts) {\n"
        "    if i > 0 { s += sep; }\n"
        "    s += parts[i];\n"
        "    i += 1;\n"
        "  }\n"
        "  return s;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let t = join(\"-\", \"a\", \"bb\", \"ccc\");\n"
        "  if t == \"a-bb-ccc\" { return 3; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 3);
    // self tail calls run at O(1) frames: 100k deep, no overflow
    code = run_prog(
        "fn count(n: i32, acc: i32) -> i32 {\n"
        "  if n == 0 { return acc; }\n"
        "  return count(n - 1, acc + n);\n"
        "}\n"
        "fn main() -> i32 { return count(100000, 0); }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, 80);   // 5000050000 truncated to 8 bits
    // a tail call through an accumulator the interpreter survives
    code = run_prog(
        "fn sum(n: i32, acc: i64) -> i64 {\n"
        "  if n == 0 { return acc; }\n"
        "  return sum(n - 1, acc + n as i64);\n"
        "}\n"
        "fn main() -> i32 { return (sum(30000, 0) % 251) as i32; }\n",
        NULL, out, sizeof out, &len);
    t_eq_i64(code, (450015000 % 251));
    // managed captures die with the box (walker churn, no leak-trap)
    code = run_prog(
        "fn mktag(tag: string) -> fn() -> string {\n"
        "  return fn() -> string { return \"[\" + tag + \"]\"; };\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let mut i = 0;\n"
        "  while i < 3000 {\n"
        "    let f = mktag(\"x\");\n"
        "    if len(f()) != 3 { return 1; }\n"
        "    i += 1;\n"
        "  }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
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
        // B7.2: enum shapes — dispatch, 8-byte mixed lanes, or+guards
        "enum M { S(i32), B(i64), F(f64), W(string) }\n"
        "fn main() -> i32 {\n"
        "  match M.B(5000000000) { M.B(v) => { printf(\"b={}\\n\", v); },"
        " _ => { printf(\"x\\n\"); }, }\n"
        "  match M.F(0.5) { M.F(x) => { printf(\"f={}\\n\", x); },"
        " _ => { printf(\"x\\n\"); }, }\n"
        "  match M.W(\"hi\") { M.W(s) => { printf(\"w={}\\n\", s); },"
        " _ => { printf(\"x\\n\"); }, }\n"
        "  return 0;\n"
        "}\n",
        "enum R { A, B(i32), C(i32, i32) }\n"
        "fn pick(n: i32) -> R { return if n < 0 { R.A } else if n == 0 { R.B(1) } else { R.C(n, n) }; }\n"
        "fn main() -> i32 {\n"
        "  let mut t = 0;\n"
        "  match pick(4) { R.C(a, 4) | R.B(a) if a == 4 => { t += a; }, _ => { t += 100; }, }\n"
        "  match pick(0) { R.B(v) => { t += v; }, R.A | R.C(1, 1) => { t += 9; }, _ => { t += 100; }, }\n"
        "  printf(\"t={}\\n\", t);\n"
        "  return 0;\n"
        "}\n",
    };
    int want_exits[] = { 0, 55, 21, 0, 101, 0, 0, 0, 0 };
    const char *want_outs[] = {
        "Hello, world!\n", "sum=55\n", "i=21\n", "fib=610\n", "x",
        "a=true n=10\n",
        "|2.5|0.10000000000000001|inf|nan|4.9406564584124654e-324\n",
        "b=5000000000\nf=0.5\nw=hi\n",
        "t=5\n",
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
        char cmd[512];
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

// B7.5 part 1: the comparison layer — tag-dispatched enum ==, the
// eq/hash engines over struct graphs, DAG sharing, deep iterative
// comparison, and the eq cycle panic
static void comparison_layer(void) {
    char out[256];
    usize len = 0;
    // tag dispatch on the LIVE variant's lanes: dynamic strings in a
    // mixed slot compare by CONTENT (a raw lane compare would leak
    // the pooled/dynamic pointer difference)
    int code = run_prog(
        "enum M { S(string), I(i32) }\n"
        "fn main() -> i32 {\n"
        "  let mut s = \"x\";\n"
        "  let mut i: i32 = 0;\n"
        "  while i < 2 { s = s + \"y\"; i = i + 1; }\n"
        "  if len(s) != 3 { return 90; }\n"
        "  let a = M.S(s);\n"
        "  let b = M.S(\"xyy\");\n"
        "  if a == b { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // managed enum payloads ride the engine: struct-ref payloads
    // compare structurally, and nested enum payloads recurse
    code = run_prog(
        "struct Pt { x: i32, y: i32 }\n"
        "enum E { A(i32), B(Pt) }\n"
        "enum W { Wrap(E), No }\n"
        "fn main() -> i32 {\n"
        "  let a = E.B(Pt{ x: 1, y: 2 });\n"
        "  let b = E.B(Pt{ x: 1, y: 2 });\n"
        "  let c = E.B(Pt{ x: 1, y: 3 });\n"
        "  if !(a == b) || !(a != c) { return 1; }\n"
        "  let w1 = W.Wrap(a);\n"
        "  let w2 = W.Wrap(b);\n"
        "  let w3 = W.No;\n"
        "  if !(w1 == w2) || !(w1 != w3) { return 2; }\n"
        "  return 77;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 77);
    // struct fields of enum type: the step dispatches on the tag and
    // compares the live variant's payload slots from the blocks.
    // Defect 49's regression: the pair's len lane read at off+4 —
    // under an 8-byte unified slot that read the extension's zero
    // high word, so same-tag strings compared content-blind (this
    // row's golden rode the bug: "labb" equaled "lab")
    code = run_prog(
        "enum Shape { Dot, Circle(f64), Label(string) }\n"
        "struct Tagged { s: Shape, k: i32 }\n"
        "fn main() -> i32 {\n"
        "  let mut d = \"la\";\n"
        "  let mut i: i32 = 0;\n"
        "  while i < 2 { d = d + \"b\"; i = i + 1; }\n"
        "  if len(d) != 4 { return 90; }\n"
        "  let a = Tagged{ s: Shape.Label(d), k: 1 };\n"
        "  let b = Tagged{ s: Shape.Label(\"labb\"), k: 1 };\n"
        "  let g = Tagged{ s: Shape.Label(\"lab\"), k: 1 };\n"
        "  if a != b { return 1; }\n"
        "  if a == g { return 3; }\n"
        "  let c = Tagged{ s: Shape.Circle(2.0), k: 1 };\n"
        "  let e = Tagged{ s: Shape.Dot, k: 1 };\n"
        "  if a == c || a == e || c == e { return 2; }\n"
        "  if c == (Tagged{ s: Shape.Circle(2.0), k: 1 }) { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // DAG sharing: equal content through shared children, any shape
    code = run_prog(
        "struct Inner { v: i32, tag: string }\n"
        "struct Outer { a: Inner, b: Inner, id: i64 }\n"
        "fn main() -> i32 {\n"
        "  let i1 = Inner{ v: 5, tag: \"x\" };\n"
        "  let i2 = Inner{ v: 5, tag: \"x\" };\n"
        "  let i3 = Inner{ v: 6, tag: \"x\" };\n"
        "  let o1 = Outer{ a: i1, b: i2, id: 99 };\n"
        "  let o2 = Outer{ a: i2, b: i1, id: 99 };\n"
        "  let o3 = Outer{ a: i3, b: i1, id: 99 };\n"
        "  if o1 != o2 { return 1; }\n"
        "  if o1 == o3 { return 2; }\n"
        "  return 40;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 40);
    // deep iterative comparison: 500-deep chains built separately
    // compare equal (comparison depth never consumes the call stack)
    code = run_prog(
        "struct Node { v: i32, next: Next }\n"
        "enum Next { More(Node), End }\n"
        "fn main() -> i32 {\n"
        "  let mut head = Node{ v: 0, next: Next.End };\n"
        "  let mut i: i32 = 0;\n"
        "  while i < 500 {\n"
        "    head = Node{ v: i, next: Next.More(head) };\n"
        "    i = i + 1;\n"
        "  }\n"
        "  let mut head2 = Node{ v: 0, next: Next.End };\n"
        "  let mut j: i32 = 0;\n"
        "  while j < 500 {\n"
        "    head2 = Node{ v: j, next: Next.More(head2) };\n"
        "    j = j + 1;\n"
        "  }\n"
        "  if head != head2 { return 1; }\n"
        "  head2 = Node{ v: -1, next: Next.End };\n"
        "  if head == head2 { return 2; }\n"
        "  return 33;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 33);
    // strong cycles are the defined eq cycle panic (exit 101)
    code = run_prog(
        "struct Node { v: i32, next: Next }\n"
        "enum Next { More(Node), End }\n"
        "fn main() -> i32 {\n"
        "  let mut a = Node{ v: 9, next: Next.End };\n"
        "  let mut b = Node{ v: 9, next: Next.End };\n"
        "  a.next = Next.More(b);\n"
        "  b.next = Next.More(a);\n"
        "  if a == b { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
    // scalar-only structs compare inline; unit structs are equal
    code = run_prog(
        "struct Pt { x: i32, y: i32 }\n"
        "struct Unit { }\n"
        "fn main() -> i32 {\n"
        "  if (Pt{ x: 1, y: 2 }) != (Pt{ x: 1, y: 2 }) { return 1; }\n"
        "  if (Pt{ x: 1, y: 2 }) == (Pt{ x: 2, y: 2 }) { return 2; }\n"
        "  if (Unit{ }) != (Unit{ }) { return 3; }\n"
        "  return 5;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
}

// B7.5 part 1b: the .hash() surface — the byte law pinned end-to-end
// (goldens replicated C-side), equal values hash equal, float
// normalization, and the hash cycle panic
static u64 fnv_bytes(const u8 *d, usize n, u64 acc) {
    for (usize i = 0; i < n; i++)
        acc = (acc ^ (u64)d[i]) * 0x100000001b3ULL;
    return acc;
}
static u64 fnv_u32(u32 v, u64 acc) {
    u8 d[4];
    memcpy(d, &v, 4);
    return fnv_bytes(d, 4, acc);
}
static u64 fnv_u64(u64 v, u64 acc) {
    u8 d[8];
    memcpy(d, &v, 8);
    return fnv_bytes(d, 8, acc);
}

static void hash_surface(void) {
    char out[128];
    usize len = 0;
    // scalar goldens: i32, u64, bool, string, f64 (little-endian bit
    // patterns), f32 — printed as u64
    u64 g_i32 = fnv_u32(1, 0xcbf29ce484222325ULL);
    u64 g_bool = fnv_bytes((const u8 *)"\x01", 1,
                            0xcbf29ce484222325ULL);
    u64 g_str = fnv_bytes((const u8 *)"rho", 3,
                          0xcbf29ce484222325ULL);
    double d25 = 2.5;
    u64 bits;
    memcpy(&bits, &d25, 8);
    u64 g_f64 = fnv_u64(bits, 0xcbf29ce484222325ULL);
    u64 g_z = fnv_u64(0, 0xcbf29ce484222325ULL);  // -0.0 normalized
    int code = run_prog(
        "fn main() -> i32 {\n"
        "  let v: i32 = 1;\n"
        "  let t = true;\n"
        "  let s = \"rho\";\n"
        "  let d = 2.5;\n"
        "  let z = -0.0;\n"
        "  printf(\"{}\\n\", v.hash());\n"
        "  printf(\"{}\\n\", t.hash());\n"
        "  printf(\"{}\\n\", s.hash());\n"
        "  printf(\"{}\\n\", d.hash());\n"
        "  printf(\"{}\\n\", z.hash());\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    char want[256];
    snprintf(want, sizeof want, "%llu\n%llu\n%llu\n%llu\n%llu\n",
             (unsigned long long)g_i32, (unsigned long long)g_bool,
             (unsigned long long)g_str, (unsigned long long)g_f64,
             (unsigned long long)g_z);
    t_eq_i64(code, 0);
    t_eq_str(out, want);
    // -0.0 f64 hashes as +0.0 (already pinned above; the equality
    // law made explicit)
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let z = -0.0;\n"
        "  let p = 0.0;\n"
        "  if z.hash() == p.hash() { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    (void)g_z;
    // struct hash through the engine: fields in declaration order
    u64 g_pt = fnv_u32(2, fnv_u32(1, 0xcbf29ce484222325ULL));
    code = run_prog(
        "struct Pt { x: i32, y: i32 }\n"
        "fn main() -> i32 {\n"
        "  let a = Pt{ x: 1, y: 2 };\n"
        "  printf(\"{}\\n\", a.hash());\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    snprintf(want, sizeof want, "%llu\n", (unsigned long long)g_pt);
    t_eq_i64(code, 0);
    t_eq_str(out, want);
    // enum hash: tag then the live variant's payload — and a
    // scalar-only struct payload folds inline field by field
    u64 g_enum = fnv_u32(7, fnv_u32(1, 0xcbf29ce484222325ULL));
    u64 g_wrap = fnv_u32(2, fnv_u32(1, fnv_u32(1,
                        0xcbf29ce484222325ULL)));
    code = run_prog(
        "struct Pt { x: i32, y: i32 }\n"
        "enum M { S(string), I(i32) }\n"
        "enum E { A(i32), B(Pt) }\n"
        "fn main() -> i32 {\n"
        "  let m = M.I(7);\n"
        "  let w = E.B(Pt{ x: 1, y: 2 });\n"
        "  printf(\"{}\\n\", m.hash());\n"
        "  printf(\"{}\\n\", w.hash());\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    snprintf(want, sizeof want, "%llu\n%llu\n",
             (unsigned long long)g_enum, (unsigned long long)g_wrap);
    t_eq_i64(code, 0);
    t_eq_str(out, want);
    // Option: constructor then payload; equal values hash equal
    u64 g_some = fnv_u32(3, fnv_u32(1, 0xcbf29ce484222325ULL));
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let a: Option[i32] = Option.Some(3);\n"
        "  let b: Option[i32] = Option.Some(3);\n"
        "  printf(\"{}\\n\", a.hash());\n"
        "  if a.hash() != b.hash() { return 1; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    snprintf(want, sizeof want, "%llu\n", (unsigned long long)g_some);
    t_eq_i64(code, 0);
    t_eq_str(out, want);
    // deep hash through the engine: 300-deep chain, two builds equal
    code = run_prog(
        "struct Node { v: i32, next: Next }\n"
        "enum Next { More(Node), End }\n"
        "fn main() -> i32 {\n"
        "  let mut head = Node{ v: 0, next: Next.End };\n"
        "  let mut i: i32 = 0;\n"
        "  while i < 300 {\n"
        "    head = Node{ v: i, next: Next.More(head) };\n"
        "    i = i + 1;\n"
        "  }\n"
        "  let mut head2 = Node{ v: 0, next: Next.End };\n"
        "  let mut j: i32 = 0;\n"
        "  while j < 300 {\n"
        "    head2 = Node{ v: j, next: Next.More(head2) };\n"
        "    j = j + 1;\n"
        "  }\n"
        "  if head.hash() == head2.hash() { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // strong cycles: the hash cycle panic (exit 101)
    code = run_prog(
        "struct Node { v: i32, next: Next }\n"
        "enum Next { More(Node), End }\n"
        "fn main() -> i32 {\n"
        "  let mut a = Node{ v: 9, next: Next.End };\n"
        "  let mut b = Node{ v: 9, next: Next.End };\n"
        "  a.next = Next.More(b);\n"
        "  b.next = Next.More(a);\n"
        "  let h = a.hash();\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
}

// B7.5 part 2: generic fns — call-site inference, first-use
// monomorphization (the emitter walks the checker's instantiation
// registry), pairwise unification, nested/recursive instantiations,
// TCO through generics, fn-type unification, generic struct field
// substitution, and free variant-ctor inference
static void generics_fns(void) {
    char out[128];
    usize len = 0;
    int code = run_prog(
        "fn id[T](x: T) -> T { return x; }\n"
        "fn pick[T](c: bool, a: T, b: T) -> T {\n"
        "  return if c { a } else { b };\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let a = id(3);\n"
        "  let b = id(\"s\");\n"
        "  let c = pick(false, 1, 2);\n"
        "  if a == 3 && b == \"s\" && c == 2 { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // same fn, two instantiations, plus nesting: twice[T] calls
    // id2[T] twice; each (fn, targs) pair emits exactly once
    code = run_prog(
        "fn id2[T](v: T) -> T { return v; }\n"
        "fn twice[T](v: T) -> T { return id2(id2(v)); }\n"
        "fn main() -> i32 {\n"
        "  if twice(5) == 5 && twice(\"x\") == \"x\" { return 7; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 7);
    // TCO through a generic body: 10000 self tail calls
    code = run_prog(
        "fn drop_to[T](n: i32, acc: T) -> T {\n"
        "  if n <= 0 { return acc; }\n"
        "  return drop_to(n - 1, acc);\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let s = drop_to(10000, \"deep\");\n"
        "  printf(\"{}\\n\", s);\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "deep\n");
    // fn-typed params unify through generics
    code = run_prog(
        "fn apply[T, U](x: T, g: fn(T) -> U) -> U { return g(x); }\n"
        "fn main() -> i32 {\n"
        "  let f = fn(x: i32) -> i32 { return x * 2; };\n"
        "  if apply(2, f) == 4 { return 9; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 9);
    // generic structs: instance args substitute into field types
    code = run_prog(
        "struct Box[T] { v: T }\n"
        "fn unbox[T](b: Box[T]) -> T { return b.v; }\n"
        "fn main() -> i32 {\n"
        "  let bi: Box[i32] = Box{ v: 7 };\n"
        "  let bs: Box[string] = Box{ v: \"w\" };\n"
        "  if unbox(bi) == 7 && unbox(bs) == \"w\" { return 21; }\n"
        "  if bi.hash() != bs.hash() { return 21; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 21);
    // free variant-ctor inference: the payload binds the tvars
    code = run_prog(
        "enum Wrap[T] { W(T), No }\n"
        "fn main() -> i32 {\n"
        "  let a = Wrap.W(3);\n"
        "  let b = Wrap.W(\"s\");\n"
        "  let mut n = 0;\n"
        "  match a {\n"
        "    Wrap.W(v) => { n = v; },\n"
        "    Wrap.No => { n = -1; },\n"
        "  }\n"
        "  match b {\n"
        "    Wrap.W(w) => { if w == \"s\" { n += 10; } },\n"
        "    Wrap.No => { n = -2; },\n"
        "  }\n"
        "  return n;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 13);
    // bounds verified per instantiation: [T: Eq] admits i32
    code = run_prog(
        "fn same[T: Eq](a: T, b: T) -> bool { return a == b; }\n"
        "fn main() -> i32 {\n"
        "  if same(3, 3) && !same(3, 4) && same(\"a\", \"a\") {\n"
        "    return 5;\n"
        "  }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
    // a generic fn over the comparison layer: == and hash ride the
    // instantiations' own laws
    code = run_prog(
        "struct Pt { x: i32, y: i32 }\n"
        "fn eqhash[T: Eq, Hash](a: T, b: T) -> i32 {\n"
        "  if a == b && a.hash() == b.hash() { return 1; }\n"
        "  return 0;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let p = Pt{ x: 1, y: 2 };\n"
        "  let q = Pt{ x: 1, y: 2 };\n"
        "  return eqhash(p, q) * 6;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 6);
}

// B7.5 part 3: generic methods — implicit owner-generics (the
// owner's variables are the method's own, bound at the call site by
// the receiver's instance), value receivers on generic enums (the
// prelude accessor family), and instance-keyed generic structs
// (layouts, walkers, comparison steps per instance)
static void generic_methods(void) {
    char out[128];
    usize len = 0;
    // the prelude accessors over instances
    int code = run_prog(
        "fn maybe(v: i32) -> Result[i32, string] {\n"
        "  if v > 0 { return Result.Ok(v); }\n"
        "  return Result.Err(\"neg\");\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let o: Option[i32] = Option.Some(3);\n"
        "  let n: Option[i32] = Option.None;\n"
        "  if o.get() != 3 { return 1; }\n"
        "  if n.get_or(9) != 9 { return 2; }\n"
        "  if maybe(5).unwrap() != 5 { return 3; }\n"
        "  if maybe(-1).unwrap_or(0) != 0 { return 4; }\n"
        "  let s: Option[string] = Option.Some(\"word\");\n"
        "  if len(s.get()) != 4 { return 5; }\n"
        "  return 42;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // unwrap on empty is the defined panic
    code = run_prog(
        "fn main() -> i32 {\n"
        "  let n: Option[i32] = Option.None;\n"
        "  let v = n.get();\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 101);
    // user methods on generic structs and enums, instances by
    // receiver and payload
    code = run_prog(
        "enum Wrap[T] { W(T), No }\n"
        "fn Wrap.get_or(self, d: T) -> T {\n"
        "  return match self { Wrap.W(v) => v, Wrap.No => d, };\n"
        "}\n"
        "struct Box2[T] { v: Option[T] }\n"
        "fn Box2.get_or(self, d: T) -> T {\n"
        "  return match self.v {\n"
        "    Option.Some(x) => x,\n"
        "    Option.None => d,\n"
        "  };\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let a = Wrap.W(5);\n"
        "  let b: Wrap[i32] = Wrap.No;\n"
        "  if a.get_or(0) != 5 || b.get_or(9) != 9 { return 1; }\n"
        "  let p: Box2[i32] = Box2{ v: Option.Some(2) };\n"
        "  let q: Box2[i32] = Box2{ v: Option.None };\n"
        "  let s: Box2[string] = Box2{ v: Option.Some(\"z\") };\n"
        "  if p.get_or(0) != 2 || q.get_or(7) != 7 { return 2; }\n"
        "  if s.get_or(\"q\") != \"z\" { return 3; }\n"
        "  return 33;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 33);
    // generic struct instances compare and hash by their instance
    // layouts (Box[i32] vs Box[string] never collide)
    code = run_prog(
        "struct Box[T] { v: T }\n"
        "fn main() -> i32 {\n"
        "  let a: Box[i32] = Box{ v: 3 };\n"
        "  let b: Box[i32] = Box{ v: 3 };\n"
        "  let c: Box[i32] = Box{ v: 4 };\n"
        "  let s: Box[string] = Box{ v: \"3\" };\n"
        "  if !(a == b) || a == c { return 1; }\n"
        "  if a.hash() != b.hash() { return 2; }\n"
        "  if a.hash() == s.hash() { return 3; }\n"
        "  return 11;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 11);
}

// B7.5 part 4: operator-trait dispatch — impl Eq replaces the
// default ==, < and its three derivations through impl Ord's lt,
// impl Hash replaces the default hash (retire law), and {} routes
// through a visible impl Show's to_str
static void operator_traits(void) {
    char out[128];
    usize len = 0;
    // impl Eq replaces the default: an always-true eq makes unequal
    // values compare equal through the IMPL, not the default
    int code = run_prog(
        "struct P { x: i32 }\n"
        "impl Eq for P {\n"
        "  fn eq(self, o: P) -> bool { return true; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  if (P{ x: 1 }) == (P{ x: 2 }) { return 42; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 42);
    // a real eq + the four orderings through lt
    code = run_prog(
        "struct V { n: i32 }\n"
        "impl Eq for V {\n"
        "  fn eq(self, o: V) -> bool { return self.n == o.n; }\n"
        "}\n"
        "impl Ord for V {\n"
        "  fn lt(self, o: V) -> bool { return self.n < o.n; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let a = V{ n: 1 };\n"
        "  let b = V{ n: 2 };\n"
        "  let mut r = 0;\n"
        "  if a < b { r += 1; }\n"
        "  if b > a { r += 10; }\n"
        "  if a <= b { r += 100; }\n"
        "  if b >= a { r += 1000; }\n"
        "  if !(b < a) { r += 10000; }\n"
        "  return r % 100;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 11);
    // impl Hash replaces the default fold (h is the impl's constant)
    code = run_prog(
        "struct P { x: i32 }\n"
        "impl Eq for P {\n"
        "  fn eq(self, o: P) -> bool { return self.x == o.x; }\n"
        "}\n"
        "impl Hash for P {\n"
        "  fn hash(self) -> u64 { return 7; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  let a = P{ x: 1 };\n"
        "  printf(\"{}\\n\", a.hash());\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "7\n");
    // {} routes through impl Show (struct and enum targets)
    code = run_prog(
        "struct P { x: i32 }\n"
        "impl Show for P {\n"
        "  fn to_str(self) -> string { return \"P!\"; }\n"
        "}\n"
        "enum E { A, B }\n"
        "impl Show for E {\n"
        "  fn to_str(self) -> string { return \"E!\"; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  printf(\"{}{}\\n\", P{ x: 1 }, E.B);\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "P!E!\n");
    // assert_eq rides the satisfaction law over a user impl
    code = run_prog(
        "struct P { x: i32 }\n"
        "impl Eq for P {\n"
        "  fn eq(self, o: P) -> bool { return self.x == o.x; }\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  assert_eq(P{ x: 1 }, P{ x: 1 });\n"
        "  return 3;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 3);
}

// B7.6: statics — module state as mutable globals with comptime
// initializers; consts fold inline at their reads
static void statics_state(void) {
    char out[128];
    usize len = 0;
    int code = run_prog(
        "static mut COUNTER: i32 = 0;\n"
        "fn bump() -> i32 {\n"
        "  COUNTER = COUNTER + 1;\n"
        "  return COUNTER;\n"
        "}\n"
        "fn main() -> i32 {\n"
        "  bump();\n"
        "  if bump() != 2 { return 1; }\n"
        "  printf(\"counter={}\\n\", COUNTER);\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 0);
    t_eq_str(out, "counter=2\n");
    // string/f64/i64 statics: mutation over concat, exact float and
    // wide-int lanes
    code = run_prog(
        "static mut GREET: string = \"hello\";\n"
        "static mut RATE: f64 = 0.5;\n"
        "static mut TOTAL: i64 = 1000000000;\n"
        "fn add_excl() { GREET = GREET + \"!\"; }\n"
        "fn main() -> i32 {\n"
        "  add_excl();\n"
        "  add_excl();\n"
        "  if GREET != \"hello!!\" { return 1; }\n"
        "  TOTAL = TOTAL + 5;\n"
        "  if TOTAL != 1000000005 || RATE != 0.5 { return 2; }\n"
        "  return 7;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 7);
    // consts fold inline at reads (no storage)
    code = run_prog(
        "const K: i32 = 40;\n"
        "const NAME: string = \"rho\";\n"
        "fn main() -> i32 {\n"
        "  if K + 2 == 42 && NAME == \"rho\" { return 5; }\n"
        "  return 0;\n"
        "}\n", NULL, out, sizeof out, &len);
    t_eq_i64(code, 5);
    // a non-comptime initializer is the comptime law's error
    code = run_prog(
        "fn mk() -> i32 { return 3; }\n"
        "static mut S: i32 = mk();\n"
        "fn main() -> i32 { return 0; }\n", NULL, out, sizeof out,
        &len);
    t_eq_i64(code, 1);
}

static Test tests[] = {
    { "hello", hello },
    { "fn value refusals", fn_value_refusals },
    { "exit_codes", exit_codes },
    { "arith_and_control", arith_and_control },
    { "panic_catalog", panic_catalog },
    { "calls_and_set", calls_and_set },
    { "control_shapes", control_shapes },
    { "b3_loop_expr (W.R19 B3)", b3_loop_expr },
    { "b3_edge_shapes (W.R19 B3)", b3_edge_shapes },
    { "b6_generic_drop (W.R19 B6)", b6_generic_drop },
    { "structs_and_rc", structs_and_rc },
    { "enums_and_match", enums_and_match },
    { "comparison_layer", comparison_layer },
    { "hash_surface", hash_surface },
    { "generics_fns", generics_fns },
    { "generic_methods", generic_methods },
    { "operator_traits", operator_traits },
    { "statics_state", statics_state },
    { "int_width_law", int_width_law },
    { "strings_and_slices", strings_and_slices },
    { "closures_and_calls", closures_and_calls },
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
