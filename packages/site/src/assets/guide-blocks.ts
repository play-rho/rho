/**
 * The guide page's typed block model: every section of /docs/guide/ as data
 * — the eight block kinds the page renders (`h`, `p`, `list`, `code`,
 * `table`, `note`, `rho`, `quiz`) — so one corpus test can walk the page
 * and hold it honest:
 *
 * - every `rho` block compiles and runs through the real compiler against
 *   its stated output (`expect`, and `printed` where the card states its
 *   stdout) — expectations live HERE, in code, never in comments and never
 *   read back out of the rendered HTML;
 * - every number the prose quotes is recomputed by the same test against
 *   `GUIDE_FACTS`;
 * - every quiz carries exactly one keyed answer (`answer`), keyed here in
 *   code. The renderer never emits it: a quiz answer the page reveals in
 *   its HTML is not a quiz. The page's engine grades the click against
 *   `QUIZ_ANSWERS` from this module.
 *
 * The prose rides the guide's copy layer (`guide-copy.ts`) by key, English
 * and Chinese — the model references keys, the renderer
 * emits the English fallback, the i18n switch swaps the rest. The build
 * (prepare.mjs) renders this model into the page body; the site's browser
 * leg runs every card's `?selftest` against the same expectations.
 */

/**
 * A runnable code card, in the three shapes the guide teaches.
 */
export type RhoCard =
  | {
      shape: "example";
      /** The example file's name under `examples/` (a catalog entry). */
      file: string;
      /** The std (or @rho-libs) units the card's imports reach. */
      needs?: string[];
    }
  | {
      shape: "inline";
      /** The card's display name (the file name in its bar). */
      name: string;
      /** The card's own program, verbatim — exactly what runs. */
      source: string;
      /** The documented result: the value `main()` returns. Present only
       * on a card whose main returns a status — the test-suite card; the
       * ordinary unit-main card states `printed` instead. */
      expect?: number;
      needs?: string[];
      /**
       * The stdin the lesson runs against, as the exact bytes (a trailing
       * newline included). Present only on the interactive lesson card:
       * the fallback form pre-fills it, the JSPI terminal derives its
       * sample line from it, and the corpus test feeds it to the program
       * and holds the printed output to `printed`.
       */
      stdin?: string;
      /** The stdout the card's run produces under `stdin`, stated in code. */
      printed?: string;
      /**
       * The bytes of `input.txt`, the one file the file-seam examples open:
       * the run binds the in-memory preview1 root over them (the page's
       * engine seeds `data-fs-input`, the corpus test writes the file and
       * binds the same preview1 shim `rho run` binds), so a file-reading
       * card answers here exactly what the same program answers under
       * `rho run` over the seeded file.
       */
      fsInput?: string;
    }
  | {
      shape: "project";
      name: string;
      /** The project's files; `main.rho` is the root, as the CLI compiles. */
      files: { name: string; source: string }[];
      /** The stdout the card's run produces, stated in code. */
      printed: string;
    };

/** The eight block kinds a guide section renders. */
export type GuideBlock =
  | { kind: "h"; key: string }
  | { kind: "p"; key: string; cls?: string }
  | { kind: "list"; lead?: string; items: string[] }
  | { kind: "code"; text: string }
  | { kind: "table"; key: string }
  | { kind: "note"; key: string }
  | { kind: "rho"; card: RhoCard }
  | { kind: "quiz"; id: string; options: number; answer: number };

/** One guide section: its heading key and its block groups. The first
 * group is the prose column; the following groups render the cards' column
 * (`guide-cards`) or a section's other second block (`tooling`). */
export interface GuideSection {
  id: string;
  titleKey: string;
  groups: { cls?: string; blocks: GuideBlock[] }[];
}

/** The interactive lesson card's stdin, as the exact bytes the program reads. */
const LESSON_STDIN = "Ada\n";

/** The guide page, section by section, in the order the page shows them. */
export const GUIDE_SECTIONS: GuideSection[] = [
  {
    id: "variables",
    titleKey: "guide.vars.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.vars.body" },
          { kind: "p", key: "guide.vars.body2" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "variables.rho",
              printed: "total 8, first letter A\n",
              source: `fn main() {
  let count = 3;              // inferred i32
  let mut total = 0;          // \`mut\` allows assignment
  let label: string = "boxes";
  let scale: f64 = 2.5;
  let initial: char = 'A';
  let flag: bool = true;
  total += count;
  if flag && scale > 1.0 {
    total += label.len();
  }
  println("total \${total}, first letter \${initial}"); // \`as\` is the only conversion
}`,
            },
          },
          { kind: "rho", card: { shape: "example", file: "numbers.rho" } },
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "consts.rho",
              printed: "crates: 3\n",
              source: `// A top-level \`const\` names one compile-time value: the annotation is
// part of the grammar — no inference — and the initializer must be a
// scalar literal; anything computed is refused. Every use site inlines
// the literal it names: the module carries no export, nothing at run time.
const VERSION: i32 = 3;
const LABEL: string = "crates";

fn main() -> i32 {
  let mut total = 0;
  for i in 0..VERSION {
    total += i;
  }
  // The const reads like the literal it names, interpolation included.
  println("\${LABEL}: \${total}");
  total * 10 + LABEL.len()
}`,
            },
          },
          { kind: "quiz", id: "vars", options: 3, answer: 1 },
        ],
      },
    ],
  },
  {
    id: "flow",
    titleKey: "guide.flow.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.flow.body" },
          { kind: "p", key: "guide.flow.body2" },
          { kind: "p", key: "guide.flow.body3" },
          { kind: "p", key: "guide.flow.body4" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "loops.rho" } },
          { kind: "rho", card: { shape: "example", file: "for-and-patterns.rho" } },
          { kind: "rho", card: { shape: "example", file: "loop-labels.rho" } },
          { kind: "rho", card: { shape: "example", file: "tail-recursion.rho" } },
        ],
      },
    ],
  },
  {
    id: "patterns",
    titleKey: "guide.patterns.title",
    groups: [
      { blocks: [{ kind: "p", key: "guide.patterns.body" }] },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "match-guards.rho" } },
          { kind: "rho", card: { shape: "example", file: "struct-patterns.rho" } },
          { kind: "rho", card: { shape: "example", file: "patterns-strings.rho" } },
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "at-bindings.rho",
              printed: "mild: 21, raw: 31\npick 10 -> 20, pick 12 -> 12\n",
              source: `// An at-binding \`name @ subpattern\` binds the whole value while the
// sub-pattern checks it: outside the sub-pattern the arm does not fire,
// and the next arm takes the value with its own plain binding.
enum Reading {
  Cels(i32),
  Skip,
}

fn label(r: Reading) -> string {
  match r {
    Reading.Cels(t @ 15..=25) => "mild: \${t}",
    Reading.Cels(t) => "raw: \${t}",
    Reading.Skip => "skipped",
  }
}

// The name the at-binding binds rides or-alternatives too: the arms
// share one binding, and each alternative checks its own shape.
fn pick(r: Reading) -> i32 {
  match r {
    Reading.Cels(t @ 10) | Reading.Cels(t @ 30) => t * 2,
    Reading.Cels(t) => t,
    Reading.Skip => 0,
  }
}

fn main() {
  println("\${label(Reading.Cels(21))}, \${label(Reading.Cels(31))}");
  println("pick 10 -> \${pick(Reading.Cels(10))}, pick 12 -> \${pick(Reading.Cels(12))}");
}`,
            },
          },
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "slice-patterns.rho",
              printed:
                "empty\none: 7\npair: 3 4\nhead 3 plus 3: 4 ..\nleading 21, 3 behind\n",
              source: `// A slice pattern takes an array apart by shape: fixed pieces first,
// then \`..rest\` binding what remains as a view. The length is checked at
// run time — a wrong length falls through to the next arm, never traps.
fn describe(xs: Array[i32]) -> string {
  match xs {
    [] => "empty",
    [only] => "one: \${only}",
    [a, b] => "pair: \${a} \${b}",
    [first, ..rest] => "head \${first} plus \${rest.len()}: \${rest[0]} ..",
    _ => "unreachable: the four shapes above cover every length",
  }
}

fn main() {
  println(describe([]));
  println(describe([7]));
  println(describe([3, 4]));
  println(describe([3, 4, 5, 6]));

  // The pieces are patterns, not just names: an at-binding rides a
  // slice piece the same way it rides an enum payload.
  let scored = match [21, 5, 9, 40] {
    [top @ 15..=25, ..rest] => "leading \${top}, \${rest.len()} behind",
    [..all] => "open field of \${all.len()}",
    _ => "no",
  };
  println(scored);
}`,
            },
          },
        ],
      },
    ],
  },
  {
    id: "enums",
    titleKey: "guide.enums.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.enums.body" },
          { kind: "p", key: "guide.enums.body2" },
          { kind: "p", key: "guide.enums.body3" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "enums.rho",
              printed: "areas 24, the Some payload 7\n",
              source: `// A variant carries zero, one or several payloads; constructors
// are spelled through the enum's name.
enum Shape {
  Circle(i32),
  Rect(i32, i32),
  Empty,
}

// match must cover every variant: a missing case does not compile.
fn area(s: Shape) -> i32 {
  match s {
    Shape.Circle(r) => 3 * r * r,
    Shape.Rect(w, h) => w * h,
    Shape.Empty => 0,
  }
}

fn main() {
  let total = area(Shape.Circle(2)) + area(Shape.Rect(3, 4)) + area(Shape.Empty);

  // Option and Result are the two enums the language predefines;
  // \`?\` hands the failure back to the caller — on a Result, or on
  // an Option in an Option-returning function. Option's Some and
  // None answer bare: no qualification, no annotation needed.
  let maybe = Some(7);
  let mut seven = 0;
  match maybe {
    Some(v) => {
      seven = v;
    },
    None => {
      seven = 0;
    },
  }
  println("areas \${total}, the Some payload \${seven}");
}`,
            },
          },
        ],
      },
    ],
  },
  {
    id: "traits",
    titleKey: "guide.traits.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.traits.body" },
          { kind: "p", key: "guide.traits.body2" },
          { kind: "p", key: "guide.traits.body3" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "structs-and-traits.rho" } },
          { kind: "rho", card: { shape: "example", file: "dynamic-dispatch.rho" } },
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "dyn-shapes.rho",
              printed: "dispatched areas: 49\n",
              source: `// One element type holds every impl: each element boxes its value behind
// a vtable, and a call through the box dispatches to the impl of the
// value inside — the loop below calls Circle's area, then Square's, then
// Triangle's, with no match anywhere. Reach for dyn when the values
// arrive together at run time; where the set of types is fixed and
// known, a generic with a bound keeps the calls statically dispatched.
trait Area {
  fn area(self) -> i32;
}

struct Circle {
  r: i32,
}

struct Square {
  side: i32,
}

struct Triangle {
  base: i32,
  h: i32,
}

impl Area for Circle {
  fn area(self) -> i32 {
    3 * self.r * self.r
  }
}

impl Area for Square {
  fn area(self) -> i32 {
    self.side * self.side
  }
}

impl Area for Triangle {
  fn area(self) -> i32 {
    self.base * self.h / 2
  }
}

fn main() {
  let shapes: Array[dyn Area] = [
    Circle { r: 2 } as dyn Area,
    Square { side: 5 },
    Triangle { base: 6, h: 4 },
  ];
  let mut total = 0;
  // Each iteration picks the impl of the value inside the box.
  for s in shapes {
    total += s.area();
  }
  println("dispatched areas: \${total}");
}`,
            },
          },
          { kind: "rho", card: { shape: "example", file: "mutating-methods.rho" } },
          { kind: "rho", card: { shape: "example", file: "struct-punning.rho" } },
        ],
      },
    ],
  },
  {
    id: "value-structs",
    titleKey: "guide.valuestructs.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.valuestructs.body" },
          { kind: "p", key: "guide.valuestructs.body2" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "value-structs.rho" } },
        ],
      },
    ],
  },
  {
    id: "tuples",
    titleKey: "guide.tuples.title",
    groups: [
      { blocks: [{ kind: "p", key: "guide.tuples.body" }] },
      {
        cls: "guide-cards",
        blocks: [
          {
            kind: "rho",
            card: { shape: "example", file: "tuples-and-operators.rho", needs: ["std/complex", "std/math"] },
          },
        ],
      },
    ],
  },
  {
    id: "generics",
    titleKey: "guide.generics.title",
    groups: [
      { blocks: [{ kind: "p", key: "guide.generics.body" }] },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "generics.rho" } },
          { kind: "rho", card: { shape: "example", file: "trait-bounds.rho" } },
          { kind: "rho", card: { shape: "example", file: "projection-params.rho", needs: ["std/test"] } },
        ],
      },
    ],
  },
  {
    id: "closures",
    titleKey: "guide.closures.title",
    groups: [
      { blocks: [{ kind: "p", key: "guide.closures.body" }] },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "closures.rho" } },
          { kind: "rho", card: { shape: "example", file: "shared-captures.rho" } },
        ],
      },
    ],
  },
  {
    id: "collections",
    titleKey: "guide.collections.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.collections.body" },
          { kind: "p", key: "guide.collections.body2" },
          { kind: "p", key: "guide.collections.body2b" },
          { kind: "p", key: "guide.collections.body3" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "collections.rho" } },
          { kind: "rho", card: { shape: "example", file: "sets-bytes-maps.rho" } },
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "lazy-census.rho",
              needs: ["std/iter"],
              printed: "letters 46, rare 2\ndeterministic: vocabulary deterministic\n",
              source: `// The census shape: one eager array — the corpus — and every question
// after it a lazy view. \`.filter\` keeps the raw words, \`.map\` projects
// to the number a terminal totals, and each terminal runs ONE fused loop,
// so no intermediate array exists anywhere: the rare-word filter drops
// the short words and never materializes what it drops. \`first()\`
// short-circuits at the hit, \`take(n)\` bounds the first n SURVIVORS of
// the filter, and a view is consumed once — every question builds its
// own chain over the same tokens.
import "std/iter";

fn main() -> i32 {
  let tokens = ["the", "census", "counts", "a", "page", "vocabulary", "and", "deterministic"];

  // One fused loop per question. The letter totals ride \`.map\` — a method
  // with a type parameter of its own, so the stage that changes the
  // element type composes in the fluent chain like any other.
  let letters = iter.lazy(tokens).map(fn(w: string) -> i32 {
    w.len()
  }).sum();
  let rare = iter.lazy(tokens).filter(fn(w: string) -> bool {
    w.len() >= 9
  }).count();

  // first() answers Option and stops at the hit.
  let lead = match iter.lazy(tokens).filter(fn(w: string) -> bool {
    w.len() >= 12
  }).first() {
    Some(w) => w,
    None => "none",
  };

  // take bounds the survivors: the first two rare words in reading
  // order, joined by the terminal that builds the string directly.
  let rareLead = iter.lazy(tokens).filter(fn(w: string) -> bool {
    w.len() >= 9
  }).take(2).join(" ");
  println("letters \${letters}, rare \${rare}");
  println("\${lead}: \${rareLead}");
  rareLead.len() + rare
}`,
            },
          },
          { kind: "quiz", id: "collections", options: 3, answer: 1 },
        ],
      },
    ],
  },
  {
    id: "comptime",
    titleKey: "guide.comptime.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.comptime.body" },
          { kind: "p", key: "guide.comptime.body2" },
          {
            kind: "code",
            text: `main.rho:8:13: error[E0212]: comptime evaluation of 'FIB' exceeded the step budget (4000000 steps — raise [build.comptime] max-steps or simplify the computation)`,
          },
          { kind: "p", key: "guide.comptime.body3" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "comptime-squares.rho",
              printed:
                "fib(24) = 46368\nsquares has 20 entries, [9] is 81\nthe runtime rebuild equal: true\n",
              source: `// \`comptime\` runs an ordinary pure function while the compiler works:
// the result lands in the module's static data, and every read of the
// constant answers from it — nothing rebuilds at run time.
fn fib(n: i32) -> i64 {
  if n < 2 {
    n as i64
  } else {
    fib(n - 1) + fib(n - 2)
  }
}

fn squares(n: i32) -> Array[i32] {
  let mut t: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    t.push(i * i);
    i += 1;
  }
  t
}

const COUNT: i32 = 10;

// A scalar folds into the constant; a table becomes static data; the
// argument is any constant expression over values declared before it.
const FIB_24: i64 = comptime fib(24);

const SQUARES: Array[i32] = comptime squares(COUNT * 2);

fn main() {
  println("fib(24) = \${FIB_24}");
  println("squares has \${SQUARES.len()} entries, [9] is \${SQUARES[9]}");

  // The same builder rebuilt at run time answers the same values.
  let again = squares(COUNT * 2);
  println("the runtime rebuild equal: \${again == SQUARES}");
}`,
            },
          },
        ],
      },
    ],
  },
  {
    id: "slices",
    titleKey: "guide.slices.title",
    groups: [
      { blocks: [{ kind: "p", key: "guide.slices.body" }] },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "slices.rho" } },
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "fieldpath-rows.rho",
              printed: "matching rows scored: 24\n",
              source: `// img.data[a..b] slices through a struct field: the view roots at the
// owner object — no owning snapshot, no copy — and the path freezes
// while the view lives (rewriting img.data refuses; reads and sibling
// writes stay legal). The freeze is scoped, so each iteration takes a
// fresh row view, and views compare with == — region equality, no
// hand-rolled walk.
struct Image { w: i32, h: i32, data: Array[i32] }
fn main() {
  let img = Image { w: 3, h: 2, data: [1, 2, 3, 7, 8, 9] };
  let mask = Image { w: 3, h: 2, data: [4, 5, 6, 7, 8, 9] };
  let mut score = 0;
  for y in 0..img.h {
    let row = img.data[y * img.w..y * img.w + img.w];
    let want = mask.data[y * mask.w..y * mask.w + mask.w];
    let mut sum = 0;
    for px in row { sum += px; }
    if row == want { score += sum; }
  }
  println("matching rows scored: \${score}");
}`,
            },
          },
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "window-stats.rho",
              printed: "best window: hour 1, mean 40.5\n",
              source: `// One dataset, read many ways, copied never: \`all\` is the root view —
// three scalar words over the table — and every window is a re-slice of
// it, freely copied because a view is pure words. The borrowed reads
// take \`Slice[f64]\`: the caller's array outlives the call by
// construction, so the elements never move, and no window array is ever
// built — each mean is one fused walk over borrowed memory.
fn mean(v: Slice[f64]) -> f64 {
  let mut total = 0.0;
  for x in v {
    total += x;
  }
  total / v.len() as f64
}

fn main() -> i32 {
  // Twelve hours of demand: a base load with a deterministic wobble.
  let mut data: Array[f64] = Array.new();
  for h in 0..12 {
    let wobble = h * 7 % 5 - 2;
    data.push(40.0 + wobble as f64);
  }
  let n = data.len();

  // The root view: everything below re-slices it. After the move the
  // array's own name answers reads only — writes are refused (E0208).
  let all = data[0..n];

  // The best 4-hour window: every start re-slices the same view; ties
  // keep the first (strictly better replaces).
  let mut best = 0;
  let mut bestMean = mean(all[0..4]);
  let mut w = 1;
  while w + 4 <= n {
    let m = mean(all[w..w + 4]);
    if m > bestMean {
      bestMean = m;
      best = w;
    }
    w += 1;
  }

  // The empty range is legal: a view of nothing, len 0.
  let empty = all[7..7];
  println("best window: hour \${best}, mean \${bestMean}");
  best * 10 + empty.len()
}`,
            },
          },
        ],
      },
    ],
  },
  {
    id: "errors",
    titleKey: "guide.errors.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.errors.body" },
          { kind: "p", key: "guide.errors.body2" },
          { kind: "p", key: "guide.errors.body3" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "result.rho" } },

          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "cat-one-question.rho",
              needs: ["std/fs", "std/io"],
              fsInput: "hello from the file seam",
              printed: "hello from the file seam\n",
              source: `// The first file-reading command: one \`?\`, no error enum of the
// program's own. The library's typed error is the application's too —
// cat carries fs's own IoError, the \`?\` hands it straight back, and
// the match at the top decides what a failure means.
import "std/fs";
import "std/io";

fn cat(path: string) -> Result[string, io.IoError] {
  let text = fs.readText(path)?;
  Ok(text)
}

fn main() -> i32 {
  match cat("input.txt") {
    Ok(text) => println(text),
    Err(e) => {
      eprintln("cat: \${io.errMsg(e)}");
      return 1;
    },
  }
  0
}`,
            },
          },
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "json-app-errors.rho",
              needs: ["std/json"],
              printed: "sum 13\nbad json: unexpected character\n",
              source: `// The JSON example: plain application errors. One bridge — the point
// where the library's JErr meets the program's string error — and every
// crossing after it is a plain \`?\`.
import "std/json";

impl From[json.JErr] for string {
  fn from(e: json.JErr) -> string {
    e.errMsg()
  }
}

fn sumLots(text: string) -> Result[i64, string] {
  let doc = json.parse(text.intoBytes())?;
  let lots = doc.getOr("lots", json.Json.Null);
  let mut total = 0i64;
  let mut i = 0;
  while i < lots.arrLen() {
    let n = lots.at(i).unwrapOr(json.Json.Null);
    match n.asInt() {
      Some(v) => { total += v; },
      None => return Err("element \${i} is not an integer"),
    }
    i += 1;
  }
  Ok(total)
}

fn main() -> i32 {
  // The well-formed document sums; the malformed one takes the same path:
  // the parse \`?\` turned the library's error into the program's string.
  match sumLots("{\\"lots\\": [2, 7, 4]}") {
    Ok(total) => println("sum \${total}"),
    Err(msg) => println("bad json: \${msg}"),
  }
  match sumLots("{\\"lots\\": [2, ]}") {
    Ok(total) => println("sum \${total}"),
    Err(msg) => println("bad json: \${msg}"),
  }
  0
}`,
            },
          },
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "lines-until-eof.rho",
              needs: ["std/io"],
              printed: "lines 3, second empty: true\nfirst: only one line\n",
              source: `// Reading lines composes the two sum types: \`io.readLine\` answers
// \`Result[Option[string], IoError]\`. The outer \`Result\` carries failure —
// a read the host refused. The inner \`Option\` carries the clean end:
// \`Ok(None)\` is end of input, never an error, and an empty line is
// \`Ok(Some(""))\`.
import "std/io";

// Inside a \`Result\`-returning function, \`?\` peels the outer layer first;
// the \`Option\` underneath travels on as the value.
fn firstLine(data: Bytes) -> Result[Option[string], io.IoError] {
  let r = io.bytesReader(data);
  let line = io.readLine(r)?;
  Ok(line)
}

fn main() -> i32 {
  let r = io.bytesReader("alpha\\n\\nlast\\n".intoBytes());

  // The walk std/io's own readLines spells: three arms, one per answer.
  let mut lines: Array[string] = Array.new();
  let mut done = false;
  while !done {
    match io.readLine(r) {
      Ok(Some(text)) => lines.push(text),
      Ok(None) => {
        done = true;
      },
      Err(e) => {
        eprintln("read failed: \${io.errMsg(e)}");
        return 1;
      },
    }
  }
  println("lines \${lines.len()}, second empty: \${lines[1].len() == 0}");

  match firstLine("only one line".intoBytes()) {
    Ok(Some(text)) => println("first: \${text}"),
    Ok(None) => println("first: nothing came"),
    Err(e) => println("first failed: \${io.errMsg(e)}"),
  }
  0
}`,
            },
          },
          { kind: "quiz", id: "errors", options: 3, answer: 1 },
        ],
      },
    ],
  },
  {
    id: "strings",
    titleKey: "guide.strings.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.strings.body" },
          { kind: "p", key: "guide.strings.body2" },
          { kind: "p", key: "guide.strings.body3" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "strings.rho" } },
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "text-sugar.rho",
              needs: ["std/text", "std/iter"],
              printed: "hasCrew true, parts 3, letters 14, at 7, starts cargo true\n",
              source: `// std/text's functions answer to a dot: a call the receiver's own
// surface cannot resolve falls to an imported unit's free fn whose
// first parameter takes the receiver — s.contains(n) here calls
// text.contains(s, n). The receiver's own surface always wins.
import "std/text";
import "std/iter";

fn main() {
  let s = "cargo, crate, crew";

  // contains answers bool; indexOf answers Option[i32].
  let hasCrew = s.contains("crew");
  let at = match s.indexOf("crate") {
    Some(i) => i,
    None => -1,
  };

  // The qualified spelling stays available beside the sugar.
  let same = text.contains(s, "cargo");

  // split resolves the same way and hands back an Array[string];
  // the sugar answers on an index chain, and on another call's
  // result — iter.map(parts, f).sum() below resolves .sum over
  // the imported units onto the mapped array, no temp named.
  let parts = s.split(", ");
  let count = parts.len();
  let letters = iter.map(parts, fn(w) => w.len()).sum();

  println(
    "hasCrew \${hasCrew}, parts \${count}, letters \${letters}, at \${at}, starts cargo \${parts[0].startsWith(\"cargo\")}",
  );
}`,
            },
          },
          { kind: "rho", card: { shape: "example", file: "printing.rho" } },
          { kind: "rho", card: { shape: "example", file: "show-trait.rho" } },
          { kind: "rho", card: { shape: "example", file: "format-specs.rho" } },
        ],
      },
    ],
  },
  {
    id: "bytes",
    titleKey: "guide.bytes.title",
    groups: [
      { blocks: [{ kind: "p", key: "guide.bytes.body" }] },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "casts-and-bytes.rho" } },
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "bytes-compare.rho",
              printed: "equal true, different true, array true, ordered true, prefix true\n",
              source: `// == is the comparison: Bytes compare bytewise after a length
// gate, arrays element-wise — and the orderings are operators
// too: <, <=, >, >= order Bytes lexicographically, the first
// differing byte by its unsigned value, a prefix tie orders the
// shorter first. No hand-rolled walk anywhere.
fn main() {
  let tag = "RHO".intoBytes();
  let sent = "RHO".intoBytes();
  let flipped = "RXO".intoBytes();
  println(
    "equal \${tag == sent}, different \${tag != flipped}, array \${[1, 2, 3] == [1, 2, 3]}, ordered \${tag < flipped}, prefix \${sent >= tag}",
  );
}`,
            },
          },
        ],
      },
    ],
  },
  {
    id: "memory",
    titleKey: "guide.memory.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.memory.body" },
          { kind: "p", key: "guide.memory.body2" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          { kind: "rho", card: { shape: "example", file: "weak.rho" } },
          { kind: "rho", card: { shape: "example", file: "bounds-and-unchecked.rho" } },
        ],
      },
    ],
  },
  {
    id: "io",
    titleKey: "guide.io.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.io.body" },
          {
            kind: "list",
            lead: "guide.io.inputs.lead",
            items: ["guide.io.input.terminal", "guide.io.input.form", "guide.io.input.pipe"],
          },
          { kind: "note", key: "guide.io.note" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "hello-input.rho",
              stdin: LESSON_STDIN,
              printed: "What is your name?\nHello, Ada!\n",
              source: `// The lesson asks, then waits: \`readLine()\` suspends the run where the
// engine can (the WebAssembly JSPI pair), and is answered from the
// pre-filled form where it cannot. Both input paths feed the program
// the same bytes — the program cannot tell them apart.
fn main() {
  println("What is your name?");
  let name = match readLine() {
    Some(n) => n,
    None => "friend",
  };
  println("Hello, \${name}!");
}`,
            },
          },
          { kind: "rho", card: { shape: "example", file: "read-line.rho" } },
          { kind: "rho", card: { shape: "example", file: "stderr.rho" } },
        ],
      },
    ],
  },
  {
    id: "modules",
    titleKey: "guide.modules.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.modules.body" },
          { kind: "p", key: "guide.modules.body2" },
          { kind: "p", key: "guide.modules.body3" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          {
            kind: "rho",
            card: {
              shape: "project",
              name: "modules.rho",
              printed: "triangle 6x4 scaled 3x: 36\n",
              files: [
                {
                  name: "main.rho",
                  source: `// One file pulls in another: the stem is the module's name, and
// every imported item is used through it — geometry.triangle.
// Nothing re-exports: each file imports what it uses, and a
// cycle would be a compile error naming the chain.
//
// A dot-call the receiver's own surface cannot answer falls to
// the imported unit too: the call below resolves to
// geometry.scaled, whose first parameter takes the receiver.
import "geometry";

fn main() {
  println("triangle 6x4 scaled 3x: \${geometry.triangle(6, 4).scaled(3)}");
}`,
                },
                {
                  name: "geometry.rho",
                  source: `// A library module: no main here — only the root file owns one.
pub fn triangle(base: i32, height: i32) -> i32 {
  base * height / 2
}

// A free fn whose first parameter takes the value answers to a
// dot from the importing file: area.scaled(3) spells
// scaled(area, 3).
pub fn scaled(area: i32, k: i32) -> i32 {
  area * k
}`,
                },
              ],
            },
          },
        ],
      },
    ],
  },
  {
    id: "projects",
    titleKey: "guide.projects.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.projects.body" },
          { kind: "p", key: "guide.projects.body2" },
        ],
      },
      {
        blocks: [
          {
            kind: "code",
            text: `[package]
name = "hello"
version = "0.1.0"
# entry = "src/main.rho"  # the default`,
          },
          { kind: "p", key: "guide.projects.readme", cls: "muted" },
        ],
      },
    ],
  },
  {
    id: "testing",
    titleKey: "guide.testing.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.testing.body" },
          { kind: "p", key: "guide.testing.body2" },
        ],
      },
      {
        cls: "guide-cards",
        blocks: [
          {
            kind: "rho",
            card: {
              shape: "inline",
              name: "digit.test.rho",
              expect: 0,
              needs: ["std/test"],
              printed: "3 checks, all passed\n",
              source: `// title: digit parsing
//
// A *.test.rho file is an ordinary program: \`rho test\` runs it and
// judges it by its exit status. The expectations live in code — the
// std/test checks below — never in comment headers.

import "std/test";

fn digit(c: char) -> i32 {
  let n = c as i32 - '0' as i32;
  if n < 0 || n > 9 { 0 } else { n }
}

fn main() -> i32 {
  let mut s = test.suite();
  s.eq("'0' is 0", digit('0'), 0);
  s.eq("'9' is 9", digit('9'), 9);
  s.eq("'z' clamps to 0", digit('z'), 0);
  let line = "\${s.checked()} checks, all passed";
  s.eq("tally", "3 checks, all passed", line);
  println(line);
  if s.failed() {
    println(s.report());
  }
  s.exitCode()
}`,
            },
          },
        ],
      },
    ],
  },
  {
    id: "together",
    titleKey: "guide.together.title",
    groups: [
      { blocks: [{ kind: "p", key: "guide.together.body" }] },
      {
        cls: "guide-cards",
        blocks: [
          {
            kind: "rho",
            card: {
              shape: "example",
              file: "word-frequency.rho",
              needs: ["std/iter", "std/sort"],
            },
          },
        ],
      },
    ],
  },
  {
    id: "profiles",
    titleKey: "guide.profiles.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.profiles.body" },
          { kind: "p", key: "guide.profiles.body2" },
          { kind: "p", key: "guide.profiles.mode" },
        ],
      },
      {
        blocks: [
          {
            kind: "code",
            text: `[build]
initial-pages = 1

[profiles.release]
oom = "hook"
initial-pages = 4
fixed-memory = true
dts = true

[profiles.compat]
features = []`,
          },
          { kind: "table", key: "guide.profiles.matrix" },
          { kind: "p", key: "guide.profiles.body3" },
          { kind: "p", key: "guide.profiles.readme", cls: "muted" },
        ],
      },
    ],
  },
  {
    id: "debugging",
    titleKey: "guide.debugging.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "guide.debugging.body" },
          { kind: "p", key: "guide.debugging.body2" },
          { kind: "p", key: "guide.debugging.body3" },
        ],
      },
      {
        blocks: [
          {
            kind: "code",
            text: `// .vscode/launch.json — the rho debug adapter
{
  "type": "rho",
  "request": "launch",
  "name": "Debug rho program",
  "program": "\${workspaceFolder}/app.rho",
  "stopOnEntry": false
}`,
          },
          { kind: "p", key: "guide.debugging.traps" },
          { kind: "p", key: "guide.debugging.panic" },
          { kind: "p", key: "guide.debugging.hook" },
          { kind: "p", key: "guide.debugging.sourcemaps" },
          { kind: "p", key: "guide.debugging.readme", cls: "muted" },
        ],
      },
    ],
  },
  {
    id: "tooling",
    titleKey: "tooling.title",
    groups: [
      {
        blocks: [
          { kind: "p", key: "tooling.lede" },
          { kind: "p", key: "tooling.vscode", cls: "muted tooling-note" },
        ],
      },
      {
        cls: "tooling",
        blocks: [
          { kind: "h", key: "tooling.cli.title" },
          { kind: "p", key: "tooling.cli.body" },
          { kind: "h", key: "tooling.lsp.title" },
          { kind: "p", key: "tooling.lsp.body" },
          { kind: "h", key: "tooling.recover.title" },
          { kind: "p", key: "tooling.recover.body" },
          { kind: "h", key: "tooling.pg.title" },
          { kind: "p", key: "tooling.pg.body" },
          { kind: "h", key: "tooling.std.title" },
          { kind: "p", key: "tooling.std.body" },
        ],
      },
    ],
  },
];

/**
 * Every number the guide's prose quotes, for the corpus test to recompute:
 * `want` is the value as written, `claim` the sentence it is quoted in.
 * The recomputation itself — a rho run, a compiler-API count, an
 * arithmetic identity — lives beside each id in the corpus test, so the
 * expectation (this table) and the check (that test) are both code.
 */
export interface GuideFact {
  id: string;
  want?: number;
  text?: string;
  claim: string;
}

export const GUIDE_FACTS: GuideFact[] = [
  {
    id: "flow.tailRecursion.sum",
    want: 500000500000,
    claim: "the deep-recursion example sums one million numbers with no stack growth",
  },
  {
    id: "vars.digitSeparators.value",
    text: "8000000000",
    claim: "literals may carry digit separators (8_000_000_000)",
  },
  {
    id: "strings.roundHalfAway.answer",
    text: "2.68",
    claim: "fmt.roundHalfAway answers the decimal reading (2.675 rounds to 2.68)",
  },
  {
    id: "strings.formatSpec.binaryTruth",
    text: "2.67",
    claim: "the template's binary truth is 2.67",
  },
  {
    id: "strings.exponentWindow.lowEdge",
    text: "0.0001",
    claim: "floats spell fixed while the decimal exponent sits in -4..15 (1e-4 is fixed)",
  },
  {
    id: "strings.exponentWindow.highEdge",
    text: "1000000000000000.0",
    claim: "floats spell fixed while the decimal exponent sits in -4..15 (1e15 is fixed, .0 carried)",
  },
  {
    id: "profiles.wasm32.pages",
    want: 65536,
    claim: "a program that allocates in a loop runs until it exhausts wasm32's whole 4 GiB (65,536-page) space",
  },
  {
    id: "profiles.wasm32.gib",
    want: 4,
    claim: "wasm32's whole space is 4 GiB",
  },
  {
    id: "modules.clockExterns",
    want: 2,
    claim: "std/clock through two externs in the rho_clock namespace",
  },
  {
    id: "modules.canvasExterns",
    want: 11,
    claim: "web/canvas through the externs in the rho_canvas namespace",
  },
  {
    id: "modules.securerandomExterns",
    want: 1,
    claim: "std/securerandom through one rho_securerandom extern",
  },
  {
    id: "modules.envExterns",
    want: 8,
    claim: "std/env through eight scalar externs in the rho_env namespace",
  },
  {
    id: "modules.processExterns",
    want: 2,
    claim: "std/process through two scalar externs in the rho_process namespace — the exit handoff rides the compiler's core/raw intrinsic module",
  },
  {
    id: "modules.processHostSurface",
    want: 3,
    claim: "a program reaching std/process's whole host surface imports three rho_process functions (the intrinsic module's exit handoff included)",
  },
];

/** The quizzes' keyed answers, the one map the page's engine grades with:
 * quiz id → the index of the one right choice. Keyed in code, never
 * rendered into the page's HTML or data. */
export function quizAnswers(): Map<string, number> {
  const answers = new Map<string, number>();
  for (const section of GUIDE_SECTIONS) {
    for (const group of section.groups) {
      for (const block of group.blocks) {
        if (block.kind === "quiz") answers.set(block.id, block.answer);
      }
    }
  }
  return answers;
}

/**
 * The answers the page's route chunk carries, spelled out: the guide page
 * imports this record (three entries) rather than the whole model, so the
 * chunk grades the quizzes without re-riding every card's source — the
 * sources ship once, in the page body they belong to. The corpus test
 * holds this table to the model: a quiz added without its row here, or a
 * row that drifts from `quizAnswers()`, fails there.
 */
export const GUIDE_QUIZ_ANSWERS: Record<string, number> = {
  vars: 1,
  collections: 1,
  errors: 1,
};
