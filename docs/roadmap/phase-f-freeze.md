# Phase F — freeze and 0.1.0 (after B9.3; before Phase S)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

- [x] **F1.1** The gate (B9.3) green with no empty conformance rows —
      boot is done.
- [x] **F1.2** Tag `v0.1.0` — the boot-era language, complete and
      frozen: grammar, type system, prelude, and panic catalog never
      change on boot's side again (spec §10).
- [x] **F1.3** Freeze audit: a written pass of the four spec documents
      against the implementation — every law lands in 0.1.0 or is
      listed as 0.2.0 work on the self-hosted side; nothing is
      silently deferred (docs/freeze-audit.md).
- [x] **F1.4** (re-opened surface, before the tag is re-cut) Bare
      variant constructors in expression position (`Ok(1)`,
      `Some(v)`, `None`, user-enum `Red(..)`): consumer-directed
      resolution per `syntax.md` §6.2 / `type-system.md` §18,
      reusing the B7.5 want-threading — the name is tried as a
      variant of the consumer's enum after ordinary name/function
      resolution, and a bare name with no determining consumer is
      refused. spec §6.2/§7/§18 + the §11 map; tests
      lang/bare_variants + diag/bare_ctor_infer. `v0.1.0` is re-cut
      on this commit (spec §10: 0.1.0 freezes the surface).
- [x] **F1.5** (re-opened surface, before the tag is re-cut) The
      format-placeholder directive grammar — `printf`/`eprintf`/
      `format` grow `{:spec}` on top of bare `{}`: alignment
      `<`/`>`/`^` (numbers right, text left, center floors left),
      `'0'`+width zero-fill (sign first), width 1..=1024
      (space, never truncates), `.prec` 0..=99 (floats: fixed
      notation, half-even on the exact value, `.0` no point),
      bases `x`/`X`/`o`/`b` (integers: the declared width's
      two's-complement bits, unsigned, no prefix), and the
      `{{`/`}}` escapes with stray braces as compile errors —
      every directive type-checked against its argument (§16).
      WHY NOW: the self-hosted compiler (Phase H) is written in
      strictly-0.1.0 rho and its whole diagnostic/dump layer is
      print-dense (wasm byte dumps, LEB128 text, column carets —
      std/wasm's tests already hand-forged to_hex); after Phase H
      starts, boot-side surface changes would rewrite compiler
      source instead of one wave. Mechanism: the shared scan law
      in boot fmtdir.c/h (one law, checker and emitter); kernel
      grows four render tails (k.sprint_bits, k.sprint_f64_fix,
      k.sb_fill, k.sb_zfill) + the append fill twin k.append_ch —
      audited in the same commit; printf becomes the builder walk
      + ONE fd_write (the B6.3 accumulation promise); format()
      rides the same walk. RIDERS (both latent, both caught by
      F1.5 probes): print_f64's 17-digit round-up carry walked
      with wrong br depths (if-frames count) — a 9-chain rounded
      through one digit and exited (0.000101432204246521 printed
      ...5209); sb_cat's move-retire compared r to itself after a
      tee — every builder growth leaked its old block. spec §5
      (grammar) + §9 (kernel growth) + type-system §16 (type
      agreements); tests print/directives, print/format_directives,
      diag/fmt_dir_base, diag/fmt_dir_prec, diag/fmt_dir_zero,
      diag/fmt_stray_brace, diag/fmt_dir_syntax, diag/fmt_dir_count;
      std/wasm's to_hex re-forged on {:02x} (the first consumer);
      canary re-stamped (printf emission changed). `v0.1.0` re-cut
      on the merge of f1.5-format-directives.
