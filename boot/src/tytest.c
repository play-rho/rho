// tytest.c — value-model tests: construction, structural equality,
// deterministic printing.
//
// Array discipline: every Ty** payload is a dynamic array built with
// APUSH (or NULL) — never a bare compound literal, which carries no
// length header for ALEN.

#include "selftest.h"

static Ty **args2(Ty *a, Ty *b) {
    Ty **v = NULL;
    APUSH(v, a);
    APUSH(v, b);
    return v;
}

static Ty **args1(Ty *a) {
    Ty **v = NULL;
    APUSH(v, a);
    return v;
}

static void scalars(void) {
    Ty *i32a = ty_new(TY_I32);
    Ty *i32b = ty_new(TY_I32);
    T_CHECK(ty_eq(i32a, i32b));
    T_CHECK(!ty_eq(i32a, ty_new(TY_U32)));
    T_CHECK(!ty_eq(ty_new(TY_I32), ty_new(TY_I64)));
    T_CHECK(ty_eq(ty_new(TY_BOOL), ty_new(TY_BOOL)));
    T_CHECK(ty_is_int(i32a) && !ty_is_int(ty_new(TY_F32)));
    T_CHECK(ty_is_scalar(ty_new(TY_F64)) && ty_is_scalar(ty_new(TY_BOOL)));
    T_CHECK(!ty_is_scalar(ty_new(TY_STRING)));
}

static void unit_err_self(void) {
    T_CHECK(ty_eq(ty_unit(), ty_unit()));
    T_CHECK(ty_eq(ty_err(), ty_err()));
    T_CHECK(!ty_eq(ty_unit(), ty_err()));
    T_CHECK(!ty_eq(ty_new(TY_SELF), ty_err()));
    T_CHECK(!ty_eq(ty_new(TY_SELF), ty_unit()));
    T_CHECK(ty_is_err(ty_err()) && !ty_is_err(ty_unit()));
}

static void slices_weak_nested(void) {
    Ty *s1 = ty_slice(ty_new(TY_I32));
    Ty *s2 = ty_slice(ty_new(TY_I32));
    Ty *s3 = ty_slice(ty_new(TY_I64));
    T_CHECK(ty_eq(s1, s2));
    T_CHECK(!ty_eq(s1, s3));
    T_CHECK(ty_eq(ty_slice(s1), ty_slice(s2)));
    T_CHECK(!ty_eq(ty_weak(s1), s1));
    T_CHECK(!ty_eq(ty_weak(ty_new(TY_I32)), ty_weak(ty_new(TY_U8))));
}

static void app_args_pairwise(void) {
    // two builds of Pair[A,B] are equal even though allocated apart
    Ty *ab1 = ty_app(intern("Pair"), args2(ty_new(TY_I32), ty_new(TY_I64)));
    Ty *ab2 = ty_app(intern("Pair"), args2(ty_new(TY_I32), ty_new(TY_I64)));
    Ty *ba = ty_app(intern("Pair"), args2(ty_new(TY_I64), ty_new(TY_I32)));
    T_CHECK(ty_eq(ab1, ab2));
    T_CHECK(!ty_eq(ab1, ba));
    T_CHECK(!ty_eq(ab1, ty_app(intern("Paire"), args2(ty_new(TY_I32), ty_new(TY_I64)))));
    T_CHECK(!ty_eq(ty_app(intern("Option"), args1(ty_new(TY_I32))),
                   ty_app(intern("Option"), args1(ty_new(TY_U32)))));
    T_CHECK(!ty_eq(ty_app(intern("Pair"), args1(ty_new(TY_I32))),
                   ty_app(intern("Pair"), args2(ty_new(TY_I32), ty_new(TY_I32)))));
}

static void fn_types(void) {
    Ty *f1 = ty_fn(args2(ty_new(TY_I32), ty_new(TY_I32)), ty_new(TY_I32));
    Ty *f2 = ty_fn(args2(ty_new(TY_I32), ty_new(TY_I32)), ty_new(TY_I32));
    Ty *f3 = ty_fn(args1(ty_new(TY_I32)), ty_new(TY_I32));
    Ty *f4 = ty_fn(args2(ty_new(TY_I32), ty_new(TY_I32)), ty_new(TY_I64));
    T_CHECK(ty_eq(f1, f2));
    T_CHECK(!ty_eq(f1, f3));
    T_CHECK(!ty_eq(f1, f4));
    Ty *void1 = ty_fn(NULL, NULL);
    Ty *void2 = ty_fn(NULL, ty_unit());
    T_CHECK(void1->u.fn.ret->kind == TY_UNIT);   // ->-less installs unit
    T_CHECK(ty_eq(void1, void2));
}

static void vars(void) {
    Sym t1 = intern("tv-probe-T");
    Sym t2 = intern("tv-probe-U");
    T_CHECK(ty_eq(ty_var(t1), ty_var(t1)));
    T_CHECK(!ty_eq(ty_var(t1), ty_var(t2)));
    T_CHECK(!ty_eq(ty_var(t1), ty_app(t1, NULL)));   // var vs named app differ
}

static void printing(void) {
    t_eq_str(ty_fmt(ty_new(TY_I32)), "i32");
    t_eq_str(ty_fmt(ty_slice(ty_new(TY_U8))), "[]u8");
    t_eq_str(ty_fmt(ty_weak(ty_app(intern("Node"), NULL))), "weak[Node]");
    t_eq_str(ty_fmt(ty_app(intern("Option"), args1(ty_new(TY_I32)))), "Option[i32]");
    t_eq_str(ty_fmt(ty_fn(args1(ty_new(TY_I32)), ty_new(TY_BOOL))), "fn(i32) -> bool");
    t_eq_str(ty_fmt(ty_fn(NULL, NULL)), "fn()");
    t_eq_str(ty_fmt(ty_unit()), "unit");
    t_eq_str(ty_fmt(ty_var(intern("T"))), "T");
    t_eq_str(ty_fmt(ty_new(TY_SELF)), "Self");
    t_eq_str(ty_fmt(ty_app(intern("Result"),
                           args2(ty_new(TY_I32), ty_new(TY_STRING)))),
             "Result[i32, string]");
    // deeply nested stays deterministic
    t_eq_str(ty_fmt(ty_slice(ty_app(intern("Option"),
                                    args1(ty_slice(ty_new(TY_U8)))))),
             "[]Option[[]u8]");
}

static Test tests[] = {
    { "scalars", scalars },
    { "unit_err_self", unit_err_self },
    { "slices_weak_nested", slices_weak_nested },
    { "app_args_pairwise", app_args_pairwise },
    { "fn_types", fn_types },
    { "vars", vars },
    { "printing", printing },
    { 0, 0 },
};

Suite ty_suite(void) {
    Suite s = { "ty", tests };
    return s;
}
