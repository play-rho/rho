// dump.c — the deterministic AST dump: the format --dump-ast prints
// and the parser's tests pin. One node per line, children indented
// two spaces; spans and stamps stay out (semantics only) so the
// format is stable under formatting-only changes.

#include "parse.h"
#include "mods.h"
#include "check_i.h"

#include <stdarg.h>

typedef struct {
    char *buf;
    usize len, cap;
} Out;

static void o_put(Out *o, const char *s, usize n) {
    if (o->len + n + 1 > o->cap) {
        usize ncap = o->cap ? o->cap * 2 : 4096;
        while (ncap < o->len + n + 1) ncap *= 2;
        o->buf = arena_grow(g_ar, o->buf, o->cap, ncap, 16);
        o->cap = ncap;
    }
    memcpy(o->buf + o->len, s, n);
    o->len += n;
    o->buf[o->len] = 0;
}

static void o_str(Out *o, const char *s) { o_put(o, s, strlen(s)); }

__attribute__((format(printf, 2, 3)))
static void o_fmt(Out *o, const char *fmt, ...) {
    char tmp[1024];
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(tmp, sizeof tmp, fmt, ap);
    va_end(ap);
    if (n > 0) o_put(o, tmp, (usize)n < sizeof tmp - 1 ? (usize)n : sizeof tmp - 1);
}

static void o_indent(Out *o, int depth) {
    for (int i = 0; i < depth; i++) o_str(o, "  ");
}

static void o_string_lit(Out *o, const char *s, usize len, bool triple) {
    o_str(o, triple ? "$\"" : "\"");
    for (usize i = 0; i < len; i++) {
        u8 c = (u8)s[i];
        if (c == '"' || c == '\\') {
            char b[2] = { '\\', (char)c };
            o_put(o, b, 2);
        } else if (c >= 0x20 && c < 0x7f) {
            char b[1] = { (char)c };
            o_put(o, b, 1);
        } else {
            o_fmt(o, "\\x%02X", c);
        }
    }
    o_str(o, "\"");
}

static void dump_gparams(Out *o, GParam *gps) {
    o_str(o, "[");
    for (usize i = 0; i < ALEN(gps); i++) {
        if (i) o_str(o, " ");
        o_fmt(o, "%s:", sym_str(gps[i].name));
        for (usize b = 0; b < ALEN(gps[i].bounds); b++)
            o_fmt(o, " %s", sym_str(gps[i].bounds[b]));
    }
    o_str(o, "]");
}

static void dump_params(Out *o, Param *ps) {
    for (usize i = 0; i < ALEN(ps); i++) {
        if (i) o_str(o, " ");
        if (ps[i].is_mut) o_str(o, "mut ");
        o_fmt(o, "%s: %s", sym_str(ps[i].name),
              ps[i].ty ? ty_fmt(ps[i].ty) : "_bare");
        if (ps[i].variadic) o_str(o, "...");
    }
}

static void dump_node(Out *o, Node *n, int d);

static void dump_pat(Out *o, Node *n, int d) {
    o_indent(o, d);
    switch (n->kind) {
    case ND_PAT_WILD:
        o_str(o, "pat-wild\n");
        break;
    case ND_PAT_BIND:
        o_fmt(o, "pat-bind %s%s\n", n->pmut ? "mut " : "",
              sym_str(n->u.name));
        break;
    case ND_PAT_LIT:
        o_str(o, "pat-lit\n");
        dump_node(o, n->u.expr1, d + 1);
        break;
    case ND_PAT_VARIANT: {
        o_str(o, "pat-variant ");
        for (usize i = 0; i < ALEN(n->u.pat_var.segs); i++)
            o_fmt(o, "%s%s", i ? "." : "", sym_str(n->u.pat_var.segs[i]));
        o_fmt(o, " form=%u", n->u.pat_var.form);
        if (n->u.pat_var.form == 2) {
            for (usize i = 0; i < ALEN(n->u.pat_var.pats); i++)
                o_fmt(o, " :%s", sym_str(n->u.pat_var.pats[i]->u.name));
        }
        o_str(o, "\n");
        if (n->u.pat_var.form == 1)
            for (usize i = 0; i < ALEN(n->u.pat_var.pats); i++)
                dump_pat(o, n->u.pat_var.pats[i], d + 1);
        break;
    }
    case ND_PAT_STRUCT: {
        o_str(o, "pat-struct ");
        for (usize i = 0; i < ALEN(n->u.pat_struct.segs); i++)
            o_fmt(o, "%s%s", i ? "." : "", sym_str(n->u.pat_struct.segs[i]));
        o_str(o, "\n");
        for (usize i = 0; i < ALEN(n->u.pat_struct.fpats); i++) {
            o_indent(o, d + 1);
            o_fmt(o, "field %s\n", sym_str(n->u.pat_struct.fnames[i]));
            dump_pat(o, n->u.pat_struct.fpats[i], d + 2);
        }
        break;
    }
    case ND_PAT_OR:
        o_str(o, "pat-or\n");
        for (usize i = 0; i < ALEN(n->u.elems); i++)
            dump_pat(o, n->u.elems[i], d + 1);
        break;
    case ND_PAT_TUPLE:
        o_str(o, "pat-tuple\n");
        for (usize i = 0; i < ALEN(n->u.elems); i++)
            dump_pat(o, n->u.elems[i], d + 1);
        break;
    default:
        o_fmt(o, "pat-?\n");
        break;
    }
}

static void dump_arm(Out *o, Node *n, int d) {
    o_indent(o, d);
    o_str(o, "arm\n");
    dump_pat(o, n->u.arm.pat, d + 1);
    if (n->u.arm.guard) {
        o_indent(o, d + 1);
        o_str(o, "guard\n");
        dump_node(o, n->u.arm.guard, d + 2);
    }
    o_indent(o, d + 1);
    o_str(o, "body\n");
    dump_node(o, n->u.arm.body, d + 2);
}

static void dump_node(Out *o, Node *n, int d) {
    if (!n) {
        o_indent(o, d);
        o_str(o, "()\n");
        return;
    }
    o_indent(o, d);
    switch (n->kind) {
    // declarations
    case ND_FN:
        if (n->u.fn.owner.id)
            o_fmt(o, "fn %s.%s ", sym_str(n->u.fn.owner), sym_str(n->u.fn.name));
        else
            o_fmt(o, "fn %s ", sym_str(n->u.fn.name));
        dump_gparams(o, n->u.fn.gparams);
        o_str(o, " (");
        dump_params(o, n->u.fn.params);
        o_str(o, ")");
        if (n->u.fn.ret) o_fmt(o, " -> %s", ty_fmt(n->u.fn.ret));
        if (ALEN(n->u.fn.wheres)) {   // A1: the where seat rides the dump
            o_str(o, " where ");
            dump_gparams(o, n->u.fn.wheres);
        }
        if (n->pub) o_str(o, " pub");
        o_str(o, "\n");
        if (n->u.fn.body) dump_node(o, n->u.fn.body, d + 1);
        break;
    case ND_CLOSURE:
        o_str(o, "closure (");
        dump_params(o, n->u.fn.params);
        o_str(o, ")");
        if (n->u.fn.ret) o_fmt(o, " -> %s", ty_fmt(n->u.fn.ret));
        o_str(o, "\n");
        dump_node(o, n->u.fn.body, d + 1);
        break;
    case ND_STRUCT:
        o_fmt(o, "struct %s ", sym_str(n->u.struct_.name));
        dump_gparams(o, n->u.struct_.gparams);
        if (n->repr_c) o_str(o, " repr(C)");   // §31
        if (n->pub) o_str(o, " pub");
        o_str(o, "\n");
        for (usize i = 0; i < ALEN(n->u.struct_.fields); i++) {
            o_indent(o, d + 1);
            if (n->u.struct_.fields[i].is_pub)   // §29
                o_fmt(o, "field pub %s: %s\n",
                      sym_str(n->u.struct_.fields[i].name),
                      ty_fmt(n->u.struct_.fields[i].ty));
            else
                o_fmt(o, "field %s: %s\n",
                      sym_str(n->u.struct_.fields[i].name),
                      ty_fmt(n->u.struct_.fields[i].ty));
        }
        break;
    case ND_ENUM:
        o_fmt(o, "enum %s ", sym_str(n->u.enum_.name));
        dump_gparams(o, n->u.enum_.gparams);
        if (n->pub) o_str(o, " pub");
        o_str(o, "\n");
        for (usize i = 0; i < ALEN(n->u.enum_.variants); i++) {
            VariantDef *v = &n->u.enum_.variants[i];
            o_indent(o, d + 1);
            o_fmt(o, "variant %s form=%u", sym_str(v->name), v->form);
            if (v->form == 1) {
                o_str(o, " (");
                for (usize t = 0; t < ALEN(v->tuple_tys); t++)
                    o_fmt(o, "%s%s", t ? ", " : "", ty_fmt(v->tuple_tys[t]));
                o_str(o, ")");
            } else if (v->form == 2) {
                o_str(o, " {");
                for (usize t = 0; t < ALEN(v->fields); t++)
                    o_fmt(o, "%s%s%s: %s", t ? ", " : "",
                          v->fields[t].is_pub ? "pub " : "",   // §29
                          sym_str(v->fields[t].name), ty_fmt(v->fields[t].ty));
                o_str(o, "}");
            }
            o_str(o, "\n");
        }
        break;
    case ND_TRAIT:
        if (ALEN(n->u.trait_.supers)) {   // A1: the supertrait set
            o_str(o, "trait ");
            o_str(o, sym_str(n->u.trait_.name));
            o_str(o, " :");
            for (usize s = 0; s < ALEN(n->u.trait_.supers); s++)
                o_fmt(o, " %s", sym_str(n->u.trait_.supers[s]));
            o_str(o, n->pub ? " pub" : "");
            o_str(o, "\n");
        } else
            o_fmt(o, "trait %s%s\n", sym_str(n->u.trait_.name),
                  n->pub ? " pub" : "");
        for (usize i = 0; i < ALEN(n->u.trait_.members); i++)
            dump_node(o, n->u.trait_.members[i], d + 1);
        break;
    case ND_TYPE_SEAT:
        if (n->u.fn.ret)
            o_fmt(o, "type %s = %s\n", sym_str(n->u.fn.name),
                  ty_fmt(n->u.fn.ret));
        else
            o_fmt(o, "type %s\n", sym_str(n->u.fn.name));
        break;
        // (A6: the same node at module level dumps identically —
        // the alias IS a seat-shaped decl)
    case ND_IMPL:
        o_str(o, n->u.impl_.derived ? "derive impl " : "impl ");
        dump_gparams(o, n->u.impl_.gparams);
        o_str(o, " ");
        for (usize i = 0; i < ALEN(n->u.impl_.trait_path->u.path.segs); i++)
            o_fmt(o, "%s%s", i ? "." : "",
                  sym_str(n->u.impl_.trait_path->u.path.segs[i]));
        o_fmt(o, " for %s", sym_str(n->u.impl_.target));
        if (n->u.impl_.targs) {
            o_str(o, "[");
            for (usize i = 0; i < ALEN(n->u.impl_.targs); i++)
                o_fmt(o, "%s%s", i ? ", " : "", sym_str(n->u.impl_.targs[i]));
            o_str(o, "]");
        }
        o_str(o, "\n");
        for (usize i = 0; i < ALEN(n->u.impl_.methods); i++)
            dump_node(o, n->u.impl_.methods[i], d + 1);
        break;
    case ND_CONST:
        o_fmt(o, "const %s", sym_str(n->u.konst.name));
        if (n->u.konst.ty) o_fmt(o, " : %s", ty_fmt(n->u.konst.ty));
        if (n->pub) o_str(o, " pub");
        o_str(o, "\n");
        dump_node(o, n->u.konst.init, d + 1);
        break;
    case ND_STATIC:
        o_fmt(o, "static mut %s : %s%s\n", sym_str(n->u.konst.name),
              ty_fmt(n->u.konst.ty), n->pub ? " pub" : "");
        dump_node(o, n->u.konst.init, d + 1);
        break;
    case ND_EXTERN:
        if (n->u.konst.ext_mod)
            o_fmt(o, "extern \"%s\" \"%s\" : %s\n",
                  n->u.konst.ext_mod, sym_str(n->u.konst.name),
                  n->u.konst.ty ? ty_fmt(n->u.konst.ty) : "?");
        else
            o_fmt(o, "extern %s : %s\n", sym_str(n->u.konst.name),
                  n->u.konst.ty ? ty_fmt(n->u.konst.ty) : "?");
        break;
    case ND_USE: {
        o_fmt(o, "use%s", n->pub ? " pub" : "");
        for (usize i = 0; i < ALEN(n->u.use_.segs); i++)
            o_fmt(o, "%s%s", i ? "." : ".", sym_str(n->u.use_.segs[i]));
        if (n->u.use_.star) o_str(o, ".*");
        if (n->u.use_.as.id) o_fmt(o, " as %s", sym_str(n->u.use_.as));
        o_str(o, "\n");
        break;
    }
    case ND_TEST:
        o_str(o, "test ");
        o_string_lit(o, n->u.test_.name, n->u.test_.len, false);
        o_str(o, "\n");
        dump_node(o, n->u.test_.body, d + 1);
        break;
    // statements & expressions
    case ND_UNSAFE: {
        o_str(o, "unsafe\n");
        dump_node(o, n->u.expr1, d + 1);
        break;
    }
    case ND_BLOCK: {
        o_str(o, "block\n");
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            dump_node(o, n->u.block.stmts[i], d + 1);
        if (n->u.block.tail) {
            o_indent(o, d + 1);
            o_str(o, "tail\n");
            dump_node(o, n->u.block.tail, d + 2);
        }
        break;
    }
    case ND_LET:
        if (n->u.let_.pat) {
            // the destructuring let: the pattern, then the initializer
            o_str(o, "let-pat : ");
            o_str(o, n->u.let_.ty ? ty_fmt(n->u.let_.ty) : "_");
            o_str(o, "\n");
            dump_pat(o, n->u.let_.pat, d + 1);
            dump_node(o, n->u.let_.init, d + 1);
            break;
        }
        o_fmt(o, "let %s%s : ", n->u.let_.is_mut ? "mut " : "",
              sym_str(n->u.let_.name));
        o_str(o, n->u.let_.ty ? ty_fmt(n->u.let_.ty) : "_");
        o_str(o, "\n");
        dump_node(o, n->u.let_.init, d + 1);
        break;
    case ND_ASSIGN:
        if (n->u.assign.plain) o_str(o, "assign =\n");
        else o_fmt(o, "assign %s=\n", binop_str(n->u.assign.op));
        dump_node(o, n->u.assign.lhs, d + 1);
        dump_node(o, n->u.assign.rhs, d + 1);
        break;
    case ND_IF:
        o_str(o, "if\n");
        dump_node(o, n->u.if_.cond, d + 1);
        dump_node(o, n->u.if_.then_blk, d + 1);
        if (n->u.if_.else_blk) dump_node(o, n->u.if_.else_blk, d + 1);
        break;
    case ND_WHILE:
        o_fmt(o, "while%s\n", n->u.loop_.label.id ? " label" : "");
        dump_node(o, n->u.loop_.cond, d + 1);
        dump_node(o, n->u.loop_.body, d + 1);
        break;
    case ND_LOOP:
        o_fmt(o, "loop%s\n", n->u.loop_.label.id ? " label" : "");
        dump_node(o, n->u.loop_.body, d + 1);
        break;
    case ND_FOR:
        if (n->u.for_.pat) {   // A3: the head pattern rides the dump
            o_fmt(o, "for%s\n", n->u.for_.label.id ? " label" : "");
            dump_pat(o, n->u.for_.pat, d + 1);
        } else {
            o_fmt(o, "for%s %s\n", n->u.for_.label.id ? " label" : "",
                  sym_str(n->u.for_.var));
        }
        dump_node(o, n->u.for_.iter, d + 1);
        if (n->u.for_.hi) dump_node(o, n->u.for_.hi, d + 1);
        dump_node(o, n->u.for_.body, d + 1);
        break;
    case ND_MATCH:
        o_str(o, "match\n");
        dump_node(o, n->u.match_.scrutinee, d + 1);
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++)
            dump_arm(o, n->u.match_.arms[i], d + 1);
        break;
    case ND_RETURN:
        o_str(o, n->is_become ? "become\n" : "return\n");
        if (n->u.expr1) dump_node(o, n->u.expr1, d + 1);
        break;
    case ND_DEFER:
        o_str(o, "defer\n");
        dump_node(o, n->u.expr1, d + 1);
        break;
    case ND_BREAK:
        o_fmt(o, "break %s\n", n->u.br.label.id ? sym_str(n->u.br.label) : "_");
        if (n->u.br.expr) dump_node(o, n->u.br.expr, d + 1);
        break;
    case ND_CONTINUE:
        o_fmt(o, "continue %s\n", n->u.br.label.id ? sym_str(n->u.br.label) : "_");
        break;
    case ND_EXPR_STMT:
        o_str(o, "expr;\n");
        dump_node(o, n->u.expr1, d + 1);
        break;
    case ND_INT:
        if (n->u.lit.isuff.id) {
            o_fmt(o, "int %llu %s\n", (unsigned long long)n->u.lit.ival,
                  sym_str(n->u.lit.isuff));
        } else {
            o_fmt(o, "int %llu\n", (unsigned long long)n->u.lit.ival);
        }
        break;
    case ND_FLOAT:
        o_fmt(o, "float %.17g\n", n->u.lit.fval);
        break;
    case ND_BOOL:
        o_fmt(o, "bool %s\n", n->u.lit.bval ? "true" : "false");
        break;
    case ND_STRING:
        o_str(o, "string ");
        o_string_lit(o, n->u.lit.sval, n->u.lit.slen, n->u.lit.triple);
        o_str(o, "\n");
        break;
    case ND_PATH:
        o_str(o, "path");
        for (usize i = 0; i < ALEN(n->u.path.segs); i++)
            o_fmt(o, "%s%s", i ? "." : " ", sym_str(n->u.path.segs[i]));
        o_str(o, "\n");
        break;
    case ND_CALL:
        o_str(o, "call\n");
        dump_node(o, n->u.call.callee, d + 1);
        for (usize i = 0; i < ALEN(n->u.call.args); i++) {
            o_indent(o, d + 1);
            if (n->u.call.arg_names && n->u.call.arg_names[i].id)
                o_fmt(o, "arg %s=\n", sym_str(n->u.call.arg_names[i]));
            else
                o_str(o, "arg\n");
            if (n->u.call.arg_mut && n->u.call.arg_mut[i]) {
                o_indent(o, d + 2);
                o_str(o, "mut\n");
            }
            dump_node(o, n->u.call.args[i], d + 2);
        }
        break;
    case ND_METHOD:
        o_fmt(o, "method %s\n", sym_str(n->u.method.name));
        dump_node(o, n->u.method.recv, d + 1);
        for (usize i = 0; i < ALEN(n->u.method.args); i++) {
            o_indent(o, d + 1);
            if (n->u.method.arg_names && n->u.method.arg_names[i].id)
                o_fmt(o, "arg %s=\n", sym_str(n->u.method.arg_names[i]));
            else
                o_str(o, "arg\n");
            dump_node(o, n->u.method.args[i], d + 2);
        }
        break;
    case ND_FIELD:
        o_fmt(o, "field %s\n", sym_str(n->u.field.name));
        dump_node(o, n->u.field.recv, d + 1);
        break;
    case ND_INDEX:
        o_str(o, "index\n");
        dump_node(o, n->u.index.recv, d + 1);
        dump_node(o, n->u.index.idx, d + 1);
        break;
    case ND_SLICE:
        o_str(o, "slice\n");
        dump_node(o, n->u.range.recv, d + 1);
        if (n->u.range.lo) dump_node(o, n->u.range.lo, d + 1);
        else { o_indent(o, d + 1); o_str(o, "lo-open\n"); }
        if (n->u.range.hi) dump_node(o, n->u.range.hi, d + 1);
        else { o_indent(o, d + 1); o_str(o, "hi-open\n"); }
        break;
    case ND_STRUCT_LIT:
        o_str(o, "struct-lit");
        for (usize i = 0; i < ALEN(n->u.agg.segs); i++)
            o_fmt(o, "%s%s", i ? "." : " ", sym_str(n->u.agg.segs[i]));
        if (n->u.agg.targs) {
            o_str(o, " [");
            for (usize i = 0; i < ALEN(n->u.agg.targs); i++)
                o_fmt(o, "%s%s", i ? ", " : "", ty_fmt(n->u.agg.targs[i]));
            o_str(o, "]");
        }
        o_str(o, "\n");
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++) {
            o_indent(o, d + 1);
            o_fmt(o, "field %s\n", sym_str(n->u.agg.fnames[i]));
            dump_node(o, n->u.agg.fvals[i], d + 2);
        }
        break;
    case ND_MAKE:
        o_fmt(o, "make []%s\n", ty_fmt(n->u.make.elem));
        dump_node(o, n->u.make.count, d + 1);
        if (n->u.make.fill) dump_node(o, n->u.make.fill, d + 1);
        break;
    case ND_SLICE_LIT:
        o_str(o, "slice-lit\n");
        for (usize i = 0; i < ALEN(n->u.elems); i++)
            dump_node(o, n->u.elems[i], d + 1);
        break;
    case ND_TUPLE:
        o_str(o, "tuple-lit\n");
        for (usize i = 0; i < ALEN(n->u.elems); i++)
            dump_node(o, n->u.elems[i], d + 1);
        break;
    case ND_TUP_IX:
        o_fmt(o, "tuple-ix %u\n", n->u.tup_ix.idx);
        dump_node(o, n->u.tup_ix.recv, d + 1);
        break;
    case ND_ARRAY_REP:
        // W.0.2.3c: the repeat fill — the value, then the arity
        o_fmt(o, "array-rep %u\n", n->u.arep.n);
        dump_node(o, n->u.arep.val, d + 1);
        break;
    case ND_WEAK_FROM:
        o_str(o, "weak.from\n");
        dump_node(o, n->u.expr1, d + 1);
        break;
    case ND_WEAK_NONE:
        o_str(o, "weak.none\n");
        break;
    case ND_UNARY:
        o_fmt(o, "unary %s\n", unop_str(n->u.unary.op));
        dump_node(o, n->u.unary.opnd, d + 1);
        break;
    case ND_BINARY:
        o_fmt(o, "binary %s\n", binop_str(n->u.binary.op));
        dump_node(o, n->u.binary.l, d + 1);
        dump_node(o, n->u.binary.r, d + 1);
        break;
    case ND_Q:
        o_str(o, "q\n");
        dump_node(o, n->u.expr1, d + 1);
        break;
    case ND_AS:
        o_fmt(o, "as %s\n", ty_fmt(n->u.as_.to));
        dump_node(o, n->u.as_.expr, d + 1);
        break;
    case ND_PANIC:
        o_str(o, "panic\n");
        dump_node(o, n->u.expr1, d + 1);
        break;
    default:
        o_fmt(o, "?%d\n", (int)n->kind);
        break;
    }
}

const char *dump_file(ParsedFile *pf) {
    Out o = {0};
    o_fmt(&o, "file %s\n", pf->fname);
    for (usize i = 0; i < ALEN(pf->decls); i++)
        dump_node(&o, pf->decls[i], 1);
    return o.buf ? o.buf : "";
}

// ---- --dump-tokens (H0.1) --------------------------------------------------------------

// one token per line: the kind name (tok_str), then the payload —
// ident names as-is, ints in decimal, floats as exact hex bit
// patterns, strings length-prefixed with escaped bytes. Bytes, not
// spellings: 0x10 and 16 print the same, as the parity target is
// the VALUE stream.
const char *dump_tokens(const char *fname, const char *norm) {
    Token *toks = NULL;
    Comment *comments = NULL;
    if (!lex(fname, norm, &toks, &comments)) return NULL;
    Out o = {0};
    o_fmt(&o, "file %s\n", fname);
    for (usize i = 0; toks[i].kind != T_EOF; i++) {
        Token *t = &toks[i];
        switch (t->kind) {
        case T_IDENT:
            o_fmt(&o, "ident %s\n", sym_str(t->ident));
            break;
        case T_INT:
            if (t->ident.id) {
                o_fmt(&o, "int %llu %s\n", (unsigned long long)t->ival,
                      sym_str(t->ident));
            } else {
                o_fmt(&o, "int %llu\n", (unsigned long long)t->ival);
            }
            break;
        case T_FLOAT: {
            u64 bits;
            memcpy(&bits, &t->fval, 8);
            o_fmt(&o, "float 0x%016llx\n", (unsigned long long)bits);
            break;
        }
        case T_STRING: {
            o_fmt(&o, "string %zu ", t->slen);
            for (usize k = 0; k < t->slen; k++) {
                u8 c = (u8)t->sval[k];
                if (c == '"' || c == '\\')
                    o_fmt(&o, "\\%c", c);
                else if (c >= 0x20 && c < 0x7F)
                    o_put(&o, (const char *)&c, 1);
                else
                    o_fmt(&o, "\\x%02x", c);
            }
            o_str(&o, "\n");
            break;
        }
        default:
            o_fmt(&o, "%s\n", tok_str(t->kind));
            break;
        }
    }
    o_str(&o, "eof\n");
    return o.buf ? o.buf : "";
}

// ---- --dump-types (H0.1) ---------------------------------------------------------------

// The post-check type map, one line per declaration and binder in
// source order: resolved signatures, aggregate shapes, impl
// targets, and every param/let inside bodies (closures included).
// The checker must have run over the graph first; sems carry the
// types. Byte-parity target for the self-hosted checker (H1.7).
static void types_binder(Out *o, const char *kind, Sym name, Ty *t, int d) {
    o_fmt(o, "%*s%s %s: %s\n", d * 2, "", kind, sym_str(name),
          t ? ty_fmt(t) : "<inferred>");
}

// W.0.2.3b: a destructuring let's binders — one row per pattern
// binder, in pattern order (the checker's sems carry each binder's
// element type)
static void types_pat_binders(Out *o, Node *p, int d) {
    if (!p) return;
    switch (p->kind) {
    case ND_PAT_BIND:
        types_binder(o, "let", p->u.name,
                     sem_of(p)->loc ? sem_of(p)->loc->ty : sem_of(p)->ty, d);
        break;
    case ND_PAT_TUPLE:
    case ND_PAT_OR:
        for (usize i = 0; i < ALEN(p->u.elems); i++)
            types_pat_binders(o, p->u.elems[i], d);
        break;
    case ND_PAT_VARIANT:
        for (usize i = 0; i < ALEN(p->u.pat_var.pats); i++)
            types_pat_binders(o, p->u.pat_var.pats[i], d);
        break;
    case ND_PAT_STRUCT:
        for (usize i = 0; i < ALEN(p->u.pat_struct.fpats); i++)
            types_pat_binders(o, p->u.pat_struct.fpats[i], d);
        break;
    default:
        break;
    }
}

static void types_stmts(Out *o, Node *n, int d);

static void types_fn_body(Out *o, Node *fn, int d) {
    for (usize i = 0; i < ALEN(fn->u.fn.params); i++)
        types_binder(o, "param", fn->u.fn.params[i].name,
                     fn->u.fn.params[i].ty, d);
    if (fn->u.fn.body) types_stmts(o, fn->u.fn.body, d);
}

static void types_stmts(Out *o, Node *n, int d) {
    if (!n) return;
    switch (n->kind) {
    case ND_UNSAFE:
        types_stmts(o, n->u.expr1, d);
        break;
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            types_stmts(o, n->u.block.stmts[i], d);
        break;
    case ND_LET:
        if (n->u.let_.pat) {
            // one binder row per pattern binder, in pattern order
            types_pat_binders(o, n->u.let_.pat, d);
            break;
        }
        types_binder(o, "let", n->u.let_.name,
                     n->u.let_.ty ? n->u.let_.ty
                     : sem_of(n) ? sem_of(n)->ty : NULL, d);
        break;
    case ND_IF:
        types_stmts(o, n->u.if_.then_blk, d);
        types_stmts(o, n->u.if_.else_blk, d);
        break;
    case ND_WHILE:
    case ND_LOOP:
        types_stmts(o, n->u.loop_.body, d);
        break;
    case ND_FOR:
        types_stmts(o, n->u.for_.body, d);
        break;
    case ND_MATCH:
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            Node *a = n->u.match_.arms[i];
            types_stmts(o, a->u.arm.body, d);
        }
        break;
    case ND_DEFER:
        types_stmts(o, n->u.expr1, d);
        break;
    case ND_CLOSURE:
        types_fn_body(o, n, d);
        break;
    default:
        break;
    }
}

static void types_decl(Out *o, Node *n) {
    switch (n->kind) {
    case ND_FN: {
        o_str(o, "fn ");
        if (n->u.fn.owner.id) o_fmt(o, "%s.", sym_str(n->u.fn.owner));
        o_fmt(o, "%s", sym_str(n->u.fn.name));
        if (ALEN(n->u.fn.gparams)) {
            o_str(o, " [");
            for (usize i = 0; i < ALEN(n->u.fn.gparams); i++)
                o_fmt(o, "%s%s", i ? ", " : "",
                      sym_str(n->u.fn.gparams[i].name));
            o_str(o, "]");
        }
        o_str(o, " (");
        for (usize i = 0; i < ALEN(n->u.fn.params); i++)
            o_fmt(o, "%s%s: %s", i ? ", " : "",
                  sym_str(n->u.fn.params[i].name),
                  n->u.fn.params[i].ty
                  ? ty_fmt(n->u.fn.params[i].ty) : "self");
        o_fmt(o, ") -> %s\n", n->u.fn.ret ? ty_fmt(n->u.fn.ret) : "()");
        types_fn_body(o, n, 1);
        break;
    }
    case ND_STRUCT: {
        o_fmt(o, "struct %s", sym_str(n->u.struct_.name));
        if (n->repr_c) o_str(o, " #[repr(C)]");   // §31
        if (ALEN(n->u.struct_.gparams)) {
            o_str(o, " [");
            for (usize i = 0; i < ALEN(n->u.struct_.gparams); i++)
                o_fmt(o, "%s%s", i ? ", " : "",
                      sym_str(n->u.struct_.gparams[i].name));
            o_str(o, "]");
        }
        o_str(o, " { ");
        for (usize i = 0; i < ALEN(n->u.struct_.fields); i++)
            o_fmt(o, "%s%s: %s", i ? ", " : "",
                  sym_str(n->u.struct_.fields[i].name),
                  ty_fmt(n->u.struct_.fields[i].ty));
        o_str(o, " }\n");
        break;
    }
    case ND_ENUM: {
        o_fmt(o, "enum %s { ", sym_str(n->u.enum_.name));
        for (usize i = 0; i < ALEN(n->u.enum_.variants); i++) {
            VariantDef *v = &n->u.enum_.variants[i];
            if (i) o_str(o, ", ");
            o_fmt(o, "%s", sym_str(v->name));
            if (v->form == 1) {
                o_str(o, "(");
                for (usize k = 0; k < ALEN(v->tuple_tys); k++)
                    o_fmt(o, "%s%s", k ? ", " : "",
                          ty_fmt(v->tuple_tys[k]));
                o_str(o, ")");
            } else if (v->form == 2) {
                o_str(o, " { ");
                for (usize k = 0; k < ALEN(v->fields); k++)
                    o_fmt(o, "%s%s: %s", k ? ", " : "",
                          sym_str(v->fields[k].name),
                          ty_fmt(v->fields[k].ty));
                o_str(o, " }");
            }
        }
        o_str(o, " }\n");
        break;
    }
    case ND_TYPE_SEAT: {
        o_fmt(o, "type %s\n", sym_str(n->u.fn.name));
        break;
    }
    case ND_TRAIT: {
        o_fmt(o, "trait %s { ", sym_str(n->u.trait_.name));
        for (usize i = 0; i < ALEN(n->u.trait_.members); i++)
            o_fmt(o, "%s%s%s", i ? " " : "",
                  n->u.trait_.members[i]->kind == ND_TYPE_SEAT ? "type " : "",
                  sym_str(n->u.trait_.members[i]->u.fn.name));
        o_str(o, " }\n");
        break;
    }
    case ND_IMPL: {
        o_fmt(o, "%s for %s", n->u.impl_.derived ? "derive" : "impl",
              sym_str(n->u.impl_.target));
        if (ALEN(n->u.impl_.targs)) {
            o_str(o, " [");
            for (usize i = 0; i < ALEN(n->u.impl_.targs); i++)
                o_fmt(o, "%s%s", i ? ", " : "",
                      sym_str(n->u.impl_.targs[i]));
            o_str(o, "]");
        }
        o_str(o, "\n");
        for (usize i = 0; i < ALEN(n->u.impl_.methods); i++) {
            o_str(o, "  ");
            types_decl(o, n->u.impl_.methods[i]);
        }
        break;
    }
    case ND_CONST:
    case ND_STATIC:
        o_fmt(o, "%s %s: %s\n", n->kind == ND_CONST ? "const" : "static",
              sym_str(n->u.konst.name),
              n->u.konst.ty ? ty_fmt(n->u.konst.ty) : "<inferred>");
        break;
    case ND_TEST:
        // the name rides the escaped literal (a quote or a
        // control byte in a name printed raw broke the dump's
        // reparse — self's driver_dump twin)
        o_str(o, "test ");
        o_string_lit(o, n->u.test_.name, n->u.test_.len, false);
        o_str(o, "\n");
        break;
    case ND_USE:
        o_str(o, "use ");
        for (usize i = 0; i < ALEN(n->u.use_.segs); i++)
            o_fmt(o, "%s%s", i ? "." : "", sym_str(n->u.use_.segs[i]));
        o_str(o, "\n");
        break;
    default:
        break;
    }
}

const char *dump_types(ModGraph *g) {
    Out o = {0};
    for (usize m = 0; m < ALEN(g->modules); m++) {
        Module *mod = g->modules[m];
        o_fmt(&o, "module %s\n", mod->path);
        for (usize i = 0; i < ALEN(mod->pf->decls); i++)
            types_decl(&o, mod->pf->decls[i]);
    }
    return o.buf ? o.buf : "";
}
