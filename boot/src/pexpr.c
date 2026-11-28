// pexpr.c — expressions (the §6.1 precedence ladder) and patterns (§7).
//
// Precedence, loosest to tightest: || < && < | < ^ < & < == != <
// < <= > >= < << >> < + - < * / % < as < unary < postfix. `as` is a
// level-9 postfix-ish loop: `x as i32 as u8` chains, `(-x) as T`,
// and it binds tighter than every binary operator.
//
// Variant constructors parse as method calls (`Shape.Circle(r)` =
// method `Circle` on path `Shape`; `Rect(w: 7)` = named arguments) —
// the checker re-resolves them against enums. Named call arguments
// are legal syntax only on variant constructors (checker's law).

#include "parse_i.h"

// ---- helpers ------------------------------------------------------------------

static BinOp binop_of(TokenKind k) {
    switch (k) {
    case T_PLUS: return OP_ADD;
    case T_MINUS: return OP_SUB;
    case T_STAR: return OP_MUL;
    case T_SLASH: return OP_DIV;
    case T_PERCENT: return OP_MOD;
    case T_SHL: return OP_SHL;
    case T_SHR: return OP_SHR;
    case T_LT: return OP_LT;
    case T_LE: return OP_LE;
    case T_GT: return OP_GT;
    case T_GE: return OP_GE;
    case T_EQEQ: return OP_EQ;
    case T_NE: return OP_NE;
    case T_AMP: return OP_BITAND;
    case T_CARET: return OP_BITXOR;
    case T_PIPE: return OP_BITOR;
    case T_AMPAMP: return OP_AND;
    case T_PIPEPIPE: return OP_OR;
    default: return OP_ADD;
    }
}

// Is the '[' at token index `at` a generics bracket closed right
// before a '{'? (explicit-generics struct literal)
static bool generic_struct_lit_from(P *p, usize at) {
    usize i = at;
    if (p->toks[i].kind != T_LBRACK) return false;
    usize depth = 0;
    for (; p->toks[i].kind != T_EOF; i++) {
        if (p->toks[i].kind == T_LBRACK) depth++;
        else if (p->toks[i].kind == T_RBRACK) {
            depth--;
            if (depth == 0) {
                return p->toks[i + 1].kind == T_LBRACE;
            }
        }
    }
    return false;
}

// call arguments: '(' ['mut'? [name ':'] expr (',' ...)*] ')'
static void parse_args(P *p, Node ***args, bool **arg_mut, Sym **arg_names) {
    p->pos++;   // '('
    if (!p_at(p, T_RP)) {
        for (;;) {
            bool m = p_eat(p, T_MUT);
            Sym name = SYM_NONE;
            if (p_at(p, T_IDENT) && p->toks[p->pos + 1].kind == T_COLON) {
                name = (p->toks + p->pos)->ident;
                p->pos += 2;
            }
            bool save = p->no_struct_lit;
            p->no_struct_lit = false;
            Node *e = parse_expr(p);
            p->no_struct_lit = save;
            if (!e) return;
            APUSH(*args, e);
            APUSH(*arg_mut, m);
            APUSH(*arg_names, name);
            if (!p_eat(p, T_COMMA)) break;
            if (p_at(p, T_RP)) {
                p_err(p, "trailing comma in call arguments");
                break;
            }
        }
    }
    p_expect(p, T_RP, "')' in arguments");
}

// ---- postfix ------------------------------------------------------------------------

static Node *parse_postfix(P *p, Node *e) {
    if (!e) return NULL;
    for (;;) {
        if (p_at(p, T_LP)) {
            Node *n = p_new(p, ND_CALL);
            n->span = e->span;
            n->u.call.callee = e;
            parse_args(p, &n->u.call.args, &n->u.call.arg_mut, &n->u.call.arg_names);
            p_stamp_end(p, n);
            e = n;
            continue;
        }
        if (p_at(p, T_DOT)) {
            p->pos++;
            // W.0.2.3b: an integer after the dot is the positional
            // tuple projection t.0 — field and method names stay
            // identifiers, so this cannot collide with either
            if (p_at(p, T_INT)) {
                Node *n = p_new(p, ND_TUP_IX);
                n->span = e->span;
                n->u.tup_ix.recv = e;
                u64 ix = p_cur(p)->ival;
                p->pos++;
                if (ix > 0xffffffffu) {
                    p_err(p, "tuple index %llu is out of range",
                          (unsigned long long)ix);
                }
                n->u.tup_ix.idx = (u32)ix;
                p_stamp_end(p, n);
                e = n;
                continue;
            }
            Sym name = p_expect_ident(p, "a field or method name");
            if (name.id == 0) return e;
            if (p_at(p, T_LP)) {
                Node *n = p_new(p, ND_METHOD);
                n->span = e->span;
                n->u.method.recv = e;
                n->u.method.name = name;
                parse_args(p, &n->u.method.args, &n->u.method.arg_mut,
                           &n->u.method.arg_names);
                p_stamp_end(p, n);
                e = n;
            } else {
                Node *n = p_new(p, ND_FIELD);
                n->span = e->span;
                n->u.field.recv = e;
                n->u.field.name = name;
                p_stamp_end(p, n);
                e = n;
            }
            continue;
        }
        if (p_at(p, T_LBRACK)) {
            // index s[i] or slice s[a..b] with either end open
            p->pos++;
            Node *n;
            if (p_at(p, T_DOTDOT) || p_at(p, T_DOTDOTEQ)) {
                // A5/A9: the closed form carries its bit — the +1
                // rides the EMIT with its wrap guard (a bound at
                // usize::MAX must panic `slice out of bounds`, not
                // wrap the increment to an empty slice; the textual
                // +1 desugar leaked into fmt's output and answered
                // len=0 at the maximum bound)
                bool closed = p_kind(p) == T_DOTDOTEQ;
                p->pos++;
                n = p_new(p, ND_SLICE);
                n->span = e->span;
                n->u.range.recv = e;
                n->u.range.lo = NULL;
                n->u.range.closed = closed;
                if (!p_at(p, T_RBRACK)) {
                    bool save = p->no_struct_lit;
                    p->no_struct_lit = false;
                    n->u.range.hi = parse_expr(p);
                    p->no_struct_lit = save;
                }
            } else {
                bool save = p->no_struct_lit;
                p->no_struct_lit = false;
                Node *idx = parse_expr(p);
                p->no_struct_lit = save;
                if (p_at(p, T_DOTDOT) || p_at(p, T_DOTDOTEQ)) {
                    // A5/A9: the closed form carries its bit (the
                    // +1 rides the emit, guarded — the first
                    // branch's law)
                    bool closed2 = p_kind(p) == T_DOTDOTEQ;
                    p->pos++;
                    n = p_new(p, ND_SLICE);
                    n->span = e->span;
                    n->u.range.recv = e;
                    n->u.range.lo = idx;
                    n->u.range.closed = closed2;
                    if (!p_at(p, T_RBRACK)) {
                        bool s2 = p->no_struct_lit;
                        p->no_struct_lit = false;
                        n->u.range.hi = parse_expr(p);
                        p->no_struct_lit = s2;
                    }
                } else {
                    n = p_new(p, ND_INDEX);
                    n->span = e->span;
                    n->u.index.recv = e;
                    n->u.index.idx = idx;
                }
            }
            p_expect(p, T_RBRACK, "']'");
            p_stamp_end(p, n);
            e = n;
            continue;
        }
        if (p_at(p, T_QUESTION)) {
            Node *n = p_new(p, ND_Q);
            n->span = e->span;
            n->u.expr1 = e;
            p->pos++;
            p_stamp_end(p, n);
            e = n;
            continue;
        }
        return e;
    }
}

// ---- unary / as ---------------------------------------------------------------------

static Node *parse_primary(P *p);

static Node *parse_unary(P *p) {
    TokenKind k = p_kind(p);
    if (k == T_MINUS || k == T_BANG || k == T_TILDE) {
        Node *n = p_new(p, ND_UNARY);
        n->u.unary.op = k == T_MINUS ? UN_NEG : k == T_BANG ? UN_NOT : UN_BITNOT;
        p->pos++;
        n->u.unary.opnd = parse_unary(p);
        if (n->u.unary.opnd) n->span.len = n->u.unary.opnd->span.off + n->u.unary.opnd->span.len - n->span.off;
        p_stamp_end(p, n);
        return n;
    }
    Node *prim = parse_primary(p);
    if (!prim) return NULL;
    return parse_postfix(p, prim);
}

static Node *parse_as_chain(P *p);

// ---- binary ladder ---------------------------------------------------------------------

#define BIN_LEVEL(fn, upper, ...)                                       \
    static Node *fn(P *p) {                                             \
        Node *e = upper(p);                                             \
        for (;;) {                                                      \
            TokenKind k = p_kind(p);                                    \
            const TokenKind ks[] = {__VA_ARGS__};                       \
            bool hit = false;                                           \
            for (usize i = 0; i < sizeof ks / sizeof ks[0]; i++)        \
                if (k == ks[i]) { hit = true; break; }                  \
            if (!hit) return e;                                         \
            p->pos++;                                                   \
            if (!e) return NULL;   /* left side failed; the error is  \
                                     already reported — never fold a  \
                                     NULL operand (a stray operator   \
                                     used to crash the span stamp) */  \
            Node *r = upper(p);                                         \
            Node *n = p_new(p, ND_BINARY);                              \
            n->u.binary.l = e;                                          \
            n->u.binary.r = r;                                          \
            n->u.binary.op = binop_of(k);                               \
            n->span = e->span;                                          \
            if (r) {                                                    \
                u32 end = r->span.off + r->span.len;                    \
                n->span.len = end - n->span.off;                        \
            }                                                           \
            p_stamp_end(p, n);                                          \
            e = n;                                                      \
        }                                                               \
    }

BIN_LEVEL(p_mul, parse_as_chain, T_STAR, T_SLASH, T_PERCENT)
BIN_LEVEL(p_add, p_mul, T_PLUS, T_MINUS)
BIN_LEVEL(p_shift, p_add, T_SHL, T_SHR)
BIN_LEVEL(p_rel, p_shift, T_LT, T_LE, T_GT, T_GE)
BIN_LEVEL(p_eq, p_rel, T_EQEQ, T_NE)
BIN_LEVEL(p_band, p_eq, T_AMP)
BIN_LEVEL(p_bxor, p_band, T_CARET)
BIN_LEVEL(p_bor, p_bxor, T_PIPE)
BIN_LEVEL(p_and, p_bor, T_AMPAMP)
BIN_LEVEL(p_or, p_and, T_PIPEPIPE)

Node *parse_expr(P *p) { return p_or(p); }

// `as` sits between mul and unary: x as T binds looser than unary,
// tighter than * / %.
static Node *parse_as_chain(P *p) {
    Node *e = parse_unary(p);
    while (p_eat(p, T_AS)) {
        Ty *t = parse_type(p);
        if (!t) return e;
        Node *n = p_new(p, ND_AS);
        n->span = e->span;
        if (e) n->span.len = p->toks[p->pos - 1].span.off + p->toks[p->pos - 1].span.len - e->span.off;
        n->u.as_.expr = e;
        n->u.as_.to = t;
        p_stamp_end(p, n);
        e = n;
    }
    return e;
}

// ---- primary -----------------------------------------------------------------------------

static Node *parse_struct_lit(P *p) {
    Node *n = p_new(p, ND_STRUCT_LIT);
    Sym name = (p->toks + p->pos)->ident;
    p->pos++;
    if (generic_struct_lit_from(p, p->pos)) {
        p->pos++;
        for (;;) {
            Ty *t = parse_type(p);
            if (!t) return n;
            APUSH(n->u.agg.targs, t);
            if (!p_eat(p, T_COMMA)) break;
            if (p_at(p, T_RBRACK)) break;
        }
        p_expect(p, T_RBRACK, "']' in explicit generics");
    }
    APUSH(n->u.agg.segs, name);
    p_expect(p, T_LBRACE, "'{' in struct literal");
    bool save = p->no_struct_lit;
    p->no_struct_lit = false;
    bool saw_base = false;
    if (!p_at(p, T_RBRACE)) {
        for (;;) {
            // W.R19 B4 (syntax §6.2): the record update's base —
            // one `..old` item, FIRST in the brace list (`S { ..old,
            // x: 1 }`; `S { ..old }` is a full copy)
            if (p_at(p, T_DOTDOT)) {
                if (saw_base) {
                    p_err(p, "one '..base' item per struct literal, first");
                    return n;
                }
                p->pos++;
                Node *b = parse_expr(p);
                if (!b) return n;
                n->u.agg.base = b;
                saw_base = true;
                if (!p_eat(p, T_COMMA)) break;
                if (p_at(p, T_RBRACE)) break;   // trailing comma legal
                continue;
            }
            Sym fname = p_expect_ident(p, "a field name");
            if (fname.id == 0) return n;
            // A4 (0.4.0): the init shorthand — `Pt { x, y }`
            // initializes from same-named locals; the desugar rides
            // the value seat (a bare path of the field's own name)
            // and fmt collapses the spelling back when they match
            if (p_at(p, T_COMMA) || p_at(p, T_RBRACE)) {
                Node *v = p_new(p, ND_PATH);
                APUSH(v->u.path.segs, fname);
                APUSH(n->u.agg.fnames, fname);
                APUSH(n->u.agg.fvals, v);
                if (!p_eat(p, T_COMMA)) break;
                if (p_at(p, T_RBRACE)) break;   // trailing comma legal
                continue;
            }
            p_expect(p, T_COLON, "':' in field initializer");
            Node *v = parse_expr(p);
            if (!v) return n;
            APUSH(n->u.agg.fnames, fname);
            APUSH(n->u.agg.fvals, v);
            if (!p_eat(p, T_COMMA)) break;
            if (p_at(p, T_RBRACE)) break;   // trailing comma legal
        }
    }
    p->no_struct_lit = save;
    p_expect(p, T_RBRACE, "'}' in struct literal");
    p_stamp_end(p, n);
    return n;
}

static Node *parse_primary(P *p) {
    switch (p_kind(p)) {
    case T_PIPE:
    case T_PIPEPIPE: {
        // A7 (0.4.0): the short closure — `|x, y| e` / `|| e`; the
        // desugar is the closure expression with bare params (the
        // checker adopts the consumer's fn type — params AND return;
        // §6.4's capture laws ride unchanged). A paired '|' in
        // expression head position parsed as nothing before (bit-or
        // is binary) — A1-clean
        bool zero = p_kind(p) == T_PIPEPIPE;
        Node *n = p_new(p, ND_CLOSURE);
        n->u.fn.short_closure = true;
        p->pos++;
        if (!zero) {
            for (;;) {
                bool m = p_eat(p, T_MUT);
                Sym nm = p_expect_ident(p, "a closure parameter name");
                if (nm.id == 0) return NULL;
                Param pa;
                memset(&pa, 0, sizeof pa);
                pa.is_mut = m;
                pa.name = nm;
                APUSH(n->u.fn.params, pa);
                if (!p_eat(p, T_COMMA)) break;
                if (p_at(p, T_PIPE)) break;   // trailing comma legal
            }
            p_expect(p, T_PIPE, "'|' after the closure parameters");
        }
        Node *b = p_new(p, ND_BLOCK);
        b->u.block.tail = parse_expr(p);
        if (!b->u.block.tail) return NULL;
        n->u.fn.body = b;
        p_stamp_end(p, n);
        return n;
    }

    case T_INT: {
        Node *n = p_new(p, ND_INT);
        n->u.lit.ival = p_cur(p)->ival;
        n->u.lit.isuff = p_cur(p)->ident;   // CUT 11c width suffix
        p->pos++;
        return n;
    }
    case T_FLOAT: {
        Token *t = p_cur(p);
        Node *n = p_new(p, ND_FLOAT);
        n->u.lit.fval = t->fval;
        // W.0.2.4b: the verbatim spelling rides the node — fmt
        // replays the user's text (1.5e3 stays 1.5e3), never the
        // re-canonicalized value
        n->u.lit.ftext = arena_strndup(g_ar, p->text + t->span.off,
                                       (usize)t->span.len);
        p->pos++;
        return n;
    }
    case T_TRUE:
    case T_FALSE: {
        Node *n = p_new(p, ND_BOOL);
        n->u.lit.bval = p_kind(p) == T_TRUE;
        p->pos++;
        return n;
    }
    case T_STRING: {
        Token *t = p_cur(p);
        Node *n = p_new(p, ND_STRING);
        n->u.lit.sval = t->sval;
        n->u.lit.slen = t->slen;
        n->u.lit.triple = t->triple;
        p->pos++;
        return n;
    }
    case T_NULL:
        p_err(p, "'null' never parses: references are non-null and absence is ?T");
        p->pos++;
        return NULL;
    case T_PANIC: {
        Node *n = p_new(p, ND_PANIC);
        p->pos++;
        p_expect(p, T_LP, "'(' after panic");
        bool save = p->no_struct_lit;
        p->no_struct_lit = false;
        n->u.expr1 = parse_expr(p);
        p->no_struct_lit = save;
        p_expect(p, T_RP, "')' after panic");
        p_stamp_end(p, n);
        return n;
    }
    case T_MAKE: {
        Node *n = p_new(p, ND_MAKE);
        p->pos++;
        p_expect(p, T_LP, "'(' after make");
        p_expect(p, T_LBRACK, "'[' (make takes a slice type)");
        p_expect(p, T_RBRACK, "']' (make takes a slice type)");
        n->u.make.elem = parse_type(p);
        p_expect(p, T_COMMA, "',' and a count");
        bool save = p->no_struct_lit;
        p->no_struct_lit = false;
        n->u.make.count = parse_expr(p);
        if (p_eat(p, T_COMMA)) n->u.make.fill = parse_expr(p);
        p->no_struct_lit = save;
        p_expect(p, T_RP, "')' after make");
        p_stamp_end(p, n);
        return n;
    }
    case T_WEAK: {
        p->pos++;
        p_expect(p, T_DOT, "'.' (weak.from / weak.none)");
        Sym m = p_expect_ident(p, "'from' or 'none' (after weak.)");
        if (sym_eq(m, intern("none"))) {
            // W.weak cut 2a: the null view — the 0 handle the lanes
            // already carry, as an expression (the miss answer for
            // the zero-value accessors; w.get() on it answers None)
            Node *n = p_new(p, ND_WEAK_NONE);
            p_stamp_end(p, n);
            return n;
        }
        if (!sym_eq(m, intern("from"))) {
            p_err_at(p, p->toks + p->pos - 1,
                     "weak.from and weak.none are the only weak expressions");
        }
        Node *n = p_new(p, ND_WEAK_FROM);
        p_expect(p, T_LP, "'(' in weak.from");
        bool save = p->no_struct_lit;
        p->no_struct_lit = false;
        n->u.expr1 = parse_expr(p);
        p->no_struct_lit = save;
        p_expect(p, T_RP, "')' in weak.from");
        p_stamp_end(p, n);
        return n;
    }
    case T_FN: {
        // closure: 'fn' '(' params ')' ['->' type] block
        Node *n = p_new(p, ND_CLOSURE);
        p->pos++;
        bool dummy_variadic = false;
        parse_params(p, &n->u.fn.params, &dummy_variadic);
        if (dummy_variadic)
            p_err(p, "closures are not variadic");
        if (p_eat(p, T_ARROW)) n->u.fn.ret = parse_type(p);
        n->u.fn.body = parse_block(p);
        p_stamp_end(p, n);
        return n;
    }
    case T_LP: {
        p->pos++;
        if (p_at(p, T_RP)) {
            // B3 (§17): the unit value's ONE literal — the empty
            // tuple (§22's tuple literal with no elements is unit;
            // it cannot be bound, only passed to a unit-payload
            // constructor, Result.Ok(()))
            Node *n = p_new(p, ND_TUPLE);
            p->pos++;
            return n;
        }
        bool save = p->no_struct_lit;
        p->no_struct_lit = false;
        Node *e = parse_expr(p);
        p->no_struct_lit = save;
        if (!e) return NULL;
        if (p_at(p, T_COMMA)) {
            // W.0.2.3b: a tuple literal — two or more expressions,
            // or exactly one with a trailing comma (the 1-tuple);
            // multi-element literals refuse the trailing comma (the
            // slice-literal law)
            Node *n = p_new(p, ND_TUPLE);
            n->span = e->span;
            APUSH(n->u.elems, e);
            while (p_eat(p, T_COMMA)) {
                if (p_at(p, T_RP)) {
                    if (ALEN(n->u.elems) > 1)
                        p_err(p, "trailing comma in tuple literal "
                             "(only the 1-tuple carries one)");
                    break;
                }
                bool s2 = p->no_struct_lit;
                p->no_struct_lit = false;
                Node *el = parse_expr(p);
                p->no_struct_lit = s2;
                if (!el) return n;
                APUSH(n->u.elems, el);
            }
            p_expect(p, T_RP, "')' in tuple literal");
            p_stamp_end(p, n);
            return n;
        }
        p_expect(p, T_RP, "')'");
        return e;
    }
    case T_LBRACK: {
        // W.0.2.3c: '[' opens two bracket expressions — the comma
        // list (slice or array literal, typed by context) and the
        // repeat '[v; N]' (the semicolon shape, never a slice)
        p->pos++;
        if (p_at(p, T_RBRACK)) {   // the empty slice, consumer-typed
            Node *n = p_new(p, ND_SLICE_LIT);
            p->pos++;
            p_stamp_end(p, n);
            return n;
        }
        {
            bool save = p->no_struct_lit;
            p->no_struct_lit = false;
            Node *first = parse_expr(p);
            p->no_struct_lit = save;
            if (!first) {
                Node *n2 = p_new(p, ND_SLICE_LIT);
                return n2;   // the error is already reported
            }
            if (p_at(p, T_SEMI)) {
                p->pos++;
                Node *n = p_new(p, ND_ARRAY_REP);
                n->u.arep.val = first;
                if (!p_at(p, T_INT)) {
                    p_err(p, "array length is a comptime integer "
                         "literal in 0.2.x");
                    return NULL;
                }
                u64 rn = (p->toks + p->pos)->ival;
                if (rn == 0) {
                    p_err(p, "array length is at least 1 (there is "
                         "no empty array)");
                    p->pos++;
                    return NULL;
                }
                if (rn > 0xffffffffu) {
                    p_err(p, "array length overflows u32");
                    p->pos++;
                    return NULL;
                }
                n->u.arep.n = (u32)rn;
                p->pos++;
                p_expect(p, T_RBRACK, "']' in array repeat literal");
                p_stamp_end(p, n);
                return n;
            }
            Node *n = p_new(p, ND_SLICE_LIT);
            APUSH(n->u.elems, first);
            while (p_eat(p, T_COMMA)) {
                if (p_at(p, T_RBRACK)) {
                    p_err(p, "trailing comma in slice literal");
                    break;
                }
                bool save2 = p->no_struct_lit;
                p->no_struct_lit = false;
                Node *e = parse_expr(p);
                p->no_struct_lit = save2;
                if (!e) return n;
                APUSH(n->u.elems, e);
            }
            p_expect(p, T_RBRACK, "']' in slice literal");
            p_stamp_end(p, n);
            return n;
        }
    }
    case T_LBRACE:
        return parse_block(p);
    case T_IF:
    case T_MATCH:
    case T_LOOP:
        // expression position reuses the statement parse (arms/bodies
        // are blocks; an if-expression's `else` is the checker's law;
        // B3: `loop` is an expression — its break values type it)
        return parse_stmt(p);
    case T_LABEL:
        // B3: the sigil'd form — 'count: loop { … } as an expression
        return parse_sigil_loop(p);
    case T_IDENT: {
        // struct literal?  IDENT '{'  or  IDENT '[' types ']' '{'
        if (p->toks[p->pos + 1].kind == T_LBRACE
            || generic_struct_lit_from(p, p->pos + 1)) {
            // In condition/scrutinee position a struct literal is not
            // available (syntax §6.2): the '{' belongs to the following
            // block, so this IDENT is a path and parsing stops here.
            if (!p->no_struct_lit) return parse_struct_lit(p);
        }
        Node *n = p_new(p, ND_PATH);
        APUSH(n->u.path.segs, (p->toks + p->pos)->ident);
        p->pos++;
        return n;
    }
    default:
        p_err(p, "expected an expression, found '%s'", tok_str(p_kind(p)));
        return NULL;
    }
}

// ---- patterns (§7) ---------------------------------------------------------------------
//
// pattern   := literal | ident | '_' | variant | struct_pat | tuple_pat
// variant   := path '(' patterns? ')' | path '{' binders? '}'
// struct_pat := path '{' ident ':' pattern (',' …)* ','? '}'
// tuple_pat := '(' pattern ',' … ')' — ≥2, or 1 with a trailing
//              comma; binders inside a tuple pattern may carry
//              `mut` (let position only — the checker refuses it
//              in match arms); a bare '(' never starts anything
//              else in pattern position (W.0.2.3b)

// A3: the for-head irrefutability walk — binders, '_', tuples,
// and struct patterns (the colon form; the bare-brace shorthand is
// the variant pattern and refuses). Purely syntactic, so the for
// head refuses at parse (both compilers, one text)
bool pat_irrefutable(Node *p) {
    switch (p->kind) {
    case ND_PAT_WILD:
    case ND_PAT_BIND:
        return true;
    case ND_PAT_TUPLE:
        for (usize i = 0; i < ALEN(p->u.elems); i++)
            if (!pat_irrefutable(p->u.elems[i])) return false;
        return true;
    case ND_PAT_STRUCT:
        for (usize i = 0; i < ALEN(p->u.pat_struct.fpats); i++)
            if (!pat_irrefutable(p->u.pat_struct.fpats[i])) return false;
        return true;
    default:
        return false;
    }
}

Node *parse_pattern(P *p) {
    switch (p_kind(p)) {
    case T_INT: case T_FLOAT: case T_TRUE: case T_FALSE: case T_STRING: {
        Node *lit = parse_primary(p);
        Node *n = p_new(p, ND_PAT_LIT);
        n->u.expr1 = lit;
        return n;
    }
    case T_LP: {
        p->pos++;
        if (p_at(p, T_RP)) {
            p_err(p, "'()' never parses: the unit value has no "
                 "literal and the unit type is unnameable");
            p->pos++;
            return NULL;
        }
        Node *n = p_new(p, ND_PAT_TUPLE);
        for (;;) {
            bool m = p_eat(p, T_MUT);
            Node *sub;
            if (m && p_at(p, T_IDENT)) {
                // the mut binder (let position only — the checker
                // refuses it in match arms)
                Sym nm = (p->toks + p->pos)->ident;
                p->pos++;
                sub = p_new(p, ND_PAT_BIND);
                sub->u.name = nm;
            } else {
                // the general element: binder, '_', literal, nested
                // tuple, variant — the full pattern grammar
                sub = parse_pattern(p);
            }
            if (!sub) return NULL;
            if (m) {
                if (sub->kind != ND_PAT_BIND)
                    p_err(p, "'mut' marks a binder, not a sub-pattern");
                sub->pmut = true;
            }
            APUSH(n->u.elems, sub);
            if (!p_eat(p, T_COMMA)) break;
            if (p_at(p, T_RP)) {
                if (ALEN(n->u.elems) > 1)
                    p_err(p, "trailing comma in tuple pattern "
                         "(only the 1-tuple carries one)");
                break;
            }
        }
        p_expect(p, T_RP, "')' in tuple pattern");
        return n;
    }
    case T_IDENT: {
        Sym first = (p->toks + p->pos)->ident;
        // wildcard
        if (sym_eq(first, intern("_")) && p->toks[p->pos + 1].kind != T_LP
            && p->toks[p->pos + 1].kind != T_LBRACE
            && p->toks[p->pos + 1].kind != T_DOT) {
            p->pos++;
            return p_new(p, ND_PAT_WILD);
        }
        Sym *segs = NULL;
        APUSH(segs, first);
        p->pos++;
        while (p_at(p, T_DOT) && p->toks[p->pos + 1].kind == T_IDENT) {
            p->pos++;
            APUSH(segs, (p->toks + p->pos)->ident);
            p->pos++;
        }
        if (p_at(p, T_LP)) {
            Node *n = p_new(p, ND_PAT_VARIANT);
            n->u.pat_var.segs = segs;
            n->u.pat_var.form = 1;
            p->pos++;
            if (!p_at(p, T_RP)) {
                for (;;) {
                    Node *sub = parse_pattern(p);
                    if (!sub) return n;
                    APUSH(n->u.pat_var.pats, sub);
                    if (!p_eat(p, T_COMMA)) break;
                    if (p_at(p, T_RP)) break;
                }
            }
            p_expect(p, T_RP, "')' in variant pattern");
            return n;
        }
        if (p_at(p, T_LBRACE)) {
            p->pos++;
            if (p_at(p, T_RBRACE)) {
                // empty braces: variant with no binders named
                Node *n = p_new(p, ND_PAT_VARIANT);
                n->u.pat_var.segs = segs;
                n->u.pat_var.form = 2;
                p->pos++;
                return n;
            }
            if (p_at(p, T_IDENT) && p->toks[p->pos + 1].kind == T_COLON) {
                // struct pattern: ident ':' pattern pairs
                Node *n = p_new(p, ND_PAT_STRUCT);
                n->u.pat_struct.segs = segs;
                for (;;) {
                    Sym fname = p_expect_ident(p, "a field name");
                    if (fname.id == 0) return n;
                    p_expect(p, T_COLON, "':' in struct pattern");
                    Node *sub = parse_pattern(p);
                    if (!sub) return n;
                    APUSH(n->u.pat_struct.fnames, fname);
                    APUSH(n->u.pat_struct.fpats, sub);
                    if (!p_eat(p, T_COMMA)) break;
                    if (p_at(p, T_RBRACE)) break;
                }
                p_expect(p, T_RBRACE, "'}' in struct pattern");
                return n;
            }
            // variant shorthand: bare binder names
            Node *n = p_new(p, ND_PAT_VARIANT);
            n->u.pat_var.segs = segs;
            n->u.pat_var.form = 2;
            for (;;) {
                Sym b = p_expect_ident(p, "a binder name");
                if (b.id == 0) return n;
                Node *bind = p_new(p, ND_PAT_BIND);
                bind->u.name = b;
                APUSH(n->u.pat_var.pats, bind);
                if (!p_eat(p, T_COMMA)) break;
                if (p_at(p, T_RBRACE)) break;
            }
            p_expect(p, T_RBRACE, "'}' in variant pattern");
            return n;
        }
        if (ALEN(segs) > 1) {
            // multi-seg path with no payload: variant unit form
            Node *n = p_new(p, ND_PAT_VARIANT);
            n->u.pat_var.segs = segs;
            n->u.pat_var.form = 0;
            return n;
        }
        Node *n = p_new(p, ND_PAT_BIND);
        n->u.name = first;
        return n;
    }
    default:
        p_err(p, "expected a pattern, found '%s'", tok_str(p_kind(p)));
        return NULL;
    }
}

Node *parse_or_pattern(P *p) {
    Node *e = parse_pattern(p);
    if (!p_at(p, T_PIPE)) return e;
    Node *n = p_new(p, ND_PAT_OR);
    APUSH(n->u.elems, e);
    while (p_eat(p, T_PIPE)) {
        Node *alt = parse_pattern(p);
        if (!alt) return n;
        APUSH(n->u.elems, alt);
    }
    return n;
}
