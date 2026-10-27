# Phase W.0.5 — the portability line: Windows (0.5.0; registered 2026-10-28, session 95)

Everything the language needs on POSIX-class hosts lands first
(the debuggability register in the Phase N file, the
runtime-surface register in the Phase W file); this file owns the
windows port as its own release, per the user directive. Back to
[TODO.md](../../TODO.md).

- [ ] **W.0.5 — THE WINDOWS LINE (PE/COFF + Win64)**: the
  phase-h note named it early — windows rides PE + DLL-import
  kernel tails, no raw-syscall story. Four arcs, in order:
  (a) the PE/COFF writer (sections, the import address table,
  relocation forms — the macho/elf writers' own law: deterministic
  bytes, the pair discipline from the first fixture); (b) the
  Win64 ABI isel (the amd64 SysV twin: shadow space, the
  callee-saved set, unwind — fp-chain first, SEH only if the
  backtrace row demands it); (c) the kernel tails (ntdll/
  kernel32 imports for the k.* seats — alloc, io, the exec
  family via CreateProcess on the NATRUN dispatch table's
  reserved windows row); (d) signing policy — none by default
  (unsigned PE runs locally; Authenticode is a distribution
  concern, not a build concern). Cross-produced from the mac/
  linux seats (the elf cross-seats prove the pattern). The
  generation-lag law rides whole: the first windows child is
  minted through the wasmtime lane, never interpreted.
