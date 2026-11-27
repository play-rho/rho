// check_wr5.c — the W.R5/W.R3 tree passes: guard recognition
// (GuardPair), the guarded-statement marks, the if-guard walk,
// the const-width pass, the frame-slot pass (W.0.2.4a), the
// signed-block pass with its sign/snapshot scans, and the
// open-int freeze family (oin_*). All are post-check lint
// walks over Node trees — no Ck state machine beyond the oin
// chain. Cut from check_stmt.c at a pure seam (the file-size
// law's staged repayment); bodies verbatim, the pass entries
// and the ck_stmt-facing helpers promoted to check_i.h.

#include "check_i.h"

// The base is deliberately restricted to a single-segment PATH —
// a plain slice/string binding: slices are fixed-length values,
// a local cannot be mutated by a method call, and nothing but a
// let/assign can rebind it. Unhandled shapes simply stay checked
// (sound by omission); the unproven-access law is untouched.

// `i < len(s)`: len must be THE builtin over a buffer binding
// (an aggregate's own len() never proves indexing — and only the
// CALL form proves anything: the method form `s.len()` may be a
// user len returning a signed count, so both compilers refuse it
// here and such loops simply keep their checks). W.R5 cut 3 also
// admits the cast form `i < len(s) as I<N>`: the same-type law
// pins the counter to the cast's (signed) target, so the guard
// alone proves nothing — the proof needs the sign induction and
// runs from the enclosing block, which owns the anchor.
bool guard_pair_of(Node *cond, GuardPair *out) {
    if (cond->kind != ND_BINARY || cond->u.binary.op != OP_LT)
        return false;
    Node *li = cond->u.binary.l, *le = cond->u.binary.r;
    if (li->kind != ND_PATH || ALEN(li->u.path.segs) != 1)
        return false;
    bool signed_form = false;
    if (le->kind == ND_AS) {
        Ty *to = le->u.as_.to;
        if (!to || (to->kind != TY_I8 && to->kind != TY_I16
                    && to->kind != TY_I32 && to->kind != TY_I64))
            return false;
        signed_form = true;
        le = le->u.as_.expr;
    }
    if (le->kind != ND_CALL || le->u.call.callee->kind != ND_PATH
        || ALEN(le->u.call.callee->u.path.segs) != 1
        || !sym_eq(le->u.call.callee->u.path.segs[0], intern("len"))
        || ALEN(le->u.call.args) != 1)
        return false;
    Node *arg = le->u.call.args[0];
    if (arg->kind != ND_PATH || ALEN(arg->u.path.segs) != 1)
        return false;
    Sem *ls = sem_of(le);
    if (!ls || !ls->builtin_len) return false;
    Sem *as = sem_of(arg);
    Ty *at = as ? as->ty : NULL;
    if (!at || (at->kind != TY_SLICE && at->kind != TY_STRING))
        return false;
    out->ivar = li->u.path.segs[0];
    out->base = arg->u.path.segs[0];
    out->signed_form = signed_form;
    out->snap.id = 0;
    // W.R19 C1: the counter's resolved binding for the identity-keyed
    // mark walk (a shadow binder named alike must never inherit the
    // proof — the name alone stopped being the law when C1 re-opened
    // the signed shapes the marking never saw before)
    Sem *is = sem_of(li);
    out->iloc = is && is->local ? is->loc : NULL;
    return true;
}

// the len side shared with the snapshot form: THE builtin over a
// single-segment buffer binding
static bool len_call_base(Node *le, Sym *base_out) {
    if (le->kind != ND_CALL || le->u.call.callee->kind != ND_PATH
        || ALEN(le->u.call.callee->u.path.segs) != 1
        || !sym_eq(le->u.call.callee->u.path.segs[0], intern("len"))
        || ALEN(le->u.call.args) != 1)
        return false;
    Node *arg = le->u.call.args[0];
    if (arg->kind != ND_PATH || ALEN(arg->u.path.segs) != 1)
        return false;
    Sem *ls = sem_of(le);
    if (!ls || !ls->builtin_len) return false;
    Sem *as = sem_of(arg);
    Ty *at = as ? as->ty : NULL;
    if (!at || (at->kind != TY_SLICE && at->kind != TY_STRING))
        return false;
    *base_out = arg->u.path.segs[0];
    return true;
}

// does the pair track this name for poisoning? (the snapshot
// binding rides along with the base — a shadow of it inside the
// body stops the name from naming the snapshot)
static bool wr5_pair_poisons(const GuardPair *p, Sym n) {
    return sym_eq(n, p->ivar) || sym_eq(n, p->base)
           || (p->snap.id && sym_eq(n, p->snap));
}

// does the pattern bind the name? Patterns are a binding form the
// W.R5 walks must respect (defect 86): an arm pattern binding a
// tracked name shadows it inside the arm — the marker must stop
// proving there, or the shadow's accesses ride a proof bought for
// the tracked binding. Wildcards and literals bind nothing.
static bool pat_binds_name(Node *pat, Sym n) {
    if (!pat) return false;
    switch (pat->kind) {
    case ND_PAT_BIND:
        return sym_eq(pat->u.name, n);
    case ND_PAT_OR:
        for (usize i = 0; i < ALEN(pat->u.elems); i++)
            if (pat_binds_name(pat->u.elems[i], n)) return true;
        return false;
    case ND_PAT_VARIANT:
        for (usize i = 0; i < ALEN(pat->u.pat_var.pats); i++)
            if (pat_binds_name(pat->u.pat_var.pats[i], n)) return true;
        for (usize i = 0; i < ALEN(pat->u.pat_var.fpats); i++)
            if (pat_binds_name(pat->u.pat_var.fpats[i], n)) return true;
        return false;
    case ND_PAT_STRUCT:
        for (usize i = 0; i < ALEN(pat->u.pat_struct.fpats); i++)
            if (pat_binds_name(pat->u.pat_struct.fpats[i], n)) return true;
        return false;
    default:
        return false;
    }
}

// W.R5 cut 5: a strict signed `<` whose LHS is a single-segment
// path — `i < <anything of i's signed type>`. Whatever the rhs
// evaluates to, entering the guarded region pins i <= MAX-1
// (i < v <= MAX in signed arithmetic), so the cut-3 write
// discipline (`one +1 per iteration') stays wrap-free for ANY
// rhs shape — the method form `i < v.len()` included. This is
// the SIGN source for the nested if-guards; it proves no RANGE
// by itself.
static bool guard_lhs_signed(Node *cond, Sym *ivar) {
    if (!cond || cond->kind != ND_BINARY || cond->u.binary.op != OP_LT)
        return false;
    Node *li = cond->u.binary.l;
    if (!li || li->kind != ND_PATH || ALEN(li->u.path.segs) != 1)
        return false;
    Sem *s = sem_of(li);
    if (!s || !s->ty) return false;
    TyKind k = s->ty->kind;
    if (k != TY_I8 && k != TY_I16 && k != TY_I32 && k != TY_I64)
        return false;
    *ivar = li->u.path.segs[0];
    return true;
}

void mark_guarded_stmts(Node *b, const GuardPair *pairs,
                               usize np, Sym **written);

static void mark_guarded_expr(Node *e, const GuardPair *pairs,
                              usize np, Sym **written) {
    if (!e) return;
    switch (e->kind) {
    case ND_INDEX: {
        Node *ix = e->u.index.idx;
        if (ix && ix->kind == ND_PATH && ALEN(ix->u.path.segs) == 1) {
            for (usize p = 0; p < np; p++) {
                if (!sym_eq(ix->u.path.segs[0], pairs[p].ivar)) continue;
                // W.R19 C1: the name is not the law — the index's
                // RESOLVED binding must be the guard's own counter
                // (a match arm's payload binder named alike is a
                // different variable with a different value)
                Sem *ixs = sem_of(ix);
                if (!ixs || !ixs->local || ixs->loc != pairs[p].iloc)
                    continue;
                Node *rv = e->u.index.recv;
                if (!rv || rv->kind != ND_PATH
                    || ALEN(rv->u.path.segs) != 1
                    || !sym_eq(rv->u.path.segs[0], pairs[p].base))
                    continue;
                bool bad = false;
                for (usize w = 0; w < ALEN(*written); w++)
                    if (wr5_pair_poisons(&pairs[p], (*written)[w])) {
                        bad = true;
                        break;
                    }
                if (!bad) e->no_bcheck = true;
                break;
            }
        }
        mark_guarded_expr(e->u.index.recv, pairs, np, written);
        mark_guarded_expr(e->u.index.idx, pairs, np, written);
        return;
    }
    case ND_BINARY:
        mark_guarded_expr(e->u.binary.l, pairs, np, written);
        mark_guarded_expr(e->u.binary.r, pairs, np, written);
        return;
    case ND_UNARY:
        mark_guarded_expr(e->u.unary.opnd, pairs, np, written);
        return;
    case ND_CALL:
        for (usize i = 0; i < ALEN(e->u.call.args); i++)
            mark_guarded_expr(e->u.call.args[i], pairs, np, written);
        return;
    case ND_METHOD:
        mark_guarded_expr(e->u.method.recv, pairs, np, written);
        for (usize i = 0; i < ALEN(e->u.method.args); i++)
            mark_guarded_expr(e->u.method.args[i], pairs, np, written);
        return;
    case ND_FIELD:
        mark_guarded_expr(e->u.field.recv, pairs, np, written);
        return;
    case ND_SLICE:
        mark_guarded_expr(e->u.range.recv, pairs, np, written);
        mark_guarded_expr(e->u.range.lo, pairs, np, written);
        mark_guarded_expr(e->u.range.hi, pairs, np, written);
        return;
    case ND_STRUCT_LIT:
    case ND_VARIANT:
        for (usize i = 0; i < ALEN(e->u.agg.fvals); i++)
            mark_guarded_expr(e->u.agg.fvals[i], pairs, np, written);
        return;
    case ND_MAKE:
        mark_guarded_expr(e->u.make.count, pairs, np, written);
        mark_guarded_expr(e->u.make.fill, pairs, np, written);
        return;
    case ND_SLICE_LIT:
        for (usize i = 0; i < ALEN(e->u.elems); i++)
            mark_guarded_expr(e->u.elems[i], pairs, np, written);
        return;
    case ND_WEAK_FROM:
    case ND_Q:
    case ND_PANIC:
        mark_guarded_expr(e->u.expr1, pairs, np, written);
        return;
    case ND_WEAK_NONE:
        return;
    case ND_AS:
        mark_guarded_expr(e->u.as_.expr, pairs, np, written);
        return;
    case ND_IF:
        mark_guarded_expr(e->u.if_.cond, pairs, np, written);
        mark_guarded_stmts(e->u.if_.then_blk, pairs, np, written);
        if (e->u.if_.else_blk) {
            if (e->u.if_.else_blk->kind == ND_IF)
                mark_guarded_expr(e->u.if_.else_blk, pairs, np, written);
            else
                mark_guarded_stmts(e->u.if_.else_blk, pairs, np, written);
        }
        return;
    case ND_MATCH:
        mark_guarded_expr(e->u.match_.scrutinee, pairs, np, written);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            mark_guarded_expr(a->u.arm.guard, pairs, np, written);
            // defect 86: a pattern binding of a tracked name
            // shadows it for the arm's body — poison before the
            // body walk (the guard runs before the bind takes
            // effect, so it still proves)
            if (a->u.arm.pat) {
                for (usize p = 0; p < np; p++) {
                    if (pat_binds_name(a->u.arm.pat, pairs[p].ivar))
                        APUSH(*written, pairs[p].ivar);
                    if (pat_binds_name(a->u.arm.pat, pairs[p].base))
                        APUSH(*written, pairs[p].base);
                    if (pairs[p].snap.id
                        && pat_binds_name(a->u.arm.pat, pairs[p].snap))
                        APUSH(*written, pairs[p].snap);
                }
            }
            if (a->u.arm.body && a->u.arm.body->kind == ND_BLOCK)
                mark_guarded_stmts(a->u.arm.body, pairs, np, written);
            else
                mark_guarded_expr(a->u.arm.body, pairs, np, written);
        }
        return;
    case ND_BLOCK:
        mark_guarded_stmts(e, pairs, np, written);
        return;
    default:
        // leaves, paths, closures (their bodies run elsewhere) —
        // nothing to prove and nothing to descend into
        return;
    }
}

void mark_guarded_stmts(Node *b, const GuardPair *pairs,
                               usize np, Sym **written) {
    if (!b) return;
    if (b->kind == ND_BLOCK) {
        for (usize i = 0; i < ALEN(b->u.block.stmts); i++) {
            Node *st = b->u.block.stmts[i];
            switch (st->kind) {
            case ND_LET:
                mark_guarded_expr(st->u.let_.init, pairs, np, written);
                // a shadowing let stops the name from naming the
                // guarded binding — poison from here on
                for (usize p = 0; p < np; p++)
                    if (wr5_pair_poisons(&pairs[p], st->u.let_.name)) {
                        APUSH(*written, st->u.let_.name);
                        break;
                    }
                break;
            case ND_ASSIGN: {
                // the rhs evaluates before the target is written
                mark_guarded_expr(st->u.assign.rhs, pairs, np, written);
                mark_guarded_expr(st->u.assign.lhs, pairs, np, written);
                Node *lhs = st->u.assign.lhs;
                if (lhs && lhs->kind == ND_PATH
                    && ALEN(lhs->u.path.segs) == 1)
                    for (usize p = 0; p < np; p++)
                        if (wr5_pair_poisons(&pairs[p],
                                             lhs->u.path.segs[0])) {
                            APUSH(*written, lhs->u.path.segs[0]);
                            break;
                        }
                break;
            }
            case ND_EXPR_STMT:
            case ND_RETURN:
                mark_guarded_expr(st->u.expr1, pairs, np, written);
                break;
            case ND_DEFER:
                // runs at scope exit — not under the guard
                break;
            case ND_IF:
                mark_guarded_expr(st, pairs, np, written);
                break;
            case ND_WHILE:
                // this walk threads the OUTER pairs through the
                // nested body (its guard still dominates); the
                // nested while runs its own pass at its check
                mark_guarded_expr(st->u.loop_.cond, pairs, np, written);
                mark_guarded_stmts(st->u.loop_.body, pairs, np, written);
                break;
            case ND_LOOP:
                mark_guarded_stmts(st->u.loop_.body, pairs, np, written);
                break;
            case ND_FOR:
                mark_guarded_expr(st->u.for_.iter, pairs, np, written);
                mark_guarded_stmts(st->u.for_.body, pairs, np, written);
                break;
            case ND_MATCH:
                mark_guarded_expr(st, pairs, np, written);
                break;
            case ND_UNSAFE:
                mark_guarded_stmts(st->u.expr1, pairs, np, written);
                break;
            default:
                break;
            }
        }
        if (b->u.block.tail)
            mark_guarded_expr(b->u.block.tail, pairs, np, written);
        return;
    }
    // a non-block statement routed here (arm bodies, else blocks)
    mark_guarded_expr(b, pairs, np, written);
}

// ---- W.R5 cut 5: the if-guard form --------------------------------------------------
//
// `if i < len(t) [as <signed>] { t[i] }` proves exactly what the
// while form proves, one-shot: the guard re-proves the RANGE at
// every execution, so only the SIGN of i at the if needs a
// source. Two sources:
//   - the usize call form needs none (the same-type law pins i
//     to usize — non-negative by type); the if is proved at any
//     block's own pass;
//   - the signed (cast) form rides a validated sign induction
//     of an ENCLOSING while on the same name — the generalized
//     lhs-signed guard (any rhs shape) plus the cut-3 anchor/
//     region/body discipline gives i >= 0 at every point of the
//     body, so every nested if-guard on that ivar proves. The
//     corpus shape is exactly this: `let mut i = 0; while i <
//     v.len() { if i < len(ps) as i32 { ps[i] } i = i + 1; }`.
// An && chain admits the len guard as its FIRST conjunct — the
// later conjuncts and the then-branch both evaluate only when it
// held. The then-branch marking rides the shared order-rule walk
// (pattern binds poison — defect 86's law). Else branches prove
// nothing; else-if chains test their own guards. Closures are
// never descended (their captured copies are frozen non-negative
// but their bodies run elsewhere).

// the first conjunct of an && chain (short-circuit: everything
// after it evaluates only when it held), or the whole condition
static Node *if_first_conjunct(Node *cond, Node **rest_out) {
    *rest_out = NULL;
    if (cond && cond->kind == ND_BINARY && cond->u.binary.op == OP_AND) {
        *rest_out = cond->u.binary.r;
        return cond->u.binary.l;
    }
    return cond;
}

static void wr5_mark_if_guards_expr(Node *e, Sym ivar);

// mark one if's proved accesses; ivar.id 0 = no sign source —
// only the usize call form proves without one
static void wr5_mark_one_if(Node *e, Sym ivar) {
    if (!e || e->kind != ND_IF || !e->u.if_.cond) return;
    Node *rest = NULL;
    Node *first = if_first_conjunct(e->u.if_.cond, &rest);
    GuardPair gp;
    if (guard_pair_of(first, &gp)
        && (!gp.signed_form || (ivar.id && sym_eq(gp.ivar, ivar)))) {
        // the pair to mark with: the usize form's own ivar (the
        // type IS the proof); the signed form must name the
        // validated induction's ivar
        Sym *written = NULL;
        if (rest) mark_guarded_expr(rest, &gp, 1, &written);
        if (e->u.if_.then_blk)
            mark_guarded_stmts(e->u.if_.then_blk, &gp, 1, &written);
    }
    // else-if chains carry their own guard tests
    if (e->u.if_.else_blk) {
        if (e->u.if_.else_blk->kind == ND_IF)
            wr5_mark_one_if(e->u.if_.else_blk, ivar);
        else
            wr5_mark_if_guards_expr(e->u.if_.else_blk, ivar);
    }
}

// the body-wide hunt for if-guards on the validated ivar
static void wr5_mark_if_guards_stmt(Node *st, Sym ivar);

static void wr5_mark_if_guards_expr(Node *e, Sym ivar) {
    if (!e) return;
    switch (e->kind) {
    case ND_IF:
        wr5_mark_one_if(e, ivar);
        return;
    case ND_MATCH:
        wr5_mark_if_guards_expr(e->u.match_.scrutinee, ivar);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            wr5_mark_if_guards_expr(a->u.arm.guard, ivar);
            if (a->u.arm.body) {
                if (a->u.arm.body->kind == ND_BLOCK)
                    wr5_mark_if_guards_stmt(a->u.arm.body, ivar);
                else if (a->u.arm.body->kind == ND_IF)
                    wr5_mark_one_if(a->u.arm.body, ivar);
                else
                    wr5_mark_if_guards_expr(a->u.arm.body, ivar);
            }
        }
        return;
    case ND_BLOCK:
        wr5_mark_if_guards_stmt(e, ivar);
        return;
    default:
        return;   // leaves and closures — nothing to hunt
    }
}

static void wr5_mark_if_guards_stmt(Node *st, Sym ivar) {
    if (!st) return;
    switch (st->kind) {
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            wr5_mark_if_guards_stmt(st->u.block.stmts[i], ivar);
        if (st->u.block.tail)
            wr5_mark_if_guards_expr(st->u.block.tail, ivar);
        return;
    case ND_IF:
    case ND_MATCH:
        wr5_mark_if_guards_expr(st, ivar);
        return;
    case ND_WHILE:
        // no write to ivar can live inside a nested loop (the
        // validated discipline refused it) — if-guards on ivar
        // still prove there
        wr5_mark_if_guards_expr(st->u.loop_.cond, ivar);
        wr5_mark_if_guards_stmt(st->u.loop_.body, ivar);
        return;
    case ND_LOOP:
    case ND_FOR:
        wr5_mark_if_guards_stmt(st->u.loop_.body, ivar);
        if (st->kind == ND_FOR && st->u.for_.iter)
            wr5_mark_if_guards_expr(st->u.for_.iter, ivar);
        return;
    case ND_LET:
        wr5_mark_if_guards_expr(st->u.let_.init, ivar);
        return;
    case ND_ASSIGN:
        wr5_mark_if_guards_expr(st->u.assign.rhs, ivar);
        wr5_mark_if_guards_expr(st->u.assign.lhs, ivar);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
        wr5_mark_if_guards_expr(st->u.expr1, ivar);
        return;
    case ND_UNSAFE:
        wr5_mark_if_guards_stmt(st->u.expr1, ivar);
        return;
    default:
        return;   // defer runs at scope exits — not hunted
    }
}

// ---- W.R5 cut 6: the const-width window ----------------------------------------------
//
// A binding whose slice/string value has a CHECKER-KNOWN length
// — `make(T, N-literal, fill)`, a slice literal, a string
// literal — proves every CONSTANT-index access `x[C]` with
// C < N for as long as the name points at that value: slices
// and strings are fixed-length values (content writes never
// resize), only a let/assign/pattern-bind rebinds the name
// (defect 86's law), and the index is a non-negative literal
// by construction (`-` is unary). One forward sweep per block
// registers the bindings and marks the accesses until each
// name is rebound. Closures are never descended into (their
// captured copies are separate values).

typedef struct {
    Sym base;
    u64 width;      // 0 = not a const-width value
} CWidthPair;

// the init's checker-known length, if any
static u64 const_width_of(Node *init) {
    if (!init) return 0;
    if (init->kind == ND_MAKE) {
        Node *c = init->u.make.count;
        if (c && c->kind == ND_INT) return c->u.lit.ival;
        return 0;
    }
    if (init->kind == ND_SLICE_LIT)
        return ALEN(init->u.elems);
    if (init->kind == ND_STRING)
        return init->u.lit.slen;
    return 0;
}

static void cwidth_mark_stmts(Node *b, CWidthPair *pairs, usize np,
                              Sym **written);

static void cwidth_mark_expr(Node *e, CWidthPair *pairs, usize np,
                             Sym **written) {
    if (!e) return;
    switch (e->kind) {
    case ND_INDEX: {
        Node *ix = e->u.index.idx;
        if (ix && ix->kind == ND_INT) {
            Node *rv = e->u.index.recv;
            if (rv && rv->kind == ND_PATH && ALEN(rv->u.path.segs) == 1) {
                for (usize p = 0; p < np; p++) {
                    if (!sym_eq(rv->u.path.segs[0], pairs[p].base))
                        continue;
                    if (pairs[p].width == 0) continue;
                    if (ix->u.lit.ival >= pairs[p].width) continue;
                    bool bad = false;
                    for (usize w = 0; w < ALEN(*written); w++)
                        if (sym_eq((*written)[w], pairs[p].base)) {
                            bad = true;
                            break;
                        }
                    if (!bad) e->no_bcheck = true;
                    break;
                }
            }
        }
        cwidth_mark_expr(e->u.index.recv, pairs, np, written);
        cwidth_mark_expr(e->u.index.idx, pairs, np, written);
        return;
    }
    case ND_BINARY:
        cwidth_mark_expr(e->u.binary.l, pairs, np, written);
        cwidth_mark_expr(e->u.binary.r, pairs, np, written);
        return;
    case ND_UNARY:
        cwidth_mark_expr(e->u.unary.opnd, pairs, np, written);
        return;
    case ND_CALL:
        for (usize i = 0; i < ALEN(e->u.call.args); i++)
            cwidth_mark_expr(e->u.call.args[i], pairs, np, written);
        return;
    case ND_METHOD:
        cwidth_mark_expr(e->u.method.recv, pairs, np, written);
        for (usize i = 0; i < ALEN(e->u.method.args); i++)
            cwidth_mark_expr(e->u.method.args[i], pairs, np, written);
        return;
    case ND_FIELD:
        cwidth_mark_expr(e->u.field.recv, pairs, np, written);
        return;
    case ND_SLICE:
        cwidth_mark_expr(e->u.range.recv, pairs, np, written);
        cwidth_mark_expr(e->u.range.lo, pairs, np, written);
        cwidth_mark_expr(e->u.range.hi, pairs, np, written);
        return;
    case ND_STRUCT_LIT:
    case ND_VARIANT:
        for (usize i = 0; i < ALEN(e->u.agg.fvals); i++)
            cwidth_mark_expr(e->u.agg.fvals[i], pairs, np, written);
        return;
    case ND_MAKE:
        cwidth_mark_expr(e->u.make.count, pairs, np, written);
        cwidth_mark_expr(e->u.make.fill, pairs, np, written);
        return;
    case ND_SLICE_LIT:
        for (usize i = 0; i < ALEN(e->u.elems); i++)
            cwidth_mark_expr(e->u.elems[i], pairs, np, written);
        return;
    case ND_WEAK_FROM:
    case ND_Q:
    case ND_PANIC:
        cwidth_mark_expr(e->u.expr1, pairs, np, written);
        return;
    case ND_WEAK_NONE:
        return;
    case ND_AS:
        cwidth_mark_expr(e->u.as_.expr, pairs, np, written);
        return;
    case ND_IF:
        cwidth_mark_expr(e->u.if_.cond, pairs, np, written);
        if (e->u.if_.then_blk) {
            if (e->u.if_.then_blk->kind == ND_BLOCK)
                cwidth_mark_stmts(e->u.if_.then_blk, pairs, np, written);
            else
                cwidth_mark_expr(e->u.if_.then_blk, pairs, np, written);
        }
        if (e->u.if_.else_blk) {
            if (e->u.if_.else_blk->kind == ND_IF)
                cwidth_mark_expr(e->u.if_.else_blk, pairs, np, written);
            else if (e->u.if_.else_blk->kind == ND_BLOCK)
                cwidth_mark_stmts(e->u.if_.else_blk, pairs, np, written);
            else
                cwidth_mark_expr(e->u.if_.else_blk, pairs, np, written);
        }
        return;
    case ND_MATCH:
        cwidth_mark_expr(e->u.match_.scrutinee, pairs, np, written);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            cwidth_mark_expr(a->u.arm.guard, pairs, np, written);
            // defect 86's law: a pattern binding of a tracked
            // base stops the name from naming the value
            if (a->u.arm.pat)
                for (usize p = 0; p < np; p++)
                    if (pat_binds_name(a->u.arm.pat, pairs[p].base))
                        APUSH(*written, pairs[p].base);
            if (a->u.arm.body) {
                if (a->u.arm.body->kind == ND_BLOCK)
                    cwidth_mark_stmts(a->u.arm.body, pairs, np, written);
                else
                    cwidth_mark_expr(a->u.arm.body, pairs, np, written);
            }
        }
        return;
    case ND_BLOCK:
        cwidth_mark_stmts(e, pairs, np, written);
        return;
    default:
        return;
    }
}

static void cwidth_mark_one_stmt(Node *st, CWidthPair *pairs, usize np,
                                 Sym **written);
static void cwidth_mark_stmts(Node *b, CWidthPair *pairs, usize np,
                              Sym **written) {
    if (!b) return;
    if (b->kind != ND_BLOCK) {
        cwidth_mark_one_stmt(b, pairs, np, written);
        return;
    }
    for (usize i = 0; i < ALEN(b->u.block.stmts); i++)
        cwidth_mark_one_stmt(b->u.block.stmts[i], pairs, np, written);
    if (b->u.block.tail)
        cwidth_mark_expr(b->u.block.tail, pairs, np, written);
}

static void cwidth_mark_one_stmt(Node *st, CWidthPair *pairs, usize np,
                                 Sym **written) {
    if (!st) return;
    {
        switch (st->kind) {
        case ND_LET:
            cwidth_mark_expr(st->u.let_.init, pairs, np, written);
            if (st->u.let_.name.id)
                for (usize p = 0; p < np; p++)
                    if (sym_eq(st->u.let_.name, pairs[p].base)) {
                        APUSH(*written, st->u.let_.name);
                        break;
                    }
            break;
        case ND_ASSIGN: {
            cwidth_mark_expr(st->u.assign.rhs, pairs, np, written);
            cwidth_mark_expr(st->u.assign.lhs, pairs, np, written);
            Node *lhs = st->u.assign.lhs;
            if (lhs && lhs->kind == ND_PATH && ALEN(lhs->u.path.segs) == 1)
                for (usize p = 0; p < np; p++)
                    if (sym_eq(lhs->u.path.segs[0], pairs[p].base)) {
                        APUSH(*written, lhs->u.path.segs[0]);
                        break;
                    }
            break;
        }
        case ND_EXPR_STMT:
        case ND_RETURN:
            cwidth_mark_expr(st->u.expr1, pairs, np, written);
            break;
        case ND_DEFER:
            // runs at scope exit — not under this sweep's order
            break;
        case ND_IF:
        case ND_MATCH:
            cwidth_mark_expr(st, pairs, np, written);
            break;
        case ND_WHILE:
            cwidth_mark_expr(st->u.loop_.cond, pairs, np, written);
            cwidth_mark_stmts(st->u.loop_.body, pairs, np, written);
            break;
        case ND_LOOP:
            cwidth_mark_stmts(st->u.loop_.body, pairs, np, written);
            break;
        case ND_FOR:
            cwidth_mark_expr(st->u.for_.iter, pairs, np, written);
            cwidth_mark_stmts(st->u.for_.body, pairs, np, written);
            break;
        case ND_UNSAFE:
            cwidth_mark_stmts(st->u.expr1, pairs, np, written);
            break;
        default:
            break;
        }
    }
}

// the sweep itself: register the block's const-width lets in
// declaration order and mark every constant-index access while
// each name still points at its value
void wr5_const_width_pass(Node *b) {
    if (!b || b->kind != ND_BLOCK) return;
    CWidthPair pairs[32];
    usize np = 0;
    Sym *written = NULL;
    usize n = ALEN(b->u.block.stmts);
    for (usize i = 0; i < n; i++) {
        Node *st = b->u.block.stmts[i];
        if (!st) continue;
        // the DECLARATION itself must not self-poison: register
        // the binding and mark only its init (a rebind of an
        // already-tracked name stays inside the generic walk,
        // which poisons — the by-name walk cannot tell
        // generations apart, so a shadow keeps its checks)
        if (st->kind == ND_LET && st->u.let_.name.id && np < 32
            && const_width_of(st->u.let_.init) > 0) {
            bool tracked = false;
            for (usize p = 0; p < np; p++)
                if (sym_eq(st->u.let_.name, pairs[p].base)) {
                    tracked = true;
                    break;
                }
            if (!tracked) {
                pairs[np].base = st->u.let_.name;
                pairs[np].width = const_width_of(st->u.let_.init);
                np++;
                cwidth_mark_expr(st->u.let_.init, pairs, np, &written);
                continue;
            }
        }
        // mark this statement's accesses against every live pair
        cwidth_mark_one_stmt(st, pairs, np, &written);
    }
}

// ---- W.R3 boot sync: frame-slot marking ------------------------------------------------
//
// A let whose init is a struct literal of ONLY single-slot
// scalar fields (1..8 of them) and whose EVERY later mention in
// the fn is a field read or a field store never allocates: the
// emitter parks each field in its own wasm local. The name must
// be declared exactly once fn-wide (params, lets, patterns,
// closure params — no rebind, no shadow) and may never appear
// as a bare path, inside a pattern, or inside a closure
// (captures copy the reference; a temp has nothing to copy).
// wasm locals are fn-scoped and mutable, so loops and branches
// carry no phi debt — the marking is name-disciplined, not
// block-disciplined.

typedef struct {
    Node *let_stmt;
    Sym name;
    bool ok;
} FsCand;

static bool fs_scalar_struct_lit(Node *init) {
    if (!init || init->kind != ND_STRUCT_LIT) return false;
    // W.R19 B4: a record update's base breaks the slots' story —
    // the unlisted fields ride the base's heap object, so the let
    // emits the ordinary way (the init's own base arm)
    if (init->u.agg.base) return false;
    Sem *ls = sem_of(init);
    // the decl rides the Sem's item (the emitter's own law; the
    // ty's app.decl is only stamped on annotations)
    Node *decl = ls ? ls->item : NULL;
    if (!decl || decl->kind != ND_STRUCT) return false;
    // §24: a Drop impl's death check is observable — the block must
    // live and die for real, never in frame slots (ls->ty carries
    // the literal's own instance for generic targets — d2)
    if (g_ck && ck_drop_method_of(g_ck, decl, ls->home, ls->ty))
        return false;
    usize n = ALEN(decl->u.struct_.fields);
    if (n == 0 || n > 8) return false;
    for (usize i = 0; i < n; i++)
        if (!ty_is_scalar(decl->u.struct_.fields[i].ty)) return false;
    return true;
}

// every binder the fn declares (the declared-once law)
static void fs_binders_pat(Node *pat, Sym **out) {
    if (!pat) return;
    switch (pat->kind) {
    case ND_PAT_BIND:
        APUSH(*out, pat->u.name);
        return;
    case ND_PAT_OR:
        for (usize i = 0; i < ALEN(pat->u.elems); i++)
            fs_binders_pat(pat->u.elems[i], out);
        return;
    case ND_PAT_VARIANT:
        for (usize i = 0; i < ALEN(pat->u.pat_var.pats); i++)
            fs_binders_pat(pat->u.pat_var.pats[i], out);
        for (usize i = 0; i < ALEN(pat->u.pat_var.fpats); i++)
            fs_binders_pat(pat->u.pat_var.fpats[i], out);
        return;
    case ND_PAT_STRUCT:
        for (usize i = 0; i < ALEN(pat->u.pat_struct.fpats); i++)
            fs_binders_pat(pat->u.pat_struct.fpats[i], out);
        return;
    default:
        return;
    }
}

static void fs_binders_stmt(Node *st, Sym **out);
static void fs_binders_expr(Node *e, Sym **out);

static void fs_binders_expr(Node *e, Sym **out) {
    if (!e) return;
    switch (e->kind) {
    case ND_CLOSURE:
        for (usize i = 0; i < ALEN(e->u.fn.params); i++)
            APUSH(*out, e->u.fn.params[i].name);
        fs_binders_stmt(e->u.fn.body, out);
        return;
    case ND_BLOCK:
        fs_binders_stmt(e, out);
        return;
    case ND_IF:
        fs_binders_expr(e->u.if_.cond, out);
        fs_binders_expr(e->u.if_.then_blk, out);
        fs_binders_expr(e->u.if_.else_blk, out);
        return;
    case ND_MATCH:
        fs_binders_expr(e->u.match_.scrutinee, out);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            fs_binders_pat(a->u.arm.pat, out);
            fs_binders_expr(a->u.arm.guard, out);
            fs_binders_expr(a->u.arm.body, out);
        }
        return;
    default:
        return;
    }
}

static void fs_binders_stmt(Node *st, Sym **out) {
    if (!st) return;
    switch (st->kind) {
    case ND_LET:
        if (st->u.let_.name.id) APUSH(*out, st->u.let_.name);
        fs_binders_expr(st->u.let_.init, out);
        return;
    case ND_ASSIGN:
        fs_binders_expr(st->u.assign.lhs, out);
        fs_binders_expr(st->u.assign.rhs, out);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
    case ND_DEFER:
        fs_binders_expr(st->u.expr1, out);
        return;
    case ND_IF:
    case ND_MATCH:
        fs_binders_expr(st, out);
        return;
    case ND_WHILE:
    case ND_LOOP:
        fs_binders_expr(st->u.loop_.cond, out);
        fs_binders_stmt(st->u.loop_.body, out);
        return;
    case ND_FOR:
        if (st->u.for_.var.id) APUSH(*out, st->u.for_.var);
        fs_binders_expr(st->u.for_.iter, out);
        fs_binders_stmt(st->u.for_.body, out);
        return;
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            fs_binders_stmt(st->u.block.stmts[i], out);
        fs_binders_expr(st->u.block.tail, out);
        return;
    case ND_UNSAFE:
        fs_binders_stmt(st->u.expr1, out);
        return;
    default:
        return;
    }
}

// the mention walk: outside the two field forms every mention
// of a candidate name rejects it (reads through this table, so
// it also covers the let's OWN init — a self-mention is
// impossible, the name is not yet declared)
static void fs_mention_stmt(Node *st, FsCand *cands, usize nc);

static void fs_reject_path(Sym s, FsCand *cands, usize nc) {
    for (usize i = 0; i < nc; i++)
        if (cands[i].ok && sym_eq(cands[i].name, s))
            cands[i].ok = false;
}

// inside a closure every candidate mention rejects (a capture
// copies the reference; a temp has nothing to copy) — the field
// form inside a closure is a read of the CAPTURED copy, not of
// the frame-slotted binding
static int fs_closure_depth = 0;

// is this expr exactly `name.f` over a candidate?
static bool fs_field_of_cand(Node *e, FsCand *cands, usize nc) {
    if (!e || e->kind != ND_FIELD) return false;
    if (fs_closure_depth > 0) return false;
    Node *rv = e->u.field.recv;
    if (!rv || rv->kind != ND_PATH || ALEN(rv->u.path.segs) != 1)
        return false;
    for (usize i = 0; i < nc; i++)
        if (cands[i].ok && sym_eq(cands[i].name, rv->u.path.segs[0]))
            return true;
    return false;
}

static void fs_mention_val(Node *e, FsCand *cands, usize nc) {
    if (!e) return;
    // a value position: the candidate may only appear as `x.f`
    if (e->kind == ND_PATH && ALEN(e->u.path.segs) == 1) {
        fs_reject_path(e->u.path.segs[0], cands, nc);
        return;
    }
    if (fs_field_of_cand(e, cands, nc)) return;
    switch (e->kind) {
    case ND_BINARY:
        fs_mention_val(e->u.binary.l, cands, nc);
        fs_mention_val(e->u.binary.r, cands, nc);
        return;
    case ND_UNARY:
        fs_mention_val(e->u.unary.opnd, cands, nc);
        return;
    case ND_CALL:
        fs_mention_val(e->u.call.callee, cands, nc);
        for (usize i = 0; i < ALEN(e->u.call.args); i++)
            fs_mention_val(e->u.call.args[i], cands, nc);
        return;
    case ND_METHOD:
        fs_mention_val(e->u.method.recv, cands, nc);
        for (usize i = 0; i < ALEN(e->u.method.args); i++)
            fs_mention_val(e->u.method.args[i], cands, nc);
        return;
    case ND_FIELD:
        fs_mention_val(e->u.field.recv, cands, nc);
        return;
    case ND_INDEX:
        fs_mention_val(e->u.index.recv, cands, nc);
        fs_mention_val(e->u.index.idx, cands, nc);
        return;
    case ND_SLICE:
        fs_mention_val(e->u.range.recv, cands, nc);
        fs_mention_val(e->u.range.lo, cands, nc);
        fs_mention_val(e->u.range.hi, cands, nc);
        return;
    case ND_STRUCT_LIT:
    case ND_VARIANT:
        for (usize i = 0; i < ALEN(e->u.agg.fvals); i++)
            fs_mention_val(e->u.agg.fvals[i], cands, nc);
        return;
    case ND_MAKE:
        fs_mention_val(e->u.make.count, cands, nc);
        fs_mention_val(e->u.make.fill, cands, nc);
        return;
    case ND_SLICE_LIT:
        for (usize i = 0; i < ALEN(e->u.elems); i++)
            fs_mention_val(e->u.elems[i], cands, nc);
        return;
    case ND_WEAK_FROM:
    case ND_Q:
    case ND_PANIC:
    case ND_AS:
        fs_mention_val(e->u.expr1, cands, nc);
        return;
    case ND_CLOSURE:
        // a capture copies the reference — every mention inside
        // the body rejects (field forms included)
        fs_closure_depth++;
        fs_mention_stmt(e->u.fn.body, cands, nc);
        fs_closure_depth--;
        return;
    case ND_IF:
        fs_mention_val(e->u.if_.cond, cands, nc);
        if (e->u.if_.then_blk)
            fs_mention_stmt(e->u.if_.then_blk, cands, nc);
        if (e->u.if_.else_blk)
            fs_mention_val(e->u.if_.else_blk, cands, nc);
        return;
    case ND_MATCH:
        fs_mention_val(e->u.match_.scrutinee, cands, nc);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            fs_mention_val(a->u.arm.guard, cands, nc);
            // defect 86's law: a pattern BINDS — any candidate
            // name the arm's pattern binds is shadowed there
            if (a->u.arm.pat)
                for (usize k = 0; k < nc; k++)
                    if (cands[k].ok
                        && pat_binds_name(a->u.arm.pat, cands[k].name))
                        cands[k].ok = false;
            fs_mention_val(a->u.arm.body, cands, nc);
        }
        return;
    case ND_BLOCK:
        fs_mention_stmt(e, cands, nc);
        return;
    default:
        return;
    }
}

static void fs_mention_stmt(Node *st, FsCand *cands, usize nc) {
    if (!st) return;
    switch (st->kind) {
    case ND_LET:
        fs_mention_val(st->u.let_.init, cands, nc);
        return;
    case ND_ASSIGN: {
        Node *lhs = st->u.assign.lhs;
        // `x.f = v` / `x.f op= v` over a candidate is the store
        // form; any other target walks as a value
        if (!fs_field_of_cand(lhs, cands, nc))
            fs_mention_val(lhs, cands, nc);
        fs_mention_val(st->u.assign.rhs, cands, nc);
        return;
    }
    case ND_EXPR_STMT:
    case ND_RETURN:
    case ND_DEFER:
        fs_mention_val(st->u.expr1, cands, nc);
        return;
    case ND_IF:
    case ND_MATCH:
        fs_mention_val(st, cands, nc);
        return;
    case ND_WHILE:
        fs_mention_val(st->u.loop_.cond, cands, nc);
        fs_mention_stmt(st->u.loop_.body, cands, nc);
        return;
    case ND_LOOP:
        fs_mention_stmt(st->u.loop_.body, cands, nc);
        return;
    case ND_FOR:
        fs_mention_val(st->u.for_.iter, cands, nc);
        fs_mention_stmt(st->u.for_.body, cands, nc);
        return;
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            fs_mention_stmt(st->u.block.stmts[i], cands, nc);
        fs_mention_val(st->u.block.tail, cands, nc);
        return;
    case ND_UNSAFE:
        fs_mention_stmt(st->u.expr1, cands, nc);
        return;
    default:
        return;
    }
}

static void fs_collect_lets(Node *st, FsCand **out);
static void fs_collect_expr(Node *e, FsCand **out);

static void fs_collect_expr(Node *e, FsCand **out) {
    if (!e) return;
    switch (e->kind) {
    case ND_CLOSURE:
        return;   // a closure's own lets ride its own pass
    case ND_IF:
        fs_collect_expr(e->u.if_.cond, out);
        fs_collect_expr(e->u.if_.then_blk, out);
        fs_collect_expr(e->u.if_.else_blk, out);
        return;
    case ND_MATCH:
        fs_collect_expr(e->u.match_.scrutinee, out);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            fs_collect_expr(e->u.match_.arms[i]->u.arm.guard, out);
            fs_collect_expr(e->u.match_.arms[i]->u.arm.body, out);
        }
        return;
    case ND_BLOCK:
        fs_collect_lets(e, out);
        return;
    default:
        return;
    }
}

static void fs_collect_lets(Node *st, FsCand **out) {
    if (!st) return;
    switch (st->kind) {
    case ND_LET:
        fs_collect_expr(st->u.let_.init, out);
        if (st->u.let_.name.id && fs_scalar_struct_lit(st->u.let_.init)) {
            FsCand c = { st, st->u.let_.name, true };
            APUSH(*out, c);
        }
        return;
    case ND_ASSIGN:
        fs_collect_expr(st->u.assign.lhs, out);
        fs_collect_expr(st->u.assign.rhs, out);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
    case ND_DEFER:
        fs_collect_expr(st->u.expr1, out);
        return;
    case ND_IF:
    case ND_MATCH:
        fs_collect_expr(st, out);
        return;
    case ND_WHILE:
        fs_collect_expr(st->u.loop_.cond, out);
        fs_collect_lets(st->u.loop_.body, out);
        return;
    case ND_LOOP:
        fs_collect_lets(st->u.loop_.body, out);
        return;
    case ND_FOR:
        fs_collect_expr(st->u.for_.iter, out);
        fs_collect_lets(st->u.for_.body, out);
        return;
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            fs_collect_lets(st->u.block.stmts[i], out);
        fs_collect_expr(st->u.block.tail, out);
        return;
    case ND_UNSAFE:
        fs_collect_lets(st->u.expr1, out);
        return;
    default:
        return;
    }
}

// the pass itself: run at the fn-body funnel — every candidate
// whose name is declared once and whose every mention is a
// field op gets no_alloc
void wr3_frame_slot_pass(Node *body, Param *params, usize nparams) {
    FsCand *cands = NULL;
    Sym *binders = NULL;
    fs_collect_lets(body, &cands);
    if (!cands) return;
    for (usize i = 0; i < nparams; i++)
        APUSH(binders, params[i].name);
    fs_binders_stmt(body, &binders);
    for (usize i = 0; i < ALEN(cands); i++) {
        usize hits = 0;
        for (usize k = 0; k < ALEN(binders); k++)
            if (sym_eq(binders[k], cands[i].name)) hits++;
        if (hits != 1) cands[i].ok = false;   // declared-once law
    }
    fs_mention_stmt(body, cands, ALEN(cands));
    for (usize i = 0; i < ALEN(cands); i++)
        if (cands[i].ok) cands[i].let_stmt->no_alloc = true;
}

// ---- W.R5 cut 3: the signed idiom's sign proof --------------------------------------
//
// `while i < len(s) as i32` with a signed counter: the guard alone
// proves nothing (a negative i slips it), but i >= 0 is an
// inductive property of the binding — a non-negative literal at
// the let, preserved by every write. Integers WRAP (two's
// complement, spec), so preservation must hold per write shape AND
// per multiplicity: the guard pins i <= MAX-1 before each
// iteration, so ONE `+1` per iteration cannot wrap; a write inside
// a nested loop has unbounded multiplicity, and a deferred write
// runs at scope exits between iterations — both refuse. The range
// side is modular: len(s) as <W-bit signed> >= 0 implies
// i < (len mod 2^W) <= len, so i >= 0 at the access is in range
// for every signed width. The anchor is the nearest preceding let
// of i in the SAME block (a shadow between it and the while
// re-anchors there); writes between anchor and while may only
// reset to non-negative literals (no accumulation, nothing to
// wrap). Writes are tracked BY NAME: closures capture by value
// (their writes cannot touch the binding) and are never descended
// into; name confusion only ever adds phantom writes — refusing
// proofs, never forging them.

static bool nonneg_int_lit(Node *e) {
    return e && e->kind == ND_INT
           && e->u.lit.ival <= 0x7fffffffffffffffULL;
}

// scan modes: PRE = the anchor-to-while region (writes may only
// reset to a non-negative literal); BODY = the loop body (at most
// one `+1`, and never from inside a nested loop); DEFER = a
// deferred body (its writes run at scope exits — any write or
// binding of the name refuses)
enum { WR5_PRE = 0, WR5_BODY = 1, WR5_DEFER = 2 };

static void sign_scan_stmt(Node *st, Sym ivar, int mode,
                           bool in_nested_loop, bool *bad, u32 *budget);

static void sign_scan_expr(Node *e, Sym ivar, int mode,
                           bool in_nested_loop, bool *bad, u32 *budget) {
    // assignments are statements; only statement-bearing shapes
    // walk (closures are skipped — captures are by value)
    if (!e) return;
    switch (e->kind) {
    case ND_IF:
        sign_scan_expr(e->u.if_.cond, ivar, mode, in_nested_loop,
                       bad, budget);
        sign_scan_stmt(e->u.if_.then_blk, ivar, mode, in_nested_loop,
                       bad, budget);
        if (e->u.if_.else_blk)
            sign_scan_stmt(e->u.if_.else_blk, ivar, mode, in_nested_loop,
                           bad, budget);
        return;
    case ND_MATCH:
        if (e->u.match_.scrutinee)
            sign_scan_expr(e->u.match_.scrutinee, ivar, mode,
                           in_nested_loop, bad, budget);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            // defect 86: the arm pattern binds the tracked name —
            // the binding is shadowed inside, refuse the induction
            if (a->u.arm.pat && pat_binds_name(a->u.arm.pat, ivar))
                *bad = true;
            if (a->u.arm.guard)
                sign_scan_expr(a->u.arm.guard, ivar, mode, in_nested_loop,
                               bad, budget);
            if (a->u.arm.body)
                sign_scan_stmt(a->u.arm.body, ivar, mode, in_nested_loop,
                               bad, budget);
        }
        return;
    case ND_BLOCK:
        sign_scan_stmt(e, ivar, mode, in_nested_loop, bad, budget);
        return;
    default:
        return;
    }
}

static void sign_scan_stmt(Node *st, Sym ivar, int mode,
                           bool in_nested_loop, bool *bad, u32 *budget) {
    if (!st || *bad) return;
    switch (st->kind) {
    case ND_BLOCK: {
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            sign_scan_stmt(st->u.block.stmts[i], ivar, mode,
                           in_nested_loop, bad, budget);
        if (st->u.block.tail)
            sign_scan_expr(st->u.block.tail, ivar, mode, in_nested_loop,
                           bad, budget);
        return;
    }
    case ND_LET:
        // any let of the name re-binds it — the tracked binding's
        // writes are no longer nameable; refuse
        if (sym_eq(st->u.let_.name, ivar)) *bad = true;
        sign_scan_expr(st->u.let_.init, ivar, mode, in_nested_loop,
                       bad, budget);
        return;
    case ND_ASSIGN: {
        Node *lhs = st->u.assign.lhs;
        Node *rhs = st->u.assign.rhs;
        sign_scan_expr(rhs, ivar, mode, in_nested_loop, bad, budget);
        if (lhs && lhs->kind == ND_PATH && ALEN(lhs->u.path.segs) == 1
            && sym_eq(lhs->u.path.segs[0], ivar)) {
            if (mode == WR5_DEFER) {
                *bad = true;   // deferred writes run between iterations
            } else if (mode == WR5_PRE) {
                if (!st->u.assign.plain || !nonneg_int_lit(rhs))
                    *bad = true;
            } else {
                if (in_nested_loop) {
                    *bad = true;   // unbounded multiplicity
                } else {
                    bool ok = false;
                    if (st->u.assign.plain && rhs
                        && rhs->kind == ND_BINARY
                        && rhs->u.binary.op == OP_ADD) {
                        Node *a = rhs->u.binary.l, *b2 = rhs->u.binary.r;
                        if (a && b2) {
                            if (a->kind == ND_PATH
                                && ALEN(a->u.path.segs) == 1
                                && sym_eq(a->u.path.segs[0], ivar)
                                && b2->kind == ND_INT
                                && b2->u.lit.ival == 1)
                                ok = true;
                            if (b2->kind == ND_PATH
                                && ALEN(b2->u.path.segs) == 1
                                && sym_eq(b2->u.path.segs[0], ivar)
                                && a->kind == ND_INT
                                && a->u.lit.ival == 1)
                                ok = true;
                        }
                    }
                    if (!st->u.assign.plain && st->u.assign.op == OP_ADD
                        && rhs && rhs->kind == ND_INT
                        && rhs->u.lit.ival == 1)
                        ok = true;
                    if (!ok || ++*budget > 1) *bad = true;
                }
            }
        }
        return;
    }
    case ND_DEFER:
        // runs at a scope exit — inside the body that is between
        // iterations; write timing is scope-dependent, so any
        // write/binding inside refuses
        if (st->u.expr1)
            sign_scan_stmt(st->u.expr1, ivar, WR5_DEFER, in_nested_loop,
                           bad, budget);
        return;
    case ND_WHILE:
        if (st->u.loop_.cond)
            sign_scan_expr(st->u.loop_.cond, ivar, mode, true, bad,
                           budget);
        sign_scan_stmt(st->u.loop_.body, ivar, mode, true, bad, budget);
        return;
    case ND_LOOP:
        sign_scan_stmt(st->u.loop_.body, ivar, mode, true, bad, budget);
        return;
    case ND_FOR:
        if (st->u.for_.iter)
            sign_scan_expr(st->u.for_.iter, ivar, mode, true, bad,
                           budget);
        if (st->u.for_.body)
            sign_scan_stmt(st->u.for_.body, ivar, mode, true, bad,
                           budget);
        return;
    case ND_IF:
    case ND_MATCH:
        sign_scan_expr(st, ivar, mode, in_nested_loop, bad, budget);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
        sign_scan_expr(st->u.expr1, ivar, mode, in_nested_loop, bad,
                       budget);
        return;
    case ND_UNSAFE:
        if (st->u.expr1)
            sign_scan_stmt(st->u.expr1, ivar, mode, in_nested_loop, bad,
                           budget);
        return;
    default:
        return;
    }
}

// `while i < n` with both single-segment paths: a snapshot pair
// candidate — the caller resolves n to its let (the init must be
// the builtin len over the base binding). n's usize (len's
// return) forces i to usize by the same-type law — non-negative
// by TYPE, so no sign induction rides this form.
static bool snapshot_pair_of(Node *cond, GuardPair *out) {
    if (cond->kind != ND_BINARY || cond->u.binary.op != OP_LT)
        return false;
    Node *li = cond->u.binary.l, *le = cond->u.binary.r;
    if (li->kind != ND_PATH || ALEN(li->u.path.segs) != 1)
        return false;
    if (le->kind != ND_PATH || ALEN(le->u.path.segs) != 1)
        return false;
    Sem *ns = sem_of(le);
    if (!ns || !ns->ty || ns->ty->kind != TY_USIZE) return false;
    out->ivar = li->u.path.segs[0];
    out->snap = le->u.path.segs[0];
    out->signed_form = false;
    out->base.id = 0;   // the caller fills it from the let's init
    // W.R19 C1: the counter's resolved binding for the identity
    // mark walk (the sems exist — the snapshot pass runs post-check)
    Sem *is = sem_of(li);
    out->iloc = is && is->local ? is->loc : NULL;
    return true;
}

// W.R5 cut 4: the snapshot's pre-region — nothing between the
// snapshot let and the while may rebind the measured binding or
// shadow the snapshot name (the snapshot is frozen; an access is
// only proved against the binding it measured). Content writes
// (`s[i] = x`) and field writes never rebind a local — slices
// are fixed-length values. Defers are conservatively included
// (their write timing is scope-dependent). Closures capture by
// value and are never descended into.
static void snap_scan_stmt(Node *st, Sym base, Sym snap, bool *bad);

static void snap_scan_expr(Node *e, Sym base, Sym snap, bool *bad) {
    if (!e) return;
    switch (e->kind) {
    case ND_IF:
        snap_scan_expr(e->u.if_.cond, base, snap, bad);
        snap_scan_stmt(e->u.if_.then_blk, base, snap, bad);
        if (e->u.if_.else_blk)
            snap_scan_stmt(e->u.if_.else_blk, base, snap, bad);
        return;
    case ND_MATCH:
        if (e->u.match_.scrutinee)
            snap_scan_expr(e->u.match_.scrutinee, base, snap, bad);
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++) {
            Node *a = e->u.match_.arms[i];
            // defect 86: the arm pattern binds the measured binding
            // or the snapshot name — shadowed inside, refuse
            if (a->u.arm.pat
                && (pat_binds_name(a->u.arm.pat, base)
                    || pat_binds_name(a->u.arm.pat, snap)))
                *bad = true;
            if (a->u.arm.guard)
                snap_scan_expr(a->u.arm.guard, base, snap, bad);
            if (a->u.arm.body)
                snap_scan_stmt(a->u.arm.body, base, snap, bad);
        }
        return;
    case ND_BLOCK:
        snap_scan_stmt(e, base, snap, bad);
        return;
    default:
        return;
    }
}

static void snap_scan_stmt(Node *st, Sym base, Sym snap, bool *bad) {
    if (!st || *bad) return;
    switch (st->kind) {
    case ND_BLOCK: {
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            snap_scan_stmt(st->u.block.stmts[i], base, snap, bad);
        if (st->u.block.tail)
            snap_scan_expr(st->u.block.tail, base, snap, bad);
        return;
    }
    case ND_LET:
        if (sym_eq(st->u.let_.name, base) || sym_eq(st->u.let_.name, snap))
            *bad = true;
        snap_scan_expr(st->u.let_.init, base, snap, bad);
        return;
    case ND_ASSIGN: {
        Node *lhs = st->u.assign.lhs;
        snap_scan_expr(st->u.assign.rhs, base, snap, bad);
        if (lhs && lhs->kind == ND_PATH && ALEN(lhs->u.path.segs) == 1
            && (sym_eq(lhs->u.path.segs[0], base)
                || sym_eq(lhs->u.path.segs[0], snap)))
            *bad = true;
        return;
    }
    case ND_DEFER:
        // conservative: a deferred rebind's timing is scope-
        // dependent, and refusing is always sound
        if (st->u.expr1)
            snap_scan_stmt(st->u.expr1, base, snap, bad);
        return;
    case ND_WHILE:
        if (st->u.loop_.cond)
            snap_scan_expr(st->u.loop_.cond, base, snap, bad);
        snap_scan_stmt(st->u.loop_.body, base, snap, bad);
        return;
    case ND_LOOP:
        snap_scan_stmt(st->u.loop_.body, base, snap, bad);
        return;
    case ND_FOR:
        if (st->u.for_.iter)
            snap_scan_expr(st->u.for_.iter, base, snap, bad);
        if (st->u.for_.body)
            snap_scan_stmt(st->u.for_.body, base, snap, bad);
        return;
    case ND_IF:
    case ND_MATCH:
        snap_scan_expr(st, base, snap, bad);
        return;
    case ND_EXPR_STMT:
    case ND_RETURN:
        snap_scan_expr(st->u.expr1, base, snap, bad);
        return;
    case ND_UNSAFE:
        if (st->u.expr1)
            snap_scan_stmt(st->u.expr1, base, snap, bad);
        return;
    default:
        return;
    }
}

// runs after the block's statements are checked (the flags it
// sets live until emission); only the block's OWN top-level
// whiles — deeper blocks run their own pass at their own check.
// W.R5 cut 3: the signed idiom (the sign induction). W.R5 cut 4:
// the snapshot form (`let n = len(s); ... while i < n` proves
// exactly what the call form proves when nothing between the
// snapshot and the while rebinds the measured binding). W.R5
// cut 5: the if-guard form — the sign source generalizes to ANY
// lhs-signed strict `<` while guard (the method form included:
// entering the body pins i <= MAX-1 regardless of the rhs), and
// the validated induction then proves every nested `if i <
// len(t) as <signed>` on that ivar; the usize call form needs
// no induction at all (the type is the proof) and proves at
// every block's own top-level ifs.
void wr5_signed_block_pass(Node *b) {
    if (!b || b->kind != ND_BLOCK) return;
    usize n = ALEN(b->u.block.stmts);
    for (usize w = 0; w < n; w++) {
        Node *st = b->u.block.stmts[w];
        if (st && st->kind == ND_WHILE) {
            GuardPair gp;
            Sym iv;
            bool len_signed = st->u.loop_.cond
                && guard_pair_of(st->u.loop_.cond, &gp) && gp.signed_form;
            bool lhs_signed = !len_signed
                && guard_lhs_signed(st->u.loop_.cond, &iv);
            if (len_signed || lhs_signed) {
                // the anchor: the nearest preceding let of the
                // tracked ivar in this block (usize throughout —
                // the backward walk rides the k-- > 0 idiom; a
                // plain signed index drags ssize_t in, which
                // strict-C11 musl does not define in AST-only
                // translation units — the 0.2.2 cross-build catch)
                Sym ivar = len_signed ? gp.ivar : iv;
                usize a = 0;
                bool anchored = false;
                for (usize k = w; k-- > 0; ) {
                    Node *p = b->u.block.stmts[k];
                    if (p && p->kind == ND_LET
                        && sym_eq(p->u.let_.name, ivar)) {
                        a = k;
                        anchored = true;
                        break;
                    }
                }
                if (!anchored
                    || !nonneg_int_lit(b->u.block.stmts[a]->u.let_.init))
                    continue;
                bool bad = false;
                u32 budget = 0;
                for (usize k = a + 1; k < w; k++)
                    sign_scan_stmt(b->u.block.stmts[k], ivar, WR5_PRE, false,
                                   &bad, &budget);
                if (st->u.loop_.body)
                    sign_scan_stmt(st->u.loop_.body, ivar, WR5_BODY, false,
                                   &bad, &budget);
                if (bad) continue;
                if (len_signed && st->u.loop_.body) {
                    // cut 3: the guard's own len form proves the
                    // body's accesses of s[i]
                    Sym *written = NULL;
                    mark_guarded_stmts(st->u.loop_.body, &gp, 1, &written);
                }
                // cut 5: the induction proves every nested if-guard
                // on the tracked ivar (i >= 0 at every body point)
                wr5_mark_if_guards_stmt(st->u.loop_.body, ivar);
                continue;
            }
            // the snapshot form: resolve n to its let
            GuardPair sp;
            if (!snapshot_pair_of(st->u.loop_.cond, &sp)) continue;
            usize ln = 0;
            bool lfound = false;
            for (usize k = w; k-- > 0; ) {
                Node *p = b->u.block.stmts[k];
                if (p && p->kind == ND_LET
                    && sym_eq(p->u.let_.name, sp.snap)) {
                    ln = k;
                    lfound = true;
                    break;
                }
            }
            if (!lfound || b->u.block.stmts[ln]->u.let_.is_mut) continue;
            if (!st->u.loop_.body) continue;
            if (!len_call_base(b->u.block.stmts[ln]->u.let_.init, &sp.base))
                continue;
            bool bad = false;
            for (usize k = ln + 1; k < w; k++)
                snap_scan_stmt(b->u.block.stmts[k], sp.base, sp.snap, &bad);
            if (bad) continue;
            Sym *written = NULL;
            mark_guarded_stmts(st->u.loop_.body, &sp, 1, &written);
            continue;
        }
        // cut 5, the direct form: a top-level if whose first
        // conjunct is the usize len call form proves without any
        // induction — the same-type law makes i's type the sign
        // proof (the signed cast form proves only under a
        // validated induction, never here)
        if (st && st->kind == ND_IF)
            wr5_mark_one_if(st, SYM_NONE);
    }
}

// ---- W.0.2.4a: contextual integer inference for bare-literal lets --------------
//
// A `let` whose initializer is a bare integer literal (optionally
// negated, no suffix, no annotation) starts OPEN. At a DEMAND
// SITE — a bin operator about to refuse same-type, an index about
// to refuse the width, an assignment about to refuse — when one
// side is exactly the open binding's path and the other side's
// type is an integer, the binding FREEZES to that type in place:
// the local retypes, this one refusal is swallowed, and checking
// continues (every later site sees the frozen width). The freeze
// is blocked when the binding was MENTIONED between its let and
// the demanding statement (an earlier site already typed at the
// default width — retyping now would emit the binding at two
// widths); a blocked freeze leaves today's ordinary error. A
// negated literal demands no unsigned width (11c law 3's text);
// the literal must FIT the frozen width (the annotated-let law's
// own text, never a silent wrap). No probes, no re-check — the
// demand site has everything typed already.

bool oin_open_init(Node *init, bool *neg) {
    *neg = false;
    if (!init) return false;
    if (init->kind == ND_UNARY && init->u.unary.op == UN_NEG) {
        *neg = true;
        init = init->u.unary.opnd;
    }
    return init->kind == ND_INT && !init->u.lit.isuff.id;
}

static bool oin_int_ty(Ty *t) {
    return t && !ty_is_err(t) && (t->kind == TY_I8 || t->kind == TY_I16
        || t->kind == TY_I32 || t->kind == TY_I64 || t->kind == TY_U8
        || t->kind == TY_U16 || t->kind == TY_U32 || t->kind == TY_U64
        || t->kind == TY_USIZE);
}

static bool oin_unsigned(Ty *t) {
    return t->kind == TY_U8 || t->kind == TY_U16 || t->kind == TY_U32
           || t->kind == TY_U64 || t->kind == TY_USIZE;
}

// the literal's value fits the width (the fit rule rides the
// frozen type)
static bool oin_fits(u64 v, Ty *t) {
    switch (t->kind) {
    case TY_I8:   return v <= 127;
    case TY_I16:  return v <= 32767;
    case TY_I32:  return v <= 2147483647u;
    case TY_I64:  return v <= 9223372036854775807ull;
    case TY_U8:   return v <= 255;
    case TY_U16:  return v <= 65535;
    case TY_U32:  return v <= 4294967295u;
    case TY_U64: case TY_USIZE: return true;
    default: return false;
    }
}

// does the expr mention the name anywhere (the blocked-freeze
// scan: a prior statement already typed the binding). excl is
// 11a-r2's nested-demand form: the ONE child subtree that leads
// to the demand site itself (skipped — its own frame's indices
// carry its prior statements)
static bool oin_stmt_mentions_ex(Node *st, Sym name, Node *excl);

static bool oin_mentions_ex(Node *e, Sym name, Node *excl) {
    if (!e || e == excl) return false;
    if (e->kind == ND_PATH && ALEN(e->u.path.segs) == 1
        && sym_eq(e->u.path.segs[0], name))
        return true;
    switch (e->kind) {
    case ND_BINARY:
        return oin_mentions_ex(e->u.binary.l, name, excl)
               || oin_mentions_ex(e->u.binary.r, name, excl);
    case ND_UNARY:
        return oin_mentions_ex(e->u.unary.opnd, name, excl);
    case ND_AS:
        return oin_mentions_ex(e->u.as_.expr, name, excl);
    case ND_FIELD:
        return oin_mentions_ex(e->u.field.recv, name, excl);
    case ND_INDEX:
        return oin_mentions_ex(e->u.index.recv, name, excl)
               || oin_mentions_ex(e->u.index.idx, name, excl);
    case ND_SLICE:
        return oin_mentions_ex(e->u.range.recv, name, excl)
               || oin_mentions_ex(e->u.range.lo, name, excl)
               || oin_mentions_ex(e->u.range.hi, name, excl);
    case ND_CALL:
        if (oin_mentions_ex(e->u.call.callee, name, excl)) return true;
        for (usize i = 0; i < ALEN(e->u.call.args); i++)
            if (oin_mentions_ex(e->u.call.args[i], name, excl)) return true;
        return false;
    case ND_METHOD:
        if (oin_mentions_ex(e->u.method.recv, name, excl)) return true;
        for (usize i = 0; i < ALEN(e->u.method.args); i++)
            if (oin_mentions_ex(e->u.method.args[i], name, excl)) return true;
        return false;
    case ND_STRUCT_LIT: case ND_VARIANT:
        for (usize i = 0; i < ALEN(e->u.agg.fvals); i++)
            if (oin_mentions_ex(e->u.agg.fvals[i], name, excl)) return true;
        return false;
    case ND_SLICE_LIT: case ND_TUPLE:
        for (usize i = 0; i < ALEN(e->u.elems); i++)
            if (oin_mentions_ex(e->u.elems[i], name, excl)) return true;
        return false;
    case ND_ARRAY_REP:
        return oin_mentions_ex(e->u.arep.val, name, excl);
    case ND_IF:
        return oin_mentions_ex(e->u.if_.cond, name, excl)
               || oin_stmt_mentions_ex(e->u.if_.then_blk, name, excl)
               || oin_stmt_mentions_ex(e->u.if_.else_blk, name, excl);
    // the value-position compound forms (a block, a match, a
    // loop) and closures: 11a-r2's review closed the walker's
    // gaps here — a mention under any of them already typed the
    // binding at the default width, so the freeze must not fire
    // (a closure's capture copies at one width; its body's reads
    // pin it)
    case ND_BLOCK: {
        for (usize i = 0; i < ALEN(e->u.block.stmts); i++)
            if (oin_stmt_mentions_ex(e->u.block.stmts[i], name, excl))
                return true;
        return oin_mentions_ex(e->u.block.tail, name, excl);
    }
    case ND_MATCH:
        if (oin_mentions_ex(e->u.match_.scrutinee, name, excl)) return true;
        for (usize i = 0; i < ALEN(e->u.match_.arms); i++)
            if (oin_stmt_mentions_ex(e->u.match_.arms[i], name, excl))
                return true;
        return false;
    case ND_WHILE: case ND_LOOP:
        return oin_mentions_ex(e->u.loop_.cond, name, excl)
               || oin_stmt_mentions_ex(e->u.loop_.body, name, excl);
    case ND_CLOSURE:
        return oin_stmt_mentions_ex(e->u.fn.body, name, excl);
    default:
        return false;
    }
}

static bool oin_stmt_mentions_ex(Node *st, Sym name, Node *excl) {
    if (!st || st == excl) return false;
    switch (st->kind) {
    case ND_LET:
        if (st->u.let_.name.id && sym_eq(st->u.let_.name, name))
            return true;   // the rebind itself ends openness
        return oin_mentions_ex(st->u.let_.init, name, excl)
               || (st->u.let_.pat
                   && oin_mentions_ex((Node *)st->u.let_.pat, name, excl));
    case ND_ASSIGN:
        return oin_mentions_ex(st->u.assign.lhs, name, excl)
               || oin_mentions_ex(st->u.assign.rhs, name, excl);
    case ND_EXPR_STMT: case ND_RETURN: case ND_DEFER: case ND_Q:
    case ND_PANIC:
        return oin_mentions_ex(st->u.expr1, name, excl);
    case ND_IF:
        return oin_mentions_ex(st->u.if_.cond, name, excl)
               || oin_stmt_mentions_ex(st->u.if_.then_blk, name, excl)
               || oin_stmt_mentions_ex(st->u.if_.else_blk, name, excl);
    case ND_WHILE: case ND_LOOP:
        return oin_mentions_ex(st->u.loop_.cond, name, excl)
               || oin_stmt_mentions_ex(st->u.loop_.body, name, excl);
    case ND_FOR:
        if (st->u.for_.var.id && sym_eq(st->u.for_.var, name))
            return true;   // the loop var shadows
        return oin_mentions_ex(st->u.for_.iter, name, excl)
               || oin_mentions_ex(st->u.for_.hi, name, excl)
               || oin_stmt_mentions_ex(st->u.for_.body, name, excl);
    case ND_MATCH:
        if (oin_mentions_ex(st->u.match_.scrutinee, name, excl)) return true;
        for (usize i = 0; i < ALEN(st->u.match_.arms); i++)
            if (oin_stmt_mentions_ex(st->u.match_.arms[i], name, excl))
                return true;
        return false;
    case ND_ARM:
        return oin_mentions_ex(st->u.arm.guard, name, excl)
               || oin_stmt_mentions_ex(st->u.arm.body, name, excl);
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(st->u.block.stmts); i++)
            if (oin_stmt_mentions_ex(st->u.block.stmts[i], name, excl))
                return true;
        return oin_mentions_ex(st->u.block.tail, name, excl);
    case ND_UNSAFE:
        return oin_stmt_mentions_ex(st->u.expr1, name, excl);
    case ND_CLOSURE:
        return oin_stmt_mentions_ex(st->u.fn.body, name, excl);
    default:
        return false;
    }
}

static bool oin_stmt_mentions(Node *st, Sym name) {
    return oin_stmt_mentions_ex(st, name, NULL);
}

// try the freeze at a demand site: e is the operand whose side is
// the open binding, want is the demanded integer type. 0 = frozen
// (the caller swallows its refusal and re-checks); 1 = blocked
// (the ordinary refusal stands); 2 = REFUSED (the negated/fit law
// already spoke — the caller suppresses its own mismatch text so
// both compilers show exactly the one refusal)
#define OIN_FROZEN 0
#define OIN_BLOCKED 1
#define OIN_REFUSED 2

int oin_try_freeze2(Ck *c, Node *e, Ty *want) {
    if (c->oin_depth == 0 || !oin_int_ty(want)) return OIN_BLOCKED;
    if (c->in_oin) return OIN_BLOCKED;
    if (!e || e->kind != ND_PATH || ALEN(e->u.path.segs) != 1)
        return OIN_BLOCKED;
    Sem *r = sem_of(e);
    if (!r || !r->local || !r->loc || !r->loc->open_lit || !r->loc->let)
        return OIN_BLOCKED;
    Local *loc = r->loc;
    Node *let = loc->let;
    // the current statement must live in a frame of the chain —
    // cur_blk_i == cur_blk_n is the TAIL position (one past the
    // last statement; a unit body's trailing while rides it; a
    // zero-statement block's tail rides an empty stmts array —
    // cur_blk NULL with a frame on the chain is that legal seat)
    if (c->oin_depth == 0 || c->cur_blk_i > c->cur_blk_n) return OIN_BLOCKED;
    // 11a-r2's nested-demand reach: the let may sit in ANY frame
    // of the chain (the top first — the same-block case); the
    // prior-mention scan then covers every frame between
    usize top = c->oin_depth;
    usize let_frame = top, let_idx = 0;
    bool found = false;
    for (usize f = top; f-- > 0; ) {
        for (usize i = 0; i < c->oin_chain[f].n; i++)
            if (c->oin_chain[f].stmts[i] == let) {
                let_frame = f;
                let_idx = i;
                found = true;
                break;
            }
        if (found) break;
    }
    if (!found || let_idx > c->oin_chain[let_frame].i) return OIN_BLOCKED;
    // a PRIOR mention blocks the freeze (that site already typed
    // the binding at the default width) — the current statement
    // is the demand site itself and always mentions the name.
    // Through the chain: each frame's statements before the one
    // whose nested block descends, plus that statement's own
    // pre-parts (the while's cond, the if's earlier arms) with
    // the demand's own child subtree excluded
    for (usize f = let_frame; f < top; f++) {
        OinFrame *fr = &c->oin_chain[f];
        usize start = (f == let_frame) ? let_idx + 1 : 0;
        for (usize k = start; k < fr->i; k++)
            if (oin_stmt_mentions(fr->stmts[k], loc->name))
                return OIN_BLOCKED;
        if (f + 1 < top) {
            if (fr->i < fr->n) {
                if (oin_stmt_mentions_ex(fr->stmts[fr->i], loc->name,
                                         c->oin_chain[f + 1].blk))
                    return OIN_BLOCKED;
            } else if (fr->blk->u.block.tail
                       && oin_mentions_ex(fr->blk->u.block.tail,
                                          loc->name,
                                          c->oin_chain[f + 1].blk)) {
                // the frame sits one past its last statement: the
                // child frame hangs from the TAIL EXPRESSION, and
                // the tail's own pre-parts — everything but the
                // child — are the scan (a statement fetch at
                // i == n would walk off the array)
                return OIN_BLOCKED;
            }
        }
    }
    bool neg = false;
    if (!oin_open_init(let->u.let_.init, &neg)) return OIN_BLOCKED;
    if (neg && oin_unsigned(want)) {
        diag_err(let->span, "a negated literal cannot be '%s'",
                 ty_fmt(want));
        return OIN_REFUSED;
    }
    u64 iv = let->u.let_.init->kind == ND_INT
             ? let->u.let_.init->u.lit.ival
             : let->u.let_.init->u.unary.opnd->u.lit.ival;
    if (!oin_fits(iv, want)) {
        diag_err(let->span, "integer literal %llu does not fit '%s'",
                 (unsigned long long)iv, ty_fmt(want));
        return OIN_REFUSED;
    }
    // freeze: the local, the let's own sem, and the operand's sem
    loc->ty = want;
    loc->open_lit = false;
    sem_of(let)->ty = want;
    sem_of(e)->ty = want;
    return OIN_FROZEN;
}

// the demand-site entry for the bin operator's same-type law:
// check both directions (an open binding on either side adopts
// the other's integer type). Same tri-state as oin_try_freeze2
int oin_bin_freeze2(Ck *c, Node *l, Node *r, Ty *lt, Ty *rt) {
    int a = oin_try_freeze2(c, l, rt);
    if (a != OIN_BLOCKED) return a;
    return oin_try_freeze2(c, r, lt);
}

// the compatibility bool forms
bool oin_try_freeze(Ck *c, Node *e, Ty *want) {
    return oin_try_freeze2(c, e, want) == OIN_FROZEN;
}

bool oin_bin_freeze(Ck *c, Node *l, Node *r, Ty *lt, Ty *rt) {
    return oin_bin_freeze2(c, l, r, lt, rt) == OIN_FROZEN;
}

