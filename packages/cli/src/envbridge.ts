/**
 * The `rho_env` bridge for the external wasmtime engine: a WebAssembly text
 * module `rho run --wasmtime` writes beside the run's module and hands
 * wasmtime as `--preload rho_env=<path>`, so an env-reading program runs on
 * the plain WASI engine exactly as it does in-process.
 *
 * THE MECHANISM. wasmtime links no custom imports, but its `--preload` does
 * instantiate a preloaded core module and link its exports under a namespace
 * the main module names — so this module presents std/env's eight scalar
 * functions (the same total, stateless length-then-bytes surface every host
 * binds) while ITS OWN imports are the four standard WASI functions that
 * carry argv and environ (`args_sizes_get`, `args_get`, `environ_sizes_get`,
 * `environ_get`). The first call sizes both lists, grows the bridge's memory
 * to fit, fetches the pointer tables once into the globals, and every
 * function after that is a bounds-checked read over the cached snapshot —
 * an out-of-range index answers -1, the group's own law.
 *
 * THE EXPORTS follow the run's module: `envBridgeWat` names one exported
 * function per `rho_env` import the module declares, forwarding to the
 * implementation whose name is the field's last `.`-segment (the same
 * after-dot law every host's binding applies to a std unit's qualified
 * extern — `env.envArgCount` binds the group's `envArgCount`). A field the
 * group does not cover is exported by nothing, so wasmtime refuses the
 * instantiation naming the pair — the loud refusal an unbound extern gets.
 *
 * THE PARITY. `rho run` answers `process.argv` and `process.env`; the
 * wasmtime spawn passes `--argv0 <label>` (the program's own name the user
 * spelled, never wasmtime's temp module path), the run's operand arguments
 * positionally, and `-S inherit-env=y` (the same environment pass-through
 * the in-process engine applies). One snapshot law, two engines.
 *
 * The text is generated, not stored as a binary blob: wasmtime compiles
 * `.wat` directly, so the bridge reads as the plain module it is, and the
 * export names ride the run's own import section.
 */

/**
 * The eight function names the `rho_env` group implements (the plain
 * spellings a std unit's qualified extern strips to).
 */
const GROUP_FUNCTIONS = new Set([
  "envArgCount",
  "envArgLen",
  "envArgByte",
  "envPairCount",
  "envKeyLen",
  "envKeyByte",
  "envValLen",
  "envValByte",
]);

/** The bridge's body: the WASI imports, the snapshot cache, and the eight implementations under their plain names — everything but the run's forwarding exports and the module's closing paren. */
const BRIDGE_BODY = `(module
  (import "wasi_snapshot_preview1" "args_sizes_get" (func $args_sizes_get (param i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "args_get" (func $args_get (param i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "environ_sizes_get" (func $environ_sizes_get (param i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "environ_get" (func $environ_get (param i32 i32) (result i32)))
  (memory (export "memory") 1)
  ;; The snapshot cache, filled once: sizes at 0..16 (arg count, arg bytes,
  ;; pair count, pair bytes), then the pointer tables and the byte buffers.
  ;; Layout law: atab at 64, abuf after the table, etab after abuf rounded up
  ;; to 4, ebuf after the pair table; memory grows to fit the whole snapshot.
  (global $inited (mut i32) (i32.const 0))
  (global $acnt (mut i32) (i32.const 0))
  (global $ecnt (mut i32) (i32.const 0))
  (global $atab (mut i32) (i32.const 0))
  (global $etab (mut i32) (i32.const 0))
  (func $load
    (if (i32.eqz (global.get $inited))
      (then
        (drop (call $args_sizes_get (i32.const 0) (i32.const 4)))
        (drop (call $environ_sizes_get (i32.const 8) (i32.const 12)))
        (global.set $acnt (i32.load (i32.const 0)))
        (global.set $ecnt (i32.load (i32.const 8)))
        (global.set $atab (i32.const 64))
        ;; The pair table sits behind the arg table and the arg bytes,
        ;; rounded up to a 4-byte boundary.
        (global.set $etab
          (i32.and
            (i32.add
              (i32.add
                (i32.add
                  (i32.mul (global.get $acnt) (i32.const 4))
                  (i32.load (i32.const 4)))
                (global.get $atab))
              (i32.const 3))
            (i32.const -4)))
        ;; Grow memory to fit: ebuf ends at etab + 4*ecnt + pair bytes; the
        ;; delta is the whole needed page count less the one already there.
        (drop
          (memory.grow
            (i32.sub
              (i32.div_u
                (i32.add
                  (i32.add
                    (i32.add (global.get $etab) (i32.mul (global.get $ecnt) (i32.const 4)))
                    (i32.load (i32.const 12)))
                  (i32.const 65535))
                (i32.const 65536))
              (memory.size))))
        (drop (call $args_get (global.get $atab) (i32.add (global.get $atab) (i32.mul (global.get $acnt) (i32.const 4)))))
        (drop (call $environ_get (global.get $etab) (i32.add (global.get $etab) (i32.mul (global.get $ecnt) (i32.const 4)))))
        (global.set $inited (i32.const 1))))
  )
  (func $strlen (param $p i32) (result i32)
    (local $n i32)
    (block $done
      (loop $l
        (br_if $done (i32.eqz (i32.load8_u (i32.add (local.get $p) (local.get $n)))))
        (local.set $n (i32.add (local.get $n) (i32.const 1)))
        (br $l)))
    (local.get $n))
  ;; The '=' position inside pair i's "NAME=VALUE" string, or -1 when the
  ;; entry carries no separator (the key is then the whole entry and the
  ;; value the empty string).
  (func $eqpos (param $i i32) (result i32)
    (local $p i32) (local $m i32) (local $c i32)
    (call $load)
    (local.set $p (i32.load (i32.add (global.get $etab) (i32.mul (local.get $i) (i32.const 4)))))
    (block $done
      (loop $l
        (local.set $c (i32.load8_u (i32.add (local.get $p) (local.get $m))))
        (br_if $done (i32.eqz (local.get $c)))
        (if (i32.eq (local.get $c) (i32.const 61))
          (then (return (local.get $m))))
        (local.set $m (i32.add (local.get $m) (i32.const 1)))
        (br $l)))
    (i32.const -1))
  (func $envArgCount (result i32)
    (call $load)
    (global.get $acnt))
  (func $envArgLen (param $i i32) (result i32)
    (call $load)
    (if (i32.ge_u (local.get $i) (global.get $acnt))
      (then (return (i32.const -1))))
    (call $strlen (i32.load (i32.add (global.get $atab) (i32.mul (local.get $i) (i32.const 4))))))
  (func $envArgByte (param $i i32) (param $j i32) (result i32)
    (local $p i32)
    (call $load)
    (if (i32.ge_u (local.get $i) (global.get $acnt))
      (then (return (i32.const -1))))
    (local.set $p (i32.load (i32.add (global.get $atab) (i32.mul (local.get $i) (i32.const 4)))))
    (if (i32.ge_u (local.get $j) (call $strlen (local.get $p)))
      (then (return (i32.const -1))))
    (i32.load8_u (i32.add (local.get $p) (local.get $j))))
  (func $envPairCount (result i32)
    (call $load)
    (global.get $ecnt))
  (func $envKeyLen (param $i i32) (result i32)
    (local $p i32) (local $eq i32)
    (call $load)
    (if (i32.ge_u (local.get $i) (global.get $ecnt))
      (then (return (i32.const -1))))
    (local.set $p (i32.load (i32.add (global.get $etab) (i32.mul (local.get $i) (i32.const 4)))))
    (local.set $eq (call $eqpos (local.get $i)))
    (if (i32.ge_s (local.get $eq) (i32.const 0))
      (then (return (local.get $eq))))
    (call $strlen (local.get $p)))
  (func $envKeyByte (param $i i32) (param $j i32) (result i32)
    (local $p i32) (local $eq i32)
    (call $load)
    (if (i32.ge_u (local.get $i) (global.get $ecnt))
      (then (return (i32.const -1))))
    (local.set $p (i32.load (i32.add (global.get $etab) (i32.mul (local.get $i) (i32.const 4)))))
    (local.set $eq (call $eqpos (local.get $i)))
    (if (i32.lt_s (local.get $eq) (i32.const 0))
      (then (local.set $eq (call $strlen (local.get $p)))))
    (if (i32.ge_u (local.get $j) (local.get $eq))
      (then (return (i32.const -1))))
    (i32.load8_u (i32.add (local.get $p) (local.get $j))))
  (func $envValLen (param $i i32) (result i32)
    (local $p i32) (local $eq i32)
    (call $load)
    (if (i32.ge_u (local.get $i) (global.get $ecnt))
      (then (return (i32.const -1))))
    (local.set $p (i32.load (i32.add (global.get $etab) (i32.mul (local.get $i) (i32.const 4)))))
    (local.set $eq (call $eqpos (local.get $i)))
    (if (i32.lt_s (local.get $eq) (i32.const 0))
      (then (return (i32.const 0))))
    (call $strlen (i32.add (local.get $p) (i32.add (local.get $eq) (i32.const 1)))))
  (func $envValByte (param $i i32) (param $j i32) (result i32)
    (local $p i32) (local $eq i32) (local $len i32)
    (call $load)
    (if (i32.ge_u (local.get $i) (global.get $ecnt))
      (then (return (i32.const -1))))
    (local.set $p (i32.load (i32.add (global.get $etab) (i32.mul (local.get $i) (i32.const 4)))))
    (local.set $eq (call $eqpos (local.get $i)))
    (if (i32.lt_s (local.get $eq) (i32.const 0))
      (then (return (i32.const -1))))
    (local.set $len (call $strlen (i32.add (local.get $p) (i32.add (local.get $eq) (i32.const 1)))))
    (if (i32.ge_u (local.get $j) (local.get $len))
      (then (return (i32.const -1))))
    (i32.load8_u (i32.add (i32.add (local.get $p) (i32.add (local.get $eq) (i32.const 1))) (local.get $j))))
`;

/**
 * The bridge for one run's module: the body above plus one forwarding
 * export per `rho_env` field the module declares — each calling the
 * implementation the field's last `.`-segment names (a std unit's extern
 * arrives qualified, `env.envArgCount`, and binds the plain one; a
 * program's own declaration is already plain). A field whose stripped name
 * the group does not carry is exported by nothing, so wasmtime refuses the
 * instantiation naming the pair. An empty list still yields the body (the
 * caller only spawns the bridge for a module that declares the namespace).
 */
export function envBridgeWat(fields: string[]): string {
  const header = `;; The rho_env bridge: std/env's group over the WASI argv and environ this
;; engine carries. Generated per run — the exports follow the run module's
;; own rho_env imports.
`;
  const exports: string[] = [];
  for (const field of fields) {
    const plain = field.includes(".") ? field.slice(field.lastIndexOf(".") + 1) : field;
    if (!GROUP_FUNCTIONS.has(plain)) continue;
    const sig =
      plain === "envArgCount" || plain === "envPairCount"
        ? "(result i32)"
        : plain === "envArgLen" || plain === "envKeyLen" || plain === "envValLen"
          ? "(param i32) (result i32)"
          : "(param i32 i32) (result i32)";
    const args =
      sig === "(result i32)" ? "" : sig === "(param i32) (result i32)" ? "(local.get 0)" : "(local.get 0) (local.get 1)";
    exports.push(`  (func (export ${JSON.stringify(field)}) ${sig} (call $${plain} ${args}))`);
  }
  return header + BRIDGE_BODY + (exports.length > 0 ? `${exports.join("\n")}\n)` : ")");
}

/**
 * The `rho_process` fields the process bridge serves: exit forwards to the
 * engine's own `proc_exit` (the process ends natively, status and all) and
 * the cancellation poll answers 0 — a wasmtime run is never cancelled (the
 * engine's own signals end the process). `armInterrupt` is served by
 * nothing: the CLI refuses the run naming the field before any spawn, and
 * a hand-spawned engine answers the missing export at instantiate — the
 * loud refusal, either way.
 */
const PROCESS_FUNCTIONS = new Set(["procExitHost", "cancelPoll"]);

/**
 * The bridge for one run's `rho_process` imports: the WASI proc_exit import
 * plus one export per served field the module declares (the after-dot law
 * again — a std unit's extern arrives qualified). An empty list yields the
 * body; the caller only spawns the bridge for a module that declares the
 * namespace.
 */
export function processBridgeWat(fields: string[]): string {
  const header = `;; The rho_process bridge: std/process's group over the WASI proc_exit this
;; engine carries. Generated per run — the exports follow the run module's
;; own rho_process imports.
`;
  const exports: string[] = [];
  for (const field of fields) {
    const plain = field.includes(".") ? field.slice(field.lastIndexOf(".") + 1) : field;
    if (!PROCESS_FUNCTIONS.has(plain)) continue;
    if (plain === "procExitHost") {
      exports.push(`  (func (export ${JSON.stringify(field)}) (param i32) (call $proc_exit (local.get 0)))`);
    } else {
      exports.push(`  (func (export ${JSON.stringify(field)}) (result i32) (i32.const 0))`);
    }
  }
  const body = `(module
  (import "wasi_snapshot_preview1" "proc_exit" (func $proc_exit (param i32)))
  ;; wasmtime's WASI bindings read the calling instance's own memory, so the
  ;; bridge carries the one-page export the env bridge carries too.
  (memory (export "memory") 1)
`;
  return header + body + (exports.length > 0 ? `${exports.join("\n")}\n)` : ")");
}
