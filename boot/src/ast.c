// ast.c — node construction and operator names.

#include "ast.h"

Node *node_new(NodeKind kind, Span span) {
    Node *n = arena_alloc(g_ar, sizeof *n, 16);
    memset(n, 0, sizeof *n);
    n->kind = kind;
    n->span = span;
    return n;
}

const char *binop_str(BinOp op) {
    switch (op) {
    case OP_ADD:    return "+";
    case OP_SUB:    return "-";
    case OP_MUL:    return "*";
    case OP_DIV:    return "/";
    case OP_MOD:    return "%";
    case OP_SHL:    return "<<";
    case OP_SHR:    return ">>";
    case OP_LT:     return "<";
    case OP_LE:     return "<=";
    case OP_GT:     return ">";
    case OP_GE:     return ">=";
    case OP_EQ:     return "==";
    case OP_NE:     return "!=";
    case OP_BITAND: return "&";
    case OP_BITXOR: return "^";
    case OP_BITOR:  return "|";
    case OP_AND:    return "&&";
    case OP_OR:     return "||";
    }
    return "?";
}

const char *unop_str(UnOp op) {
    switch (op) {
    case UN_NEG:     return "-";
    case UN_NOT:     return "!";
    case UN_BITNOT:  return "~";
    }
    return "?";
}
