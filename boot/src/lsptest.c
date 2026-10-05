// lsptest.c — Phase E white-box rows: the JSON law, framing, and the
// end-to-end session (through tools/lsp_e2e.py).
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif


#include "lsp.h"
#include "selftest.h"

#include <unistd.h>
#include <stdlib.h>

static void json_law(void) {
    // parse -> serialize round-trips (objects keep insertion order)
    JVal *v = json_parse(
        "{\"a\": [1, 2, {\"b\": \"x\\ny\"}], \"c\": true, \"d\": null,\n"
        " \"e\": -42, \"u\": \"\\u0041\\u00e9\\ud83d\\ude00\"}");
    t_ok(v != NULL, "json parse failed");
    if (!v) return;
    char *s = json_ser(v);
    t_ok(strstr(s, "\"a\":[1,2,{\"b\":\"x\\ny\"}]") != NULL, "nested: %s", s);
    t_ok(strstr(s, "\"c\":true") != NULL, "bool");
    t_ok(strstr(s, "\"d\":null") != NULL, "null");
    t_ok(strstr(s, "\"e\":-42") != NULL, "int num");
    t_ok(strstr(s, "\"u\":\"A\xc3\xa9") != NULL, "utf8 decoded: %s", s);
    // determinism: same tree, same bytes
    JVal *v2 = json_parse(
        "{\"a\": [1, 2, {\"b\": \"x\\ny\"}], \"c\": true, \"d\": null,\n"
        " \"e\": -42, \"u\": \"\\u0041\\u00e9\\ud83d\\ude00\"}");
    t_eq_str(json_ser(v2), s);
    // refusals
    t_ok(json_parse("{") == NULL, "truncated object");
    t_ok(json_parse("[1,]") == NULL, "trailing comma");
    t_ok(json_parse("\"bare") == NULL, "unterminated string");
    t_ok(json_parse("{\"k\" 1}") == NULL, "missing colon");
}

static void framing_law(void) {
    // write a frame into a temp file, read it back through the parser
    const char *path = "/tmp/rho-lsptest-frame.txt";
    FILE *f = fopen(path, "wb");
    t_ok(f != NULL, "frame file");
    if (!f) return;
    lsp_write_frame(f, "{\"method\":\"x\"}");
    fclose(f);
    f = fopen(path, "rb");
    t_ok(f != NULL, "reopen");
    if (!f) return;
    char *body = lsp_read_frame(f);
    fclose(f);
    t_eq_str(body, "{\"method\":\"x\"}");

    // two frames back to back
    f = fopen(path, "wb");
    lsp_write_frame(f, "{\"a\":1}");
    lsp_write_frame(f, "{\"b\":2}");
    fclose(f);
    f = fopen(path, "rb");
    t_eq_str(lsp_read_frame(f), "{\"a\":1}");
    t_eq_str(lsp_read_frame(f), "{\"b\":2}");
    t_ok(lsp_read_frame(f) == NULL, "eof is NULL");
    fclose(f);
    unlink(path);
}

static void session_e2e(void) {
    // the scripted session through the driver (capped by the harness)
    char cwd[4096];
    if (!getcwd(cwd, sizeof cwd)) {
        t_ok(false, "getcwd");
        return;
    }
    char fix[] = "/tmp/rho-lsptest-fix-XXXXXX";
    t_ok(mkdtemp(fix) != NULL, "mkdtemp");
    char cmd[16384];
    snprintf(cmd, sizeof cmd,
             "perl -e 'alarm 60; exec @ARGV' python3 %s/tools/lsp_e2e.py "
             "%s/build/rho %s > /tmp/rho-lsptest-e2e.log 2>&1",
             cwd, cwd, fix);
    int rc = system(cmd);
    t_ok(rc == 0, "session driver: %d (log: %s)", rc,
         rc == 0 ? "" : "(see /tmp/rho-lsptest-e2e.log)");
    rmdir(fix);
}

Suite lsp_suite(void) {
    static Test tests[] = {
        { "json_law", json_law },
        { "framing_law", framing_law },
        { "session_e2e", session_e2e },
        { NULL, NULL },
    };
    return (Suite){ .name = "lsp", .tests = tests };
}
