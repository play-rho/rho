// ast.c — node construction and operator names.

#include "ast.h"

Node *node_new(NodeKind kind, Span span) {
    Node *n = arena_alloc(g_ar, sizeof *n, 16);
    memset(n, 0, sizeof *n);
    n->kind = kind;
    n->span = span;
    return n;
}

bool node_is_expr(Node *n) {
    switch (n->kind) {
    case ND_BLOCK: case ND_IF: case ND_WHILE: case ND_LOOP: case ND_MATCH:
    case ND_INT: case ND_FLOAT: case ND_BOOL: case ND_STRING: case ND_PATH:
    case ND_CALL: case ND_METHOD: case ND_FIELD: case ND_INDEX: case ND_SLICE:
    case ND_STRUCT_LIT: case ND_VARIANT: case ND_MAKE: case ND_SLICE_LIT:
    case ND_TUPLE: case ND_TUP_IX:
    case ND_WEAK_FROM: case ND_WEAK_NONE: case ND_UNARY: case ND_BINARY: case ND_CLOSURE:
    case ND_Q: case ND_AS: case ND_PANIC:
        return true;
    default:
        return false;
    }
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
