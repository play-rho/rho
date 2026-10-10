# Phase E — LSP and plugins (0.2.x+; after Phase P, BEFORE the native backends — priority order set 2026-10-01; on the frozen grammar — 0.1.x is standard-library completion only)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

- [x] **E1.1** Language server wrapping the compiler's check layer:
      diagnostics, hover, go-to-definition, completion, format —
      byte-identical diagnostics with `rho check`; time-capped
      requests; a hung server degrades to no-LSP, never wrong
      answers. Style hints (never-written `mut`) are hints, never
      errors.
      [landed 2026-10-04: `rho lsp` (boot/src/lsp.c) — stdio
      JSON-RPC with full-sync documents. Diagnostics run the REAL
      pipeline (mods_load + check_graph) over an in-memory overlay
      (mods_overlay_set: unsaved buffers check identically; the
      loader's entry gate honors it) in a forked worker with a 4s
      wall cap — a timeout publishes nothing and notes the
      degradation, never wrong answers; the rendered lines ARE
      `rho check`'s bytes (same diag sink), converted to ranges.
      hover reports the source signature of the named decl (what
      the declaration literally says — params/ret from the parse
      tree, never inferred); go-to-definition walks the document's
      own decls first, then the green-check import bindings
      (forked worker: home item spans across the module graph);
      completion offers the document's decl names + the keyword
      set; formatting is one whole-document edit through the fmt
      law (byte-identical with `rho fmt`). Unknown requests answer
      MethodNotFound; unknown notifications are ignored. White-box
      lsptest.c: the JSON law (round-trip + escapes + surrogate
      pairs + refusals), framing (two frames + EOF), and the
      scripted session (tools/lsp_e2e.py: diagnostics
      byte-identity vs `rho check` incl. the line, hover, def,
      completion, fmt byte-identity vs `rho fmt`, MethodNotFound,
      shutdown/exit codes).]
- [x] **E1.2** Editor/site plugins per docs/ecosystem.md (prettier
      plugin embedding the fmt wasm; vite plugin for .rho → wasm),
      each pinned byte-identical to the CLI.
      [landed 2026-10-04: packages/prettier-plugin-rho +
      packages/vite-plugin-rho over ONE shared embedding
      (rhowasm.js — the self compiler module `rho.wasm`, boot-built
      by the Makefile target, run under Node's WASI preview1 with
      staged trees; fmt came to the self CLI with it: zz_selfcli's
      fmt verb prints the canonical text, boot's fmt law). The
      prettier plugin formats whole-document (rho's printer IS
      canonical — no prettier-side decisions) through async
      preprocess; the vite plugin emits each .rho module's compiled
      artifact as an asset (default export = the asset URL).
      Acceptance (both test.js, gate leg 2h): fmt output
      byte-identical to `rho fmt`; compiled artifacts byte-identical
      to the SAME compiler generation through rho-self (cross-
      compiler bytes are not the law — behavior parity is); the
      fixpoint through the wasm; refusals refuse loudly.]
