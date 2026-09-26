// emit.h — the wasm emitter surface.

#ifndef EMIT_H
#define EMIT_H

#include "sem.h"
#include "mods.h"
#include "wasm.h"
#include "kernel.h"

// Emits the whole checked program; returns the serialized module.
// The buffer is heap-owned (free with free()).
uint8_t *emit_program(Arena *ar, ModGraph *g, size_t *out_len);

#endif // EMIT_H
