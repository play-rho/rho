// emit.h — the emitter (B6.3): checked programs to wasm modules.
//
// The kernel is installed first (its functions and wasi imports take
// the low indices); user functions follow in deterministic order
// (modules in BFS load order, declarations in source order). The
// sem table carries every resolution the emitter needs — the AST is
// never re-resolved.

#ifndef EMIT_H
#define EMIT_H

#include "mods.h"
#include "wasm.h"

// Requires check_graph to have run over g (the sem table populated).
// Returns NULL + diagnostics when a construct outside the emitted
// waves was reached.
WModule *emit_program(ModGraph *g);

// The test verb's program (B8.2): same pipeline, but `entry` (a
// checked unit fn — the wrapper of one test block) is _start's
// callee instead of main. main still emits when present.
WModule *emit_program_with_entry(ModGraph *g, Node *entry);

// The -g switch (B8.3, spec §7): full names in the name section.
extern bool g_emit_debug_names;
// W.0.2.3h h4 (D19): the target profile — atomic emission is a
// build-time fact; false (the default wasm32-wasi) refuses every
// atomic op with a named diagnostic (never probed)
extern bool g_emit_threads;

#endif // EMIT_H
