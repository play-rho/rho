// lsp.h — the language server (Phase E1.1): stdio JSON-RPC over the
// compiler's own check layer. See lsp.c for the laws.

#ifndef LSP_H
#define LSP_H

#include "rho.h"

int lsp_main(int argc, char **argv);

// exposed for the white-box tests (lsptest.c)
typedef struct JVal JVal;
JVal *json_parse(const char *text);
char *json_ser(JVal *v);
char *lsp_read_frame(FILE *in);
void lsp_write_frame(FILE *out, const char *payload);
extern FILE *lsp_worker_out;

#endif // LSP_H
