// The constant-stack recursion laws: the default build's tail-recursion
// elimination (a function whose recursive calls are ALL tail calls becomes
// one `while` loop — self recursion and the strongly connected mutual
// component alike — so a run of N tail iterations uses one stack frame
// where plain recursion overflows the wall) and the opt-in `tail-call`
// tier's engine form (a lowered tail call the RC pass left as an adjacent
// `call` + `return` pair — the shapes the rewrite leaves plain — emits the
// proposal's `return_call`, held by the TAILCALL pass over the
// disqualified mutual cycle: one non-tail cross edge keeps the component
// out of the trampoline, the tier turns it into a constant-depth chain,
// and the `rho_abi` section records the tier per byte).
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const tailrec = [
  // The mutual form: the ping/pong component eliminates into one
  // trampoline — 100,000 alternating tail calls complete in constant
  // stack with the exact accumulated answer (the self form's depth proof
  // is runtime.mjs's tco/count-1e6; the mutual SCC is the claim here).
  ["tco/mutual-pingpong", `fn ping(n: i64, acc: i64) -> i64 {
  if n == 0 {
    return acc;
  }
  return pong(n - 1, acc + 1);
}
fn pong(n: i64, acc: i64) -> i64 {
  if n == 0 {
    return acc;
  }
  return ping(n - 1, acc + 2);
}
fn main() -> i32 {
  let total = ping(100000, 0);
  return if total == 150000 {
    9
  } else {
    1
  };
}
`, "", 9],

  // The qualification law: a tail position inside an `if`/`else` arm, a
  // match's block-shaped arm and its catch-all arm all qualify — one
  // eliminated loop walks 100,000 mixed-shape calls to the exact base.
  ["tco/qualified-arms", `fn walk(n: i32) -> i32 {
  if n == 0 {
    return 42;
  }
  match n % 3 {
    0 => { walk(n - 1) },
    _ => walk(n - 2),
  }
}
fn main() -> i32 {
  return walk(100000);
}
`, "", 42],

  // The tier's engine form (the TAILCALL pass compiles the tier
  // declaration and requires the recorded mark): the anchor probe makes
  // odd -> even a non-tail edge, so the SCC rewrite declines the whole
  // component and `return even(n - 1)` stays an adjacent `call` +
  // `return` pair — exactly the shape the emitter answers with
  // `return_call` under the tier, turning a run that would climb one
  // frame per link into a constant-depth chain.
  ["tailcall/tier-disqualified-cycle", "TAILCALL " + `fn even(n: i64) -> bool {
  if n == 0 {
    true
  } else {
    return odd(n - 1);
  }
}
fn odd(n: i64) -> bool {
  if n == 0 {
    false
  } else {
    let anchor = even(0);
    if n < 0 && anchor {
      return false;
    }
    return even(n - 1);
  }
}
fn main() -> i32 {
  if even(500000) {
    1
  } else {
    0
  }
}
`, "", 1],
];
