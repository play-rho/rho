// The dynamic-kind claims: the builtin `dynamic` surface — a JavaScript
// value held opaque — driven through the REAL web glue the `--web` build
// ships. Each probe compiles through the pipeline, generates the glue
// (the CLI's own generator), loads the module against a recorded host,
// and pins what crossed: the held-opaque doors (get/has/index/set/call/
// json), the streaming `for` walk over a JS iterable, Show's JSON form,
// and the leaf conversion `d as? T` (Result[T, JsError]). The host is
// recorded the way packages/cli/test/web-dynamic.test.mjs records it:
// `load` answers the object, `observe` takes every dynamic that crosses
// back, and the probe asserts identity and order on the recordings.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. The marker in the expected-output slot ("WEB-DYN" here)
// selects the specialized pass the runner in tools/claimcheck.mjs carries.

// The extern header every probe rides: `load` answers the host value the
// probe holds opaque, `observe` takes a dynamic back (returning 0 — the
// i32 the module ignores).
const HEAD = 'extern "host" fn load() -> dynamic;\nextern "host" fn observe(v: dynamic) -> i32;\n\n';

/** The recorded host: `load` answers `obj`, `observe` appends to `observed`. */
function recordedHost(obj) {
  const observed = [];
  return {
    host: obj,
    observed,
    options: {
      imports: {
        host: {
          load: () => obj,
          observe: (v) => {
            observed.push(v);
            return 0;
          },
        },
      },
    },
  };
}

export const dynamic = [
  // ---- the held-opaque doors ----
  // get: a chained read reaches the nested host leaf and the leaf crosses
  // back as the host's OWN string — identity intact, the object table's
  // row answered — and the read's shells release cleanly.
  ["dynamic/get-reads-nested-identity", HEAD + `pub fn readNested() -> i32 {
  let name = load().get("user").get("name");
  return observe(name);
}

fn main() -> i32 { 0 }
`, "WEB-DYN", {
    host: () => recordedHost({ user: { name: "Ada" } }),
    run: (app, made) => {
      if (app.readNested() !== 0) throw new Error("readNested returned " + app.readNested() + ", want 0");
      if (made.observed.length !== 1) throw new Error("one observation must cross, got " + made.observed.length);
      if (made.observed[0] !== made.host.user.name) throw new Error("the leaf must be the host's own string, got " + JSON.stringify(made.observed[0]));
      return made.observed[0];
    },
    want: "Ada",
  }],
  // has: the host object's own keys answer true, a missing key answers
  // false, and the probes cross no dynamic value at all.
  ["dynamic/has-answers-own-keys", HEAD + `pub fn hasKey() -> bool {
  return load().has("user");
}

pub fn hasMissing() -> bool {
  return load().has("nope");
}

fn main() -> i32 { 0 }
`, "WEB-DYN", {
    host: () => recordedHost({ user: { name: "Ada" } }),
    run: (app, made) => {
      const yes = app.hasKey();
      const no = app.hasMissing();
      if (yes !== true || no !== false) throw new Error("has answered " + JSON.stringify([yes, no]) + ", want [true, false]");
      if (made.observed.length !== 0) throw new Error("has crosses no dynamic values, got " + made.observed.length);
      return [yes, no];
    },
    want: [true, false],
  }],
  // index: the host array's element crosses back in its own identity.
  ["dynamic/index-reads-elements", HEAD + `pub fn indexFirst() -> i32 {
  let first = load().get("items").index(0);
  return observe(first);
}

fn main() -> i32 { 0 }
`, "WEB-DYN", {
    host: () => recordedHost({ items: [10, 20, 30] }),
    run: (app, made) => {
      if (app.indexFirst() !== 0) throw new Error("indexFirst returned " + app.indexFirst() + ", want 0");
      if (JSON.stringify(made.observed) !== "[10]") throw new Error("index(0) observed " + JSON.stringify(made.observed) + ", want [10]");
      return made.observed[0];
    },
    want: 10,
  }],
  // set: the value lands in the host's own object and get reads it back.
  ["dynamic/set-writes-host-object", HEAD + `pub fn setThenGet() -> i32 {
  let d = load();
  d.set("tag", "rho");
  let back = d.get("tag");
  return observe(back);
}

fn main() -> i32 { 0 }
`, "WEB-DYN", {
    host: () => recordedHost({}),
    run: (app, made) => {
      if (app.setThenGet() !== 0) throw new Error("setThenGet returned " + app.setThenGet() + ", want 0");
      if (made.host.tag !== "rho") throw new Error("the set must write the host's own object, got " + JSON.stringify(made.host.tag));
      if (JSON.stringify(made.observed) !== '["rho"]') throw new Error("get after set observed " + JSON.stringify(made.observed) + ', want ["rho"]');
      return made.observed[0];
    },
    want: "rho",
  }],
  // call: the method dispatches through the call door with converted
  // arguments, and the method's answer crosses back.
  ["dynamic/call-dispatches-method", HEAD + `pub fn callMethod() -> i32 {
  let sum = load().get("calc").call("add", 5, 7);
  return observe(sum);
}

fn main() -> i32 { 0 }
`, "WEB-DYN", {
    host: () => recordedHost({ calc: { add: (a, b) => a + b } }),
    run: (app, made) => {
      if (app.callMethod() !== 0) throw new Error("callMethod returned " + app.callMethod() + ", want 0");
      if (JSON.stringify(made.observed) !== "[12]") throw new Error("the method's answer observed " + JSON.stringify(made.observed) + ", want [12]");
      return made.observed[0];
    },
    want: 12,
  }],
  // json + Show: the printer and the json() door spell ONE text —
  // stringify's own face, the function-valued property dropping while its
  // object stays.
  ["dynamic/json-form-show-face", HEAD + `pub fn showForm() -> string {
  return load().show();
}

pub fn jsonForm() -> string {
  return load().json();
}

fn main() -> i32 { 0 }
`, "WEB-DYN", {
    host: () => recordedHost({ user: { name: "Ada" }, items: [10, 20, 30], count: 7, calc: { add: (a, b) => a + b } }),
    run: (app) => {
      const form = '{"user":{"name":"Ada"},"items":[10,20,30],"count":7,"calc":{}}';
      if (app.showForm() !== form) throw new Error("show() spelled " + JSON.stringify(app.showForm()) + ", want " + JSON.stringify(form));
      if (app.jsonForm() !== form) throw new Error("json() spelled " + JSON.stringify(app.jsonForm()) + ", want " + JSON.stringify(form));
      return app.jsonForm();
    },
    want: '{"user":{"name":"Ada"},"items":[10,20,30],"count":7,"calc":{}}',
  }],

  // ---- the streaming `for` walk over a JS iterable ----
  // Any [Symbol.iterator] value walks — not only arrays: a JS Set's
  // members cross in insertion order, each in its own identity, and the
  // walk's iterator, wrappers and elements all release.
  ["dynamic/for-walk-streams-iterable", HEAD + `pub fn iterateItems() -> i32 {
  let mut seen = 0;
  for v in load().get("items") {
    observe(v);
    seen += 1;
  }
  return seen;
}

fn main() -> i32 { 0 }
`, "WEB-DYN", {
    host: () => recordedHost({ items: new Set([10, 20, 30]) }),
    run: (app, made) => {
      const seen = app.iterateItems();
      if (seen !== 3) throw new Error("the walk yielded " + seen + " elements, want 3");
      if (JSON.stringify(made.observed) !== "[10,20,30]") throw new Error("the members crossed as " + JSON.stringify(made.observed) + ", want [10,20,30]");
      return seen;
    },
    want: 3,
  }],

  // ---- the leaf conversion `d as? T` -> Result[T, JsError] ----
  // The Ok arm: the leaf converts and the Ok value crosses back as the
  // host's OWN number (identity on Ok — the set door's keepable copy
  // carries the same value the host tree held).
  ["dynamic/as-leaf-ok-identity", HEAD + `pub fn castLeaf() -> i32 {
  let d = load();
  let r = d.get("count") as? i32;
  match r {
    Result.Ok(v) => { d.set("seen", v); return 1; }
    Result.Err(e) => { d.set("seen", e.message); return 2; }
  }
}

fn main() -> i32 { 0 }
`, "WEB-DYN", {
    host: () => recordedHost({ count: 7 }),
    run: (app, made) => {
      const arm = app.castLeaf();
      if (arm !== 1) throw new Error("the Ok arm must answer 1, got " + arm);
      if (made.host.seen !== 7) throw new Error("the Ok value must cross as the host's own 7, got " + JSON.stringify(made.host.seen));
      return arm;
    },
    want: 1,
  }],
  // The Err arm: a mismatched leaf builds the JsError from the caught
  // refusal's two facts, and the message is the boundary's own phrase —
  // the exact two facts (the door, the demanded type and range) the
  // throws law keeps.
  ["dynamic/as-leaf-err-phrase", HEAD + `pub fn castLeaf() -> i32 {
  let d = load();
  let r = d.get("count") as? i32;
  match r {
    Result.Ok(v) => { d.set("seen", v); return 1; }
    Result.Err(e) => { d.set("seen", e.message); return 2; }
  }
}

fn main() -> i32 { 0 }
`, "WEB-DYN", {
    host: () => recordedHost({ count: "not a number" }),
    run: (app, made) => {
      const arm = app.castLeaf();
      if (arm !== 2) throw new Error("the Err arm must answer 2, got " + arm);
      const phrase = "rho_extern_js.dynamic.as.i32: parameter 'value' must be an i32 (integer in [-2147483648, 2147483647])";
      if (made.host.seen !== phrase) throw new Error("the Err message must be the boundary's own phrase, got " + JSON.stringify(made.host.seen));
      return made.host.seen;
    },
    want: "rho_extern_js.dynamic.as.i32: parameter 'value' must be an i32 (integer in [-2147483648, 2147483647])",
  }],

  // The conversion loop: fifty Result trees build and drop through the
  // same door and the heap stays balanced — each binding's scope end pays
  // its tree back.
  ["dynamic/as-leaf-loop-balanced", HEAD + `pub fn castLoop() -> i32 {
  let d = load();
  let mut sum = 0;
  let mut i = 0;
  while i < 50 {
    let r = d.get("count") as? i32;
    match r {
      Result.Ok(v) => { sum += v; }
      Result.Err(_) => { sum -= 1; }
    }
    i += 1;
  }
  return sum;
}

fn main() -> i32 { 0 }
`, "WEB-DYN", {
    host: () => recordedHost({ count: 7 }),
    run: (app) => {
      const sum = app.castLoop();
      if (sum !== 350) throw new Error("fifty Ok arms must sum 350, got " + sum);
      return sum;
    },
    want: 350,
  }],
];
