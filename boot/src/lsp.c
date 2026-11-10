#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif

// lsp.c — the language server (Phase E1.1): stdio JSON-RPC over the
// compiler's own check layer.
//
// Laws (docs/ecosystem.md §2):
//   * diagnostics are byte-identical with `rho check` — the same
//     pipeline renders them (the overlay keeps unsaved buffers honest)
//   * every heavy request runs in a forked, wall-capped worker; a
//     timeout degrades to no-LSP for that request, never wrong
//     answers
//   * hover/definition/completion report only what the source and the
//     checked graph prove; unknown positions answer null, never guess
//
// The honest 0-slice surface: lifecycle + full-sync documents + push
// diagnostics + hover (source signatures) + definition (current file
// + green-check import bindings) + completion (keywords + the
// document's own names) + whole-document formatting (the fmt law).

// POSIX clocks + signals under strict C11 (-std=c11 sets
// __STRICT_ANSI__, which hides the platform's default feature set)
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#endif

#include "lsp.h"

#include <strings.h>
#include <signal.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "check.h"
#include "check_i.h"   // W.0.2.4c: sem_of — the checker's inferred-type table
#include "lex.h"
#include "diag.h"

#include "mods.h"
#include "parse.h"

// ---- minimal JSON -----------------------------------------------------------
//
// Arena-owned values; objects keep insertion order (deterministic
// serialization — the same tree prints the same bytes).

typedef enum { J_OBJ, J_ARR, J_STR, J_NUM, J_BOOL, J_NULL } JKind;

typedef struct JVal JVal;
typedef struct { const char *key; JVal *v; } JField;
struct JVal {
    JKind kind;
    // J_OBJ:
    JField *fields;         // ALEN
    // J_ARR:
    JVal **items;           // ALEN
    // J_STR:
    const char *s;
    // J_NUM:
    double num;
    bool b;
};

static JVal *jnew(JKind k) {
    JVal *v = arena_alloc(g_ar, sizeof *v, 8);
    memset(v, 0, sizeof *v);
    v->kind = k;
    return v;
}

static JVal *jstr(const char *s) {
    JVal *v = jnew(J_STR);
    v->s = s;
    return v;
}

static JVal *jnum(double n) {
    JVal *v = jnew(J_NUM);
    v->num = n;
    return v;
}

static JVal *jbool(bool b) {
    JVal *v = jnew(J_BOOL);
    v->b = b;
    return v;
}

static JVal *jobj(void) { return jnew(J_OBJ); }

static JVal *jarr(void) { return jnew(J_ARR); }

static void jput(JVal *o, const char *key, JVal *v) {
    JField f = { .key = key, .v = v };
    APUSH(o->fields, f);
}

static JVal *jget(JVal *o, const char *key) {
    if (!o || o->kind != J_OBJ) return NULL;
    usize n = ALEN(o->fields);
    for (usize i = 0; i < n; i++)
        if (strcmp(o->fields[i].key, key) == 0) return o->fields[i].v;
    return NULL;
}

static const char *jgets(JVal *o, const char *key) {
    JVal *v = jget(o, key);
    return v && v->kind == J_STR ? v->s : NULL;
}

// ---- JSON text ---------------------------------------------------------------

typedef struct {
    const char *s;
    usize i;
} JParser;

static void jskip(JParser *p) {
    while (p->s[p->i] == ' ' || p->s[p->i] == '\t' || p->s[p->i] == '\n'
           || p->s[p->i] == '\r')
        p->i++;
}

static JVal *jparse_val(JParser *p);

static bool jparse_hex4(JParser *p, u32 *out) {
    u32 v = 0;
    for (int i = 0; i < 4; i++) {
        char c = p->s[p->i];
        v <<= 4;
        if (c >= '0' && c <= '9') v |= (u32)(c - '0');
        else if (c >= 'a' && c <= 'f') v |= (u32)(c - 'a' + 10);
        else if (c >= 'A' && c <= 'F') v |= (u32)(c - 'A' + 10);
        else return false;
        p->i++;
    }
    *out = v;
    return true;
}

static void jput_utf8(char **buf, u32 cp) {
    if (cp < 0x80) {
        *(*buf)++ = (char)cp;
    } else if (cp < 0x800) {
        *(*buf)++ = (char)(0xC0 | (cp >> 6));
        *(*buf)++ = (char)(0x80 | (cp & 0x3F));
    } else if (cp < 0x10000) {
        *(*buf)++ = (char)(0xE0 | (cp >> 12));
        *(*buf)++ = (char)(0x80 | ((cp >> 6) & 0x3F));
        *(*buf)++ = (char)(0x80 | (cp & 0x3F));
    } else {
        *(*buf)++ = (char)(0xF0 | (cp >> 18));
        *(*buf)++ = (char)(0x80 | ((cp >> 12) & 0x3F));
        *(*buf)++ = (char)(0x80 | ((cp >> 6) & 0x3F));
        *(*buf)++ = (char)(0x80 | (cp & 0x3F));
    }
}

static const char *jparse_string_raw(JParser *p) {
    if (p->s[p->i] != '"') return NULL;
    p->i++;
    char *buf = arena_alloc(g_ar, strlen(p->s + p->i) + 1, 1);
    char *w = buf;
    while (p->s[p->i] && p->s[p->i] != '"') {
        char c = p->s[p->i];
        if (c == '\\') {
            p->i++;
            char e = p->s[p->i];
            switch (e) {
            case '"': *w++ = '"'; break;
            case '\\': *w++ = '\\'; break;
            case '/': *w++ = '/'; break;
            case 'b': *w++ = '\b'; break;
            case 'f': *w++ = '\f'; break;
            case 'n': *w++ = '\n'; break;
            case 'r': *w++ = '\r'; break;
            case 't': *w++ = '\t'; break;
            case 'u': {
                p->i++;
                u32 cp;
                if (!jparse_hex4(p, &cp)) return NULL;
                if (cp >= 0xD800 && cp <= 0xDBFF && p->s[p->i] == '\\'
                    && p->s[p->i + 1] == 'u') {
                    p->i += 2;
                    u32 lo;
                    if (!jparse_hex4(p, &lo)) return NULL;
                    cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                }
                jput_utf8(&w, cp);
                continue;   // hex4 advanced past the last digit
            }
            default: return NULL;
            }
            p->i++;
        } else {
            *w++ = c;
            p->i++;
        }
    }
    if (p->s[p->i] != '"') return NULL;
    p->i++;
    *w = '\0';
    return buf;
}

static JVal *jparse_val(JParser *p) {
    jskip(p);
    char c = p->s[p->i];
    if (c == '{') {
        p->i++;
        JVal *o = jobj();
        jskip(p);
        if (p->s[p->i] == '}') {
            p->i++;
            return o;
        }
        for (;;) {
            jskip(p);
            const char *k = jparse_string_raw(p);
            if (!k) return NULL;
            jskip(p);
            if (p->s[p->i] != ':') return NULL;
            p->i++;
            JVal *v = jparse_val(p);
            if (!v) return NULL;
            jput(o, k, v);
            jskip(p);
            if (p->s[p->i] == ',') {
                p->i++;
                continue;
            }
            if (p->s[p->i] == '}') {
                p->i++;
                return o;
            }
            return NULL;
        }
    }
    if (c == '[') {
        p->i++;
        JVal *a = jarr();
        jskip(p);
        if (p->s[p->i] == ']') {
            p->i++;
            return a;
        }
        for (;;) {
            JVal *v = jparse_val(p);
            if (!v) return NULL;
            APUSH(a->items, v);
            jskip(p);
            if (p->s[p->i] == ',') {
                p->i++;
                continue;
            }
            if (p->s[p->i] == ']') {
                p->i++;
                return a;
            }
            return NULL;
        }
    }
    if (c == '"') {
        const char *s = jparse_string_raw(p);
        return s ? jstr(s) : NULL;
    }
    if (c == 't' && strncmp(p->s + p->i, "true", 4) == 0) {
        p->i += 4;
        return jbool(true);
    }
    if (c == 'f' && strncmp(p->s + p->i, "false", 5) == 0) {
        p->i += 5;
        return jbool(false);
    }
    if (c == 'n' && strncmp(p->s + p->i, "null", 4) == 0) {
        p->i += 4;
        return jnew(J_NULL);
    }
    if (c == '-' || (c >= '0' && c <= '9')) {
        char *end;
        double d = strtod(p->s + p->i, &end);
        p->i = (usize)(end - p->s);
        return jnum(d);
    }
    return NULL;
}

JVal *json_parse(const char *text) {
    JParser p = { .s = text, .i = 0 };
    return jparse_val(&p);
}

// serializer: deterministic (insertion order), minimal escaping
static void jser(char **out, JVal *v);

static void jesc(char **out, const char *s) {
    *(*out)++ = '"';
    for (const char *p = s; *p; p++) {
        unsigned char c = (unsigned char)*p;
        if (c == '"') {
            *(*out)++ = '\\';
            *(*out)++ = '"';
        } else if (c == '\\') {
            *(*out)++ = '\\';
            *(*out)++ = '\\';
        } else if (c == '\n') {
            *(*out)++ = '\\';
            *(*out)++ = 'n';
        } else if (c == '\r') {
            *(*out)++ = '\\';
            *(*out)++ = 'r';
        } else if (c == '\t') {
            *(*out)++ = '\\';
            *(*out)++ = 't';
        } else if (c < 0x20) {
            *out += snprintf(*out, 7, "\\u%04x", c);
        } else {
            *(*out)++ = c;
        }
    }
    *(*out)++ = '"';
}

static void jser(char **out, JVal *v) {
    if (!v) {
        *out += snprintf(*out, 5, "null");
        return;
    }
    switch (v->kind) {
    case J_NULL: *out += snprintf(*out, 5, "null"); break;
    case J_BOOL: *out += snprintf(*out, 6, v->b ? "true" : "false"); break;
    case J_NUM: {
        long long n = (long long)v->num;
        if ((double)n == v->num)
            *out += snprintf(*out, 24, "%lld", n);
        else
            *out += snprintf(*out, 32, "%g", v->num);
        break;
    }
    case J_STR: jesc(out, v->s); break;
    case J_ARR: {
        *(*out)++ = '[';
        usize n = ALEN(v->items);
        for (usize i = 0; i < n; i++) {
            if (i) *(*out)++ = ',';
            jser(out, v->items[i]);
        }
        *(*out)++ = ']';
        break;
    }
    case J_OBJ: {
        *(*out)++ = '{';
        usize n = ALEN(v->fields);
        for (usize i = 0; i < n; i++) {
            if (i) *(*out)++ = ',';
            jesc(out, v->fields[i].key);
            *(*out)++ = ':';
            jser(out, v->fields[i].v);
        }
        *(*out)++ = '}';
        break;
    }
    }
}

char *json_ser(JVal *v) {
    // two passes: size, then fill (arena sprint would re-copy per node)
    char *buf = arena_alloc(g_ar, 1 << 20, 1);
    char *w = buf;
    jser(&w, v);
    *w = '\0';
    return buf;
}

// ---- framing ------------------------------------------------------------------

// Read one LSP frame from stdin; returns the body (arena), NULL on EOF.
char *lsp_read_frame(FILE *in) {
    usize len = 0;
    bool have = false;
    char line[512];
    while (fgets(line, sizeof line, in)) {
        usize n = strlen(line);
        // strip \r\n
        while (n > 0 && (line[n - 1] == '\n' || line[n - 1] == '\r'))
            line[--n] = '\0';
        if (n == 0) break;   // end of headers
        if (strncasecmp(line, "Content-Length:", 15) == 0) {
            len = (usize)strtoul(line + 15, NULL, 10);
            have = true;
        }
    }
    if (feof(in) || ferror(in)) return NULL;
    if (!have) return NULL;
    char *body = arena_alloc(g_ar, len + 1, 1);
    if (len > 0 && fread(body, 1, len, in) != len) return NULL;
    body[len] = '\0';
    return body;
}

// Frame `payload` onto out (stdout).
void lsp_write_frame(FILE *out, const char *payload) {
    fprintf(out, "Content-Length: %zu\r\n\r\n%s", strlen(payload), payload);
    fflush(out);
}

// ---- documents ------------------------------------------------------------------

typedef struct {
    const char *uri;
    const char *path;    // file:// stripped
    char *text;          // normalized, arena
    long version;
} Doc;

static Doc *docs;

static Doc *doc_find(const char *uri) {
    usize n = ALEN(docs);
    for (usize i = 0; i < n; i++)
        if (strcmp(docs[i].uri, uri) == 0) return &docs[i];
    return NULL;
}

static const char *uri_to_path(const char *uri) {
    if (strncmp(uri, "file://", 7) == 0) return uri + 7;
    return uri;
}

// ---- the check worker -------------------------------------------------------------
//
// Every heavy query runs here, forked and wall-capped: the child
// prints result lines on the pipe, the parent collects with a
// deadline. A timeout kills the worker — the request degrades to an
// empty answer (never wrong). The child's exit code says which.

#define LSP_WORKER_TIMEOUT_MS 4000

typedef struct {
    FILE *out;
    pid_t pid;
} Worker;

static bool worker_start(Worker *w, void (*fn)(void *), void *ctx) {
    int fds[2];
    if (pipe(fds) != 0) return false;
    pid_t pid = fork();
    if (pid < 0) {
        close(fds[0]);
        close(fds[1]);
        return false;
    }
    if (pid == 0) {
        // child: run the query, print, exit
        close(fds[0]);
        FILE *out = fdopen(fds[1], "w");
        lsp_worker_out = out;
        fn(ctx);
        fclose(out);
        _exit(0);
    }
    close(fds[1]);
    w->pid = pid;
    w->out = fdopen(fds[0], "r");
    return true;
}

// collect until exit or the deadline; returns all printed bytes
// (arena string), NULL on timeout (the worker was killed).
static char *worker_collect(Worker *w) {
    char *acc = arena_strdup(g_ar, "");
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    bool done = false;
    while (!done) {
        char buf[4096];
        size_t got = fread(buf, 1, sizeof buf, w->out);
        if (got > 0) {
            char *n = arena_alloc(g_ar, strlen(acc) + got + 1, 1);
            memcpy(n, acc, strlen(acc));
            memcpy(n + strlen(acc), buf, got);
            n[strlen(acc) + got] = '\0';
            acc = n;
        }
        int status;
        pid_t r = waitpid(w->pid, &status, WNOHANG);
        if (r == w->pid) {
            // exited: drain the remainder
            while ((got = fread(buf, 1, sizeof buf, w->out)) > 0) {
                char *n = arena_alloc(g_ar, strlen(acc) + got + 1, 1);
                memcpy(n, acc, strlen(acc));
                memcpy(n + strlen(acc), buf, got);
                n[strlen(acc) + got] = '\0';
                acc = n;
            }
            done = true;
            break;
        }
        if (got == 0) {
            // nothing readable right now — a short, polite pause; the
            // deadline below still bounds the wait
            struct timespec ts = { .tv_sec = 0, .tv_nsec = 2 * 1000 * 1000 };
            nanosleep(&ts, NULL);
        }
        struct timespec now;
        clock_gettime(CLOCK_MONOTONIC, &now);
        double ms = (now.tv_sec - start.tv_sec) * 1000.0
                    + (now.tv_nsec - start.tv_nsec) / 1e6;
        if (ms > LSP_WORKER_TIMEOUT_MS) {
            kill(w->pid, SIGKILL);
            waitpid(w->pid, &status, 0);
            fclose(w->out);
            return NULL;
        }
    }
    fclose(w->out);
    return acc;
}

// The worker's sink (the child writes result lines here).
FILE *lsp_worker_out;

// diagnostics worker: the real pipeline over the overlay; the sink
// captures EXACTLY what `rho check` would print (byte-identical law).
typedef struct {
    const char *path;
    const char *text;
    const char *query;    // definition worker: the identifier
} DocCtx;

static void worker_diagnostics(void *ctx_) {
    DocCtx *c = ctx_;
    char *sink = malloc(1 << 20);
    if (!sink) _exit(3);
    diag_reset();
    diag_set_sink(sink, 1 << 20);
    mods_overlay_set(c->path, c->text);
    ModGraph *g = mods_load(c->path);
    if (g) check_graph(g);
    diag_set_sink(NULL, 0);
    fputs(sink, lsp_worker_out);
    free(sink);
}

// definition worker: the green-check binding walk. Prints one line
// per hop: "DEF <file> <line> <col>" (1-based), the FIRST being the
// answer. Nothing printed = no proven definition (null answer).
static void worker_definition(void *ctx_) {
    DocCtx *c = ctx_;
    char *sink = malloc(1 << 16);
    if (!sink) _exit(3);
    diag_reset();
    diag_set_sink(sink, 1 << 16);
    mods_overlay_set(c->path, c->text);
    ModGraph *g = mods_load(c->path);
    if (g && check_graph(g) && diag_errors() == 0) {
        // walk the root module's import bindings: home items whose
        // name matches the query
        for (usize i = 0; i < ALEN(g->modules); i++) {
            Module *m = g->modules[i];
            for (usize b = 0; b < map_len(m->imports); b++) {
                Binding *bi = map_val(m->imports, b);
                if (bi->kind != BIND_ITEM || !bi->item) continue;
                if (strcmp(map_key(m->imports, b), c->query) != 0) continue;
                Span sp = bi->item->span;
                if (!sp.file) continue;
                int line, col;
                diag_line_col(sp.file, sp.off, &line, &col);
                fprintf(lsp_worker_out, "DEF %s %d %d\n", sp.file, line, col);
            }
        }
    }
    diag_set_sink(NULL, 0);
    free(sink);
}

// W.0.2.4c hover-types worker: the real check pass, then one line
// per plain let — "LET <span.off> <name> <type>" — the checker's
// own table (one inference, three consumers: check, dump-types,
// hover). A frozen open binding reports the frozen width.
static void hover_lets_walk(Node *n, FILE *out) {
    if (!n) return;
    switch (n->kind) {
    case ND_LET:
        if (n->u.let_.name.id && !n->u.let_.pat) {
            Sem *sm = sem_of(n);
            fprintf(out, "LET %u %s %s\n", n->span.off,
                    sym_str(n->u.let_.name),
                    sm && sm->ty ? ty_fmt(sm->ty) : "_");
        }
        if (n->u.let_.init) hover_lets_walk(n->u.let_.init, out);
        return;
    case ND_ASSIGN:
        hover_lets_walk(n->u.assign.lhs, out);
        hover_lets_walk(n->u.assign.rhs, out);
        return;
    case ND_EXPR_STMT: case ND_RETURN: case ND_DEFER: case ND_Q:
    case ND_PANIC: case ND_WEAK_FROM: case ND_WEAK_NONE:
        hover_lets_walk(n->u.expr1, out);
        return;
    case ND_IF:
        hover_lets_walk(n->u.if_.cond, out);
        hover_lets_walk(n->u.if_.then_blk, out);
        hover_lets_walk(n->u.if_.else_blk, out);
        return;
    case ND_WHILE: case ND_LOOP:
        hover_lets_walk(n->u.loop_.cond, out);
        hover_lets_walk(n->u.loop_.body, out);
        return;
    case ND_FOR:
        hover_lets_walk(n->u.for_.iter, out);
        if (n->u.for_.hi) hover_lets_walk(n->u.for_.hi, out);
        hover_lets_walk(n->u.for_.body, out);
        return;
    case ND_MATCH:
        hover_lets_walk(n->u.match_.scrutinee, out);
        for (usize i = 0; i < ALEN(n->u.match_.arms); i++) {
            Node *a = n->u.match_.arms[i];
            if (a->u.arm.guard) hover_lets_walk(a->u.arm.guard, out);
            hover_lets_walk(a->u.arm.body, out);
        }
        return;
    case ND_BLOCK:
        for (usize i = 0; i < ALEN(n->u.block.stmts); i++)
            hover_lets_walk(n->u.block.stmts[i], out);
        hover_lets_walk(n->u.block.tail, out);
        return;
    case ND_UNSAFE:
        hover_lets_walk(n->u.expr1, out);
        return;
    case ND_CLOSURE:
        return;   // a separate fn: its own hovers ride its own doc
    default:
        return;
    }
}

static void worker_hovertypes(void *ctx_) {
    DocCtx *c = ctx_;
    char *sink = malloc(1 << 16);
    if (!sink) _exit(3);
    diag_reset();
    diag_set_sink(sink, 1 << 16);
    mods_overlay_set(c->path, c->text);
    ModGraph *g = mods_load(c->path);
    if (g && check_graph(g)) {
        for (usize i = 0; i < ALEN(g->modules); i++) {
            Module *m = g->modules[i];
            if (m->pf) {
                for (usize d = 0; d < ALEN(m->pf->decls); d++) {
                    Node *n = m->pf->decls[d];
                    if (n->kind != ND_FN || !n->u.fn.body) continue;
                    hover_lets_walk(n->u.fn.body, lsp_worker_out);
                }
            }
        }
    }
    diag_set_sink(NULL, 0);
    free(sink);
}

// ---- in-process queries (parse-only; fast and deterministic) ----------------

// parse with diagnostics captured and discarded (interactive queries
// never leak compile output to the protocol stream)
static ParsedFile *parse_doc(Doc *d) {
    char *norm = lex_normalize(d->text);
    if (!norm) return NULL;
    diag_register_file(d->path, norm);   // line/col for span queries
    static char scratch[1 << 16];
    diag_set_sink(scratch, sizeof scratch);
    ParsedFile *pf = parse_file(d->path, norm);
    diag_set_sink(NULL, 0);
    return pf;
}

// offset of a UTF-16 position within the doc (LSP positions are
// UTF-16 code units; rho sources here ride the ASCII plane — code
// unit == byte for every construct the server keys on)
static usize offset_of_pos(Doc *d, long line0, long col0) {
    usize off = 0;
    long ln = 0;
    const char *t = d->text;
    while (t[off] && ln < line0) {
        if (t[off] == '\n') ln++;
        off++;
    }
    // walk col0 bytes (not past the line end)
    usize line_end = off;
    while (t[line_end] && t[line_end] != '\n') line_end++;
    usize col = (usize)col0;
    if (off + col > line_end) col = line_end - off;
    return off + col;
}

// the identifier at/around `off` (arena copy) or NULL
static const char *ident_at(Doc *d, usize off) {
    const char *t = d->text;
    usize n = strlen(t);
    if (off >= n) return NULL;
    usize start = off;
    while (start > 0) {
        char c = t[start - 1];
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
            || (c >= '0' && c <= '9') || c == '_')
            start--;
        else
            break;
    }
    usize end = off;
    while (end < n) {
        char c = t[end];
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
            || (c >= '0' && c <= '9') || c == '_')
            end++;
        else
            break;
    }
    if (start == end) return NULL;
    return arena_strndup(g_ar, t + start, end - start);
}

static const char *KEYWORDS[] = {
    "fn", "let", "mut", "if", "else", "while", "loop", "match", "return",
    "defer", "break", "continue", "struct", "enum", "trait", "impl",
    "const", "static", "extern", "use", "pub", "as", "make", "weak",
    "panic", "test", "dyn",
    // Wave A's grammar (F6's refresh): where, the range tail, and
    // the short-closure-free keyword set A7 needs (| is punctuation,
    // never a keyword)
    "where", "for", "in", "Self",
};

// top-level decl names of the parsed doc (+ kind strings)
typedef struct {
    const char *name;
    const char *kind;    // "function" | "struct" | "enum" | "constant"
    Node *node;
} DeclInfo;

static DeclInfo *doc_decls(ParsedFile *pf) {
    DeclInfo *out = NULL;
    if (!pf) return NULL;
    for (usize i = 0; i < ALEN(pf->decls); i++) {
        Node *d = pf->decls[i];
        DeclInfo info = { NULL, NULL, d };
        switch (d->kind) {
        case ND_FN:
            if (d->u.fn.name.id == SYM_NONE.id) continue;
            info.name = sym_str(d->u.fn.name);
            info.kind = "function";
            break;
        case ND_STRUCT:
            info.name = sym_str(d->u.struct_.name);
            info.kind = "struct";
            break;
        case ND_ENUM:
            info.name = sym_str(d->u.enum_.name);
            info.kind = "enum";
            break;
        case ND_CONST:
        case ND_STATIC:
            info.name = sym_str(d->u.konst.name);
            info.kind = "constant";
            break;
        default:
            continue;
        }
        APUSH(out, info);
    }
    return out;
}

// hover: the source signature of the named decl (source-derived —
// literally what the declaration says; never a guess)
static JVal *q_hover(Doc *d, long line0, long col0) {
    usize off = offset_of_pos(d, line0, col0);
    const char *name = ident_at(d, off);
    if (!name) return NULL;
    ParsedFile *pf = parse_doc(d);
    DeclInfo *ds = doc_decls(pf);
    for (usize i = 0; i < ALEN(ds); i++) {
        if (strcmp(ds[i].name, name) != 0) continue;
        Node *n = ds[i].node;
        char *sig = NULL;
        if (n->kind == ND_FN) {
            sig = arena_sprintf(g_ar, "(fn) %s", name);
            // params with their annotated types
            usize np = ALEN(n->u.fn.params);
            for (usize k = 0; k < np; k++) {
                Param *pm = &n->u.fn.params[k];
                sig = arena_sprintf(g_ar, "%s%s%s%s: %s", sig, k ? ", " : "(",
                                    pm->name.id ? sym_str(pm->name) : "self",
                                    pm->variadic ? "..." : "",
                                    pm->ty ? ty_fmt(pm->ty) : "_");
            }
            sig = arena_sprintf(g_ar, "%s%s) -> %s", sig, np ? "" : "()",
                                n->u.fn.ret ? ty_fmt(n->u.fn.ret) : "unit");
        } else {
            sig = arena_sprintf(g_ar, "(%s) %s", ds[i].kind, name);
        }
        JVal *hv = jobj();
        jput(hv, "contents", jstr(sig));
        return hv;
    }
    // W.0.2.4c: a LOCAL binding — the inferred type through the
    // checker's own table (the frozen width included); the worker
    // is forked and capped, a timeout degrades to the bare name
    // (never wrong). The most recent binding at or before the
    // hover position wins (shadowing's nearest declaration)
    DocCtx ctx2 = { .path = d->path, .text = d->text, .query = name };
    Worker w2;
    if (worker_start(&w2, worker_hovertypes, &ctx2)) {
        char *res = worker_collect(&w2);
        if (res) {
            char best_ty[64] = "";
            long best_off = -1;
            char *line = strtok(res, "\n");
            while (line) {
                if (strncmp(line, "LET ", 4) == 0) {
                    unsigned lo;
                    char nm[256], ty[64];
                    if (sscanf(line + 4, "%u %255s %63s", &lo, nm, ty) == 3
                        && strcmp(nm, name) == 0
                        && (long)lo <= (long)off && (long)lo > best_off) {
                        best_off = (long)lo;
                        snprintf(best_ty, sizeof best_ty, "%s", ty);
                    }
                }
                line = strtok(NULL, "\n");
            }
            if (best_off >= 0) {
                JVal *hv2 = jobj();
                jput(hv2, "contents",
                     jstr(arena_sprintf(g_ar, "(let) %s: %s", name, best_ty)));
                return hv2;
            }
        }
    }
    return NULL;
}

// completion: keywords + the document's own top-level names
static JVal *q_completion(Doc *d) {
    ParsedFile *pf = parse_doc(d);
    DeclInfo *ds = doc_decls(pf);
    JVal *items = jarr();
    for (usize i = 0; i < ALEN(ds); i++) {
        JVal *it = jobj();
        jput(it, "label", jstr(ds[i].name));
        jput(it, "kind", jnum(ds[i].kind[0] == 'f' ? 3
                               : ds[i].kind[0] == 's' ? 22
                               : ds[i].kind[0] == 'e' ? 13 : 21));
        APUSH(items->items, it);
    }
    for (usize i = 0; i < sizeof KEYWORDS / sizeof KEYWORDS[0]; i++) {
        JVal *it = jobj();
        jput(it, "label", jstr(KEYWORDS[i]));
        jput(it, "kind", jnum(14));   // Keyword
        APUSH(items->items, it);
    }
    return items;
}

// formatting: one whole-document edit through the fmt law
// (normalize -> parse -> canonical print; the fixpoint IS the verb's)
static JVal *q_formatting(Doc *d) {
    char *norm = lex_normalize(d->text);
    if (!norm) return NULL;
    diag_register_file(d->path, norm);
    ParsedFile *pf = parse_file(d->path, norm);
    if (!pf->ok) return NULL;
    char *pretty = fmt_parsed_file(pf, norm);
    if (!pretty) return NULL;
    if (strcmp(pretty, norm) == 0) return jarr();   // already canonical
    JVal *edit = jobj();
    JVal *range = jobj();
    // the full-document range: 0:0 to the last line's end
    usize lines = 1, last = 0;
    for (usize i = 0; norm[i]; i++) {
        if (norm[i] == '\n') {
            lines++;
            last = i + 1;
        }
    }
    usize last_len = strlen(norm + last);
    JVal *start = jobj(), *end = jobj();
    jput(start, "line", jnum(0));
    jput(start, "character", jnum(0));
    jput(end, "line", jnum((double)(lines - 1)));
    jput(end, "character", jnum((double)last_len));
    jput(range, "start", start);
    jput(range, "end", end);
    jput(edit, "range", range);
    jput(edit, "newText", jstr(pretty));
    JVal *arr = jarr();
    APUSH(arr->items, edit);
    return arr;
}

// F6: documentSymbol — the document's own top-level decls, one
// SymbolInformation per seat (the same doc_decls walk completion
// rides; ranges are the decl's whole span)
static JVal *q_document_symbol(Doc *d) {
    ParsedFile *pf = parse_doc(d);
    DeclInfo *ds = doc_decls(pf);
    JVal *items = jarr();
    for (usize i = 0; i < ALEN(ds); i++) {
        Span sp = ds[i].node->span;
        int line, col, eline, ecol;
        diag_line_col(d->path, sp.off, &line, &col);
        diag_line_col(d->path, sp.off + (sp.len ? sp.len - 1 : 0),
                      &eline, &ecol);
        JVal *loc = jobj();
        jput(loc, "uri", jstr(d->uri));
        JVal *rg = jobj();
        JVal *st = jobj(), *en = jobj();
        jput(st, "line", jnum((double)(line - 1)));
        jput(st, "character", jnum((double)(col - 1)));
        jput(en, "line", jnum((double)(eline - 1)));
        jput(en, "character", jnum((double)ecol));
        jput(rg, "start", st);
        jput(rg, "end", en);
        jput(loc, "range", rg);
        JVal *it = jobj();
        jput(it, "name", jstr(ds[i].name));
        jput(it, "kind", jnum(ds[i].kind[0] == 'f' ? 12   // Function
                             : ds[i].kind[0] == 's' ? 23   // Struct
                             : ds[i].kind[0] == 'e' ? 13   // Enum
                             : 14));                       // Constant
        jput(it, "location", loc);
        APUSH(items->items, it);
    }
    return items;
}

// F6: the ident-scan table — every IDENT token in the doc that
// spells `name` (the lexer keeps comments and strings out; the
// rows are exact). Printed as off/len pairs into the array
typedef struct { usize off, len; } IdentRow;

static IdentRow *ident_rows(Doc *d, const char *name) {
    IdentRow *rows = NULL;
    Token *toks = NULL;
    Comment *cms = NULL;
    if (!lex(d->path, d->text, &toks, &cms) || !toks)
        return NULL;   // recovery lexes on; a NULL means no tokens at all
    usize n = strlen(name);
    for (usize i = 0; toks[i].kind != T_EOF; i++) {
        Token *t = &toks[i];
        if (t->kind != T_IDENT) continue;
        if (t->span.len != n
            || memcmp(d->text + t->span.off, name, n) != 0)
            continue;
        IdentRow r = { t->span.off, t->span.len };
        APUSH(rows, r);
    }
    return rows;
}

// F6: references — every ident row for the name at the position
// (same-document scope, the 0.4.0 seat; the green-check walk's
// cross-module answer rides definition, and references says so in
// ecosystem.md rather than guessing across files)
static JVal *q_references(Doc *d, long line0, long col0) {
    usize off = offset_of_pos(d, line0, col0);
    const char *name = ident_at(d, off);
    if (!name) return jnew(J_NULL);
    IdentRow *rows = ident_rows(d, name);
    if (!rows) return jnew(J_NULL);
    JVal *items = jarr();
    for (usize i = 0; i < ALEN(rows); i++) {
        int line, col;
        diag_line_col(d->path, rows[i].off, &line, &col);
        JVal *loc = jobj();
        jput(loc, "uri", jstr(d->uri));
        JVal *rg = jobj();
        JVal *st = jobj(), *en = jobj();
        jput(st, "line", jnum((double)(line - 1)));
        jput(st, "character", jnum((double)(col - 1)));
        jput(en, "line", jnum((double)(line - 1)));
        jput(en, "character", jnum((double)(col - 1 + (long)rows[i].len)));
        jput(rg, "start", st);
        jput(rg, "end", en);
        jput(loc, "range", rg);
        APUSH(items->items, loc);
    }
    return items;
}

// F6: rename — the same ident rows become edits. The scope laws:
// the name must carry a same-document DECLARATION (a local-only
// or imported name refuses by name — an imported name's
// declaration lives in another package and a cross-package rename
// is refused BY NAME, the row's own law); the new name must lex
// as one identifier
static JVal *q_rename(Doc *d, long line0, long col0, const char *new_name,
                      char *err_out, usize err_cap) {
    usize off = offset_of_pos(d, line0, col0);
    const char *name = ident_at(d, off);
    if (!name) {
        snprintf(err_out, err_cap, "no identifier at the position");
        return NULL;
    }
    usize nn = strlen(new_name);
    bool ok = nn > 0;
    for (usize i = 0; i < nn && ok; i++) {
        char c = new_name[i];
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'
            || (i > 0 && c >= '0' && c <= '9'))
            continue;
        ok = false;
    }
    if (!ok) {
        snprintf(err_out, err_cap, "'%s' is not an identifier", new_name);
        return NULL;
    }
    ParsedFile *pf = parse_doc(d);
    DeclInfo *ds = doc_decls(pf);
    bool declared_here = false;
    for (usize i = 0; i < ALEN(ds); i++)
        if (strcmp(ds[i].name, name) == 0) declared_here = true;
    if (!declared_here) {
        // is the name KNOWN (imported)? the green-check answer:
        // any other module's decl by that name — the honest
        // refusal names the cross-package law
        snprintf(err_out, err_cap,
                 "renaming '%s' refuses: no same-document declaration "
                 "(the declaration lives outside this document — a "
                 "cross-package rename never edits another package)",
                 name);
        return NULL;
    }
    IdentRow *rows = ident_rows(d, name);
    JVal *changes = jobj();
    JVal *edits = jarr();
    for (usize i = 0; i < ALEN(rows); i++) {
        int line, col;
        diag_line_col(d->path, rows[i].off, &line, &col);
        JVal *edit = jobj();
        JVal *rg = jobj();
        JVal *st = jobj(), *en = jobj();
        jput(st, "line", jnum((double)(line - 1)));
        jput(st, "character", jnum((double)(col - 1)));
        jput(en, "line", jnum((double)(line - 1)));
        jput(en, "character", jnum((double)(col - 1 + (long)rows[i].len)));
        jput(rg, "start", st);
        jput(rg, "end", en);
        jput(edit, "range", rg);
        jput(edit, "newText", jstr(new_name));
        APUSH(edits->items, edit);
    }
    jput(changes, d->uri, edits);
    JVal *res = jobj();
    jput(res, "changes", changes);
    return res;
}

// ---- protocol ------------------------------------------------------------------

static void send_response(FILE *out, const char *id, JVal *result) {
    JVal *r = jobj();
    jput(r, "jsonrpc", jstr("2.0"));
    jput(r, "id", id ? (JVal *)jstr(id) : NULL);   // id echo (string form)
    jput(r, "result", result);
    lsp_write_frame(out, json_ser(r));
}

static void send_error(FILE *out, const char *id, int code, const char *msg) {
    JVal *e = jobj();
    jput(e, "code", jnum(code));
    jput(e, "message", jstr(msg));
    JVal *r = jobj();
    jput(r, "jsonrpc", jstr("2.0"));
    jput(r, "id", id ? (JVal *)jstr(id) : NULL);
    jput(r, "error", e);
    lsp_write_frame(out, json_ser(r));
}

static void send_notification(FILE *out, const char *method, JVal *params) {
    JVal *r = jobj();
    jput(r, "jsonrpc", jstr("2.0"));
    jput(r, "method", jstr(method));
    jput(r, "params", params);
    lsp_write_frame(out, json_ser(r));
}

// parse "path:line:col: error: message" sink lines into diagnostics
static JVal *diagnostics_of(char *rendered) {
    JVal *arr = jarr();
    char *save = NULL;
    for (char *line = strtok_r(rendered, "\n", &save); line;
         line = strtok_r(NULL, "\n", &save)) {
        // expect <path>:<line>:<col>: error: <message>
        const char *p1 = strchr(line, ':');
        if (!p1) continue;
        const char *p2 = strchr(p1 + 1, ':');
        if (!p2) continue;
        const char *p3 = strchr(p2 + 1, ':');
        if (!p3) continue;
        long ln = strtol(p1 + 1, NULL, 10);
        long col = strtol(p2 + 1, NULL, 10);
        const char *msg = p3 + 1;
        while (*msg == ' ') msg++;
        if (strncmp(msg, "error:", 6) != 0) continue;
        msg += 6;
        while (*msg == ' ') msg++;

        JVal *diag = jobj();
        JVal *range = jobj();
        JVal *start = jobj(), *end = jobj();
        long l0 = ln > 0 ? ln - 1 : 0;
        long c0 = col > 0 ? col - 1 : 0;
        jput(start, "line", jnum((double)l0));
        jput(start, "character", jnum((double)c0));
        jput(end, "line", jnum((double)l0));
        jput(end, "character", jnum((double)(c0 + 1)));
        jput(range, "start", start);
        jput(range, "end", end);
        jput(diag, "range", range);
        jput(diag, "severity", jnum(1));   // Error
        jput(diag, "source", jstr("rho"));
        jput(diag, "message", jstr(msg));
        APUSH(arr->items, diag);
    }
    return arr;
}

static void publish_diagnostics(FILE *out, Doc *d) {
    JVal *params = jobj();
    jput(params, "uri", jstr(d->uri));
    DocCtx c = { .path = d->path, .text = d->text, .query = NULL };
    Worker w;
    JVal *arr = jarr();
    if (worker_start(&w, worker_diagnostics, &c)) {
        char *rendered = worker_collect(&w);
        if (rendered) {
            arr = diagnostics_of(rendered);
        } else {
            // degraded: no diagnostics for this version, never wrong
            static bool warned;
            if (!warned) {
                fprintf(stderr, "rho lsp: check timed out — degraded\n");
                warned = true;
            }
        }
    }
    jput(params, "diagnostics", arr);
    send_notification(out, "textDocument/publishDiagnostics", params);
}

int lsp_main(int argc, char **argv) {
    (void)argc;
    (void)argv;
    FILE *out = stdout;
    bool shutdown_seen = false;
    for (;;) {
        char *body = lsp_read_frame(stdin);
        if (!body) break;
        JVal *msg = json_parse(body);
        if (!msg) continue;
        const char *method = jgets(msg, "method");
        JVal *idv = jget(msg, "id");
        char idbuf[64];
        const char *id = NULL;
        if (idv) {
            if (idv->kind == J_STR) {
                id = idv->s;
            } else if (idv->kind == J_NUM) {
                snprintf(idbuf, sizeof idbuf, "%lld", (long long)idv->num);
                id = idbuf;
            }
        }
        JVal *params = jget(msg, "params");

        if (method && strcmp(method, "initialize") == 0) {
            JVal *caps = jobj();
            jput(caps, "textDocumentSync", jnum(1));   // full
            jput(caps, "hoverProvider", jbool(true));
            jput(caps, "definitionProvider", jbool(true));
            jput(caps, "documentFormattingProvider", jbool(true));
            jput(caps, "referencesProvider", jbool(true));
            jput(caps, "renameProvider", jbool(true));
            jput(caps, "documentSymbolProvider", jbool(true));
            jput(caps, "completionProvider", jobj());
            JVal *res = jobj();
            jput(res, "capabilities", caps);
            JVal *info = jobj();
            jput(info, "name", jstr("rho-lsp"));
            jput(info, "version", jstr("0.2.0"));
            jput(res, "serverInfo", info);
            send_response(out, id, res);
        } else if (method && strcmp(method, "shutdown") == 0) {
            shutdown_seen = true;
            send_response(out, id, jnew(J_NULL));
        } else if (method && strcmp(method, "exit") == 0) {
            return shutdown_seen ? 0 : 1;
        } else if (method && strcmp(method, "textDocument/didOpen") == 0) {
            JVal *td = jget(params, "textDocument");
            const char *uri = jgets(td, "uri");
            const char *text = jgets(td, "text");
            if (uri && text) {
                Doc d;
                memset(&d, 0, sizeof d);
                d.uri = arena_strdup(g_ar, uri);
                d.path = uri_to_path(d.uri);
                d.text = arena_strdup(g_ar, text);
                d.version = 0;
                APUSH(docs, d);
                publish_diagnostics(out, &docs[ALEN(docs) - 1]);
            }
        } else if (method && strcmp(method, "textDocument/didChange") == 0) {
            JVal *td = jget(params, "textDocument");
            const char *uri = jgets(td, "uri");
            Doc *d = uri ? doc_find(uri) : NULL;
            JVal *changes = jget(params, "contentChanges");
            // full sync: the last change carries the whole text
            usize nch = changes ? ALEN(changes->items) : 0;
            if (d && nch > 0) {
                JVal *last = changes->items[nch - 1];
                const char *text = jgets(last, "text");
                if (text) d->text = arena_strdup(g_ar, text);
                publish_diagnostics(out, d);
            }
        } else if (method && strcmp(method, "textDocument/didClose") == 0) {
            JVal *td = jget(params, "textDocument");
            const char *uri = jgets(td, "uri");
            (void)uri;   // the store drops nothing; docs are small
        } else if (method && strcmp(method, "textDocument/references")
                   == 0 && id) {
            JVal *td = jget(params, "textDocument");
            const char *uri = jgets(td, "uri");
            Doc *d = uri ? doc_find(uri) : NULL;
            JVal *pos = jget(params, "position");
            long l0 = (long)jget(pos, "line")->num;
            long c0 = (long)jget(pos, "character")->num;
            send_response(out, id,
                          d ? q_references(d, l0, c0) : jnew(J_NULL));
        } else if (method && strcmp(method, "textDocument/rename")
                   == 0 && id) {
            JVal *td = jget(params, "textDocument");
            const char *uri = jgets(td, "uri");
            Doc *d = uri ? doc_find(uri) : NULL;
            JVal *pos = jget(params, "position");
            long l0 = (long)jget(pos, "line")->num;
            long c0 = (long)jget(pos, "character")->num;
            JVal *nv = jget(params, "newName");
            const char *nn = nv && nv->kind == J_STR ? nv->s : NULL;
            if (!d || !nn) {
                send_response(out, id, jnew(J_NULL));
            } else {
                char err[512];
                JVal *res = q_rename(d, l0, c0, nn, err, sizeof err);
                if (res) send_response(out, id, res);
                else send_error(out, id, 1, err);   // RenameRequest's refusal seat
            }
        } else if (method
                   && strcmp(method, "textDocument/documentSymbol") == 0
                   && id) {
            JVal *td = jget(params, "textDocument");
            const char *uri = jgets(td, "uri");
            Doc *d = uri ? doc_find(uri) : NULL;
            send_response(out, id, d ? q_document_symbol(d) : jnew(J_NULL));
        } else if (method && strcmp(method, "textDocument/hover") == 0
                   && id) {
            JVal *td = jget(params, "textDocument");
            const char *uri = jgets(td, "uri");
            Doc *d = uri ? doc_find(uri) : NULL;
            JVal *pos = jget(params, "position");
            long l0 = (long)jget(pos, "line")->num;
            long c0 = (long)jget(pos, "character")->num;
            send_response(out, id, d ? q_hover(d, l0, c0) : jnew(J_NULL));
        } else if (method && strcmp(method, "textDocument/definition") == 0
                   && id) {
            JVal *td = jget(params, "textDocument");
            const char *uri = jgets(td, "uri");
            Doc *d = uri ? doc_find(uri) : NULL;
            JVal *pos = jget(params, "position");
            long l0 = (long)jget(pos, "line")->num;
            long c0 = (long)jget(pos, "character")->num;
            JVal *result = jnew(J_NULL);
            if (d) {
                usize off = offset_of_pos(d, l0, c0);
                const char *name = ident_at(d, off);
                // 1) a same-document declaration (source-derived)
                ParsedFile *pf = parse_doc(d);
                DeclInfo *ds = doc_decls(pf);
                for (usize i = 0; i < ALEN(ds); i++) {
                    if (strcmp(ds[i].name, name ? name : "") != 0) continue;
                    Span sp = ds[i].node->span;
                    int line, col;
                    char *nf = arena_strdup(g_ar, d->uri);
                    diag_line_col(d->path, sp.off, &line, &col);
                    JVal *loc = jobj();
                    jput(loc, "uri", jstr(nf));
                    JVal *rg = jobj();
                    JVal *st = jobj(), *en = jobj();
                    jput(st, "line", jnum((double)(line - 1)));
                    jput(st, "character", jnum((double)(col - 1)));
                    jput(en, "line", jnum((double)(line - 1)));
                    jput(en, "character", jnum((double)col));
                    jput(rg, "start", st);
                    jput(rg, "end", en);
                    jput(loc, "range", rg);
                    result = loc;
                    break;
                }
                // 2) an import binding (the green-check walk, forked)
                if (result->kind == J_NULL && name) {
                    DocCtx c = { .path = d->path, .text = d->text,
                                 .query = name };
                    Worker w;
                    if (worker_start(&w, worker_definition, &c)) {
                        char *r = worker_collect(&w);
                        if (r && strncmp(r, "DEF ", 4) == 0) {
                            char filebuf[1024];
                            int line, col;
                            if (sscanf(r, "DEF %1023s %d %d", filebuf,
                                       &line, &col) == 3) {
                                JVal *loc = jobj();
                                jput(loc, "uri",
                                     jstr(arena_sprintf(g_ar, "file://%s",
                                                        filebuf)));
                                JVal *rg = jobj();
                                JVal *st = jobj(), *en = jobj();
                                jput(st, "line", jnum((double)(line - 1)));
                                jput(st, "character", jnum((double)(col - 1)));
                                jput(en, "line", jnum((double)(line - 1)));
                                jput(en, "character", jnum((double)col));
                                jput(rg, "start", st);
                                jput(rg, "end", en);
                                jput(loc, "range", rg);
                                result = loc;
                            }
                        }
                    }
                }
            }
            send_response(out, id, result);
        } else if (method
                   && strcmp(method, "textDocument/completion") == 0 && id) {
            JVal *td = jget(params, "textDocument");
            const char *uri = jgets(td, "uri");
            Doc *d = uri ? doc_find(uri) : NULL;
            send_response(out, id, d ? q_completion(d) : jarr());
        } else if (method
                   && strcmp(method, "textDocument/formatting") == 0 && id) {
            JVal *td = jget(params, "textDocument");
            const char *uri = jgets(td, "uri");
            Doc *d = uri ? doc_find(uri) : NULL;
            send_response(out, id, d ? q_formatting(d) : jnew(J_NULL));
        } else if (id) {
            // an unknown REQUEST answers MethodNotFound (the law);
            // unknown notifications are ignored
            send_error(out, id, -32601, "method not found");
        }
    }
    return 0;
}
