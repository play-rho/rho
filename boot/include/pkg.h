// pkg.h — the rho-pkg verbs (Phase P): manifest, lockfile, vendor.
//
// A package is a directory behind a lib.rho facade (the module
// system's own law); `std` stays reserved. The verbs fetch, pin, and
// lay out trees that `rho build` already consumes: installed packages
// materialize flat under `vendor/`, which the module loader treats as
// a first-segment lookup base — a vendored package's `..`-relative
// path references stay sibling-exact under the flat layout.
//
// All refusals are named diagnostics returned as error strings; the
// CLI wrapper prints them and exits 2 (the usage class — unknown dep,
// cycle, std collision, malformed rho.toml).

#ifndef PKG_H
#define PKG_H

#include "rho.h"

// ---- SHA-256 (the lockfile content digest) ---------------------------

typedef struct {
    u32 h[8];
    u64 len;
    u8  buf[64];
    usize pend;
} Sha256;

void sha256_init(Sha256 *s);
void sha256_update(Sha256 *s, const void *data, usize n);
void sha256_final(Sha256 *s, u8 out[32]);
void sha256_hex(const u8 digest[32], char out[65]);

// ---- manifest (rho.toml) ----------------------------------------------
//
// The accepted grammar is exactly what the writer emits:
//   name = "ident"
//   version = "x.y.z"
//   [deps]                      (optional section)
//   depname = { path = "relpath" }
//   depname = { git = "url", rev = "rev" }

typedef struct {
    const char *name;     // vendored package name (the dep key)
    const char *path;     // path dep: relative to the owning manifest
    const char *git_url;  // git dep: the clone URL (NULL for path deps)
    const char *git_rev;  // git dep: the pinned rev (may be NULL)
} PkgDep;

typedef struct {
    const char *name;
    const char *version;
    PkgDep *deps;         // kept sorted by name (the writer's order)
} Manifest;

// Both return NULL on success or a named diagnostic (arena memory).
char *pkg_manifest_parse(const char *text, Manifest *out);
char *pkg_manifest_write(const Manifest *m);   // deterministic text

// ---- the verbs ---------------------------------------------------------
//
// `root` is the directory carrying rho.toml. Every verb returns NULL
// on success or a named diagnostic; diagnostics exit 2 at the CLI.

char *pkg_cmd_init(const char *root, const char *name);
// `src` is a path or a git URL; `extra` is the optional second word
// (a name for path deps, a rev for git deps).
char *pkg_cmd_add(const char *root, const char *src, const char *extra);
char *pkg_cmd_install(const char *root);    // materialize vendor/
char *pkg_cmd_lock(const char *root);       // resolve + write rho.lock
char *pkg_cmd_vendor(const char *root);     // rm vendor/, then install

// pkg build discipline check (the CLI then runs the normal build):
// refuses when the lock names a package vendor/ does not carry.
char *pkg_build_check(const char *entry_path);

// The `rho pkg <sub-verb>` CLI (argv already past "pkg"). Returns the
// process exit code; refusals print and exit 2. `pkg build` never
// reaches here (main re-enters the normal build parser under the pkg
// discipline flag).
int pkg_cli(const char *sub, int argc, char **argv);

#endif // PKG_H
