// emit_spawn.c — the thread-spawn pre-pass cut from emit_stmt.c
// at a pure seam (session 164's size-law repayment): the §27-6
// walk that asks whether a fn's body calls thread_spawn (the
// spawn import pre-pass — the anchor name matches the prelude's;
// the checker resolved every callee, so the name alone cannot
// alias a user fn). Bodies moved VERBATIM; fn_uses_thread_spawn
// went pub at the cut (emit_stmt's program walk calls it).

#include "check_i.h"

// W.0.2.3h h4 (§27-6): does this fn's body call thread_spawn?
// The spawn import pre-pass walks every emitted fn's tree (the
// anchor name matches the prelude's; the checker resolved every
// callee, so the name alone cannot alias a user fn — a user fn
// with this name would have shadowed... no: the prelude's status
// law refuses the shadow, so the name IS the anchor)
static bool spawn_walk_expr(Node *n);

static bool spawn_walk_stmt(Node *n) {
    if (!n) return false;
    switch (n->kind) {
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            if (spawn_walk_stmt(n->u.block.stmts[i])) return true;
        return spawn_walk_expr(n->u.block.tail);
    case ND_LET: return spawn_walk_expr(n->u.let_.init);
    case ND_ASSIGN:
        if (n->u.assign.lhs)
            switch (n->u.assign.lhs->kind) {
            case ND_INDEX:
                if (spawn_walk_expr(n->u.assign.lhs->u.index.recv))
                    return true;
                if (spawn_walk_expr(n->u.assign.lhs->u.index.idx))
                    return true;
                break;
            case ND_FIELD:
                if (spawn_walk_expr(n->u.assign.lhs->u.field.recv))
                    return true;
                break;
            default: break;
            }
        return spawn_walk_expr(n->u.assign.rhs);
    case ND_EXPR_STMT: case ND_RETURN: case ND_DEFER:
        return spawn_walk_expr(n->u.expr1);
    case ND_IF: {
        // the comptime-dead branch never emits: no import rides it
        Sem *cs = sem_of(n);
        if (cs && cs->comptime_live == 1)
            return spawn_walk_stmt(n->u.if_.then_blk);
        if (cs && cs->comptime_live == -1)
            return n->u.if_.else_blk
                   ? spawn_walk_stmt(n->u.if_.else_blk) : false;
        return spawn_walk_expr(n->u.if_.cond)
               || spawn_walk_stmt(n->u.if_.then_blk)
               || spawn_walk_stmt(n->u.if_.else_blk);
    }
    case ND_WHILE: case ND_LOOP:
        return spawn_walk_expr(n->u.loop_.cond)
               || spawn_walk_stmt(n->u.loop_.body);
    case ND_MATCH:
        if (spawn_walk_expr(n->u.match_.scrutinee)) return true;
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            if (spawn_walk_expr(n->u.match_.arms[i]->u.arm.guard))
                return true;
            if (spawn_walk_stmt(n->u.match_.arms[i]->u.arm.body))
                return true;
        }
        return false;
    default: return spawn_walk_expr(n);
    }
}

static bool spawn_walk_expr(Node *n) {
    if (!n) return false;
    switch (n->kind) {
    case ND_CALL: {
        Node *c = n->u.call.callee;
        if (c && c->kind == ND_PATH && ALEN(c->u.path.segs) == 1
            && sym_eq(c->u.path.segs[0], intern("thread_spawn")))
            return true;
        if (c && c->kind == ND_PATH) {
            Sem *cs = sem_of(c);
            if (cs && cs->fn
                && sym_eq(cs->fn->u.fn.name, intern("thread_spawn")))
                return true;
        } else if (spawn_walk_expr(c)) return true;
        for (usize i = 0; i < ALEN(n->u.call.args); i++)
            if (spawn_walk_expr(n->u.call.args[i])) return true;
        return false;
    }
    case ND_METHOD:
        if (spawn_walk_expr(n->u.method.recv)) return true;
        for (usize i = 0; i < ALEN(n->u.method.args); i++)
            if (spawn_walk_expr(n->u.method.args[i])) return true;
        return false;
    case ND_CLOSURE: return spawn_walk_stmt(n->u.fn.body);
    case ND_BINARY:
        return spawn_walk_expr(n->u.binary.l)
               || spawn_walk_expr(n->u.binary.r);
    case ND_UNARY: return spawn_walk_expr(n->u.unary.opnd);
    case ND_FIELD: return spawn_walk_expr(n->u.field.recv);
    case ND_INDEX:
        return spawn_walk_expr(n->u.index.recv)
               || spawn_walk_expr(n->u.index.idx);
    case ND_SLICE:
        return spawn_walk_expr(n->u.range.recv)
               || spawn_walk_expr(n->u.range.lo)
               || spawn_walk_expr(n->u.range.hi);
    case ND_SLICE_LIT:
        for (usize i = 0; i < ALEN(n->u.elems); i++)
            if (spawn_walk_expr(n->u.elems[i])) return true;
        return false;
    case ND_STRUCT_LIT:
        for (usize i = 0; i < ALEN(n->u.agg.fvals); i++)
            if (spawn_walk_expr(n->u.agg.fvals[i])) return true;
        return false;
    case ND_MAKE:
        if (spawn_walk_expr(n->u.make.count)) return true;
        if (n->u.make.fill) return spawn_walk_expr(n->u.make.fill);
        return false;
    case ND_Q: case ND_AS: case ND_PANIC:
        if (spawn_walk_expr(n->u.expr1)) return true;
        return n->kind == ND_AS ? spawn_walk_expr(n->u.as_.expr) : false;
    default: return false;
    }
}

bool fn_uses_thread_spawn(Node *fn) {
    return spawn_walk_stmt(fn->u.fn.body);
}
