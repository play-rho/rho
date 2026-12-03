// check2_mono.c — the generic world carved out of check2.c at the
// family seam (the file-size law's repayment; the kernel_str.c
// pattern): generic template checking, the inference seams'
// variable identity, the B7.5 monomorphizer, and the instantiation
// registry (its static Inst table moves with it; ck_reset_registry
// stays the public reset). Two first-part symbols are shared and
// de-static'd in check2.c: all_impls (the satisfaction set this
// family consults) and ck_trait_supers_contain (the bounds walk's
// supertrait ladder). Pure move — no byte of checked behavior
// changes.
#include "check_i.h"

// ---- generic template checking ----------------------------------------------------------

// Bind a declaration's generic parameters to TY_VARs.
Subst *ck_tvar_subst(Ck *c, GParam *gps) {
    (void)c;
    Subst *subs = NULL;
    for (usize i = 0; i < ALEN(gps); i++) {
        Subst s = { .name = gps[i].name, .to = ty_var(gps[i].name) };
        APUSH(subs, s);
    }
    return subs;
}

// Check a generic fn's body once, as a template, under its tvars.
void ck_check_generic_fn(Ck *c, Node *fn) {
    Subst *subs = ck_tvar_subst(c, fn->u.fn.gparams);
    Ty **ps = NULL;
    for (usize i = 0; i < ALEN(fn->u.fn.params); i++) {
        Ty *t = ck_subst_ty(c, fn->u.fn.params[i].ty, subs);
        APUSH(ps, t);
    }
    Ty *ret = ck_subst_ty(c, fn->u.fn.ret, subs);
    if (!ret) ret = ty_unit();
    ck_fn_body(c, fn, ps, ret, fn->u.fn.params, false);
}

// ---- variable identity at the inference seams (the rung-(3) row, pick (A)) ----
//
// The substitution model is name-keyed, so a caller's tvar and a
// callee's same-named tvar share ONE table entry — two distinct
// variables aliased by spelling (the push wall: the receiver binds
// the callee's T := weak[T'] and the later T-vs-T unify reads the
// binding structurally, render-identically). The identity law: a
// callee's tvars get FRESH names at every inference seam, minted
// from a per-check counter. '#' cannot appear in a source
// identifier, so a fresh name is disjoint from every caller name
// by construction — the name-keyed table regains variable
// identity without touching ck_subst_ty or ck_unify.
//
// The three tables of a seam: `ren` substitutes declared gparam
// names to fresh tvars (parametrizing the signature), `subs` is
// the open binding table the unify dance mutates (identity entry
// = open, keyed by the fresh names), `back` maps fresh names to
// their declared names — the read-out's wash, so a fresh tvar
// never reaches a targ, a diagnostic, or a render.

Sym ck_fresh_tvar(Ck *c) {
    char buf[32];
    snprintf(buf, sizeof buf, "#T%llu",
             (unsigned long long)c->tvar_seq++);
    return intern(buf);
}

void ck_fresh_subst(Ck *c, GParam *gps, Subst **ren, Subst **subs,
                    Subst **back) {
    *ren = NULL;
    *subs = NULL;
    *back = NULL;
    for (usize i = 0; i < ALEN(gps); i++) {
        Sym fresh = ck_fresh_tvar(c);
        Subst r = { gps[i].name, ty_var(fresh) };
        APUSH(*ren, r);
        Subst s = { fresh, ty_var(fresh) };
        APUSH(*subs, s);
        Subst b = { fresh, ty_var(gps[i].name) };
        APUSH(*back, b);
    }
}

// The declared-order targs of a seam: the fresh binding when
// bound, the DECLARED name's tvar when still open (the identity
// entry or a miss both mean open — exactly the pre-identity
// unbound representation), and the back-wash over any binding so
// the invariant "no fresh name escapes the seam" holds by
// construction even if a future seam binds fresh into fresh.
static Ty *fresh_target(Ck *c, Subst *subs, Subst *back, Ty *fresh) {
    Ty *open = NULL;
    for (usize s = 0; s < ALEN(subs); s++) {
        if (!sym_eq(subs[s].name, fresh->u.var)) continue;
        Ty *to = subs[s].to;
        if (to->kind == TY_VAR && sym_eq(to->u.var, subs[s].name))
            open = to;   // identity entry: still open
        else
            open = ck_subst_ty(c, to, back);   // the wash
    }
    // no entry: the tvar never unified — open under its fresh
    // spelling, washed to the declared name below
    if (!open) open = fresh;
    if (open->kind == TY_VAR) return ck_subst_ty(c, open, back);
    return open;
}

Ty **subst_targets_fresh(Ck *c, GParam *gps, Subst *ren, Subst *subs,
                         Subst *back) {
    Ty **out = NULL;
    for (usize g = 0; g < ALEN(gps); g++) {
        Ty *t = ty_var(gps[g].name);   // the pre-identity unbound form
        for (usize i = 0; i < ALEN(ren); i++)
            if (sym_eq(ren[i].name, gps[g].name))
                t = fresh_target(c, subs, back, ren[i].to);
        APUSH(out, t);
    }
    return out;
}

// The ret of a seam under its bindings: substitute through the
// rename then the binding table, then wash — an open position
// reads as the declared name's tvar, exactly the pre-identity
// representation.
Ty *ck_subst_ty_fresh(Ck *c, Ty *t, Subst *ren, Subst *subs, Subst *back) {
    return ck_subst_ty(c, ck_subst_ty(c, ck_subst_ty(c, t, ren), subs),
                       back);
}


// ---- the monomorphizer (B7.5 part 2) --------------------------------------
//
// A generic fn's instantiation is a deep clone of its declaration
// with every type annotation substituted through the tvar bindings;
// the clone is re-checked as a plain (non-generic) fn — fresh sems
// carry concrete types, and any generic call inside the body records
// its own instantiation, so the registry is closed by check time.
// Cross-item references are by name and re-resolve at the re-check;
// nothing outside the fn's own tree is copied.

static Node *clone_subst(Ck *c, Node *n, Subst *subs) {
    if (!n) return NULL;
    Node *m = node_new(n->kind, n->span);
    m->pub = n->pub;
    m->end_line = n->end_line;
    // W.monoclone: the node flags ride the clone. The dropped bits
    // were measured user-visible in generic bodies — pmut: a mut
    // destructure binder loses its mut-ness (assignment falsely
    // refuses); is_become: the tail-call guarantee is silently lost;
    // no_bcheck/no_alloc ride their own emitter rows. Printer-only
    // seats copy in the same sweep so no future seat can hang on
    // them (the audit's hygiene cells).
    m->pmut = n->pmut;
    m->no_bcheck = n->no_bcheck;
    m->is_become = n->is_become;
    m->no_alloc = n->no_alloc;
    switch (n->kind) {
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++) {
            Node *t = clone_subst(c, n->u.block.stmts[i], subs);
            APUSH(m->u.block.stmts, t);
        }
        m->u.block.tail = clone_subst(c, n->u.block.tail, subs);
        return m;
    case ND_LET:
        m->u.let_.is_mut = n->u.let_.is_mut;
        m->u.let_.name = n->u.let_.name;
        m->u.let_.ty = ck_subst_ty(c, n->u.let_.ty, subs);
        // the destructuring pattern rides the clone (its binders
        // are the body's names — dropped binders read 'unknown
        // name' at the re-check)
        m->u.let_.pat = clone_subst(c, n->u.let_.pat, subs);
        m->u.let_.init = clone_subst(c, n->u.let_.init, subs);
        return m;
    case ND_ASSIGN:
        m->u.assign.lhs = clone_subst(c, n->u.assign.lhs, subs);
        m->u.assign.plain = n->u.assign.plain;
        m->u.assign.op = n->u.assign.op;
        m->u.assign.rhs = clone_subst(c, n->u.assign.rhs, subs);
        return m;
    case ND_IF:
        m->u.if_.cond = clone_subst(c, n->u.if_.cond, subs);
        m->u.if_.then_blk = clone_subst(c, n->u.if_.then_blk, subs);
        m->u.if_.else_blk = clone_subst(c, n->u.if_.else_blk, subs);
        return m;
    case ND_WHILE: case ND_LOOP:
        m->u.loop_.label = n->u.loop_.label;
        m->u.loop_.sigil = n->u.loop_.sigil;
        m->u.loop_.syn_while_let = n->u.loop_.syn_while_let;
        m->u.loop_.cond = clone_subst(c, n->u.loop_.cond, subs);
        m->u.loop_.body = clone_subst(c, n->u.loop_.body, subs);
        return m;
    case ND_FOR:
        m->u.for_.label = n->u.for_.label;
        m->u.for_.var = n->u.for_.var;
        m->u.for_.sigil = n->u.for_.sigil;
        m->u.for_.closed = n->u.for_.closed;
        // A3: the for-head pattern rides the clone (the desugar's
        // binder lets expand from it at the re-check)
        m->u.for_.pat = clone_subst(c, n->u.for_.pat, subs);
        m->u.for_.iter = clone_subst(c, n->u.for_.iter, subs);
        m->u.for_.hi = clone_subst(c, n->u.for_.hi, subs);
        m->u.for_.body = clone_subst(c, n->u.for_.body, subs);
        return m;
    case ND_MATCH:
        m->u.match_.scrutinee = clone_subst(c, n->u.match_.scrutinee, subs);
        m->u.match_.syn_if_let = n->u.match_.syn_if_let;
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            Node *t = clone_subst(c, n->u.match_.arms[i], subs);
            APUSH(m->u.match_.arms, t);
        }
        return m;
    case ND_ARM:
        m->u.arm.pat = clone_subst(c, n->u.arm.pat, subs);
        m->u.arm.guard = clone_subst(c, n->u.arm.guard, subs);
        m->u.arm.body = clone_subst(c, n->u.arm.body, subs);
        // the printer seats ride (A2/B1): the let-else's synthesized
        // refuted arm and the authored range pattern's bounds — the
        // bounds are real nodes (the printer reads them back, §8)
        m->u.arm.let_else = n->u.arm.let_else;
        m->u.arm.rng_lo = clone_subst(c, n->u.arm.rng_lo, subs);
        m->u.arm.rng_hi = clone_subst(c, n->u.arm.rng_hi, subs);
        m->u.arm.rng_pure = n->u.arm.rng_pure;
        return m;
    case ND_RETURN: case ND_DEFER: case ND_EXPR_STMT: case ND_WEAK_FROM:
    case ND_Q: case ND_PANIC:
        m->u.expr1 = clone_subst(c, n->u.expr1, subs);
        return m;
    case ND_BREAK: case ND_CONTINUE:
        m->u.br = n->u.br;   // B3: label + the carried value ride the clone
        return m;
    case ND_WEAK_NONE:
        return m;
    case ND_INT: case ND_FLOAT: case ND_BOOL: case ND_STRING:
    case ND_PAT_LIT:
        m->u.lit = n->u.lit;
        return m;
    case ND_PATH:
        for (usize i = 0; i < ALEN(n->u.path.segs); i++) {
            Sym t = n->u.path.segs[i];
            APUSH(m->u.path.segs, t);
        }
        return m;
    case ND_CALL:
        m->u.call.callee = clone_subst(c, n->u.call.callee, subs);
        for (usize i = 0; i < ALEN(n->u.call.args); i++) {
            Node *t = clone_subst(c, n->u.call.args[i], subs);
            APUSH(m->u.call.args, t);
        }
        for (usize i = 0; i < ALEN(n->u.call.arg_mut); i++) {
            bool b = n->u.call.arg_mut[i];
            APUSH(m->u.call.arg_mut, b);
        }
        for (usize i = 0; i < ALEN(n->u.call.arg_names); i++) {
            Sym t = n->u.call.arg_names[i];
            APUSH(m->u.call.arg_names, t);
        }
        return m;
    case ND_METHOD:
        m->u.method.recv = clone_subst(c, n->u.method.recv, subs);
        m->u.method.name = n->u.method.name;
        for (usize i = 0; i < ALEN(n->u.method.args); i++) {
            Node *t = clone_subst(c, n->u.method.args[i], subs);
            APUSH(m->u.method.args, t);
        }
        for (usize i = 0; i < ALEN(n->u.method.arg_mut); i++) {
            bool b = n->u.method.arg_mut[i];
            APUSH(m->u.method.arg_mut, b);
        }
        for (usize i = 0; i < ALEN(n->u.method.arg_names); i++) {
            Sym t = n->u.method.arg_names[i];
            APUSH(m->u.method.arg_names, t);
        }
        return m;
    case ND_FIELD:
        m->u.field.recv = clone_subst(c, n->u.field.recv, subs);
        m->u.field.name = n->u.field.name;
        return m;
    case ND_INDEX:
        m->u.index.recv = clone_subst(c, n->u.index.recv, subs);
        m->u.index.idx = clone_subst(c, n->u.index.idx, subs);
        return m;
    case ND_TUP_IX:
        // t.<idx> — the positional projection rides the clone like
        // INDEX (recv walks; the index is a literal, no node under
        // it — the self road's generic lhs seat already clones)
        m->u.tup_ix.recv = clone_subst(c, n->u.tup_ix.recv, subs);
        m->u.tup_ix.idx = n->u.tup_ix.idx;
        return m;
    case ND_SLICE:
        m->u.range.recv = clone_subst(c, n->u.range.recv, subs);
        m->u.range.lo = clone_subst(c, n->u.range.lo, subs);
        m->u.range.hi = clone_subst(c, n->u.range.hi, subs);
        // A9: the closed bound rides — a closed slice inside a
        // generic body answered the open form's bounds pre-heal
        // (s[1..=3] answered s[1..3])
        m->u.range.closed = n->u.range.closed;
        return m;
    case ND_STRUCT_LIT: case ND_VARIANT:
        // W.R19 B4: the record update's base rides the clone — the
        // update reached the instance as a plain literal pre-heal
        // (the base's fields silently dropped / the completeness
        // refusal fired on managed unlisted fields)
        m->u.agg.base = clone_subst(c, n->u.agg.base, subs);
        for (usize i = 0; i < ALEN(n->u.agg.segs); i++) {
            Sym t = n->u.agg.segs[i];
            APUSH(m->u.agg.segs, t);
        }
        for (usize i = 0; i < ALEN(n->u.agg.targs); i++) {
            Ty *t = ck_subst_ty(c, n->u.agg.targs[i], subs);
            APUSH(m->u.agg.targs, t);
        }
        for (usize i = 0; i < ALEN(n->u.agg.fnames); i++) {
            Sym t = n->u.agg.fnames[i];
            APUSH(m->u.agg.fnames, t);
        }
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++) {
            Node *t = clone_subst(c, n->u.agg.fvals[i], subs);
            APUSH(m->u.agg.fvals, t);
        }
        return m;
    case ND_MAKE:
        m->u.make.elem = ck_subst_ty(c, n->u.make.elem, subs);
        m->u.make.count = clone_subst(c, n->u.make.count, subs);
        m->u.make.fill = clone_subst(c, n->u.make.fill, subs);
        return m;
    case ND_SLICE_LIT: case ND_TUPLE: case ND_PAT_OR: case ND_PAT_TUPLE:
        for (usize i = 0; i < ALEN(n->u.elems); i++) {
            Node *t = clone_subst(c, n->u.elems[i], subs);
            APUSH(m->u.elems, t);
        }
        return m;
    case ND_UNARY:
        m->u.unary.opnd = clone_subst(c, n->u.unary.opnd, subs);
        m->u.unary.op = n->u.unary.op;
        return m;
    case ND_BINARY:
        m->u.binary.l = clone_subst(c, n->u.binary.l, subs);
        m->u.binary.r = clone_subst(c, n->u.binary.r, subs);
        m->u.binary.op = n->u.binary.op;
        return m;
    case ND_AS:
        m->u.as_.expr = clone_subst(c, n->u.as_.expr, subs);
        m->u.as_.to = ck_subst_ty(c, n->u.as_.to, subs);
        return m;
    case ND_PAT_WILD:
        return m;
    case ND_PAT_BIND:
        m->u.name = n->u.name;
        return m;
    case ND_PAT_VARIANT:
        for (usize i = 0; i < ALEN(n->u.pat_var.segs); i++) {
            Sym t = n->u.pat_var.segs[i];
            APUSH(m->u.pat_var.segs, t);
        }
        m->u.pat_var.form = n->u.pat_var.form;
        for (usize i = 0; i < ALEN(n->u.pat_var.pats); i++) {
            Node *t = clone_subst(c, n->u.pat_var.pats[i], subs);
            APUSH(m->u.pat_var.pats, t);
        }
        for (usize i = 0; i < ALEN(n->u.pat_var.fnames); i++) {
            Sym t = n->u.pat_var.fnames[i];
            APUSH(m->u.pat_var.fnames, t);
        }
        for (usize i = 0; i < ALEN(n->u.pat_var.fpats); i++) {
            Node *t = clone_subst(c, n->u.pat_var.fpats[i], subs);
            APUSH(m->u.pat_var.fpats, t);
        }
        return m;
    case ND_PAT_STRUCT:
        for (usize i = 0; i < ALEN(n->u.pat_struct.segs); i++) {
            Sym t = n->u.pat_struct.segs[i];
            APUSH(m->u.pat_struct.segs, t);
        }
        for (usize i = 0; i < ALEN(n->u.pat_struct.fnames); i++) {
            Sym t = n->u.pat_struct.fnames[i];
            APUSH(m->u.pat_struct.fnames, t);
        }
        for (usize i = 0; i < ALEN(n->u.pat_struct.fpats); i++) {
            Node *t = clone_subst(c, n->u.pat_struct.fpats[i], subs);
            APUSH(m->u.pat_struct.fpats, t);
        }
        return m;
    case ND_CLOSURE: {
        // a closure inside a generic body: clone the inner fn too
        m->u.fn.name = n->u.fn.name;
        m->u.fn.owner = n->u.fn.owner;
        for (usize i = 0; i < ALEN(n->u.fn.params); i++) {
            Param q;
            memset(&q, 0, sizeof q);
            q.name = n->u.fn.params[i].name;
            q.ty = ck_subst_ty(c, n->u.fn.params[i].ty, subs);
            q.is_mut = n->u.fn.params[i].is_mut;
            q.variadic = n->u.fn.params[i].variadic;
            APUSH(m->u.fn.params, q);
        }
        m->u.fn.ret = ck_subst_ty(c, n->u.fn.ret, subs);
        m->u.fn.body = clone_subst(c, n->u.fn.body, subs);
        return m;
    }
    default:
        // declarations never appear inside a fn body; anything else
        // is a clone bug — surface it loudly at the re-check
        diag_err(n->span, "internal: clone of node kind %d", (int)n->kind);
        return m;
    }
}

// ---- instantiation registry -------------------------------------------------------------

typedef struct Inst {
    Node *fn;
    Ty **targs;
    Node *clone;    // the monomorphized declaration (the emitter's fn)
    Module *home;   // the generic fn's home module
    Module *ctx;    // the instantiation site's module — the context
                    // the type arguments resolve in (the emitter and
                    // the re-check both work from here)
    struct Inst *next;
} Inst;

static Inst *insts;

// Find or create the monomorphized instantiation of `fn` at `targs`
// (creation order is the emitter's monomorphization key; the dedupe
// also terminates recursive generic calls).
Node *ck_instantiate(Ck *c, Node *fn, Module *home, Ty **targs) {
    for (Inst *i = insts; i; i = i->next) {
        if (i->fn != fn) continue;
        if (ALEN(i->targs) != ALEN(targs)) continue;
        bool same = true;
        for (usize k = 0; k < ALEN(targs); k++)
            if (!ty_eq(i->targs[k], targs[k])) same = false;
        if (same) return i->clone;
    }
    Inst *i = arena_alloc(g_ar, sizeof *i, 16);
    memset(i, 0, sizeof *i);
    i->fn = fn;
    i->targs = targs;
    i->home = home;
    i->ctx = c->cur_mod;
    i->next = insts;
    insts = i;

    // an unbound inference leaves an error type: the call site has
    // already reported; clone nothing
    for (usize k = 0; k < ALEN(targs); k++)
        if (!targs[k] || targs[k]->kind == TY_ERR) {
            i->clone = fn;
            return fn;
        }

    Subst *subs = NULL;
    for (usize g = 0; g < ALEN(fn->u.fn.gparams); g++) {
        Subst e = { fn->u.fn.gparams[g].name, targs[g] };
        APUSH(subs, e);
    }
    Node *cl = node_new(ND_FN, fn->span);
    cl->u.fn.name = fn->u.fn.name;
    cl->u.fn.owner = fn->u.fn.owner;
    // no gparams: the clone is concrete — UNLESS an argument is
    // itself a tvar (a generic context consulting a generic impl,
    // e.g. W's debug asking Result[T, E]'s): the substituted-in
    // variable carries the impl's OWN bound on that parameter (the
    // caller's bounds are the license the impl demanded), so the
    // clone's re-check sees the bound. Without it the clone is
    // bound-less outside any impl and every consult on the
    // variable misses (§16.1's first flight found it; the Show
    // lane's same shape was latent — no prelude impl existed)
    for (usize g = 0; g < ALEN(fn->u.fn.gparams); g++) {
        Ty *ta = targs[g];
        if (!ta || ta->kind != TY_VAR) continue;
        GParam cg = { .name = ta->u.var };
        for (usize b = 0; b < ALEN(fn->u.fn.gparams[g].bounds); b++)
            APUSH(cg.bounds, fn->u.fn.gparams[g].bounds[b]);
        APUSH(cl->u.fn.gparams, cg);
    }
    for (usize k = 0; k < ALEN(fn->u.fn.params); k++) {
        Param q;
        memset(&q, 0, sizeof q);
        q.name = fn->u.fn.params[k].name;
        q.ty = ck_subst_ty(c, fn->u.fn.params[k].ty, subs);
        q.is_mut = fn->u.fn.params[k].is_mut;
        q.variadic = fn->u.fn.params[k].variadic;
        APUSH(cl->u.fn.params, q);
    }
    cl->u.fn.ret = ck_subst_ty(c, fn->u.fn.ret, subs);
    cl->u.fn.body = clone_subst(c, fn->u.fn.body, subs);
    i->clone = cl;

    // re-check as a plain fn: fresh sems carry concrete types, and
    // generic calls inside record their own instantiations. The
    // context stays at the instantiation site — the substituted
    // types resolve there, not in the generic fn's home — while
    // alt_home keeps the home's own names reachable (a clone's body
    // was written there; its private helpers must still resolve)
    Module *saved = c->cur_mod;
    Module *saved_home = c->alt_home;
    c->alt_home = home;
    Ty **ps = NULL;
    for (usize k = 0; k < ALEN(cl->u.fn.params); k++) {
        Ty *pt = cl->u.fn.params[k].ty;
        APUSH(ps, pt);
    }
    Ty *ret = cl->u.fn.ret ? cl->u.fn.ret : ty_unit();
    ck_fn_body(c, cl, ps, ret, cl->u.fn.params, false);
    c->cur_mod = saved;
    c->alt_home = saved_home;
    return cl;
}

// A default-body trait member materialized for one target
// (check_impl_bodies, type-system §4): the clone carries the
// target as its owner and Self substituted through `dsubs`. The
// caller checks it (the impl's home scope) — calls inside the body
// resolve statically to the satisfying methods from there.
Node *ck_clone_default_member(Ck *c, Node *mem, Sym target,
                              Subst *dsubs) {
    Node *cl = node_new(ND_FN, mem->span);
    cl->u.fn.name = mem->u.fn.name;
    cl->u.fn.owner = target;
    for (usize k = 0; k < ALEN(mem->u.fn.params); k++) {
        Param q;
        memset(&q, 0, sizeof q);
        q.name = mem->u.fn.params[k].name;
        q.ty = ck_subst_ty(c, mem->u.fn.params[k].ty, dsubs);
        q.is_mut = mem->u.fn.params[k].is_mut;
        q.variadic = mem->u.fn.params[k].variadic;
        APUSH(cl->u.fn.params, q);
    }
    cl->u.fn.ret = ck_subst_ty(c, mem->u.fn.ret, dsubs);
    cl->u.fn.body = clone_subst(c, mem->u.fn.body, dsubs);
    return cl;
}

// the instantiation registry in creation order (the emitter's
// monomorphization walk): each entry carries its clone, the
// instantiation-site module (types resolve there), and the
// generic's home module (its declarations stay reachable — the
// emitter mirrors the checker's alt_home law)
usize ck_inst_list(Node ***clones, Module ***ctxs, Module ***homes) {
    usize n = 0;
    for (Inst *i = insts; i; i = i->next) n++;
    Node **cs = NULL;
    Module **xs = NULL;
    Module **hs = NULL;
    for (Inst *i = insts; i; i = i->next) {
        APUSH(cs, i->clone);
        APUSH(xs, i->ctx);
        APUSH(hs, i->home);
    }
    *clones = cs;
    *ctxs = xs;
    if (homes) *homes = hs;
    return n;
}

// Unify a parameter type with an argument type, collecting tvar
// bindings. Returns false on a structural conflict.
bool ck_unify(Ty *param, Ty *arg, Subst **subs) {
    if (!param || !arg) return true;
    if (param->kind == TY_VAR) {
        for (usize i = 0; i < ALEN(*subs); i++) {
            if (!sym_eq((*subs)[i].name, param->u.var)) continue;
            // an identity entry (tvar still bound to itself) is an
            // open binding — rebind it in place
            if ((*subs)[i].to->kind == TY_VAR
                && sym_eq((*subs)[i].to->u.var, param->u.var)) {
                (*subs)[i].to = arg;
                return true;
            }
            return ty_eq((*subs)[i].to, arg);
        }
        Subst s = { .name = param->u.var, .to = arg };
        APUSH(*subs, s);
        return true;
    }
    if (param->kind == TY_APP && arg->kind == TY_APP
        && sym_eq(param->u.app.name, arg->u.app.name)
        && ALEN(param->u.app.args) == ALEN(arg->u.app.args)) {
        for (usize i = 0; i < ALEN(param->u.app.args); i++)
            if (!ck_unify(param->u.app.args[i], arg->u.app.args[i], subs))
                return false;
        return true;
    }
    if (param->kind == TY_SLICE && arg->kind == TY_SLICE)
        return ck_unify(param->u.elem, arg->u.elem, subs);
    if ((param->kind == TY_WEAK && arg->kind == TY_WEAK)
        || (param->kind == TY_SHARED && arg->kind == TY_SHARED)
        || (param->kind == TY_ATOMIC && arg->kind == TY_ATOMIC))
        return ck_unify(param->u.elem, arg->u.elem, subs);
    if (param->kind == TY_FN && arg->kind == TY_FN) {
        usize np = ALEN(param->u.fn.params), na = ALEN(arg->u.fn.params);
        if (np != na) return false;
        for (usize i = 0; i < np; i++)
            if (!ck_unify(param->u.fn.params[i], arg->u.fn.params[i],
                          subs))
                return false;
        return ck_unify(param->u.fn.ret, arg->u.fn.ret, subs);
    }
    return ty_eq(param, arg);
}

// Bounds verification at an instantiation (§8).
bool ck_tvar_has_bound(Ck *c, Sym name, Sym bound);
bool ck_verify_bounds(Ck *c, Node *fn, Subst *subs, Node *at) {
    for (usize g = 0; g < ALEN(fn->u.fn.gparams); g++) {
        GParam *gp = &fn->u.fn.gparams[g];
        Ty *bound_ty = NULL;
        for (usize s = 0; s < ALEN(subs); s++)
            if (sym_eq(subs[s].name, gp->name)) bound_ty = subs[s].to;
        if (!bound_ty) continue;
        for (usize b = 0; b < ALEN(gp->bounds); b++) {
            TypeSym *ts = ck_lookup_type(c, c->cur_mod, gp->bounds[b]);
            Node *trait = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
            if (!trait) {
                diag_err(at->span, "bound '%s' is not a trait",
                         sym_str(gp->bounds[b]));
                return false;
            }
            // a generic type argument satisfies a bound transitively:
            // the caller's own generic parameter carries it (§8 —
            // the real instantiation verifies against the concrete
            // type). The argument may be a tvar or its unresolved
            // nullary-path form.
            Sym bn = SYM_NONE;
            if (bound_ty->kind == TY_VAR) bn = bound_ty->u.var;
            else if (bound_ty->kind == TY_APP
                     && !ALEN(bound_ty->u.app.args))
                bn = bound_ty->u.app.name;
            if (bn.id && ck_tvar_has_bound(c, bn, gp->bounds[b]))
                continue;
            if (!ck_satisfies(c, trait, bound_ty, c->cur_mod)) {
                diag_err(at->span, "'%s' does not satisfy '%s' (required by "
                         "the bound on '%s')", ty_fmt(bound_ty),
                         sym_str(gp->bounds[b]), sym_str(gp->name));
                return false;
            }
        }
    }
    return true;
}

// Bounds verification from a seam's read-out targs (the
// variable-identity law's bookend: the fresh-keyed binding table
// never leaves the seam, so bounds — like every consumer
// downstream — verify against the declared-name projection)
bool ck_verify_bounds_tgs(Ck *c, Node *fn, Ty **tgs, Node *at) {
    Subst *vsubs = NULL;
    for (usize g = 0; g < ALEN(fn->u.fn.gparams); g++) {
        Subst s = { fn->u.fn.gparams[g].name, tgs[g] };
        APUSH(vsubs, s);
    }
    return ck_verify_bounds(c, fn, vsubs, at);
}

// does any parameter named `name` carry (through its declared
// bounds' supertrait sets) the bound `bound`?
static bool ck_supers_carry(Ck *c, GParam *gps, Sym name, Sym bound);

static bool ck_supers_carry(Ck *c, GParam *gps, Sym name, Sym bound) {
    for (usize i = 0; i < ALEN(gps); i++) {
        if (!sym_eq(gps[i].name, name)) continue;
        for (usize b = 0; b < ALEN(gps[i].bounds); b++) {
            TypeSym *ts = ck_lookup_type(c, c->cur_mod, gps[i].bounds[b]);
            Node *tr = ts && ts->decl->kind == ND_TRAIT ? ts->decl : NULL;
            if (tr && ck_trait_supers_contain(c, tr, bound, 0)) return true;
        }
    }
    return false;
}

// Does the caller's own generics (its fn's, or its enclosing impl's)
// declare the parameter `name` with the bound `bound`? (§8
// transitive bounds.)
bool ck_tvar_has_bound(Ck *c, Sym name, Sym bound) {
    Node *fn = c->cur ? c->cur->fn : NULL;
    if (fn) {
        for (usize i = 0; i < ALEN(fn->u.fn.gparams); i++) {
            if (!sym_eq(fn->u.fn.gparams[i].name, name)) continue;
            const Sym *bs = fn->u.fn.gparams[i].bounds;
            for (usize b = 0; b < ALEN(bs); b++)
                if (sym_eq(bs[b], bound)) return true;
        }
    }
    if (fn && fn->u.fn.owner.id) {
        Node *im = ck_impl_of_method(fn);
        if (im) {
            for (usize i = 0; i < ALEN(im->u.impl_.gparams); i++) {
                if (!sym_eq(im->u.impl_.gparams[i].name, name))
                    continue;
                const Sym *bs = im->u.impl_.gparams[i].bounds;
                for (usize b = 0; b < ALEN(bs); b++)
                    if (sym_eq(bs[b], bound)) return true;
            }
        }
    }
    // A1 (§4's bound closure): a parameter carrying Sub carries
    // every declared super of Sub — `T: Ord` answers an `Eq`
    // demand (§15's edge generalized; the prelude's own
    // `trait Ord: Eq` is the instance)
    if (fn && ck_supers_carry(c, fn->u.fn.gparams, name, bound))
        return true;
    if (fn && fn->u.fn.owner.id) {
        Node *im = ck_impl_of_method(fn);
        if (im && ck_supers_carry(c, im->u.impl_.gparams, name, bound))
            return true;
    }
    return false;
}

void ck_reset_registry(void) {
    all_impls = NULL;
    insts = NULL;
}

// The type-argument list of an instantiation, in declaration order.
Ty **subst_targets(Ck *c, Node *fn, Subst *subs) {
    (void)c;
    Ty **out = NULL;
    for (usize g = 0; g < ALEN(fn->u.fn.gparams); g++) {
        Ty *t = ty_err();
        for (usize s = 0; s < ALEN(subs); s++)
            if (sym_eq(subs[s].name, fn->u.fn.gparams[g].name)) t = subs[s].to;
        APUSH(out, t);
    }
    return out;
}

Node *ck_find_dyn_impl_method(Ck *c, Module *from, Node *trait,
                              Ty *target, Node *member) {
    (void)c; (void)from;
    if (!trait || !target || target->kind != TY_APP || !member)
        return NULL;
    Sym want = target->u.app.name;
    for (usize i = 0; i < ALEN(all_impls); i++) {
        if (all_impls[i]->trait_decl != trait) continue;
        if (!sym_eq(all_impls[i]->target_name, want)) continue;
        Node *im = all_impls[i]->impl;
        for (usize k = 0; k < ALEN(im->u.impl_.methods); k++)
            if (im->u.impl_.methods[k]->kind == ND_FN
                && sym_eq(im->u.impl_.methods[k]->u.fn.name,
                          member->u.fn.name))
                return im->u.impl_.methods[k];
    }
    return NULL;
}

