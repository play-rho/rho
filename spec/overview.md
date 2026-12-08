# rho 0.1.x Language Overview

## 1. Design Principles

1. **WebAssembly-first, Native-ready**: Emit clean, standard WebAssembly (linear memory + WASI) while keeping the IR and memory model portable to future native backends.
2. **Deterministic Memory Management**: Reference counting (Perceus/ARC-style) inserted and verified in a dedicated IR pass. Heap objects carry an 8-byte header (`strong_rc: u32`, `weak_rc: u32`) from day one so `weak[T]` requires no layout redesign.
3. **Orthogonal, Low-Noise Syntax**: Expression-oriented (`if`, `match`, blocks return values), immutable by default (`let` vs `let mut`), no `null`, no exceptions (`Result[T, E]` + `?`).
4. **LSP as a First-Class Citizen**: Error-recovering parser, full source spans, mandatory top-level function type annotations for fast incremental checking.

## 2. Type System

### Primitive Types (Full Wasm Coverage)
- Integers: `i32`, `i64`, `byte` (`u8`)
- Floats: `f32`, `f64`
- Other primitives: `bool`, `char` (Unicode scalar), `string` (UTF-8 immutable), `unit`

### Composite & Generic Types
- `struct Name[T] { field: T }`
- `enum Name[T] { Variant(T), Empty }`
- Function types & closures: `fn(A, B) -> C`
- Weak references: `weak[T]`
- Traits: `trait Eq { ... }` / `impl Eq for T { ... }`

### Standard Built-in & Core Collection Types
- `Option[T]` (`Some(T)` | `None`)
- `Result[T, E]` (`Ok(T)` | `Err(E)`)
- `Array[T]` — growable contiguous sequence
- `Map[K, V]` — hash map
- `Set[T]` — hash set
- `Bytes` — mutable/sliceable byte buffer for I/O and binary formats

## 3. Compiler Pipeline

```text
Source (.rho)
  -> Lexer (tokens + spans)
  -> Parser (CST/AST with error recovery)
  -> Type Checker & Exhaustiveness Checker
  -> Lowering to Mid-level IR
  -> RC Insertion Pass (dup/drop) + IR Balance Verifier
  -> Wasm Binary Emitter (.wasm)
```

## 4. Milestones

- **M1**: Lexer, Parser, TypeChecker, IR + RC pass, Wasm Emitter for primitives, functions, structs, enums, `match`, generics, closures.
- **M2**: Traits, modules (`pub`/`import`), `Result` + `?`, `weak[T]`, core collections (`Array`, `Map`, `Set`, `Bytes`), `rho fmt`.
- **M3**: Rich diagnostics, `@play-rho/lsp`, VS Code extension, browser Playground.
- **M4**: Benchmarks, spec freeze, `0.1.0` npm release -> begin `0.2.x` self-hosting.
