// The directory-module merge's claims: a unit split into an entry
// (`mod.rho`), a sibling file, and a sub-module directory — the files share
// ONE namespace inside the module (a split is cut and paste: the sibling
// spells the entry's enum by its BARE name, no import), the sub-module
// imports as its own module over the parent's namespace, and a consumer
// matches on the merged enum AT DEPTH — tuple elements, or-alternatives,
// at-bindings, and Option payload depth all pin exact values through the
// real multi-file pipeline.
//
// "SUBMOD <main-source>" selects the runner's SUBMOD pass, which compiles
// the main against the inline fixture this file exports (submodResolve):
// `geom` — the entry plus its sibling `shape.rho` — answered as a
// ResolvedModule, the sub-module `geom/lattice` as its own directory entry,
// and `bags` — the duplicate-name fixture the refusal probe imports.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

const GEOM_ENTRY = `pub enum Kind {
  Empty,
  Point(i32, i32),
  Span(i32),
}

pub fn zero() -> Kind {
  Kind.Empty
}
`;

// The sibling file spells BARE names: the module's files share one
// namespace, so the entry's Kind needs no import here (the cut-and-paste
// law this fixture's compile IS).
const GEOM_SHAPE = `pub fn area(k: Kind) -> i32 {
  match k {
    Kind.Empty => 0,
    Kind.Point(x, y) => x * y,
    Kind.Span(w) => w * w,
  }
}
`;

const LATTICE = `pub fn base() -> i32 {
  7
}
`;

// The duplicate fixture: the entry and its sibling both declare `Mark` —
// two co-selected declarations of one name in the shared namespace refuse
// naming both files.
const BAGS_ENTRY = `pub enum Mark {
  Hit,
}
`;

const BAGS_PACK = `pub enum Mark {
  Miss,
}
`;

export const submodModules = {
  geom: { entry: "geom/mod.rho", files: [
    { path: "geom/mod.rho", source: GEOM_ENTRY },
    { path: "geom/shape.rho", source: GEOM_SHAPE },
  ] },
  lattice: { entry: "geom/lattice/mod.rho", files: [
    { path: "geom/lattice/mod.rho", source: LATTICE },
  ] },
  bags: { entry: "bags/mod.rho", files: [
    { path: "bags/mod.rho", source: BAGS_ENTRY },
    { path: "bags/pack.rho", source: BAGS_PACK },
  ] },
};

/** The inline resolver the SUBMOD pass compiles against: the directory
 * modules' entry candidates answer the ResolvedModule record, any sibling
 * unit's candidate answers its source, nothing else answers. */
export function submodResolve(path) {
  for (const mod of Object.values(submodModules)) {
    if (mod.entry === path) return mod;
    for (const f of mod.files) {
      if (f.path === path) return f.source;
    }
  }
  return null;
}

export const submodmerge = [
  // The deep-match consumer: the entry's enum qualified through the module
  // name in every pattern position — a tuple element pattern
  // `(geom.Kind.Point(x, y), m)`, the or-alternative
  // `geom.Kind.Span(w) | geom.Kind.Point(w, _)` (matched twice,
  // straight-line: alt = 4 then 43), the at-binding
  // `whole @ geom.Kind.Point(7, _)` re-matched at depth (at = 71), the
  // Option payload depth `Some(geom.Kind.Span(w))` (pay = 6) — beside the
  // two import routes' calls: the sub-module's `lattice.base()` (7) and the
  // sibling unit's `geom.area` over all three variants
  // (2*3 + 4*4 + 0 = 22) and the entry's `geom.zero()`.
  // acc = 259, classify(Point(1,2)) = 12;
  // 259*1e5 + 43*1e4 + 71*100 + 6 + 12*1e7 + 7*1e6 + 22*1e3 = 153359106.
  ["submod/merged-enum-deep-match", "SUBMOD " + `import "geom";
import "geom/lattice";

fn classify(k: geom.Kind) -> i32 {
  match k {
    geom.Kind.Empty => 0,
    geom.Kind.Point(x, y) => x * 10 + y,
    _ => 99,
  }
}

fn main() -> i32 {
  let pair = (geom.Kind.Point(2, 5), 9);
  let mut acc = 0;
  match pair {
    (geom.Kind.Point(x, y), m) => { acc = x * 100 + y * 10 + m; }
    _ => { acc = 1; }
  }
  let mut alt = 0;
  let m1 = geom.Kind.Span(4);
  match m1 {
    geom.Kind.Span(w) | geom.Kind.Point(w, _) => { alt = alt * 10 + w; }
    geom.Kind.Empty => { alt = alt * 10 + 0; }
  }
  let m2 = geom.Kind.Point(3, 0);
  match m2 {
    geom.Kind.Span(w) | geom.Kind.Point(w, _) => { alt = alt * 10 + w; }
    geom.Kind.Empty => { alt = alt * 10 + 0; }
  }
  let mut at = 0;
  let k3 = geom.Kind.Point(7, 1);
  match k3 {
    whole @ geom.Kind.Point(7, _) => {
      match whole {
        geom.Kind.Point(a, b) => { at = a * 10 + b; }
        _ => { at = 0; }
      }
    }
    _ => { at = 5; }
  }
  let opt: Option[geom.Kind] = Some(geom.Kind.Span(6));
  let mut pay = 0;
  match opt {
    Some(geom.Kind.Span(w)) => { pay = w; }
    Some(_) => { pay = 1; }
    None => { pay = 2; }
  }
  let through = lattice.base();
  let areas = geom.area(geom.Kind.Point(2, 3)) + geom.area(geom.Kind.Span(4)) + geom.area(geom.zero());
  return acc * 100000 + alt * 10000 + at * 100 + pay + classify(geom.Kind.Point(1, 2)) * 10000000 + through * 1000000 + areas * 1000;
}
`, "", 153359106],

  // The merge's duplicate law: two co-selected declarations of one name
  // across the directory module's files refuse naming both files — the
  // shared namespace keeps exactly one declaration per name per build.
  ["submod/cross-file-duplicate-reject", "SUBMOD " + `import "bags";

fn main() -> i32 {
  return 0;
}
`, "DIAG", { message: "duplicate name 'Mark' in module 'bags'" }],
];
