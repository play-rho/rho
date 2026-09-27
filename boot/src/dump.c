// dump.c — AST dumper (`rho dump-ast`): an s-expression view of the
// parsed module. Deterministic output; used by parser tests.

#include "parse_i.h"

static void dump_type(Buf *b, TypeNode *t) {
  if (!t) {
    buf_puts(b, " _");
    return;
  }
  switch (t->k) {
    case TN_APP:
      buf_printf(b, " (%s", t->name);
      for (size_t i = 0; i < t->nargs; i++) dump_type(b, t->args[i]);
      buf_putc(b, ')');
      break;
    case TN_PTR:
      buf_puts(b, " (*");
      dump_type(b, t->elem);
      buf_putc(b, ')');
      break;
    case TN_SLICE:
      buf_puts(b, " ([]");
      dump_type(b, t->elem);
      buf_putc(b, ')');
      break;
    case TN_DYN:
      buf_printf(b, " (dyn %s)", t->name);
      break;
    case TN_WEAK:
      buf_puts(b, " (weak");
      dump_type(b, t->elem);
      buf_puts(b, ")");
      break;
    case TN_FN:
      buf_puts(b, " (fn");
      for (size_t i = 0; i < t->nparams; i++) dump_type(b, t->params[i]);
      dump_type(b, t->ret);
      buf_putc(b, ')');
      break;
  }
}

static void dump_str_esc(Buf *b, const char *s, size_t n) {
  buf_putc(b, '"');
  for (size_t i = 0; i < n; i++) {
    unsigned char c = (unsigned char)s[i];
    if (c == '\n') buf_puts(b, "\\n");
    else if (c == '\t') buf_puts(b, "\\t");
    else if (c == '"') buf_puts(b, "\\\"");
    else if (c == '\\') buf_puts(b, "\\\\");
    else if (c < 0x20 || c >= 0x7F) buf_printf(b, "\\x%02x", c);
    else buf_putc(b, (char)c);
  }
  buf_putc(b, '"');
}

static const char *op_name(OpKind op) {
  switch (op) {
    case OP_ADD: return "+"; case OP_SUB: return "-"; case OP_MUL: return "*";
    case OP_DIV: return "/"; case OP_MOD: return "%"; case OP_SHL: return "<<";
    case OP_SHR: return ">>"; case OP_AND: return "&"; case OP_OR: return "|";
    case OP_XOR: return "^"; case OP_LT: return "<"; case OP_GT: return ">";
    case OP_LE: return "<="; case OP_GE: return ">="; case OP_EQ: return "==";
    case OP_NE: return "!="; case OP_LAND: return "&&"; case OP_LOR: return "||";
    case OP_NEG: return "neg"; case OP_NOT: return "!";
    case OP_DEREF: return "deref"; case OP_BNOT: return "~";
  }
  return "?";
}

static void dump_expr(Buf *b, Expr *e, int depth);
static void dump_block(Buf *b, Block *blk, int depth);

static void dump_pattern(Buf *b, Pattern *p) {
  if (!p) {
    buf_puts(b, " _");
    return;
  }
  switch (p->k) {
    case P_LIT: dump_expr(b, p->u.lit.lit, 0); break;
    case P_BIND: buf_printf(b, " %s", p->u.bind.name); break;
    case P_WILD: buf_puts(b, " _"); break;
    case P_TUPLE: {
      buf_puts(b, " (v");
      for (size_t i = 0; i < p->u.tuple.nsegs; i++)
        buf_printf(b, "%s%s", i ? "." : " ", p->u.tuple.segs[i]);
      for (size_t i = 0; i < p->u.tuple.nitems; i++) dump_pattern(b, p->u.tuple.items[i]);
      buf_putc(b, ')');
      break;
    }
    case P_BRACED: {
      buf_puts(b, " (V");
      for (size_t i = 0; i < p->u.braced.nsegs; i++)
        buf_printf(b, "%s%s", i ? "." : " ", p->u.braced.segs[i]);
      for (size_t i = 0; i < p->u.braced.nfields; i++) {
        PatField *f = &p->u.braced.fields[i];
        buf_printf(b, " (%s", f->name);
        dump_pattern(b, f->pat);
        buf_putc(b, ')');
      }
      buf_putc(b, ')');
      break;
    }
  }
}

static void dump_expr(Buf *b, Expr *e, int depth) {
  if (!e) {
    buf_puts(b, " _");
    return;
  }
  switch (e->k) {
    case X_INT: buf_printf(b, " %llu", (unsigned long long)e->u.lint.v); break;
    case X_FLOAT: buf_printf(b, " %s", e->u.lfloat.text); break;
    case X_BOOL: buf_puts(b, e->u.lbool.v ? " true" : " false"); break;
    case X_STRING: buf_putc(b, ' '); dump_str_esc(b, e->u.lstr.v, e->u.lstr.len); break;
    case X_IDENT: buf_printf(b, " %s", e->u.ident.name); break;
    case X_FIELD:
      dump_expr(b, e->u.field.base, depth);
      buf_printf(b, ".%s", e->u.field.name);
      break;
    case X_CALL:
      buf_puts(b, " (call");
      dump_expr(b, e->u.call.callee, depth);
      for (size_t i = 0; i < e->u.call.nargs; i++) {
        CallArg *a = &e->u.call.args[i];
        buf_puts(b, a->mut ? " (mut" : " (");
        if (a->named) buf_printf(b, "%s:", a->name);
        dump_expr(b, a->val, depth);
        buf_putc(b, ')');
      }
      buf_putc(b, ')');
      break;
    case X_INDEX:
      buf_puts(b, " (idx");
      dump_expr(b, e->u.index.base, depth);
      dump_expr(b, e->u.index.idx, depth);
      buf_putc(b, ')');
      break;
    case X_SLICE:
      buf_puts(b, " (slice");
      dump_expr(b, e->u.slice.base, depth);
      dump_expr(b, e->u.slice.lo, depth);
      dump_expr(b, e->u.slice.hi, depth);
      buf_putc(b, ')');
      break;
    case X_BIN:
      buf_printf(b, " (%s", op_name(e->u.bin.op));
      dump_expr(b, e->u.bin.l, depth);
      dump_expr(b, e->u.bin.r, depth);
      buf_putc(b, ')');
      break;
    case X_UN:
      buf_printf(b, " (%s", op_name(e->u.un.op));
      dump_expr(b, e->u.un.e, depth);
      buf_putc(b, ')');
      break;
    case X_AS:
      buf_puts(b, " (as");
      dump_expr(b, e->u.as_.e, depth);
      dump_type(b, e->u.as_.to);
      buf_putc(b, ')');
      break;
    case X_NEW:
      buf_puts(b, e->u.new_.deref ? " (*new" : " (new");
      dump_type(b, e->u.new_.ty);
      for (size_t i = 0; i < e->u.new_.nfields; i++) {
        buf_printf(b, " (%s", e->u.new_.fields[i].name);
        dump_expr(b, e->u.new_.fields[i].val, depth);
        buf_putc(b, ')');
      }
      buf_putc(b, ')');
      break;
    case X_MAKE:
      buf_puts(b, " (make");
      dump_type(b, e->u.make_.elem);
      dump_expr(b, e->u.make_.count, depth);
      buf_putc(b, ')');
      break;
    case X_CLOSURE:
      buf_puts(b, " (closure");
      for (size_t i = 0; i < e->u.closure.nparams; i++) {
        Param *p = &e->u.closure.params[i];
        buf_printf(b, " (%s%s)", p->is_mut ? "mut " : "", p->name);
      }
      dump_type(b, e->u.closure.ret);
      dump_block(b, e->u.closure.body, depth + 1);
      buf_putc(b, ')');
      break;
    case X_Q:
      buf_puts(b, " (?");
      dump_expr(b, e->u.q.e, depth);
      buf_putc(b, ')');
      break;
    case X_IF:
      buf_puts(b, " (if");
      dump_expr(b, e->u.if_.cond, depth);
      dump_expr(b, e->u.if_.then, depth);
      dump_expr(b, e->u.if_.els, depth);
      buf_putc(b, ')');
      break;
    case X_MATCH:
      buf_puts(b, " (match");
      dump_expr(b, e->u.match.scrut, depth);
      for (size_t i = 0; i < e->u.match.narms; i++) {
        MatchArm *a = &e->u.match.arms[i];
        buf_puts(b, " (arm");
        for (size_t j = 0; j < a->nalts; j++) dump_pattern(b, a->alts[j]);
        if (a->guard) {
          buf_puts(b, " (guard");
          dump_expr(b, a->guard, depth);
          buf_putc(b, ')');
        }
        if (a->expr) dump_expr(b, a->expr, depth);
        if (a->body) dump_block(b, a->body, depth + 1);
        buf_putc(b, ')');
      }
      buf_putc(b, ')');
      break;
    case X_ARRAY:
      buf_puts(b, " (array");
      for (size_t i = 0; i < e->u.array.nitems; i++) dump_expr(b, e->u.array.items[i], depth);
      buf_putc(b, ')');
      break;
    case X_BLOCK:
      buf_puts(b, " (block");
      dump_block(b, e->u.block.b, depth + 1);
      buf_putc(b, ')');
      break;
  }
}

static void dump_stmt(Buf *b, Stmt *s, int depth) {
  if (!s) return;
  int ind = depth * 2;
  switch (s->k) {
    case S_LET:
      buf_printf(b, "%*s(let %s%s", ind, "", s->u.let_.is_mut ? "mut " : "",
                 s->u.let_.name);
      dump_type(b, s->u.let_.ty);
      dump_expr(b, s->u.let_.init, depth);
      buf_puts(b, ")\n");
      break;
    case S_ASSIGN:
      buf_printf(b, "%*s(set %s", ind, "",
                 s->u.assign.plain ? "=" : op_name(s->u.assign.op));
      dump_expr(b, s->u.assign.target, depth);
      dump_expr(b, s->u.assign.val, depth);
      buf_puts(b, ")\n");
      break;
    case S_IF: {
      buf_printf(b, "%*s(if\n", ind, "");
      // cond + then
      Buf c;
      buf_init(&c);
      dump_expr(&c, s->u.if_.cond, depth + 1);
      buf_printf(b, "%*scond%.*s\n", (depth + 1) * 2, "", (int)c.len, c.p);
      buf_free(&c);
      dump_block(b, s->u.if_.then, depth + 1);
      if (s->u.if_.else_if) dump_stmt(b, s->u.if_.else_if, depth);
      if (s->u.if_.else_block) dump_block(b, s->u.if_.else_block, depth + 1);
      break;
    }
    case S_WHILE:
      buf_printf(b, "%*s(while %s", ind, "", s->u.while_.label ? s->u.while_.label : "");
      dump_expr(b, s->u.while_.cond, depth);
      buf_puts(b, ")\n");
      dump_block(b, s->u.while_.body, depth + 1);
      break;
    case S_LOOP:
      buf_printf(b, "%*s(loop %s\n", ind, "", s->u.loop_.label ? s->u.loop_.label : "");
      dump_block(b, s->u.loop_.body, depth + 1);
      break;
    case S_MATCH:
      buf_printf(b, "%*s(match", ind, "");
      dump_expr(b, s->u.match.scrut, depth);
      buf_puts(b, "\n");
      for (size_t i = 0; i < s->u.match.narms; i++) {
        MatchArm *a = &s->u.match.arms[i];
        buf_printf(b, "%*s(arm", (depth + 1) * 2, "");
        for (size_t j = 0; j < a->nalts; j++) dump_pattern(b, a->alts[j]);
        if (a->guard) {
          buf_puts(b, " (guard");
          dump_expr(b, a->guard, depth + 1);
          buf_putc(b, ')');
        }
        buf_puts(b, "\n");
        if (a->expr) {
          buf_printf(b, "%*s", (depth + 2) * 2, "");
          dump_expr(b, a->expr, depth + 2);
          buf_puts(b, "\n");
        }
        if (a->body) dump_block(b, a->body, depth + 2);
        buf_printf(b, "%*s)\n", (depth + 1) * 2, "");
      }
      break;
    case S_RETURN:
      buf_printf(b, "%*s(return", ind, "");
      dump_expr(b, s->u.ret.val, depth);
      buf_puts(b, ")\n");
      break;
    case S_DEFER:
      if (s->u.defer_.is_assign) {
        buf_printf(b, "%*s(defer %s", ind, "", op_name(s->u.defer_.op));
        dump_expr(b, s->u.defer_.target, depth);
        dump_expr(b, s->u.defer_.val, depth);
        buf_puts(b, ")\n");
      } else {
        buf_printf(b, "%*s(defer", ind, "");
        dump_expr(b, s->u.defer_.val, depth);
        buf_puts(b, ")\n");
      }
      break;
    case S_BREAK:
      buf_printf(b, "%*s(break %s)\n", ind, "", s->u.brk.label ? s->u.brk.label : "");
      break;
    case S_CONTINUE:
      buf_printf(b, "%*s(continue %s)\n", ind, "", s->u.cont.label ? s->u.cont.label : "");
      break;
    case S_EXPR:
      buf_printf(b, "%*s(expr", ind, "");
      dump_expr(b, s->u.expr.e, depth);
      buf_puts(b, ")\n");
      break;
  }
}

static void dump_block(Buf *b, Block *blk, int depth) {
  if (!blk) return;
  buf_printf(b, "%*s{\n", depth * 2, "");
  for (size_t i = 0; i < blk->nstmts; i++) dump_stmt(b, blk->stmts[i], depth + 1);
  if (blk->tail) {
    buf_printf(b, "%*stail", (depth + 1) * 2, "");
    dump_expr(b, blk->tail, depth + 1);
    buf_puts(b, "\n");
  }
  buf_printf(b, "%*s}\n", depth * 2, "");
}

char *dump_module_to_str(Arena *ar, Module *m) {
  Buf b;
  buf_init(&b);
  buf_printf(&b, "(module %s\n", m->name);
  for (size_t i = 0; i < m->ndecls; i++) {
    Decl *d = m->decls[i];
    switch (d->k) {
      case D_FN:
        buf_printf(&b, "  (%sfn %s%s", d->is_pub ? "pub " : "",
                   d->owner ? d->owner : "", d->owner ? "." : "");
        buf_printf(&b, "%s", d->name);
        for (size_t j = 0; j < d->u.fn.ngenerics; j++)
          buf_printf(&b, " %s", d->u.fn.generics[j]->name);
        buf_puts(&b, " (");
        for (size_t j = 0; j < d->u.fn.nparams; j++) {
          Param *p = &d->u.fn.params[j];
          if (j) buf_putc(&b, ' ');
          buf_printf(&b, "(%s%s:%s)", p->is_mut ? "mut " : "", p->name,
                     p->bare_self ? "bare" : "ty");
        }
        buf_puts(&b, ")");
        dump_type(&b, d->u.fn.ret);
        buf_puts(&b, "\n");
        dump_block(&b, d->u.fn.body, 2);
        break;
      case D_STRUCT:
        buf_printf(&b, "  (%sstruct %s", d->is_pub ? "pub " : "", d->name);
        for (size_t j = 0; j < d->u.str.nfields; j++) {
          buf_printf(&b, " (%s", d->u.str.fields[j].name);
          dump_type(&b, d->u.str.fields[j].ty);
          buf_putc(&b, ')');
        }
        buf_puts(&b, ")\n");
        break;
      case D_ENUM:
        buf_printf(&b, "  (%senum %s", d->is_pub ? "pub " : "", d->name);
        for (size_t j = 0; j < d->u.enu.nvariants; j++) {
          VariantDef *v = &d->u.enu.variants[j];
          buf_printf(&b, " (%s", v->name);
          for (size_t k = 0; k < v->npayload; k++) dump_type(&b, v->payload[k]);
          for (size_t k = 0; k < v->nfields; k++) {
            buf_printf(&b, " (%s", v->fields[k].name);
            dump_type(&b, v->fields[k].ty);
            buf_putc(&b, ')');
          }
          buf_putc(&b, ')');
        }
        buf_puts(&b, ")\n");
        break;
      case D_TRAIT:
        buf_printf(&b, "  (%strait %s", d->is_pub ? "pub " : "", d->name);
        for (size_t j = 0; j < d->u.trait.nsigs; j++) {
          TraitSig *s = &d->u.trait.sigs[j];
          buf_printf(&b, " (fn %s", s->name);
          for (size_t k = 0; k < s->nparams; k++)
            buf_printf(&b, " (%s:%s)", s->params[k].name,
                       s->params[k].bare_self ? "bare" : "ty");
          dump_type(&b, s->ret);
          buf_putc(&b, ')');
        }
        buf_puts(&b, ")\n");
        break;
      case D_IMPL:
        buf_printf(&b, "  (impl %s for", d->u.impl_.trait);
        dump_type(&b, d->u.impl_.target);
        buf_puts(&b, " …)\n");
        break;
      case D_CONST:
        buf_printf(&b, "  (%sconst %s", d->is_pub ? "pub " : "", d->name);
        dump_type(&b, d->u.const_.ty);
        dump_expr(&b, d->u.const_.init, 1);
        buf_puts(&b, ")\n");
        break;
      case D_STATIC:
        buf_printf(&b, "  (static mut %s", d->name);
        dump_type(&b, d->u.static_.ty);
        dump_expr(&b, d->u.static_.init, 1);
        buf_puts(&b, ")\n");
        break;
      case D_EXTERN:
        buf_printf(&b, "  (extern %s", d->name);
        dump_type(&b, d->u.extern_.ty);
        buf_puts(&b, ")\n");
        break;
      case D_USE: {
        UsePath *u = &d->u.use_.path;
        buf_printf(&b, "  (%suse ", d->is_pub ? "pub " : "");
        for (size_t j = 0; j < u->nsegs; j++)
          buf_printf(&b, "%s%s", j ? "." : "", u->segs[j]);
        if (u->star) buf_puts(&b, ".*");
        for (size_t j = 0; j < u->nitems; j++)
          buf_printf(&b, " |%s%s", u->items[j].item,
                     u->items[j].alias ? u->items[j].alias : "");
        if (u->alias) buf_printf(&b, " as %s", u->alias);
        buf_puts(&b, ")\n");
        break;
      }
      case D_TEST:
        buf_printf(&b, "  (test \"%s\"\n", d->u.test_.name);
        dump_block(&b, d->u.test_.body, 2);
        break;
    }
  }
  buf_puts(&b, ")\n");
  return buf_finish(&b, ar);
}
