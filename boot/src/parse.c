// parse.c — types, declarations, statements, and the module entry.

#include "parse_i.h"

#include <stdarg.h>

// ---- token plumbing ---------------------------------------------------------

Token *p_cur(P *p) { return &p->toks[p->pos]; }
TokenKind p_kind(P *p) { return p_cur(p)->kind; }
bool p_at(P *p, TokenKind k) { return p_kind(p) == k; }

bool p_eat(P *p, TokenKind k) {
    if (p_kind(p) == k) {
        p->pos++;
        return true;
    }
    return false;
}

Token *p_expect(P *p, TokenKind k, const char *what) {
    if (p_kind(p) == k) return p->toks + p->pos++;
    p_err(p, "expected %s, found '%s'", what, tok_str(p_kind(p)));
    return NULL;
}

Sym p_expect_ident(P *p, const char *what) {
    if (p_kind(p) == T_IDENT) {
        // W.R19 B2: `ptr` is a reserved word (the pointer-former
        // window, 0.5) — it names nothing in any identifier seat
        if (sym_str((p->toks + p->pos)->ident)
            && strcmp(sym_str((p->toks + p->pos)->ident), "ptr") == 0) {
            p_err(p, "'ptr' is a reserved word "
                     "(0.5's pointer window)");
            p->pos++;
            return SYM_NONE;
        }
        return (p->toks + p->pos++)->ident;
    }
    // W.0.2.3j: the v128 type keyword doubles as the intrinsics
    // namespace segment (intrinsics.v128.*) — a dotted suffix may
    // name it
    if (p_kind(p) == T_V128TY) {
        p->pos++;
        return intern("v128");
    }
    p_err(p, "expected %s, found '%s'", what, tok_str(p_kind(p)));
    return SYM_NONE;
}

Node *p_new(P *p, NodeKind kind) {
    return node_new(kind, p_cur(p)->span);
}

// Fill the line-start table: offset where each 1-based line begins
// (line 1 at 0; every line after a '\n' starts just past it). One
// O(n) scan per file — the price the stamp's O(log n) lookups pay
// down (the quadratic scan this table replaced was 65% of a battery
// invocation's samples: one full-text rescan per stamped node).
void p_build_lines(P *p, const char *text) {
    u32 at = 0;   // line 1 starts at offset 0
    APUSH(p->line_starts, at);
    for (usize i = 0; text[i]; i++)
        if (text[i] == '\n') {
            at = (u32)(i + 1);
            APUSH(p->line_starts, at);
        }
    p->nlines = ALEN(p->line_starts);
}

// The 1-based line containing byte offset `off` — binary search
// over the line-start table; answers exactly what a newline count
// over [0, off) would. The self mirror has held this shape since
// H1.4 (libs/compiler/parse/pexpr.rho: "a per-stamp newline scan is
// O(n^2) over a whole file"); boot's C side kept the scan, and the
// battery load phase paid it on every stamped node.
u32 p_line_of(P *p, u32 off) {
    usize lo = 0, hi = p->nlines - 1;
    while (lo < hi) {
        usize mid = lo + (hi - lo + 1) / 2;
        if (p->line_starts[mid] <= off) lo = mid;
        else hi = mid - 1;
    }
    return (u32)(lo + 1);
}

void p_stamp_end(P *p, Node *n) {
    usize i = p->pos == 0 ? 0 : p->pos - 1;
    Span sp = p->toks[i].span;
    n->end_line = p_line_of(p, sp.off + sp.len);
}

void p_err(P *p, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    char buf[512];
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    p->ok = false;
    diag_err(p_cur(p)->span, "%s", buf);
}

void p_err_at(P *p, Token *t, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    char buf[512];
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    p->ok = false;
    diag_err(t->span, "%s", buf);
}

// ---- assignment operator helpers ---------------------------------------------

bool is_compound_assign(TokenKind k) {
    switch (k) {
    case T_PLUSEQ: case T_MINUSEQ: case T_STAREQ: case T_SLASHEQ:
    case T_MODEQ: case T_ANDEQ: case T_OREQ: case T_XOREQ:
    case T_SHLEQ: case T_SHREQ:
        return true;
    default:
        return false;
    }
}

BinOp assign_op_of(TokenKind k) {
    switch (k) {
    case T_PLUSEQ: return OP_ADD;
    case T_MINUSEQ: return OP_SUB;
    case T_STAREQ: return OP_MUL;
    case T_SLASHEQ: return OP_DIV;
    case T_MODEQ: return OP_MOD;
    case T_ANDEQ: return OP_BITAND;
    case T_OREQ: return OP_BITOR;
    case T_XOREQ: return OP_BITXOR;
    case T_SHLEQ: return OP_SHL;
    case T_SHREQ: return OP_SHR;
    default: return OP_ADD;
    }
}

// ---- types ---------------------------------------------------------------------

static Ty *ty_of_type_keyword(TokenKind k) {
    switch (k) {
    case T_BOOLTY: return ty_new(TY_BOOL);
    case T_STRINGTY: return ty_new(TY_STRING);
    case T_V128TY: return ty_new(TY_V128);   // W.0.2.3j: §19.1
    case T_I8: return ty_new(TY_I8);
    case T_I16: return ty_new(TY_I16);
    case T_I32: return ty_new(TY_I32);
    case T_I64: return ty_new(TY_I64);
    case T_U8: return ty_new(TY_U8);
    case T_U16: return ty_new(TY_U16);
    case T_U32: return ty_new(TY_U32);
    case T_U64: return ty_new(TY_U64);
    case T_USIZE: return ty_new(TY_USIZE);
    case T_F32: return ty_new(TY_F32);
    case T_F64: return ty_new(TY_F64);
    default: return NULL;
    }
}

// W.R19 B2: the optional type's grammar is postfix — `T?` — and
// the suffix repeats (`T??` is Option[Option[T]]) and composes
// over every primary form (tuples, slices, arrays, fn types). The
// retired prefix form refuses by name. The parse mints the Option
// app with the sugar seat (rho.h's opt_q) so the printers print
// the authored form back (§8); the checker's world never reads it
static Ty *parse_type_one(P *p);

Ty *parse_type(P *p) {
    Ty *t = parse_type_one(p);
    if (!t) return NULL;
    while (p_kind(p) == T_QUESTION) {
        p->pos++;
        Ty **args = NULL;
        APUSH(args, t);
        t = ty_app(intern("Option"), args);
        t->opt_q = true;
    }
    return t;
}

static Ty *parse_type_one(P *p) {
    TokenKind k = p_kind(p);
    if (k == T_QUESTION) {
        // B2: the prefix form retired — the refusal names the
        // authored grammar
        p_err(p, "the optional type prints postfix — 'T?', not '?T'");
        return NULL;
    }
    if (k == T_LP) {
        // W.0.2.3b: a tuple type — two or more types, or exactly
        // one type with a trailing comma. B3 (module-system §5,
        // 0.4.0): `()` IS the unit type's notation in type
        // position — main's `Result[(), E]` protocol names it; in
        // expression position unit stays unnameable (§17). `(T)`
        // never parses (there is no parenthesized type — write the
        // type alone)
        p->pos++;
        if (p_at(p, T_RP)) {
            p->pos++;
            return ty_new(TY_UNIT);
        }
        Ty *first = parse_type(p);
        if (!first) return NULL;
        if (p_at(p, T_RP)) {
            // W.R19 B2: the parenthesized primary — `([]T)?` needs
            // it (the ? binds the primary; `[]T?` is the slice of
            // optionals). The grouping is parse/format only: the
            // annotation chase unwraps it in place, the semantic
            // world never sees it
            p->pos++;
            return ty_paren(first);
        }
        if (p_at(p, T_COMMA)) {
            Ty **elems = NULL;
            APUSH(elems, first);
            while (p_eat(p, T_COMMA)) {
                if (p_at(p, T_RP)) break;   // the trailing comma
                Ty *t = parse_type(p);
                if (!t) return NULL;
                APUSH(elems, t);
            }
            p_expect(p, T_RP, "')' in tuple type");
            return ty_tuple(elems);
        }
        p_err(p, "'(' never groups one type — write the type alone; "
             "a 1-tuple takes a trailing comma '(T,)'");
        p_expect(p, T_RP, "')'");
        return NULL;
    }
    if (k == T_LBRACK) {
        p->pos++;   // '['
        if (p_at(p, T_RBRACK)) {
            // W.0.2.3c: '[]T' the slice type, '[T; N]' the array —
            // the empty bracket opens the slice, a type then ';'
            // opens the array
            p->pos++;
            Ty *elem = parse_type(p);
            if (!elem) return NULL;
            return ty_slice(elem);
        }
        // the array type '[T; N]': N an integer literal (0.2.x
        // law — a named length rides a later wave; 0 refuses)
        Ty *elem = parse_type(p);
        if (!elem) return NULL;
        p_expect(p, T_SEMI, "';' in array type");
        if (!p_at(p, T_INT)) {
            p_err(p, "array length is a comptime integer literal "
                 "in 0.2.x (a named length rides a later wave)");
            return NULL;
        }
        u64 n = (p->toks + p->pos)->ival;
        if (n == 0) {
            p_err(p, "array length is at least 1 ('[T; 0]' never "
                 "parses — there is no empty array)");
            p->pos++;
            return NULL;
        }
        if (n > 0xffffffffu) {
            p_err(p, "array length overflows u32");
            p->pos++;
            return NULL;
        }
        p->pos++;
        p_expect(p, T_RBRACK, "']' in array type");
        return ty_array(elem, (u32)n);
    }
    if (k == T_WEAK) {
        p->pos++;
        p_expect(p, T_LBRACK, "'[' in weak type");
        Ty *elem = parse_type(p);
        if (!elem) return NULL;
        p_expect(p, T_RBRACK, "']' in weak type");
        return ty_weak(elem);
    }
    if (k == T_IDENT && sym_eq((p->toks + p->pos)->ident, intern("ptr"))
        && p->toks[p->pos + 1].kind == T_LBRACK) {
        // W.R11: ptr[T] — contextual (only an IDENT followed by '['
        // in type position); `ptr` stays a legal name elsewhere
        p->pos += 2;
        Ty *elem = parse_type(p);
        if (!elem) return NULL;
        p_expect(p, T_RBRACK, "']' in ptr type");
        return ty_ptr(elem);
    }
    if (k == T_IDENT && p->toks[p->pos + 1].kind == T_LBRACK
        && (sym_eq((p->toks + p->pos)->ident, intern("Shared"))
            || sym_eq((p->toks + p->pos)->ident, intern("Atomic")))) {
        // W.0.2.3h: Shared[T]/Atomic[T] — contextual type formers
        // (§27); the names stay legal elsewhere. The element laws
        // (a struct ref / a scalar) bind at check
        bool sh = sym_eq((p->toks + p->pos)->ident, intern("Shared"));
        p->pos += 2;
        Ty *elem = parse_type(p);
        if (!elem) return NULL;
        p_expect(p, T_RBRACK, "']' in shared/atomic type");
        return sh ? ty_shared(elem) : ty_atomic(elem);
    }
    if (k == T_DYN) {
        // W.0.4.0 §32.1 (D1's parse seat): dyn Trait / dyn
        // Trait[Name = Ty, ...] — the named type argument exists
        // ONLY here (§32.4). The check cut refuses the type by
        // name; this slice seats the grammar + the renderings
        p->pos++;
        Sym name = p_expect_ident(p, "a trait name after 'dyn'");
        if (name.id == 0) return NULL;
        DynPin *pins = NULL;
        if (p_at(p, T_LBRACK)) {
            p->pos++;
            if (p_at(p, T_RBRACK)) {
                p_err(p, "the dyn bracket pins seats by name "
                     "('dyn Iterator[Item = i32]'), never empty");
                return NULL;
            }
            for (;;) {
                Sym pn = p_expect_ident(p, "a seat name in the dyn bracket");
                if (pn.id == 0) return NULL;
                p_expect(p, T_EQ, "'=' after a dyn bracket's seat name");
                Ty *pt = parse_type(p);
                if (!pt) return NULL;
                DynPin pin = { pn, pt };
                APUSH(pins, pin);
                if (!p_eat(p, T_COMMA)) break;
                if (p_at(p, T_RBRACK)) break;   // the trailing comma
            }
            p_expect(p, T_RBRACK, "']' in dyn type");
        }
        return ty_dyn(name, pins);
    }
    if (k == T_FN) {
        p->pos++;
        p_expect(p, T_LP, "'(' in fn type");
        Ty **params = NULL;
        if (!p_at(p, T_RP)) {
            for (;;) {
                Ty *t = parse_type(p);
                if (!t) return NULL;
                APUSH(params, t);
                if (!p_eat(p, T_COMMA)) break;
                // D2-LNX cut 5: the C variadic tail marker — a
                // trailing `, ...` parses as the last parameter
                // (the extern "C" annotation alone; every other
                // seat refuses it by name at check — self's twin)
                if (p_at(p, T_ELLIPSIS)) {
                    p->pos++;
                    Ty *va = ty_new(TY_VARIAD);
                    APUSH(params, va);
                    break;
                }
                if (p_at(p, T_RP)) break;   // trailing comma legal in type lists
            }
        }
        p_expect(p, T_RP, "')' in fn type");
        Ty *ret = NULL;
        if (p_eat(p, T_ARROW)) {
            ret = parse_type(p);
            if (!ret) return NULL;
        }
        return ty_fn(params, ret);
    }
    if (k == T_SELFTY) {
        p->pos++;
        return ty_new(TY_SELF);
    }
    Ty *builtin = ty_of_type_keyword(k);
    if (builtin) {
        p->pos++;
        return builtin;
    }
    if (k == T_IDENT) {
        Sym name = (p->toks + p->pos++)->ident;
        // W.0.4.0 §30.3: the projection T.Item — two plain
        // identifiers joined by one dot in type position (no type
        // arguments ride a seat; the base's bounds consult at
        // check, the mint substitutes at instantiation)
        if (p_at(p, T_DOT) && (p->toks + p->pos + 1)->kind == T_IDENT) {
            p->pos++;
            Sym seat = p_expect_ident(p, "a seat name");
            if (seat.id == 0) return NULL;
            // W.R19 A5: type arguments follow the qualified form —
            // 'mod.Type[args]' (syntax §3's app rule spans any
            // path; §4.4's module binding is the head). The parse
            // mints the dotted path as one App name; the scope's
            // module bindings decide at check. The bare T.Item
            // projection keeps its arity-free grammar
            if (p_at(p, T_LBRACK)) {
                p->pos++;
                Ty **args = NULL;
                for (;;) {
                    Ty *t = parse_type(p);
                    if (!t) return NULL;
                    APUSH(args, t);
                    if (!p_eat(p, T_COMMA)) break;
                    if (p_at(p, T_RBRACK)) break;
                }
                p_expect(p, T_RBRACK, "']' in type arguments");
                const char *qn = arena_sprintf(g_ar, "%s.%s",
                                               sym_str(name), sym_str(seat));
                return ty_app(intern(qn), args);
            }
            return ty_proj(name, SYM_NONE, seat);
        }
        Ty **args = NULL;
        if (p_at(p, T_LBRACK)) {
            p->pos++;
            for (;;) {
                Ty *t = parse_type(p);
                if (!t) return NULL;
                APUSH(args, t);
                if (!p_eat(p, T_COMMA)) break;
                if (p_at(p, T_RBRACK)) break;
            }
            p_expect(p, T_RBRACK, "']' in type arguments");
        }
        return ty_app(name, args);
    }
    p_err(p, "expected a type, found '%s'", tok_str(k));
    return NULL;
}

// ---- generics -------------------------------------------------------------------
//
// Bounds grammar (syntax §4.1, A1): the parse stays greedy — a ':'
// folds every comma-separated identifier up to ']' into that one
// parameter's bound list. The TRAIT TABLE splits it at the check
// pass (check.c's normalize): bounds run while names resolve to
// traits; from the first non-trait name the names are parameters.
// So [A, B: Eq] = two parameters; [T: Show, Eq] = one parameter
// with two bounds; [K: Eq, Hash, V] = K{Eq, Hash} + V.

static bool parse_generics(P *p, GParam **out) {
    *out = NULL;
    if (!p_eat(p, T_LBRACK)) return true;
    for (;;) {
        Sym name = p_expect_ident(p, "a generic parameter name");
        if (name.id == 0) return false;
        GParam gp = { .name = name };
        if (p_eat(p, T_COLON)) {
            for (;;) {
                Sym b = p_expect_ident(p, "a trait bound");
                if (b.id == 0) return false;
                APUSH(gp.bounds, b);
                if (!p_eat(p, T_COMMA)) break;
                if (p_at(p, T_RBRACK)) break;
            }
        }
        APUSH(*out, gp);
        if (!p_eat(p, T_COMMA)) break;
        if (p_at(p, T_RBRACK)) break;
    }
    p_expect(p, T_RBRACK, "']' in generics");
    return true;
}

// A1 (0.4.0, syntax §4.1): the where clause — 'where' witem (','
// witem)*; inside the list a comma followed by 'ident :' begins the
// next item, a comma followed by anything else continues the current
// item's bound list (deterministic in one lookahead — every item
// carries its own ':'). The clause keeps its own AST seat; the
// check pass folds it into the gparams' bound lists after the
// trait-table split has run.
static bool parse_where(P *p, GParam **out) {
    *out = NULL;
    if (!p_eat(p, T_WHERE)) return true;
    bool more = true;
    while (more) {
        GParam w = { .name = p_expect_ident(p, "a generic parameter name") };
        if (w.name.id == 0) return false;
        p_expect(p, T_COLON, "':' in where clause");
        for (;;) {
            Sym b = p_expect_ident(p, "a trait bound");
            if (b.id == 0) return false;
            APUSH(w.bounds, b);
            if (!p_eat(p, T_COMMA)) { more = false; break; }
            if (p->toks[p->pos].kind == T_IDENT
                && p->toks[p->pos + 1].kind == T_COLON) break;
        }
        APUSH(*out, w);
    }
    return true;
}

// ---- parameters -----------------------------------------------------------------
//
// param := 'mut'? 'self' | 'mut'? ident ':' type '...'?
// No trailing comma in parameter lists (syntax §4.1).

bool parse_params(P *p, Param **out, bool *variadic) {
    *out = NULL;
    *variadic = false;
    p_expect(p, T_LP, "'('");
    if (p_eat(p, T_RP)) return true;
    for (;;) {
        Param pa;
        memset(&pa, 0, sizeof pa);
        pa.is_mut = p_eat(p, T_MUT);
        Token *name_tok = p_cur(p);
        if (p_at(p, T_IDENT) && sym_eq(name_tok->ident, intern("self"))
            && (p->toks[p->pos + 1].kind == T_COMMA
                || p->toks[p->pos + 1].kind == T_RP)) {
            p->pos++;   // bare `self` / `mut self` receiver
            pa.name = name_tok->ident;
        } else {
            pa.name = p_expect_ident(p, "a parameter name");
            if (pa.name.id == 0) return false;
            p_expect(p, T_COLON, "':' in parameter");
            pa.ty = parse_type(p);
            if (!pa.ty) return false;
            if (p_at(p, T_ELLIPSIS)) {
                p->pos++;
                pa.variadic = true;
                *variadic = true;
            }
        }
        APUSH(*out, pa);
        if (!p_eat(p, T_COMMA)) break;
        if (p_at(p, T_RP)) {
            p_err(p, "trailing comma in parameter list");
            break;
        }
    }
    p_expect(p, T_RP, "')' in parameters");
    return true;
}

// ---- declarations -----------------------------------------------------------------

static Node *parse_fn(P *p) {
    Node *n = p_new(p, ND_FN);
    p->pos++;   // 'fn'
    Sym name = p_expect_ident(p, "a function name");
    n->u.fn.name = name;
    if (p_eat(p, T_DOT)) {
        n->u.fn.owner = name;
        n->u.fn.name = p_expect_ident(p, "a method name");
    }
    parse_generics(p, &n->u.fn.gparams);
    bool variadic = false;
    parse_params(p, &n->u.fn.params, &variadic);
    if (p_eat(p, T_ARROW)) {
        n->u.fn.ret = parse_type(p);
    }
    if (!parse_where(p, &n->u.fn.wheres)) return n;
    n->u.fn.body = parse_block(p);
    p_stamp_end(p, n);
    return n;
}

static Node *parse_struct(P *p) {
    Node *n = p_new(p, ND_STRUCT);
    p->pos++;
    n->u.struct_.name = p_expect_ident(p, "a struct name");
    parse_generics(p, &n->u.struct_.gparams);
    p_expect(p, T_LBRACE, "'{' in struct");
    if (!p_at(p, T_RBRACE)) {
        for (;;) {
            Span fsp = p_cur(p)->span;
            // §29: 'pub' on a field is the package-privacy opt-out
            bool f_pub = p_eat(p, T_PUB);
            Sym fname = p_expect_ident(p, "a field name");
            if (fname.id == 0) return n;
            p_expect(p, T_COLON, "':' in field");
            Ty *t = parse_type(p);
            if (!t) return n;
            Field f = { .name = fname, .ty = t, .span = fsp, .is_pub = f_pub };
            APUSH(n->u.struct_.fields, f);
            if (!p_eat(p, T_COMMA)) break;
            if (p_at(p, T_RBRACE)) break;   // trailing comma legal
        }
    }
    p_expect(p, T_RBRACE, "'}' in struct");
    p_stamp_end(p, n);
    return n;
}

static Node *parse_enum(P *p) {
    Node *n = p_new(p, ND_ENUM);
    p->pos++;
    n->u.enum_.name = p_expect_ident(p, "an enum name");
    parse_generics(p, &n->u.enum_.gparams);
    p_expect(p, T_LBRACE, "'{' in enum");
    if (!p_at(p, T_RBRACE)) {
        for (;;) {
            VariantDef v;
            memset(&v, 0, sizeof v);
            v.span = p_cur(p)->span;
            v.name = p_expect_ident(p, "a variant name");
            if (v.name.id == 0) return n;
            if (p_eat(p, T_LP)) {
                v.form = 1;
                if (!p_at(p, T_RP)) {
                    for (;;) {
                        Ty *t = parse_type(p);
                        if (!t) return n;
                        APUSH(v.tuple_tys, t);
                        if (!p_eat(p, T_COMMA)) break;
                        if (p_at(p, T_RP)) break;
                    }
                }
                p_expect(p, T_RP, "')' in variant payload");
            } else if (p_eat(p, T_LBRACE)) {
                v.form = 2;
                if (!p_at(p, T_RBRACE)) {
                    for (;;) {
                        Span fsp = p_cur(p)->span;
                        // §29 rides variant payload fields identically
                        bool f_pub = p_eat(p, T_PUB);
                        Sym fname = p_expect_ident(p, "a payload field name");
                        if (fname.id == 0) return n;
                        p_expect(p, T_COLON, "':' in payload field");
                        Ty *t = parse_type(p);
                        if (!t) return n;
                        Field f = { .name = fname, .ty = t, .span = fsp, .is_pub = f_pub };
                        APUSH(v.fields, f);
                        if (!p_eat(p, T_COMMA)) break;
                        if (p_at(p, T_RBRACE)) break;
                    }
                }
                p_expect(p, T_RBRACE, "'}' in variant payload");
            }
            APUSH(n->u.enum_.variants, v);
            if (!p_eat(p, T_COMMA)) break;
            if (p_at(p, T_RBRACE)) break;
        }
    }
    p_expect(p, T_RBRACE, "'}' in enum");
    p_stamp_end(p, n);
    return n;
}

static Node *parse_trait_member(P *p) {
    // W.0.4.0 §30: `type Item;` — an associated type seat. Declared
    // seats ride the trait's member list beside the methods; the
    // comma-separated member grammar takes them unchanged
    if (p_at(p, T_TYPE)) {
        Node *s = p_new(p, ND_TYPE_SEAT);
        p->pos++;
        s->u.fn.name = p_expect_ident(p, "a seat name");
        p_stamp_end(p, s);
        return s;
    }
    Node *n = p_new(p, ND_FN);
    p->pos++;   // 'fn'
    n->u.fn.name = p_expect_ident(p, "a member name");
    bool variadic = false;
    parse_params(p, &n->u.fn.params, &variadic);
    if (p_eat(p, T_ARROW)) {
        n->u.fn.ret = parse_type(p);
    }
    if (p_at(p, T_LBRACE)) {
        n->u.fn.body = parse_block(p);   // default body
    }
    p_stamp_end(p, n);
    return n;
}

static Node *parse_trait(P *p) {
    Node *n = p_new(p, ND_TRAIT);
    p->pos++;
    n->u.trait_.name = p_expect_ident(p, "a trait name");
    // W.0.2.3i: the trait's own parameters — `trait It[T] { ... }`
    parse_generics(p, &n->u.trait_.gparams);
    // A1 (0.4.0): the declared supertrait set — `trait Ord: Eq`;
    // nullary traits, acyclic, checked at the declaration
    if (p_eat(p, T_COLON)) {
        for (;;) {
            Sym s = p_expect_ident(p, "a supertrait name");
            if (s.id == 0) return n;
            APUSH(n->u.trait_.supers, s);
            if (!p_eat(p, T_COMMA)) break;
        }
    }
    p_expect(p, T_LBRACE, "'{' in trait");
    if (!p_at(p, T_RBRACE)) {
        for (;;) {
            Node *m = parse_trait_member(p);
            APUSH(n->u.trait_.members, m);
            if (!p_eat(p, T_COMMA)) break;
            if (p_at(p, T_RBRACE)) break;   // trailing comma legal
        }
    }
    p_expect(p, T_RBRACE, "'}' in trait");
    p_stamp_end(p, n);
    return n;
}

static Node *parse_impl(P *p) {
    Node *n = p_new(p, ND_IMPL);
    p->pos++;
    parse_generics(p, &n->u.impl_.gparams);
    Node *tpath = p_new(p, ND_PATH);
    Sym tname = p_expect_ident(p, "a trait name");
    if (tname.id == 0) return n;
    APUSH(tpath->u.path.segs, tname);
    while (p_eat(p, T_DOT)) {
        Sym s = p_expect_ident(p, "a trait path segment");
        if (s.id) APUSH(tpath->u.path.segs, s);
    }
    n->u.impl_.trait_path = tpath;
    // W.0.2.3i: the trait's own type args — `impl It[i32] for X`;
    // each arg is a TYPE (concrete or an impl-level tvar)
    if (p_eat(p, T_LBRACK)) {
        if (!p_at(p, T_RBRACK)) {
            for (;;) {
                Ty *ta = parse_type(p);
                if (ta) APUSH(n->u.impl_.trait_targs, ta);
                if (!p_eat(p, T_COMMA)) break;
                if (p_at(p, T_RBRACK)) break;
            }
        }
        p_expect(p, T_RBRACK, "']' in impl trait args");
    }
    p_expect(p, T_FOR, "'for' in impl");
    n->u.impl_.target = p_expect_ident(p, "an impl target type");
    if (p_eat(p, T_LBRACK)) {
        for (;;) {
            Sym s = p_expect_ident(p, "a target type variable");
            if (s.id == 0) break;
            APUSH(n->u.impl_.targs, s);
            if (!p_eat(p, T_COMMA)) break;
            if (p_at(p, T_RBRACK)) break;
        }
        p_expect(p, T_RBRACK, "']' in impl target");
    }
    // A1: the where clause rides impls too (the fn seat's own
    // grammar — two bounded parameters cannot share one bracket)
    if (!parse_where(p, &n->u.impl_.wheres)) return n;
    p_expect(p, T_LBRACE, "'{' in impl");
    while (!p_at(p, T_RBRACE) && !p_at(p, T_EOF)) {
        // W.0.4.0 §30: `type Item = i32;` — a seat pin. Pins ride
        // the impl's method list; the '=' and the pinned type are
        // mandatory (an unpinned seat is a 2b refusal, never a
        // parse guess)
        if (p_at(p, T_TYPE)) {
            Node *s = p_new(p, ND_TYPE_SEAT);
            p->pos++;
            s->u.fn.name = p_expect_ident(p, "a seat name");
            s->u.fn.owner = n->u.impl_.target;
            p_expect(p, T_EQ, "'=' in a seat pin");
            s->u.fn.ret = parse_type(p);
            p_expect(p, T_SEMI, "';' after a seat pin");
            p_stamp_end(p, s);
            APUSH(n->u.impl_.methods, s);
            continue;
        }
        Node *m = parse_fn(p);
        // impl methods are ordinary methods of the target
        m->u.fn.owner = n->u.impl_.target;
        APUSH(n->u.impl_.methods, m);
    }
    p_expect(p, T_RBRACE, "'}' in impl");
    p_stamp_end(p, n);
    return n;
}

static Node *parse_const_static_extern(P *p, bool is_static) {
    NodeKind k = is_static ? ND_STATIC
               : (p_kind(p) == T_EXTERN ? ND_EXTERN : ND_CONST);
    Node *n = p_new(p, k);
    p->pos++;
    if (k == ND_STATIC) p_expect(p, T_MUT, "'mut' (statics are 'static mut')");
    // W.R10: two-segment extern — `extern "mod" "name" : fn(...)...;`
    // a real host import; one-segment keeps the inert 0.2.0 shape
    if (k == ND_EXTERN && p_at(p, T_STRING)) {
        Token *mt = p->toks + p->pos++;
        if (!p_at(p, T_STRING)) {
            p_err(p, "two-segment extern wants a module string and "
                     "an import name string");
            return n;
        }
        Token *nt = p->toks + p->pos++;
        n->u.konst.ext_mod = mt->sval;
        n->u.konst.name = intern_n(nt->sval, nt->slen);
        if (p_eat(p, T_COLON)) {
            n->u.konst.ty = parse_type(p);
        }
        if (!n->u.konst.ty || n->u.konst.ty->kind != TY_FN) {
            p_err(p, "a two-segment extern annotates a fn type");
        }
        p_expect(p, T_SEMI, "';' after extern");
        p_stamp_end(p, n);
        return n;
    }
    n->u.konst.name = p_expect_ident(p, "a name");
    if (p_eat(p, T_COLON)) {
        n->u.konst.ty = parse_type(p);
    }
    if (k == ND_EXTERN) {
        p_expect(p, T_SEMI, "';' after extern");
    } else {
        p_expect(p, T_EQ, "'=' and an initializer");
        n->u.konst.init = parse_expr(p);
        p_expect(p, T_SEMI, "';'");
    }
    p_stamp_end(p, n);
    return n;
}

// use / pub use. The brace sugar expands to one ND_USE per item —
// pushed into `decls` alongside the (single) plain form.
static void parse_use_decl(P *p, bool pub, Node ***decls) {
    Span start = p_cur(p)->span;
    p->pos++;   // 'use'
    Sym *segs = NULL;
    Sym first = p_expect_ident(p, "a use path segment");
    if (first.id == 0) return;
    APUSH(segs, first);

    // W.R19 A3: the brace sugar may follow ANY prefix (syntax
    // §4.4 — `use a.{x}`, `use a.b.{x}`, `use a.b.c.{x}` are one
    // form); the old grammar accepted it at the first dot only
    for (;;) {
        if (p_at(p, T_DOT) && p->toks[p->pos + 1].kind == T_LBRACE) {
            // the brace form is a PLAIN use form — pub_use's
            // useform carries no braces (syntax §4.4: pub use keeps
            // the re-export monopoly, four forms exactly)
            if (pub) {
                p_err(p, "pub use keeps four forms — the brace sugar "
                     "is a plain use form (syntax §4.4)");
                return;
            }
            p->pos += 2;   // '.' '{'
            if (!p_at(p, T_RBRACE)) {
                for (;;) {
                    Node *one = node_new(ND_USE, start);
                    one->pub = pub;
                    Sym item = p_expect_ident(p, "an item name");
                    if (item.id == 0) return;
                    for (usize i = 0; i < ALEN(segs); i++)
                        APUSH(one->u.use_.segs, segs[i]);
                    APUSH(one->u.use_.segs, item);
                    if (p_eat(p, T_AS)) one->u.use_.as = p_expect_ident(p, "a binding name");
                    p_stamp_end(p, one);
                    APUSH(*decls, one);
                    if (!p_eat(p, T_COMMA)) break;
                    if (p_at(p, T_RBRACE)) break;
                }
            }
            p_expect(p, T_RBRACE, "'}' in use items");
            p_expect(p, T_SEMI, "';' after use");
            return;
        }
        if (!p_eat(p, T_DOT)) break;
        if (p_at(p, T_STAR)) {
            p->pos++;
            Node *one = node_new(ND_USE, start);
            one->pub = pub;
            for (usize i = 0; i < ALEN(segs); i++)
                APUSH(one->u.use_.segs, segs[i]);
            one->u.use_.star = true;
            p_expect(p, T_SEMI, "';' after use");
            p_stamp_end(p, one);
            APUSH(*decls, one);
            return;
        }
        Sym s = p_expect_ident(p, "a use path segment");
        if (s.id == 0) return;
        APUSH(segs, s);
    }
    Node *one = node_new(ND_USE, start);
    one->pub = pub;
    one->u.use_.segs = segs;
    if (p_eat(p, T_AS)) one->u.use_.as = p_expect_ident(p, "a binding name");
    p_expect(p, T_SEMI, "';' after use");
    p_stamp_end(p, one);
    APUSH(*decls, one);
}

static Node *parse_test(P *p) {
    Node *n = p_new(p, ND_TEST);
    p->pos++;
    Token *t = p_expect(p, T_STRING, "a test name string");
    if (!t) return n;
    n->u.test_.name = t->sval;
    n->u.test_.len = t->slen;
    n->u.test_.triple = t->triple;
    n->u.test_.body = parse_block(p);
    p_stamp_end(p, n);
    return n;
}

// ---- statements ---------------------------------------------------------------------

Node *parse_block(P *p) {
    Node *n = p_new(p, ND_BLOCK);
    if (!p_expect(p, T_LBRACE, "'{'")) return n;
    while (!p_at(p, T_RBRACE) && !p_at(p, T_EOF)) {
        Node *s = parse_stmt(p);
        if (!s) break;
        if (p_at(p, T_RBRACE) && node_is_expr(s)) {
            n->u.block.tail = s;   // the block's value (syntax §5)
            break;
        }
        APUSH(n->u.block.stmts, s);
    }
    p_expect(p, T_RBRACE, "'}'");
    p_stamp_end(p, n);
    // A2: the let-else splice — each `let PAT = E else { B }` folds
    // the statements after it (and the tail) into the matched arm;
    // processed right-to-left so nested let-elses nest correctly.
    // When the block carries a tail, the folded match becomes the
    // new tail (its matched arm holds the old one's value)
    for (usize i = ALEN(n->u.block.stmts); i-- > 0;) {
        Node *le = n->u.block.stmts[i];
        if (le->kind != ND_LET || !le->u.let_.else_blk) continue;
        bool had_tail = n->u.block.tail != NULL;
        Node *cont = p_new(p, ND_BLOCK);
        for (usize j = i + 1; j < ALEN(n->u.block.stmts); j++)
            APUSH(cont->u.block.stmts, n->u.block.stmts[j]);
        cont->u.block.tail = n->u.block.tail;
        Node *m = p_new(p, ND_MATCH);
        m->u.match_.scrutinee = le->u.let_.init;
        Node *hit = p_new(p, ND_ARM);
        hit->u.arm.pat = le->u.let_.pat;
        hit->u.arm.body = cont;
        APUSH(m->u.match_.arms, hit);
        Node *miss = p_new(p, ND_ARM);
        miss->u.arm.pat = p_new(p, ND_PAT_WILD);
        miss->u.arm.body = le->u.let_.else_blk;
        miss->u.arm.let_else = true;   // the §17 divergence law
        APUSH(m->u.match_.arms, miss);
        Node **trunc = NULL;
        for (usize j = 0; j < i; j++)
            APUSH(trunc, n->u.block.stmts[j]);
        if (had_tail) {
            n->u.block.stmts = trunc;
            n->u.block.tail = m;       // the match carries the value
        } else {
            APUSH(trunc, m);
            n->u.block.stmts = trunc;
        }
    }
    return n;
}

// W.R6: `[label ':'] 'for' ident 'in' expr ['..' expr] block` —
// `in` is contextual (only after `for ident`), and the range's
// `..` exists only here outside brackets, so the sequence was
// impossible before the addition (A1-clean). Range mode has both
// bounds; slice mode iterates `iter`'s elements.
static Node *p_for(P *p, Sym label, bool sigil) {
    Node *n = p_new(p, ND_FOR);
    n->u.for_.label = label;
    n->u.for_.sigil = sigil;
    p->pos++;   // T_FOR
    // A3: a for-head pattern — any irrefutable shape (`(k, v)`,
    // `Pt { x, y }`) binds through a synthetic loop var the
    // desugar expands into per-binder field-read lets; the plain
    // ident form is unchanged (§5's own grammar line)
    bool pat_head = p_at(p, T_LP)
        || (p_at(p, T_IDENT)
            && (p->toks[p->pos + 1].kind == T_LBRACE
                || p->toks[p->pos + 1].kind == T_LP));
    if (pat_head) {
        Span sp = p_cur(p)->span;
        n->u.for_.pat = parse_pattern(p);
        if (!n->u.for_.pat) return NULL;
        if (!pat_irrefutable(n->u.for_.pat)) {
            p_err(p, "a for-head pattern must be irrefutable (binders, "
                 "'_', tuples, struct patterns in the colon form — "
                 "never variants or literals)");
            return NULL;
        }
        char nb[32];
        snprintf(nb, sizeof nb, "__for%u_pat", sp.off);
        n->u.for_.var = intern(nb);
        if (!(p_kind(p) == T_IDENT
              && sym_eq((p->toks + p->pos)->ident, intern("in")))) {
            p_err(p, "expected 'in' after the for-head pattern");
            return NULL;
        }
        p->pos++;   // 'in'
    } else {
        if (!p_at(p, T_IDENT) || sym_eq((p->toks + p->pos)->ident, intern("in"))) {
            p_err(p, "expected a loop variable after 'for'");
            return NULL;
        }
        n->u.for_.var = (p->toks + p->pos++)->ident;
        if (!(p_kind(p) == T_IDENT
              && sym_eq((p->toks + p->pos)->ident, intern("in")))) {
            p_err(p, "expected 'in' after the loop variable");
            return NULL;
        }
        p->pos++;   // 'in'
    }
    bool save = p->no_struct_lit;
    p->no_struct_lit = true;
    n->u.for_.iter = parse_expr(p);
    if (p_at(p, T_DOTDOT) || p_at(p, T_DOTDOTEQ)) {
        // A5: the closed range `lo..=hi` — the guard rides the
        // desugar as <=
        n->u.for_.closed = p_kind(p) == T_DOTDOTEQ;
        p->pos++;
        n->u.for_.hi = parse_expr(p);
    }
    p->no_struct_lit = save;
    if (!n->u.for_.iter) return NULL;
    n->u.for_.body = parse_block(p);
    p_stamp_end(p, n);
    return n;
}

static Node *parse_labeled_loop_from(P *p, Sym label, bool sigil);

// B3 (W.R19): a sigil'd loop prefix — 'count: while/loop/for … — in
// statement or expression position (the colon is part of the form).
Node *parse_sigil_loop(P *p) {
    Sym label = (p->toks + p->pos)->ident;
    if (p->toks[p->pos + 1].kind != T_COLON) {
        p_err(p, "':' after a loop label");
        return NULL;
    }
    TokenKind nk = p->toks[p->pos + 2].kind;
    if (nk != T_WHILE && nk != T_LOOP && nk != T_FOR) {
        p_err(p, "a label may only prefix 'while', 'loop', or 'for'");
        return NULL;
    }
    p->pos += 2;
    return parse_labeled_loop_from(p, label, true);
}

// B3 (W.R19): the labeled-loop body shared by the sigil and interim
// forms — the label token is consumed; `while`/`loop`/`for` follows.
static Node *parse_labeled_loop_from(P *p, Sym label, bool sigil) {
    if (p_kind(p) == T_FOR) return p_for(p, label, sigil);
    bool is_while = p_kind(p) == T_WHILE;
    Node *n = p_new(p, is_while ? ND_WHILE : ND_LOOP);
    n->u.loop_.label = label;
    n->u.loop_.sigil = sigil;
    p->pos++;
    if (is_while) {
        bool save = p->no_struct_lit;
        p->no_struct_lit = true;
        n->u.loop_.cond = parse_expr(p);
        p->no_struct_lit = save;
    }
    n->u.loop_.body = parse_block(p);
    p_stamp_end(p, n);
    return n;
}

// W.R7: a statement-led match arm — `pat => return e,` /
// `=> break,` / `=> continue,` / `=> defer e,`. The statement
// carries NO trailing ';' in arm position: the arm's comma is the
// terminator (the surface keeps one delimiter law).
static Node *parse_arm_stmt(P *p) {
    Node *n;
    if (p_kind(p) == T_RETURN) {
        n = p_new(p, ND_RETURN);
        p->pos++;
        if (!p_at(p, T_COMMA) && !p_at(p, T_RBRACE))
            n->u.expr1 = parse_expr(p);
    } else if (p_kind(p) == T_BECOME) {
        n = p_new(p, ND_RETURN);
        n->is_become = true;
        p->pos++;
        n->u.expr1 = parse_expr(p);
    } else if (p_kind(p) == T_DEFER) {
        n = p_new(p, ND_DEFER);
        p->pos++;
        n->u.expr1 = parse_expr(p);
    } else {
        bool brk_arm = p_kind(p) == T_BREAK;
        n = p_new(p, brk_arm ? ND_BREAK : ND_CONTINUE);
        p->pos++;
        // B3 (W.R19): the sigil label ('outer) — the authored form;
        // only a SIGIL'd break parses a carried value (`break 'l x,`),
        // because the interim unsigiled IDENT after break is the old
        // label reading (the migration flips it)
        if (p_at(p, T_LABEL)) {
            n->u.br.label = (p->toks + p->pos++)->ident;
            n->u.br.sigil = true;
            if (!brk_arm && !p_at(p, T_COMMA) && !p_at(p, T_RBRACE)) {
                p_err(p, "'continue' takes a label and nothing else");
            }
        } else if (!brk_arm && !p_at(p, T_COMMA) && !p_at(p, T_RBRACE)
                   && !p_at(p, T_SEMI)) {
            // the old unsigiled continue reading refuses by name —
            // 'continue' carries a sigil'd label and nothing else
            p_err(p, "'continue' takes a label and nothing else");
        }
        // the migration flipped: what follows a break is its carried
        // VALUE (`break 'l x,`, `break v;`) — the old unsigiled
        // label reading is gone
        if (brk_arm && !p_at(p, T_COMMA) && !p_at(p, T_RBRACE)
            && !p_at(p, T_SEMI))
            n->u.br.expr = parse_expr(p);
    }
    p_stamp_end(p, n);
    return n;
}

Node *parse_stmt(P *p) {    switch (p_kind(p)) {
    case T_LET: {
        Node *n = p_new(p, ND_LET);
        p->pos++;
        // A2: a PATTERN-headed let — `(`-tuples (W.0.2.3b) and the
        // refutable heads that need an else block (a path pattern,
        // a struct pattern, a literal) parse here; a plain binding
        // keeps the named form below
        bool pat_head = p_at(p, T_LP)
            || (p_at(p, T_IDENT)
                && (p->toks[p->pos + 1].kind == T_LP
                    || p->toks[p->pos + 1].kind == T_LBRACE
                    // B1: the qualified variant head — the match
                    // arms' grammar accepts Option.Some(v); the
                    // let-head refused it, so the authored form the
                    // printer must preserve could not even be
                    // written (a bare IDENT keeps the named form)
                    || p->toks[p->pos + 1].kind == T_DOT))
            || p_at(p, T_INT) || p_at(p, T_FLOAT)
            || p_at(p, T_STRING) || p_at(p, T_TRUE)
            || p_at(p, T_FALSE) || p_at(p, T_MINUS);
        if (pat_head) {
            n->u.let_.pat = parse_pattern(p);
            if (!n->u.let_.pat) return n;
            if (p_eat(p, T_COLON)) n->u.let_.ty = parse_type(p);
            p_expect(p, T_EQ, "'=' and an initializer (let requires one)");
            n->u.let_.init = parse_expr(p);
            if (p_eat(p, T_ELSE)) {
                // A2: the let-else — the else block terminates the
                // statement (a trailing ';' is consumed; fmt omits
                // it); parse_block splices
                if (p_at(p, T_IF)) {
                    p_err(p, "a let-else takes an else block, not an "
                         "else-if");
                    return n;
                }
                n->u.let_.else_blk = parse_block(p);
                p_eat(p, T_SEMI);
                p_stamp_end(p, n);
                return n;
            }
            p_expect(p, T_SEMI, "';' after let (a refutable pattern "
                     "needs an else block — let-else)");
            p_stamp_end(p, n);
            return n;
        }
        n->u.let_.is_mut = p_eat(p, T_MUT);
        n->u.let_.name = p_expect_ident(p, "a binding name");
        if (p_eat(p, T_COLON)) n->u.let_.ty = parse_type(p);
        p_expect(p, T_EQ, "'=' and an initializer (let requires one)");
        n->u.let_.init = parse_expr(p);
        p_expect(p, T_SEMI, "';' after let");
        p_stamp_end(p, n);
        return n;
    }
    case T_IF: {
        Node *n = p_new(p, ND_IF);
        p->pos++;
        // A2: `if let PAT = E { A } else { B }` desugars at parse to
        // `match E { PAT => A, _ => B }` — the miss arm answers the
        // else (an empty block when absent; an else-if chain nests
        // through the same recursion)
        if (p_eat(p, T_LET)) {
            Node *pat = parse_or_pattern(p);
            if (!pat) return NULL;
            p_expect(p, T_EQ, "'=' in if-let");
            Node *scrut;
            {
                bool save = p->no_struct_lit;
                p->no_struct_lit = true;
                scrut = parse_expr(p);
                p->no_struct_lit = save;
            }
            Node *then_blk = parse_block(p);
            Node *else_blk = NULL;
            if (p_eat(p, T_ELSE)) {
                if (p_at(p, T_IF)) else_blk = parse_stmt(p);
                else else_blk = parse_block(p);
            }
            Node *m = p_new(p, ND_MATCH);
            m->u.match_.scrutinee = scrut;
            m->u.match_.syn_if_let = true;   // B1: the authored form
                                             // prints back (§8)
            Node *a1 = p_new(p, ND_ARM);
            a1->u.arm.pat = pat;
            a1->u.arm.body = then_blk;
            APUSH(m->u.match_.arms, a1);
            Node *a2 = p_new(p, ND_ARM);
            a2->u.arm.pat = p_new(p, ND_PAT_WILD);
            if (else_blk) a2->u.arm.body = else_blk;
            else {
                Node *eb = p_new(p, ND_BLOCK);
                a2->u.arm.body = eb;
            }
            APUSH(m->u.match_.arms, a2);
            // the desugar rides the `if` token's span: p_new took the
            // CURRENT token's span, and at this point the cursor sits
            // past the whole form (the next statement's first token,
            // or the closing `}`) — a span lines AFTER the node's own
            // body. The formatter's comment drain keys on the
            // statement's start line, so the late span replayed every
            // comment under that line ahead of the if-let (each fmt
            // round walking the comments up one statement — the
            // fixpoint law broken, found by the if-let adoption's
            // first whole-tree fmt walk)
            m->span = n->span;
            p_stamp_end(p, m);
            return m;
        }
        bool save = p->no_struct_lit;
        p->no_struct_lit = true;
        n->u.if_.cond = parse_expr(p);
        p->no_struct_lit = save;
        n->u.if_.then_blk = parse_block(p);
        if (p_eat(p, T_ELSE)) {
            if (p_at(p, T_IF)) n->u.if_.else_blk = parse_stmt(p);
            else n->u.if_.else_blk = parse_block(p);
        }
        p_stamp_end(p, n);
        return n;
    }
    case T_WHILE:
    case T_LOOP: {
        bool is_while = p_kind(p) == T_WHILE;
        Node *n = p_new(p, is_while ? ND_WHILE : ND_LOOP);
        p->pos++;
        if (is_while && p_eat(p, T_LET)) {
            // A2: `while let PAT = E { A }` desugars at parse to
            // `loop { match E { PAT => A, _ => break } }` — the
            // body's continue reaches the synthesized loop, the
            // miss arm exits it
            Node *pat = parse_or_pattern(p);
            if (!pat) return NULL;
            p_expect(p, T_EQ, "'=' in while-let");
            Node *scrut;
            {
                bool save = p->no_struct_lit;
                p->no_struct_lit = true;
                scrut = parse_expr(p);
                p->no_struct_lit = save;
            }
            Node *body = parse_block(p);
            Node *m = p_new(p, ND_MATCH);
            m->u.match_.scrutinee = scrut;
            Node *a1 = p_new(p, ND_ARM);
            a1->u.arm.pat = pat;
            a1->u.arm.body = body;
            APUSH(m->u.match_.arms, a1);
            Node *a2 = p_new(p, ND_ARM);
            a2->u.arm.pat = p_new(p, ND_PAT_WILD);
            a2->u.arm.body = p_new(p, ND_BREAK);
            APUSH(m->u.match_.arms, a2);
            Node *lp = p_new(p, ND_LOOP);
            lp->u.loop_.syn_while_let = true;   // B1: prints back (§8)
            Node *lb = p_new(p, ND_BLOCK);
            APUSH(lb->u.block.stmts, m);   // the loop body is a block
            lp->u.loop_.body = lb;
            p_stamp_end(p, lp);
            return lp;
        }
        if (is_while) {
            bool save = p->no_struct_lit;
            p->no_struct_lit = true;
            n->u.loop_.cond = parse_expr(p);
            p->no_struct_lit = save;
        }
        n->u.loop_.body = parse_block(p);
        p_stamp_end(p, n);
        return n;
    }
    case T_FOR:
        return p_for(p, SYM_NONE, false);
    case T_MATCH: {
        Node *n = p_new(p, ND_MATCH);
        p->pos++;
        bool save = p->no_struct_lit;
        p->no_struct_lit = true;
        n->u.match_.scrutinee = parse_expr(p);
        p->no_struct_lit = save;
        p_expect(p, T_LBRACE, "'{' in match");
        while (!p_at(p, T_RBRACE) && !p_at(p, T_EOF)) {
            Node *arm = p_new(p, ND_ARM);
            arm->u.arm.pat = parse_or_pattern(p);
            // A5: the literal range pattern `lo..=hi` desugars at
            // parse to a fresh binder plus the guard
            // `lo <= v && v <= hi` — the arm machinery unchanged
            if (p_at(p, T_DOTDOTEQ)) {
                if (!arm->u.arm.pat
                    || arm->u.arm.pat->kind != ND_PAT_LIT) {
                    p_err(p, "a range pattern's bounds are literals "
                         "(lo..=hi)");
                    return NULL;
                }
                Span rsp = p_cur(p)->span;   // the '..=' token —
                                           // identical on both roads
                Node *lo_e = arm->u.arm.pat->u.expr1;
                p->pos++;   // '..='
                Node *hi_e = parse_expr(p);
                if (!hi_e) return NULL;
                char nb[32];
                snprintf(nb, sizeof nb, "__rng%u", rsp.off);
                Sym rv = intern(nb);
                Node *bind = p_new(p, ND_PAT_BIND);
                bind->u.name = rv;
                arm->u.arm.pat = bind;
                arm->u.arm.rng_lo = lo_e;   // B1: the authored form
                arm->u.arm.rng_hi = hi_e;   // prints back (§8)
                arm->u.arm.rng_pure = true;
                Node *v = p_new(p, ND_PATH);
                APUSH(v->u.path.segs, rv);
                Node *g1 = p_new(p, ND_BINARY);
                g1->u.binary.l = lo_e;
                g1->u.binary.op = OP_LE;
                g1->u.binary.r = v;
                Node *g2 = p_new(p, ND_BINARY);
                g2->u.binary.l = v;
                g2->u.binary.op = OP_LE;
                g2->u.binary.r = hi_e;
                Node *gand = p_new(p, ND_BINARY);
                gand->u.binary.l = g1;
                gand->u.binary.op = OP_AND;
                gand->u.binary.r = g2;
                arm->u.arm.guard = gand;
            }
            if (p_eat(p, T_IF)) {
                Node *ig = parse_expr(p);
                if (arm->u.arm.guard) {
                    arm->u.arm.rng_pure = false;   // an authored `if`
                                                   // rides beside it
                    Node *both = p_new(p, ND_BINARY);
                    both->u.binary.l = arm->u.arm.guard;
                    both->u.binary.op = OP_AND;
                    both->u.binary.r = ig;
                    arm->u.arm.guard = both;
                } else arm->u.arm.guard = ig;
            }
            p_expect(p, T_FATARROW, "'=>' in match arm");
            if (p_at(p, T_LBRACE)) arm->u.arm.body = parse_block(p);
            else if (p_at(p, T_RETURN) || p_at(p, T_DEFER)
                     || p_at(p, T_BREAK) || p_at(p, T_CONTINUE)
                     || p_at(p, T_BECOME))
                arm->u.arm.body = parse_arm_stmt(p);
            else arm->u.arm.body = parse_expr(p);
            p_stamp_end(p, arm);
            APUSH(n->u.match_.arms, arm);
            if (!p_eat(p, T_COMMA)) break;
            if (p_at(p, T_RBRACE)) break;
        }
        p_expect(p, T_RBRACE, "'}' in match");
        p_stamp_end(p, n);
        return n;
    }
    case T_RETURN: {
        Node *n = p_new(p, ND_RETURN);
        p->pos++;
        if (!p_at(p, T_SEMI)) n->u.expr1 = parse_expr(p);
        p_expect(p, T_SEMI, "';' after return");
        p_stamp_end(p, n);
        return n;
    }
    case T_BECOME: {
        // W.0.2.3i3: the guaranteed tail call (§28.1) — a return
        // carrying the become flag; the operand is required
        Node *n = p_new(p, ND_RETURN);
        n->is_become = true;
        p->pos++;
        n->u.expr1 = parse_expr(p);
        p_expect(p, T_SEMI, "';' after become");
        p_stamp_end(p, n);
        return n;
    }
    case T_DEFER: {
        // defer expr; or defer lvalue op= expr; (syntax 6.5) — the
        // assignment form rides ND_ASSIGN as the defer body
        Node *n = p_new(p, ND_DEFER);
        p->pos++;
        Node *e = parse_expr(p);
        if (e && (p_at(p, T_EQ) || is_compound_assign(p_kind(p)))) {
            if (e->kind != ND_PATH && e->kind != ND_FIELD
                && e->kind != ND_INDEX)
                p_err(p, "invalid assignment target");
            Node *a = p_new(p, ND_ASSIGN);
            a->span = e->span;
            a->u.assign.lhs = e;
            a->u.assign.plain = p_kind(p) == T_EQ;
            a->u.assign.op = assign_op_of(p_kind(p));
            p->pos++;
            a->u.assign.rhs = parse_expr(p);
            p_stamp_end(p, a);
            n->u.expr1 = a;
        } else {
            n->u.expr1 = e;
        }
        p_expect(p, T_SEMI, "';' after defer");
        p_stamp_end(p, n);
        return n;
    }
    case T_BREAK:
    case T_CONTINUE: {
        bool is_brk = p_kind(p) == T_BREAK;
        Node *n = p_new(p, is_brk ? ND_BREAK : ND_CONTINUE);
        p->pos++;
        // B3 (W.R19): the sigil label ('outer) — the authored form;
        // only a SIGIL'd break parses a carried value (`break 'l x;`),
        // because the interim unsigiled IDENT after break is the old
        // label reading (the migration flips it)
        if (p_at(p, T_LABEL)) {
            n->u.br.label = (p->toks + p->pos++)->ident;
            n->u.br.sigil = true;
            if (!is_brk && p_kind(p) != T_SEMI) {
                p_err(p, "'continue' takes a label and nothing else");
            }
        } else if (!is_brk && p_kind(p) != T_SEMI) {
            // the old unsigiled continue reading refuses by name
            p_err(p, "'continue' takes a label and nothing else");
        }
        // the migration flipped: what follows a break is its carried
        // VALUE (`break 'l x;`, `break v;`) — the old unsigiled
        // label reading is gone
        if (is_brk && p_kind(p) != T_SEMI)
            n->u.br.expr = parse_expr(p);
        p_expect(p, T_SEMI, "';'");
        p_stamp_end(p, n);
        return n;
    }    default: {
        // B3 (W.R19): the sigil label — 'outer: while/loop/for ….
        // The interim unsigiled form (IDENT ':') keeps parsing below
        // until the migration lands.
        if (p_kind(p) == T_LABEL) {
            Node *n = parse_sigil_loop(p);
            return n;
        }
        // B3: the migration flipped — a loop label carries the sigil
        // ('name: while/loop/for); the bare IDENT ':' prefix refuses
        // by name (nothing else may start IDENT ':' at statement
        // level, so the refusal is unambiguous)
        if (p_kind(p) == T_IDENT && p->toks[p->pos + 1].kind == T_COLON) {
            p_err(p, "a loop label carries the sigil — write 'name: "
                     "while/loop/for");
            return NULL;
        }
        // W.R11: unsafe { ... } — contextual (IDENT 'unsafe' then
        // '{' at statement position; `unsafe` stays a legal name)
        if (p_kind(p) == T_IDENT
            && sym_eq((p->toks + p->pos)->ident, intern("unsafe"))
            && p->toks[p->pos + 1].kind == T_LBRACE) {
            p->pos++;
            Node *n = p_new(p, ND_UNSAFE);
            n->u.expr1 = parse_block(p);
            p_stamp_end(p, n);
            return n;
        }
        if (p_kind(p) == T_LBRACE) {
            // a block expression in statement position
            Node *n = parse_block(p);
            if (p_at(p, T_SEMI)) p->pos++;
            else if (!p_at(p, T_RBRACE))
                p_err(p, "expected ';' after a block statement");
            return n;
        }
        Node *e = parse_expr(p);
        if (!e) return NULL;
        if (p_at(p, T_EQ) || is_compound_assign(p_kind(p))) {
            if (e->kind != ND_PATH && e->kind != ND_FIELD && e->kind != ND_INDEX)
                p_err(p, "invalid assignment target");
            Node *n = p_new(p, ND_ASSIGN);
            n->span = e->span;
            n->u.assign.lhs = e;
            n->u.assign.plain = p_kind(p) == T_EQ;
            n->u.assign.op = assign_op_of(p_kind(p));
            p->pos++;
            n->u.assign.rhs = parse_expr(p);
            p_expect(p, T_SEMI, "';' after assignment");
            p_stamp_end(p, n);
            return n;
        }
        if (p_at(p, T_SEMI)) {
            p->pos++;
            Node *n = p_new(p, ND_EXPR_STMT);
            n->span = e->span;
            n->u.expr1 = e;
            p_stamp_end(p, n);
            return n;
        }
        if (p_at(p, T_RBRACE)) return e;   // the block's tail expression
        p_err(p, "expected ';' (or '}' to make this the block's value)");
        return e;
    }
    }
}

// ---- module ----------------------------------------------------------------------------

static void parse_decl(P *p, Node ***decls) {
    // W.0.4.0 §31: the attribute seat — '#[' opens the one
    // attribute grammar 0.4.0 carries, 'repr' '(' 'C' ')' ']' is
    // its whole shape, and it attaches to a struct declaration
    // alone. Anything else inside the brackets is a parse refusal
    // NAMING the attribute surface; a second attribute behind the
    // first refuses the same way (the seat carries one attribute).
    // The struct node's span starts AT the '#[' so the decl's
    // extent (the cache digests' law) covers the attribute —
    // adding or removing it re-keys every digest that folds the
    // declaration.
    bool attr_repr_c = false;
    Span attr_span = SPAN_NONE;
    if (p_at(p, T_ATTR)) {
        attr_span = p_cur(p)->span;
        p->pos++;
        if (!p_at(p, T_IDENT) || !sym_eq(p_cur(p)->ident, intern("repr"))) {
            p_err(p, "the attribute seat carries 'repr(C)' alone in "
                   "0.4.0");
            return;
        }
        p->pos++;
        if (!p_eat(p, T_LP) || !p_at(p, T_IDENT)
            || !sym_eq(p_cur(p)->ident, intern("C"))) {
            p_err(p, "the attribute seat carries 'repr(C)' alone in "
                   "0.4.0");
            return;
        }
        p->pos++;
        if (!p_eat(p, T_RP) || !p_eat(p, T_RBRACK)) {
            p_err(p, "the attribute seat carries 'repr(C)' alone in "
                   "0.4.0");
            return;
        }
        if (p_at(p, T_ATTR)) {
            p_err(p, "the attribute seat carries 'repr(C)' alone in "
                   "0.4.0 (one attribute)");
            return;
        }
        attr_repr_c = true;
    }
    bool pub = false;
    if (p_at(p, T_PUB)) {
        pub = true;
        p->pos++;
        if (p_at(p, T_IMPL) || p_at(p, T_EXTERN) || p_at(p, T_TEST)) {
            p_err(p, "'pub' does not apply to %s", tok_str(p_kind(p)));
        }
    }
    // §25: the contextual `derive` keyword — `derive Eq, Hash for T;`
    // desugars to one derived impl node per trait (A1-legal: the
    // word parses as an unknown ident today)
    // §31: with the attribute parsed, the NEXT token is the
    // declaration it attaches to — and only 'struct' is legal
    // (this seat covers every non-struct head alike: fn/enum/
    // trait/impl/const/derive/'pub #[…]' — the refusal is one law)
    if (attr_repr_c && !p_at(p, T_STRUCT)) {
        p_err(p, "the attribute attaches to struct declarations "
               "alone in 0.4.0");
        return;
    }
    if (p_at(p, T_IDENT)
        && sym_eq(p_cur(p)->ident, intern("derive"))
        && p->toks[p->pos + 1].kind == T_IDENT) {
        p->pos++;
        Sym *tnames = NULL;
        Span *tspans = NULL;
        // each derived impl sits at ITS OWN trait-name token: two
        // traits in one derive share no span (the check-cache keys
        // rows by the decl's span offset, and every derive
        // diagnostic points at the trait it names — not one decl
        // late, the old p_new-at-the-next-token seat)
        for (;;) {
            Span tsp = p_cur(p)->span;
            Sym tname = p_expect_ident(p, "a trait name after 'derive'");
            if (tname.id == 0) return;
            APUSH(tnames, tname);
            APUSH(tspans, tsp);
            if (!p_eat(p, T_COMMA)) break;
            if (!p_at(p, T_IDENT)) {
                p_err(p, "a trait name after ',' in derive");
                break;
            }
        }
        p_expect(p, T_FOR, "'for' in derive");
        Sym target = p_expect_ident(p, "a target name in derive");
        if (target.id == 0) return;
        if (p_at(p, T_LBRACK)) {
            p_err(p, "a derive target is concrete in 0.2.x "
                   "(no bracket contents)");
        }
        p_expect(p, T_SEMI, "';' after the derive");
        for (usize i = 0; i < ALEN(tnames); i++) {
            Node *n = node_new(ND_IMPL, tspans[i]);
            n->u.impl_.derived = true;
            Sym *segs = NULL;
            APUSH(segs, tnames[i]);
            Node *tp = node_new(ND_PATH, tspans[i]);
            tp->u.path.segs = segs;
            n->u.impl_.trait_path = tp;
            n->u.impl_.target = target;
            APUSH(*decls, n);
        }
        return;
    }
    switch (p_kind(p)) {
    case T_FN: {
        Node *n = parse_fn(p);
        n->pub = pub;
        APUSH(*decls, n);
        return;
    }
    case T_TYPE: {
        // A6 (0.4.0): `type Alias = Ty;` — the module-level alias,
        // non-generic (a generic alias is §9.2's own reservation).
        // The same node kind as an impl's seat pin; it resolves in
        // every type position and emits nothing
        Node *n = p_new(p, ND_TYPE_SEAT);
        p->pos++;
        n->u.fn.name = p_expect_ident(p, "an alias name");
        p_expect(p, T_EQ, "'=' in a type alias");
        n->u.fn.ret = parse_type(p);
        p_expect(p, T_SEMI, "';' after a type alias");
        n->pub = pub;
        p_stamp_end(p, n);
        APUSH(*decls, n);
        return;
    }
    case T_STRUCT: {
        Node *n = parse_struct(p);
        n->pub = pub;
        // §31: the span opens at the attribute's '#[' (the extent
        // law — the attribute is part of the declaration)
        if (attr_repr_c) {
            n->repr_c = true;
            n->span = attr_span;
        }
        APUSH(*decls, n);
        return;
    }
    case T_ENUM: {
        Node *n = parse_enum(p);
        n->pub = pub;
        APUSH(*decls, n);
        return;
    }
    case T_TRAIT: {
        Node *n = parse_trait(p);
        n->pub = pub;
        APUSH(*decls, n);
        return;
    }
    case T_IMPL: {
        Node *n = parse_impl(p);
        APUSH(*decls, n);
        return;
    }
    case T_CONST: {
        Node *n = parse_const_static_extern(p, false);
        n->pub = pub;
        APUSH(*decls, n);
        return;
    }
    case T_STATIC: {
        Node *n = parse_const_static_extern(p, true);
        n->pub = pub;
        APUSH(*decls, n);
        return;
    }
    case T_EXTERN: {
        Node *n = parse_const_static_extern(p, false);
        APUSH(*decls, n);
        return;
    }
    case T_USE:
        parse_use_decl(p, pub, decls);
        return;
    case T_TEST: {
        Node *n = parse_test(p);
        APUSH(*decls, n);
        return;
    }
    default:
        p_err(p, "expected a declaration, found '%s'", tok_str(p_kind(p)));
        return;
    }
}

ParsedFile *parse_file(const char *fname, const char *norm_text) {
    Token *toks = NULL;
    Comment *comments = NULL;
    ParsedFile *pf = arena_alloc(g_ar, sizeof *pf, 16);
    memset(pf, 0, sizeof *pf);
    pf->fname = fname;
    bool lex_ok = lex(fname, norm_text, &toks, &comments);
    pf->comments = comments;

    P p;
    memset(&p, 0, sizeof p);
    p.toks = toks;
    p.fname = fname;
    p.text = norm_text;
    p_build_lines(&p, norm_text);
    p.comments = comments;
    p.ok = true;

    while (!p_at(&p, T_EOF)) {
        usize before = p.pos;
        parse_decl(&p, &pf->decls);
        if (p.pos == before) {
            // no progress: skip a token to guarantee termination
            p.pos++;
        }
    }
    pf->ok = lex_ok && p.ok;
    return pf;
}

Node *parse_expr_string(const char *fname, const char *norm_text, bool *ok) {
    Token *toks = NULL;
    lex(fname, norm_text, &toks, NULL);
    P p;
    memset(&p, 0, sizeof p);
    p.toks = toks;
    p.fname = fname;
    p.text = norm_text;
    p_build_lines(&p, norm_text);
    Node *e = parse_expr(&p);
    if (!p_at(&p, T_EOF)) {
        p_err(&p, "unexpected '%s' after expression", tok_str(p_kind(&p)));
    }
    if (ok) *ok = p.ok;
    return e;
}
