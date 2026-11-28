// mods.h — the module system (B3.1/B3.2): one file = one module,
// two lookup bases, std reserved, packages behind lib.rho facades,
// use closures for the checker.
//
// Law (spec module-system): `use a.b.c` resolves against the user's
// directory then the entry's; the final segment binds a module first
// (file or package facade) and only then a public item; ambiguity
// errors name both paths; interior files of a package are private to
// it; subpackages are closed; `pub use` (facades only) is the
// re-export monopoly; root consts have prelude status; `main` lives
// only in the root module; BFS load with cycle detection.

#ifndef MODS_H
#define MODS_H

#include "parse.h"

typedef struct Module Module;
typedef struct ModGraph ModGraph;

typedef enum {
    BIND_MODULE,   // a module binding (access stays qualified)
    BIND_ITEM,     // a public item (used unqualified)
} BindKind;

typedef struct Binding {
    BindKind kind;
    Sym name;          // the binding name (as-name applied)
    Module *m;         // BIND_MODULE: the target module
    Node *item;        // BIND_ITEM: the declaration node
    Module *home;      // BIND_ITEM: the item's home module
    const char *src;   // W.R19 A8: the binding use's dotted source
                       // ('std.text', 'seat.*') — the collision law's
                       // "naming both" seat (module-system §2)
} Binding;

struct Module {
    const char *path;      // file path as opened
    const char *dir;       // containing directory
    const char *pkg_dir;   // package directory (lib.rho owner); NULL if none
    Sym name;              // file stem ("lib" for facades)
    bool is_facade;
    bool is_root;
    ParsedFile *pf;
    Map *items;            // own declarations: name string -> Node*
    Map *imports;          // use bindings: name -> Binding*
    Map *reexports;        // pub use bindings (facades): name -> Binding*
    Module **closure;      // B3.2: transitive use closure (incl. self)
    int load_state;        // 0 new, 1 visiting, 2 done
};

struct ModGraph {
    Module *root;
    Module **modules;      // BFS load order
    Map *by_path;
    bool ok;
};

// Load the module graph from an entry .rho file. Diagnostics record
// refusals (ambiguity, privacy, cycles, missing files, main misuse);
// `ok` is false when any did.
ModGraph *mods_load(const char *entry_path);

// The --dump-types post-check type map over a loaded, checked
// graph (dump.c, H0.1): modules in BFS order, declarations and
// binders in source order.
const char *dump_types(ModGraph *g);

// The reserved std/ directory, resolved against the compiler
// executable (deterministic — never the environment).
const char *mods_std_dir(void);

// The nearest ancestor of the root module's dir carrying vendor/
// (the rho-pkg layout, Phase P), or NULL — a first-segment use base.
const char *mods_vendor_dir(const char *root_dir);

// Shared loader pieces (the checker's prelude reuse).
bool mod_load_file_into(Module *m);

// The LSP overlay (Phase E): in-memory documents override disk reads
// (normalized \n-only text); path must be exactly the module path.
void mods_overlay_set(const char *path, const char *norm_text);
bool mods_overlay_has(const char *path);
const char *mod_dir_of(const char *path);

// §29 (W.0.3.0a): the field-visibility predicate — is `path` inside
// package directory `pkg`? The item-privacy law's own check, shared.
bool mods_path_in_package(const char *path, const char *pkg);

#endif // MODS_H
