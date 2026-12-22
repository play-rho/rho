// The trap hook and the error context: the runtime's last-word seam and the
// std/error context wrap. The hook probes run through the real project
// pipeline ("PANIC-HOOK " marker — the fire path rides the composite's core
// route, so a single-file compile cannot arm one); the context chain rides
// the plain std-import pass (STDDEP), and the registration refusal rides the
// plain compile's DIAG voice.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// PANIC-HOOK probes: the hook runs before the exit, so main() never returns
// on a trapping run. The pass in tools/claimcheck.mjs judges the hook's
// captured stdout (template, with ${FILE} the compile path and ${OFFSET} the
// trap record's own offset word), the exit the hook chose (`exit`), the trap
// record's final kind (`record`), and — for the non-trapping shapes — the
// ABI section's hookPath byte beside the ordinary return/stdout/leak checks.
// `debug` compiles with the shadow stack on, the frames' home.
const hookLogs = `fn hook(trap: TrapInfo) {
  println("hook \${trap.kind} \${trap.file} \${trap.offset}");
}

fn main() -> i32 {
  setPanicHook(hook);
  let xs = Array.new[i32]();
  let _ = xs[3];
  return 0;
}
`;

const hookExits = `import "std/process" as process;

fn hook(trap: TrapInfo) {
  println("exit \${trap.kind}");
  process.exit(9);
}

fn main() -> i32 {
  setPanicHook(hook);
  let xs = Array.new[i32]();
  let _ = xs[3];
  return 0;
}
`;

const hookFrames = `fn boom(xs: Array[i32], n: i32) -> i32 {
  if n == 0 {
    return xs[3];
  }
  let v = boom(xs, n - 1);
  return v + 1;
}

fn hook(trap: TrapInfo) {
  println("frames \${trap.frames.len()} \${trap.frames[0]}");
}

fn main() -> i32 {
  setPanicHook(hook);
  let xs = Array.new[i32]();
  let _ = boom(xs, 2);
  return 0;
}
`;

const hookTraps = `fn hook(trap: TrapInfo) {
  println("a");
  let ys = Array.new[i32]();
  let _ = ys[0];
}

fn main() -> i32 {
  setPanicHook(hook);
  let xs = Array.new[i32]();
  let _ = xs[3];
  return 0;
}
`;

const deadRegistration = `fn deadHook(trap: TrapInfo) {
  println("never");
}

fn unused() -> i32 {
  setPanicHook(deadHook);
  return 1;
}

fn main() -> i32 {
  return 0;
}
`;

const armedNoTrap = `fn hook(trap: TrapInfo) {
  println("never");
}

fn main() -> i32 {
  setPanicHook(hook);
  return 4;
}
`;

export const panichook = [
  // The hook fires on the trap, before the exit: kind, source path and the
  // failing site's offset in the hook's own stdout, then the module dies.
  ["panic/hook-logs-kind-location", "PANIC-HOOK " + hookLogs, "", { template: "hook 1 ${FILE} ${OFFSET}\n", record: 1 }],
  // The hook's own status is the run's status: std/process.exit's code
  // reaches the host through RhoExit, the log line already flushed.
  ["panic/hook-chooses-the-exit-code", "PANIC-HOOK " + hookExits, "", { template: "exit 1\n", exit: 9 }],
  // A debug build's frames walk the shadow stack, innermost first: the
  // recursive descent pushed one entry per self call, the outermost names
  // main.
  ["panic/hook-frames-innermost-first", "PANIC-HOOK " + hookFrames, "", { template: "frames 3 boom\n", debug: true }],
  // A trap inside the hook ends the run at once: exactly one hook line, no
  // recursion, the record left holding the trap that started it all.
  ["panic/trap-in-hook-ends-immediately", "PANIC-HOOK " + hookTraps, "", { template: "a\n", record: 1 }],
  // A registration outside the reachable code arms nothing: the module keeps
  // the plain trap path, the section's hookPath byte stays 0, and the run is
  // the ordinary clean one.
  ["panic/dead-registration-arms-nothing", "PANIC-HOOK " + deadRegistration, "", { hookPath: false, ret: 0, out: "" }],
  // A reachable registration with no trap costs nothing at runtime: the run
  // is clean and the section names the hook's presence.
  ["panic/armed-no-trap-runs-clean", "PANIC-HOOK " + armedNoTrap, "", { hookPath: true, ret: 4, out: "" }],
  // The error context: `context` wraps the error carrying the site's
  // message, `?` carries a same-typed Context through, and the Show chain
  // prints newest-message-first. Three hops, one line.
  [
    "stderror/context-chain-three-hops",
    "STDDEP " + `import "std/error";

enum ReadErr {
  Missing,
}

fn read() -> Result[i32, ReadErr] {
  Result.Err(ReadErr.Missing)
}

fn stage() -> Result[i32, error.Context[ReadErr]] {
  Result.Ok(read().context("reading config")?)
}

fn hop2() -> Result[i32, error.Context[error.Context[ReadErr]]] {
  Result.Ok(stage().context("staging")?)
}

fn main() -> i32 {
  match hop2() {
    Result.Err(e) => {
      println("\${e}");
    },
    Result.Ok(_) => {},
  }
  0
}
`,
    "staging: reading config: Missing\n",
    0,
  ],
  // The registration surface resolves in a project build only — the fire
  // path rides the composite's core route, so a lone file's compile refuses
  // with the move-to-a-project voice.
  [
    "panic/registration-refuses-single-file",
    'fn hook(trap: TrapInfo) {\n  println("never");\n}\n\nfn main() -> i32 {\n  setPanicHook(hook);\n  return 0;\n}\n',
    "DIAG",
    { message: "setPanicHook" },
  ],
];
