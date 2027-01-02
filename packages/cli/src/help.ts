/**
 * The rho CLI's help surface: one page per command plus the command list,
 * every spelling rendered from the tables in this file — `rho help`,
 * `rho help <command>`, `rho <command> --help` and the unknown-command dump
 * all read the same source.
 *
 * Shape laws (pinned in packages/cli/test/help.test.mjs):
 * - every command has a page: a usage line, a one-line summary, an options
 *   list, at least one example, and its own exit-status line;
 * - a page fits one screen (the test pins the line ceiling);
 * - a page never hardcodes a count or enumerates a list another surface
 *   owns. The lint page names no lint code and no lint count — `rho lint
 *   --list` owns the registry and the page points there. The build page
 *   owns the [build] key list; the pages that take the same overrides
 *   point back at it. The reserved feature tiers are read out of the
 *   compiler's own table, never spelled here.
 */

// Help text reads the version and the feature list off the light entries:
// `rho --help` and `rho --version` must never load the compile pipeline.
import { VERSION } from "@play-rho/compiler/constants";
import { WASM_FEATURES, wasmFeatureTier } from "@play-rho/compiler/features";

/** One row of a page's Options list: the flag (or argument) and what it does. */
interface HelpOption {
  flag: string;
  text: string;
}

/** One line of a page's Examples list. */
interface HelpExample {
  line: string;
  comment?: string;
}

/** One command's manual — the page `rho help <command>` prints. */
export interface CommandManual {
  name: string;
  /** The usage line, without the leading `rho `. Arms split on ` | `. */
  usage: string;
  /** The one-line summary under the usage; also the command list's line. */
  summary: string;
  /** The flags and arguments, one row each. */
  options: HelpOption[];
  /** The behavior laws that did not fit the options rows. */
  notes: string[];
  /** At least one real invocation per page. */
  examples: HelpExample[];
  /** The command's own exit-status line. */
  exit: string;
}

/**
 * The [build] override flags rho build, rho run, rho test, rho bench and
 * rho package share. `--opt` is the one override two of them refuse — test
 * and bench compile at the selected profile's level alone — so its row
 * rides BUILD_OVERRIDES_WITH_OPT on the three pages whose parsers accept
 * it, and these pages carry the rows above it alone.
 */
const BUILD_OVERRIDES: HelpOption[] = [
  { flag: "--profile <name>", text: "layer a [profiles.<name>] table over [build]; flags win last" },
  { flag: "--features <a,b>", text: "add project features to this build (a [features] name; additive over the table's defaults — the names #[cfg(...)] selects beside the wasm tiers)" },
  { flag: "--initial-pages <N>, --max-pages <N>", text: "override [build] initial-pages (wasm pages) / max-pages" },
  { flag: "--stack-budget <N>", text: "override [build] stack-budget (bytes; 0 disables)" },
  { flag: "--fixed-memory, --oom-hook", text: "override [build] fixed-memory (memory never grows) / oom hook (in-process engines only)" },
];

/** The optimization level's row, where the command's parser accepts the flag. */
const OPT_OVERRIDE: HelpOption = {
  flag: "--opt <level>",
  text: "the optimization level: speed (default), size (growth passes down), none (for debugging the compiler); results are identical at every level",
};

/** BUILD_OVERRIDES with the --opt row at its page position — build, run and package. */
const BUILD_OVERRIDES_WITH_OPT: HelpOption[] = [BUILD_OVERRIDES[0]!, OPT_OVERRIDE, ...BUILD_OVERRIDES.slice(1)];

/**
 * The reserved feature tiers, read from the compiler's table at run time —
 * never spelled here, so a tier the compiler gains needs no help edit.
 */
const RESERVED_TIERS = WASM_FEATURES.filter((f) => wasmFeatureTier(f) === "reserved").join(", ");

const COMMAND_MANUALS: CommandManual[] = [
  {
    name: "build",
    usage:
      "build [<file.rho>|<dir>] [-o out.wasm] [--dts] [--web] [--report[=file]] [--compare <prev>] [--diagnostics json] | build --lib [--shared|--both] [--names] [--out dist/]",
    summary: "Compile to a WebAssembly binary — a file, a project, or the --lib library set",
    options: [
      {
        flag: "[<file.rho>|<dir>]",
        text: "a file builds alone; a directory (or rho.toml, or nothing) builds the project at or above it",
      },
      { flag: "-o <out.wasm>", text: "where the module lands (in a project: target/<name>/<name>.wasm)" },
      {
        flag: "--lib",
        text: "build the publishable library set into --out <dir> (default dist/): a standalone, self-contained npm package — the static <name>.wasm, <name>.js (the glue initializing it once at import, one direct named export per exported function/member, the module object as the default export), <name>.d.ts, abi.json, a complete package.json from the [package] table; --shared builds the dynamic-core shape instead (see below); --names keeps the module's name section the release artifact strips (the profilers' escape hatch); refuses -o, --web, --dts, --report, --compare",
      },
      {
        flag: "--shared, --both",
        text: "with --lib: --shared makes the loader's options.core optional (a load without one creates the default core through the @play-rho/runtime package the skeleton declares, the flavor the entry is); --both adds the explicit-core loader beside it at './core' — one wasm, one abi.json, each loader spelling one contract",
      },
      { flag: "--dts", text: "write TypeScript declarations beside the module" },
      {
        flag: "--web",
        text: "write the browser ES-module glue (out.js) and its declarations; --inline-max-bytes <N> embeds the module in the glue as base64 when it fits (one self-contained file, no sibling fetch; default 0 — never; [web] inline-max-bytes spells the same)",
      },
      {
        flag: "--report[=file]",
        text: "print the per-function size report ('-' or no value: stdout); --compare <prev> diffs it against a previous report; --report=why:<symbol> prints only the chain of reasons the build kept that one item — a kept function's IR name (the unit/leaf spelling works: why:std/json.parse), a tree-shaken one, or a data block through its roots",
      },
      {
        flag: "--component",
        text: "build the component-model face: the core module carries the canonical adapters and cabi_realloc, the WIT world beside the artifact spells the #[export] surface, and the offline wasm-tools embed wraps the pair — <out>.wasm + <out>.wit (RHO_WASM_TOOLS names a path; [build] component spells it, [package] namespace names the namespace)",
      },
      { flag: "--diagnostics json", text: "on failure print the diagnostics as a JSON array on stdout" },
      { flag: "--debug", text: "the debug build for this one command (the overflow traps and the shadow call stack), over the manifest and every profile" },
      {
        flag: "--wasm-opt[=1|2|3]",
        text: "hand the built module to a locally installed Binaryen wasm-opt (bare or =2 is -O2; RHO_WASM_OPT names an explicit path); no binary found is a named refusal, [build] wasm-opt = true skips cleanly instead",
      },
      {
        flag: "--vectorize-report",
        text: "print the loop vectorizer's per-loop remarks (one `vec ` line per candidate loop): the loops that vectorized with their window width, lane family and shape (map/reduce/copy), and the loops that stayed scalar with the reason — every refusal names its own (unsupported call, alias, bounds, trap parity, integer division, reassociation, ...). Diagnostic only: the compiled bytes are identical with and without it, and a reporting build always compiles fresh (the cache holds bytes, not remarks); [build] vectorize-report spells the same",
      },
      {
        flag: "--sourcemap[=embedded|external]",
        text: "emit a Source Map beside the module — the .wasm.map side file the module's sourceMappingURL section names (=external, the bare flag's spelling), or embedded as a data: URL for one self-contained file — code generation unchanged, the browsers' DevTools reading the .rho sources, breakpoints and stack lines; [build] sourcemap spells the same, and the offline wasm-opt pass refuses the map (it rewrites the offsets the map names). [build] sourcemap-sources = \"embed\" (the default) embeds each source's text in the map; \"paths\" publishes the package-relative paths alone — no sourcesContent, no absolute path — the shape `rho pack`'s privacy gate holds published maps to: a staged map embedding source text refuses the pack unless the manifest spells this key",
      },
      {
        flag: "--set NAME=value",
        text: "override a const's value for this build (repeatable; over [build.define], checked against the declared type)",
      },
      {
        flag: "--build-id <mode>",
        text: "record the build identity in rho_abi: none (default), content (digest of source + defines), hash (digest of the module's bytes), or a literal string",
      },
      ...BUILD_OVERRIDES_WITH_OPT,
    ],
    notes: [
      "build defaults to the release profile when the manifest defines [profiles.release]; the command's mode and the selection log one INFO line, and a release build with debug (or alloc-log, or coverage) on warns — RHO_STRICT=1 fails it instead.",
      "[build] owns the keys — oom, initial-pages, max-pages, shared-region-bytes, fixed-memory, stack-budget, module-name, dts, features, debug, overflow, panic, sourcemap, sourcemap-sources, alloc-log, coverage, cycle-collector, heap-reset, static-closures, wasm-opt, vectorize-report, allow-leaks, define (the [build.define] constant overrides --set spells); the flags above override it, a selected profile layers over it, flags win last.",
      "A --set (or [build.define]) value is checked against the const's declared type — an int, float, bool or string literal; a mismatch is a compile error (E0211) and an override naming no declared const is a warning (W0005). Two builds with the same inputs, overrides included, are byte-identical.",
      "wasm-opt = true (or --wasm-opt) runs the offline Binaryen pass over the built module — the artifact, the glue, the declarations and the package archive all carry the optimized bytes, and the pass is a run-performance lever (the -O1/-O2/-O3 speed ladder only, never a byte-size lever); a failed pass is a build error and nothing is written. --report describes the compile's own emission, before the pass.",
      'debug: false (the default), true (implies alloc-log), "full" (adds the debugger\'s step hook — rho-dap drives it — and refuses --wasmtime); coverage = true builds the per-statement counters in; oom = "hook" runs only in-process; panic = "abort" | "unwind" (abort the default) chooses what a trap — and a std/process exit — does to the frames it passes through: unwind lowers both to throws that run every defer and drop between the failure and the export boundary in reverse order before the host sees the trap or the exit status (the exception-handling tier recorded, so hosts probe before instantiate and refuse by name).',
      `features lists the wasm features the build uses: "simd" is the default, and a program calling a SIMD builtin without it fails E0318; a reserved tier (${RESERVED_TIERS}) records a run target every host probes for. The [features] table is the project's own vocabulary beside it: each name = true|false row declares a #[cfg(name)] selection key with its default state, and --features a,b adds to the defaults for this build — a compiled-out item's code and literals never reach the module, and no project name records into the module's feature list (that is the wasm tiers' wire).`,
      "The project can be named, not just cd-ed into: a directory (or a rho.toml path) — 'rho build examples/app' — names the project the manifest at or above it describes; a directory with no manifest at or above it is refused, naming 'rho init' as the fix.",
    ],
    examples: [
      { line: "rho build", comment: "build the enclosing project" },
      { line: "rho build src/main.rho -o app.wasm", comment: "one file, explicit output" },
      { line: "rho build --lib --out dist", comment: "the library artifact set" },
      { line: "rho build --report=why:std/json.parse", comment: "the keep chain of one item — function or data block" },
    ],
    exit: "Exit status: 0 the module emitted; 1 a compile failure, an unreadable file, or a module-content refusal; 2 a usage refusal — an unknown flag, a bad flag value, an input or project that does not resolve.",
  },
  {
    name: "api",
    usage: "api diff <from.wasm> <to.wasm>",
    summary: "Diff two builds' public API surfaces and classify every change against spec/versions.md",
    options: [
      { flag: "<from.wasm> <to.wasm>", text: "the two builds to compare — any rho modules with a readable rho_abi section" },
    ],
    notes: [
      "The diff reads the section's export, type and import tables and classifies every change by the versioning policy's classes: breaking (an export removed, renamed or whose signature, parameter names, callability or variadic shape changed; an exported type removed or reshaped; an import added or signature-moved), additive (an export or exported type added; an import removed — the host's obligations shrink), patch (a trailing parameter's default value changed — invisible to a caller that spells its arguments).",
      "One line per change, then a summary tally. Exit 0 when only additive/patch changes were found; exit 1 when a breaking change is present — the gate the release checklist runs before a version is called.",
    ],
    examples: [
      { line: "rho api diff dist/app-0.1.0.wasm dist/app-0.2.0.wasm", comment: "classify the release-to-release surface changes" },
      { line: "rho api diff old.wasm new.wasm", comment: "exit 0 only when nothing broke" },
    ],
    exit: "Exit status: 0 only additive/patch changes; 1 a breaking change, a module without a readable rho_abi section, or a file that cannot be read (named on stderr); 2 a usage refusal — an unknown flag, a missing or extra module, a module file that does not resolve, a source file named where a module belongs.",
  },
  {
    name: "abi",
    usage: "abi <file.wasm> [--out <dir>]",
    summary: "Spell a module's rho_abi section out: declarations, abi.json, capabilities, link doors",
    options: [
      { flag: "<file.wasm>", text: "any rho module — a program, a library, a pruned link artifact" },
      { flag: "--out <dir>", text: "where the .d.ts and .abi.json land (default: beside the module)" },
    ],
    notes: [
      "The one reader walks the section; a module without a readable rho_abi refuses naming the reason. The declarations are the raw flavor (every composite one pointer), the abi.json the identity, memory rules and boundary a consumer reads with JSON.parse, and the capability list the one answer to 'what does this module need'. A library build's link doors — the cross-module imports the link record names — print beside them.",
    ],
    examples: [
      { line: "rho abi dist/app.wasm", comment: "write app.d.ts and app.abi.json beside the module" },
      { line: "rho abi image.wasm --out gen", comment: "the dependency's surface for a code generator" },
    ],
    exit: "Exit status: 0 the artifacts wrote; 1 a module the section reader refuses, or a file that cannot be read; 2 a usage refusal — a module file that does not resolve, a source file named where a module belongs, an invocation with no module file among them.",
  },
  {
    name: "check",
    usage: "check [<file.rho>|<dir>] [--diagnostics json]",
    summary: "Type-check without emitting a module",
    options: [
      {
        flag: "[<file.rho>|<dir>]",
        text: "a file is checked the way its project uses it; a directory (or rho.toml, or nothing) checks the entry's import closure",
      },
      {
        flag: "--diagnostics json",
        text: "on failure print the diagnostics as a JSON array on stdout (the usual per-file error tally on stderr is left out)",
      },
    ],
    notes: [
      "Outside a project the file IS the program: its pub fns are the compiled module's exports and must keep ABI-safe shapes.",
      "Inside a project the entry and a *.test.rho check as the programs they are; any other file checks as a module — exactly the way an import of it compiles — so a library file checks cleanly before anything imports it.",
      "A failed check prints each distinct code's errors-page anchor under the report; 'rho --explain <CODE>' reads the same text offline.",
    ],
    examples: [
      { line: "rho check", comment: "check the enclosing project's entry" },
      { line: "rho check src/geom/vec.rho", comment: "check one file the way an import of it compiles" },
      { line: "rho check --diagnostics json", comment: "machine-readable diagnostics" },
    ],
    exit: "Exit status: 0 clean; 1 a failed check — the diagnostics; 2 a usage refusal (an unknown flag, an input that does not resolve).",
  },
  {
    name: "dts",
    usage: "dts [--project <dir>|<rho.toml>]",
    summary: "Write the .d.ts beside every .rho in the project (the CI declarations pass)",
    options: [
      {
        flag: "--project <dir>|<rho.toml>",
        text: "the project to walk (default: the enclosing one — rho.toml at or above the working directory; with none, the working directory itself, a plain directory of standalone files); a directory spelled with --project and no manifest at or above it is refused",
      },
    ],
    notes: [
      "Every .rho under the project root compiles — through the shared .rho-cache/ — and its declarations land beside it, the same files the bundler plugins write at build start, so a fresh checkout type-checks under the TypeScript compiler before the first build.",
      "A file that compiles only inside its project's imports gets no declarations (importing it directly would not compile either); the pass never fails the build — rho check is the gate.",
    ],
    examples: [{ line: "rho dts --project .", comment: "declarations for the whole project, then the TypeScript check" }],
    exit: "Exit status: 0; 2 a usage refusal — a project spelled with no rho.toml anywhere above it (the refusal names the fix).",
  },
  {
    name: "run",
    usage: "run [<file.rho>|<dir>|<module.wasm>] [--wasmtime] [--extern ns=shim.mjs] [--report] [--debug]",
    summary: "Compile and run main() — a source, a project, or a prebuilt module",
    options: [
      {
        flag: "[<file.rho>|<dir>|<module.wasm>] [args...]",
        text: "nothing means the enclosing project; a .wasm runs as it stands — no compile, its rho_abi checked first; the arguments after it become the program's argv (std/env's args(), the input name leading)",
      },
      {
        flag: "--extern [<ns>=]<mod.mjs>",
        text: "bind a shim ES module to the extern declarations of one namespace (repeatable; a bare name means 'env'; rho's own namespaces refuse the flag)",
      },
      {
        flag: "--wasmtime",
        text: "run under the external wasmtime instead of the in-process engine; no --extern, --report, --leak-report, --mem-report, --workers, --serial-transcripts, --webcodecs-transcripts, --webgl-transcripts, --webgpu-transcripts or --midi-transcripts",
      },
      { flag: "--report", text: "per-function alloc/dup/drop counters on stderr after the run" },
      { flag: "--debug", text: "the debug build for this one run (the overflow traps and the shadow call stack), over the manifest and every profile; a prebuilt module refuses it" },
      {
        flag: "--leak-report",
        text: "the leak histogram when main() leaves heap objects live (needs the alloc log: [build] alloc-log, or a module built with it)",
      },
      {
        flag: "--mem-report",
        text: "the heap statistics' totals on stderr after the run — allocations, deallocations, live objects and bytes, the high-water mark; a trapped run prints too",
      },
      {
        flag: "--serial-transcripts <dir>",
        text: "the directory of recorded JSON transcripts a recorded host group replays: serial's ports, webcodecs' encoders (--webcodecs-transcripts), webgl's contexts (--webgl-transcripts), webgpu's devices (--webgpu-transcripts), midi's devices (--midi-transcripts); without the flag the recorded farm is empty (every open/create refuses with its no-such condition; frames and pools are unaffected)",
      },
      {
        flag: "--workers <N>",
        text: "spawn N worker threads (1..64) on the threads tier: each instantiates the same module against the same shared memory and runs the program's exported workerMain(workerId: i32) while main() coordinates — needs a module built with [build].features = [\"threads\"], refuses --wasmtime",
      },
      {
        flag: "--build-info",
        text: "print the module's build identity and exit without running (a .wasm reads its own record; a source compiles first)",
      },
      {
        flag: "--set NAME=value",
        text: "override a const's value for this run (repeatable; over [build.define], checked against the declared type)",
      },
      {
        flag: "--build-id <mode>",
        text: "record the build identity in rho_abi when this run compiles: none (default), content, hash, or a literal string",
      },
      {
        flag: "--no-cache",
        text: "compile fresh and touch no cache entry — the debugging escape hatch past the shared .rho-cache/ a plain run rides (a prebuilt module refuses the flag)",
      },
      ...BUILD_OVERRIDES_WITH_OPT,
    ],
    notes: [
      "Leaks fail the run by default: a main that returns but leaves heap objects alive exits 1, with the leak report — the type and the allocation site per object — printed under the failing line, and the fix note names the weak reference ('Weak.new' / '.upgrade()') that breaks a cycle. '[build] allow-leaks = true' turns the check off (the setting rides the module's rho_abi record, so a prebuilt module keeps its opt-out); a .wasm build without the log reports the bare count.",
      "stdin streams to the program as readLine() pulls it; from a terminal, Ctrl-D ends interactive input. The program's argv: the input's name as spelled is args()[0] (std/env's rule — the program's own name first), every argument after it follows; under --wasmtime the same snapshot rides wasmtime's WASI argv, with the environment inherited either way. Built in: rho_clock, rho_canvas and rho_webaudio carry exactly the host groups std/clock, std/canvas and std/webaudio wrap, rho_serial, rho_webcodecs, rho_webgl, rho_webgpu and rho_midi the @rho-libs/web modules web/serial, web/webcodecs, web/webgl, web/webgpu and web/midi wrap, and rho_env the program environment std/env wraps, and rho_process the process surface std/process wraps — an --extern of the same name replaces one wholesale; --serial-transcripts <dir> names the recorded ports web/serial's group replays; --webcodecs-transcripts <dir> names the recorded encoders web/webcodecs's group replays; --webgl-transcripts <dir> names the recorded contexts web/webgl's group replays; --webgpu-transcripts <dir> names the recorded devices web/webgpu's group replays; --midi-transcripts <dir> names the recorded devices web/midi's group replays. An extern function is a raw wasm import: i32/f32/f64 arrive as numbers, i64 as BigInt, and a string/Bytes extern crosses as a heap pointer the shim manages.",
      "'rho help build' owns the [build] keys the override flags spell; a .wasm argument refuses them — build first, then run. run defaults to the dev profile when the manifest defines [profiles.dev] (the mode and the selection log one INFO line); a file argument honors the manifest found walking up from the file, or compiles standalone when there is none.",
    ],
    examples: [
      { line: "rho run", comment: "build and run the enclosing project" },
      { line: "rho run examples/app", comment: "run a project from anywhere" },
      { line: "rho run app.wasm", comment: "run a prebuilt module" },
      { line: "rho run greet.rho Ada", comment: "pass the program its argv (std/env's args())" },
      { line: "rho run --extern env=shim.mjs main.rho", comment: "bind host functions" },
      { line: "rho run --workers 2 app.rho", comment: "run the threads tier's two-worker pool" },
    ],
    exit: "Exit status: main()'s return truncated to the low byte (0 for a unit main); 1 a leaking, trapped or otherwise failed run; 2 a usage refusal — an unknown flag, a bad flag value, a flag pair that refuses each other, an input or project that does not resolve; --wasmtime hands wasmtime's status through (its runs cannot read the live counter, so the leak check is skipped there).",
  },
  {
    name: "watch",
    usage: "watch [<file.rho>|<dir>] [--run]",
    summary: "Recompile on every save; with --run, run again on each",
    options: [
      { flag: "[<file.rho>|<dir>]", text: "the entry to watch; nothing means the enclosing project" },
      { flag: "--run", text: "re-run the program after every good build; the next save kills the previous run first" },
    ],
    notes: [
      "The watched set is the import closure the compiler loaded — the sources, the reached dependency files, the governing rho.tomls — never a directory glob; the builtin std stays out.",
      "One line per build: '10:32:05 ok — 3.1 ms', or the first diagnostic's file:line:col. A compile failure is a line, not an exit: watch stays up.",
      "Events coalesce in a 50 ms debounce window; RHO_WATCH_DEBOUNCE_MS overrides it.",
      "Ctrl-C closes with a summary — 'watched 12 files, 34 builds, 2 errors' — and exit status 0.",
    ],
    examples: [
      { line: "rho watch", comment: "rebuild the enclosing project on every save" },
      { line: "rho watch --run", comment: "re-run after each good build" },
      { line: "RHO_WATCH_DEBOUNCE_MS=200 rho watch", comment: "widen the debounce window" },
    ],
    exit: "Exit status: 0 on Ctrl-C (with the summary); 1 the watch cannot observe; 2 a usage refusal — the target not resolving at start among them. A compile failure is a line, not an exit.",
  },
  {
    name: "test",
    usage: "test [paths...] [--list] [--filter S] [--timeout S] [--coverage] [--lcov f] [--reporter human|junit|json] [-q] [--serial-transcripts dir] [--webcodecs-transcripts dir] [--webgl-transcripts dir] [--webgpu-transcripts dir] [--midi-transcripts dir] [--wasmtime] [--debug]",
    summary: "Run *.test.rho files — a test passes when its run exits 0",
    options: [
      {
        flag: "[paths...]",
        text: "default: every *.test.rho under the working directory (the enclosing project when inside one); --list only names them",
      },
      { flag: "--list", text: "name the test files and exit" },
      {
        flag: "--filter S",
        text: "keep tests whose title (the // title:) or path contains S, case-insensitively; repeatable; matching nothing is an error",
      },
      { flag: "--timeout S", text: "per-file limit in seconds, compile included (default 60; 0 disables)" },
      { flag: "--coverage", text: "per-statement counters; each file's covered ranges print after its result" },
      { flag: "--lcov <file>", text: "write the same numbers as an LCOV tracefile ('-' means stdout; beside a --reporter the file spelling is required — one document owns stdout)" },
      {
        flag: "--reporter <human|junit|json>",
        text: "the results as one document on stdout: JUnit XML (one testsuite per test file, one testcase per run, failures carrying the rho source location and the suite's own stdout) or JSON (the tallies, one entry per file) — the verdict lines stay off the channel and the exit status still says whether the suite passed",
      },
      { flag: "-q, --quiet", text: "drop the passing lines; failures and the summary always print" },
      {
        flag: "--serial-transcripts",
        text: "the directory of recorded JSON transcripts the rho_serial group replays in every file's run; without it the recorded farm is empty (every open refuses with no-such-device)",
      },
      {
        flag: "--webcodecs-transcripts",
        text: "the directory of recorded JSON encoder transcripts the rho_webcodecs group replays in every file's run; without it the recorded farm is empty (every create refuses with no-such-encoder; frames and pools are unaffected)",
      },
      {
        flag: "--webgl-transcripts",
        text: "the directory of recorded JSON transcripts the rho_webgl group replays in every file's run; without it the recorded farm is empty (every create refuses with no-such-context)",
      },
      {
        flag: "--webgpu-transcripts",
        text: "the directory of recorded JSON transcripts the rho_webgpu group replays in every file's run; without it the recorded farm is empty (every create refuses with no-such-adapter)",
      },
      {
        flag: "--midi-transcripts",
        text: "the directory of recorded JSON transcripts the rho_midi group replays in every file's run; without it the recorded farm is empty (every open refuses with no-such-device)",
      },
      { flag: "--wasmtime", text: "run under the external wasmtime (refuses --coverage, --lcov, --serial-transcripts, --webcodecs-transcripts, --webgl-transcripts, --webgpu-transcripts and --midi-transcripts)" },
      { flag: "--debug", text: "the debug build for this one run (the overflow traps and the shadow call stack), over the manifest and every profile" },
      { flag: "--set NAME=value", text: "override a const's value for this test run (repeatable; over [build.define], checked against the declared type)" },
      ...BUILD_OVERRIDES,
    ],
    notes: [
      "Files run in parallel, one worker per file, verdict lines in discovery order; a failed test's own stdout — the failure report — prints under its verdict.",
      "Leaks fail the test by default: a run that leaves heap objects alive after a clean main() exits nonzero, the leak report — the type and the allocation site per object — printed under the failing verdict with the first site named on the verdict line itself; the fix note names the weak reference ('Weak.new' / '.upgrade()') that breaks a cycle. '[build] allow-leaks = true' turns the check off; --wasmtime runs skip it (the external engine exposes no live counter).",
      "Expectations live in code (std/test's Suite; main returns s.exitCode()), never in comment headers.",
      "A directory argument compiles with the project the directory sits in — 'rho test examples/app' tests a project from anywhere; a file named directly honors the manifest found walking up from it (or runs standalone when there is none).",
      "test defaults to the dev profile when the manifest defines [profiles.dev] (the mode and the selection log one INFO line).",
      "'rho help build' owns the [build] keys the override flags spell.",
    ],
    examples: [
      { line: "rho test", comment: "run every test under the working directory" },
      { line: "rho test --filter json", comment: "only tests matching 'json'" },
      { line: "rho test --coverage --lcov lcov.info", comment: "coverage on the console and as LCOV" },
    ],
    exit: "Exit status: 0 every file passed; 1 a file failed or timed out; 2 a usage refusal — a search or a filter matching nothing, an input that does not resolve, an unknown reporter, an unknown flag.",
  },
  {
    name: "bench",
    usage:
      "bench [paths...] [--list] [--baseline <record>] [--json <file>] [--force] [--allow-loaded] [--debug]",
    summary: "Measure *.bench.rho files — std/bench speaks, the runner guards, aggregates and reports",
    options: [
      {
        flag: "[paths...]",
        text: "default: every *.bench.rho under the working directory (the enclosing project when inside one); --list only names them",
      },
      { flag: "--list", text: "name the bench files and exit" },
      {
        flag: "--baseline <record>",
        text: "compare the current run's best readings against a results record — rho bench's own --json shape, or a lab record's kernels.<name>.rho_ms — and exit 1 when a kernel regresses beyond the noise bar (the record's noise_bar, else the recipe's 1.50x)",
      },
      { flag: "--json <file>", text: "write the run's record ('-' means stdout) — the shape --baseline reads back" },
      {
        flag: "--force",
        text: "measure past the quiet gate with a loud warning — numbers from a loaded machine are not a baseline",
      },
      { flag: "--allow-loaded", text: "compare against a baseline that carries no .quiet.json provenance, with a warning" },
      { flag: "--debug", text: "the debug build for this one run (the overflow traps and the shadow call stack), over the manifest and every profile" },
      ...BUILD_OVERRIDES,
    ],
    notes: [
      "A bench file is a rho program: its main runs std/bench's bench() per kernel and prints one summarize line per kernel — 'name: batches=N iters=M min=Xms median=Yms' — the protocol the runner parses; the timing is std/bench's, over the host clock, one pair per batch.",
      "The runner compiles each file once, runs one untimed warm-up (the heap must come back clean, and every timed round must repeat the warm-up's protocol), then five timed rounds, and reports per kernel the best, the median and the round spread; every number's line names the calibration and the load it rode.",
      "The quiet gate refuses to report numbers on a loaded or slowed machine — the compiler's calibration kernel inside its band and load < 1.5 (notes/wall-measurement-recipe.md); --force overrides, loudly.",
      "A baseline's kernels must match the current bench set by name, and a record without its .quiet.json sidecar is refused without --allow-loaded; the numbers are comparable only when the bench file measures the record's timed unit.",
      "bench defaults to the release profile when the manifest defines [profiles.release] (the mode and the selection log one INFO line); files run one at a time, in discovery order — a bench file's main must terminate.",
      "'rho help build' owns the [build] keys the override flags spell.",
    ],
    examples: [
      { line: "rho bench", comment: "measure every bench file under the working directory" },
      { line: "rho bench --json lab/results/my.json", comment: "write the run's record" },
      { line: "rho bench --baseline lab/results/my.json", comment: "the per-commit regression gate" },
    ],
    exit:
      "Exit status: 0 measured (with --baseline: no kernel regressed); 1 a protocol failure, an unreadable baseline, or a regression beyond the noise bar; 2 a usage refusal (an input or project that does not resolve among them), or the quiet gate's own refusal (the gate's verdict is the measurement's, not the invocation's).",
  },
  {
    name: "fmt",
    usage: "fmt [paths...] [--check] [--diff] [--format human|json]",
    summary: "Format *.rho files in place",
    options: [
      {
        flag: "[paths...]",
        text: "default: every *.rho under the working directory; a directory is searched the way rho test searches one",
      },
      { flag: "--check", text: "verify the files are formatted; writes nothing, exits 1 when one would change" },
      { flag: "--diff", text: "print the unified diff of what would change; writes nothing, fails like --check" },
      {
        flag: "--format <human|json>",
        text: "the pass as one JSON document on stdout — the mode, the changed files, the already-canonical ones, the unplaced-comment rule's untouched files, the failures and the counts; --diff refuses it (one channel, one document)",
      },
    ],
    notes: [
      "--check --diff together is the CI shape: the check summary stays on stdout, the diff rides stderr.",
      "A file whose comments the formatter cannot place is left unchanged and fails the run — a comment is never dropped.",
    ],
    examples: [
      { line: "rho fmt", comment: "format everything under the working directory" },
      { line: "rho fmt --check --diff", comment: "verify, and show what would change" },
      { line: "rho fmt src/geom", comment: "format one directory" },
    ],
    exit: "Exit status: 0 nothing to change; 1 a file would change (--check, --diff) or its comments cannot be placed (in place too), and a file that does not parse or cannot be read fails the run the same way; 2 a usage refusal (an input that does not exist, a search finding no *.rho files, --format json beside --diff among them).",
  },
  {
    name: "lint",
    usage: "lint [paths...] [--fix] [--list] [--std-profile <root>] [--format human|sarif|json]",
    summary: "Lint *.rho files — the compiler's style and documentation warnings, with mechanical fixes",
    options: [
      {
        flag: "[paths...]",
        text: "default: every *.rho under the working directory; a directory is searched the way rho test searches one",
      },
      {
        flag: "--fix",
        text: "apply every mechanical fix in place and write the file in the formatter's canonical form (an unplaceable comment keeps the raw fixed text — a comment is never lost); the rewrite is re-checked as written and a rewrite that does not compile reverts the file byte-for-byte",
      },
      { flag: "--list", text: "print the lint registry — every code, its rule and its fix — and exit 0" },
      {
        flag: "--std-profile <root>",
        text: "judge the module-example lint over the tree the root names — the std profile the tree's CI and release tooling passes; the root joins the lint inputs, and no directory or route name selects the profile by itself",
      },
      {
        flag: "--format <human|sarif|json>",
        text: "the findings as one document on stdout: SARIF 2.1.0 (the driver's rules are the diagnostics registry's rows; one result per finding or refusing error, warning to warning and error to error) or rho's own findings shape; the human rendering stays off the channels and the exit status carries the verdict",
      },
    ],
    notes: [
      "Every finding carries its code and its errors-page anchor; 'rho lint --list' enumerates the lints with their declared dispositions and 'rho --explain <CODE>' explains one.",
      "The exit status is 1 while any warning stands, so a CI gates on it; a rule the table declares a hint (pure style advice) reports and never fails the run. A file the compiler refuses is reported in full and counts as failed.",
      "A file with a finding that has no mechanical fix is left untouched, never half-edited; a fully fixed run exits 0.",
      "Every finding is reported: there is no suppression list, baseline file or ignore directive. A warning either describes code to rewrite or a lint that should stay silent; it is never silenced by an allowlist.",
      "The manual-index-loop advisory's range-loop conversion is an editor quick fix only, offered where the strict proof holds (a built-in sequence, no alias escape or counter reuse, no 'continue', no comment in a rewritten region); 'rho lint --fix' never rewrites it, and a deliberate plain walk needs no suppression to keep the exit at 0.",
      "A file lints as the module it ships as; a *.test.rho file or a file declaring fn main lints as the root it is.",
      "The std profile is the one selection the module-example rule defines: 'rho lint --std-profile std' is the std tree's own gate; a plain 'rho lint std' runs the general lints and no profile.",
    ],
    examples: [
      { line: "rho lint", comment: "lint everything under the working directory" },
      { line: "rho lint std", comment: "gate the std tree" },
      { line: "rho lint --fix src", comment: "apply the mechanical fixes in place" },
      { line: "rho lint --list", comment: "every lint, its rule and its fix" },
    ],
    exit: "Exit status: 0 no warning stands (an all-fixed --fix run included; standing hints do not fail the run); 1 warnings stand or a file failed to compile; 2 a usage refusal (an input that does not exist, a search finding no *.rho files, an unknown format, an unknown flag).",
  },
  {
    name: "doc",
    usage: "doc [<file.rho>|<dir>] [--builtins] [--capabilities] [--out <file>]",
    summary: "Emit the API reference as markdown",
    options: [
      {
        flag: "[<file.rho>|<dir>]",
        text: "one file, or the entry of the enclosing (or named) project; nothing means the enclosing project",
      },
      { flag: "--builtins", text: "document the builtin types, their methods and the builtin functions instead; no file argument" },
      {
        flag: "--capabilities",
        text: "list what each unit needs instead — its #[requires] tiers, its simd use, its host groups",
      },
      { flag: "--out <file>", text: "write the markdown there instead of stdout" },
    ],
    notes: [
      "pub fns, structs, enums, traits and constants, each described by its /// doc run (a blank line or another comment ends a run; non-pub items are not listed).",
      "A /// run at the top of the file is the module description; inside a run, '# ' opens a named section and a fenced rho block is a code example.",
      "Only a clean parse is required — the source is not type-checked; --builtins and --capabilities gate the same way and refuse each other.",
      "The run closes with one coverage line on stderr — how many pub fns carry a fenced example ('doc: N/M pub fns with an example (P%)').",
    ],
    examples: [
      { line: "rho doc", comment: "document the enclosing project's entry" },
      { line: "rho doc --builtins", comment: "the builtin types and functions" },
      { line: "rho doc --capabilities std", comment: "what each std unit needs" },
      { line: "rho doc --out api.md src/json.rho", comment: "write one module's reference" },
    ],
    exit: "Exit status: 0 the markdown printed; 1 the source did not parse; 2 a usage refusal (the --builtins/--capabilities conflict, an input that does not exist among them).",
  },
  {
    name: "externs",
    usage: "externs from <pkg> [-- members …] [--ns <name>] [--out <file>]",
    summary: "Generate extern class declarations from a package's .d.ts",
    options: [
      { flag: "from <pkg>", text: "a .d.ts path, a package directory, or a package name under node_modules" },
      { flag: "[-- members …]", text: "generate only the named classes, functions, vars or namespaces; nothing means every exported one" },
      { flag: "--ns <name>", text: 'the extern namespace (default the package name)' },
      { flag: "--out <file>", text: "write there (default src/externs/<pkg>.rho in a project, ./<pkg>.rho outside one)" },
    ],
    notes: [
      "Emits `extern \"ns\" class …` declarations: one class per host object, constructors, methods, accessors and statics — a package's top-level functions ride a module-object class's statics.",
      "The types map onto the boundary value table's kinds: numbers to f64, bigint to i64, Uint8Array to Bytes, the typed arrays to their Array[T] rows, `T | null` to Option[T], a callback to an fn value, a class or interface reference to a handle.",
      "Members the mapping cannot carry are skipped and named on stdout, never guessed at; a referenced class or interface that is not selected is emitted as a bare `extern \"ns\" type Name;` handle.",
      "The output is an ordinary .rho file the project edits and commits; it is written in the formatter's own shape.",
    ],
    examples: [
      { line: "rho externs from ./demo.d.ts", comment: "generate everything the file exports" },
      { line: "rho externs from canvas-kit -- Canvas Context", comment: "only the named classes" },
      { line: "rho externs from demo --ns demo --out src/demo.rho", comment: "spell the namespace and the destination" },
    ],
    exit:
      "Exit status: 0 the file written; 1 nothing generated (the skips are named) or a file that cannot be read; 2 a usage refusal — a form or selection that names nothing, a .d.ts input that does not resolve, a --ns value that is not a rho identifier, an unknown flag.",
  },
  {
    name: "init",
    usage: "init [<dir>] [--force] | init --lib [<dir>]",
    summary: "Scaffold a hello-world project, or a library with --lib",
    options: [
      { flag: "[<dir>]", text: "where to scaffold (default .)" },
      {
        flag: "--force",
        text: "into a non-empty directory: add only the missing scaffold files; an existing file is never rewritten",
      },
      {
        flag: "--lib",
        text: "scaffold a library project: rho.toml with the library entry (no main — the pub fns are the wasm exports), src/<name>.rho, its std/test suite, a README, .gitignore and the npm dev scripts; 'rho build --lib' writes the publishable artifact set",
      },
    ],
    notes: [
      "The program scaffold writes rho.toml (every [build] and [profiles] key present as a commented reference), src/main.rho, a passing smoke test beside it, a README and .gitignore.",
      "The --lib scaffold writes the library-entry manifest, src/<name>.rho, the std/test suite beside it, the npm dev scripts (test, build, pack), a README and .gitignore; the authoring guide is the site's publishing page (play-rho.github.io/rho/docs/publishing/).",
      "A non-empty directory refuses without --force. 'rho new' is an alias.",
      "'rho run' inside the program directory builds and runs the program; in a --lib directory 'rho test' runs the suite.",
    ],
    examples: [
      { line: "rho init hello", comment: "scaffold into ./hello" },
      { line: "rho init --lib sample", comment: "scaffold a library into ./sample" },
      { line: "rho init --force", comment: "fill in the missing files of a non-empty directory" },
    ],
    exit: "Exit status: 0 scaffolded; 2 a usage refusal — a non-empty target without --force, or a target that exists and is not a directory.",
  },
  {
    name: "new",
    usage: "new [<dir>] [--force] | new --lib [<dir>]",
    summary: "Alias for rho init",
    options: [
      { flag: "[<dir>]", text: "where to scaffold (default .)" },
      {
        flag: "--force",
        text: "into a non-empty directory: add only the missing scaffold files; an existing file is never rewritten",
      },
      {
        flag: "--lib",
        text: "scaffold a library project (no main — the pub fns are the wasm exports); see 'rho help init'",
      },
    ],
    notes: [
      "Writes the same scaffold 'rho init' writes; see 'rho help init'.",
      "A non-empty directory refuses without --force.",
    ],
    examples: [
      { line: "rho new hello", comment: "scaffold into ./hello" },
      { line: "rho new --lib sample", comment: "scaffold a library into ./sample" },
      { line: "rho new --force", comment: "fill in the missing files of a non-empty directory" },
    ],
    exit: "Exit status: 0 scaffolded; 2 a usage refusal — a non-empty target without --force, or a target that exists and is not a directory.",
  },
  {
    name: "add",
    usage: "add <package>[@<range>] [--as <route>]",
    summary: "Declare a dependency in rho.toml's [dependencies] and install it",
    options: [
      {
        flag: "<package>[@<range>]",
        text: "an npm package: a range spelled with @ is requested verbatim, otherwise the range package.json already carries, else the registry's latest; the recorded range is the one the install wrote",
      },
      {
        flag: "--as <route>",
        text: "the import route the dependency answers under (default: the package name's unscoped basename — @rho-libs/ndarray routes as ndarray)",
      },
    ],
    notes: [
      "rho.toml is the one authority for rho imports: the [dependencies] entry and the npm dependency are one declaration — package.json is keyed by the npm package name (never the alias, never devDependencies), the lockfile is the package manager's.",
      "Installs through the project's package manager: pnpm where a pnpm lockfile or workspace marker sits, npm otherwise; a yarn lockfile refuses (an install would desync it).",
      "A pure rho package's package.json is the generated publication projection: rewritten from rho.toml after the edit; a mixed app's authored JS surface is untouched, and an application without one gets the minimal app manifest.",
      "The installed package must carry rho.toml — a JS-only package refuses and its npm entry stays for JS/TS consumption; imports never resolve through undeclared node_modules.",
      "Path/vendored dependencies stay hand-written rho.toml entries; 'rho remove <route>' undoes an add.",
    ],
    examples: [
      { line: "rho add @rho-libs/ndarray", comment: "declare route 'ndarray' and install" },
      { line: "rho add words@^4.0.0 --as text", comment: "spell the range and the import route" },
      { line: "rho add @play-rho/std", comment: "the standard library, the ordinary way" },
    ],
    exit:
      "Exit status: 0 added; 1 the install failed, the range could not be resolved, or the package is not a rho source package; 2 a usage refusal — no rho.toml above the directory, a bad package name or route, an already-declared route.",
  },
  {
    name: "remove",
    usage: "remove <route>",
    summary: "Remove a [dependencies] entry and uninstall its package",
    options: [
      {
        flag: "<route>",
        text: "the [dependencies] entry's key — the import route the dependency answers under, not the npm package name",
      },
    ],
    notes: [
      "A registry dependency is uninstalled through the project's package manager (package.json and the lockfile follow); a path dependency only drops its rho.toml entry.",
      "A route the manifest does not declare refuses — a package sitting in node_modules without a declared entry rides another package's install or a hand 'npm install', and the package manager is what removes it.",
      "The publication projection regenerates when package.json is rho-generated; an authored JS surface is untouched.",
    ],
    examples: [
      { line: "rho remove ndarray", comment: "drop the route, the npm entry and the installed tree" },
      { line: "rho remove geom", comment: "a vendored path dependency: the entry only" },
    ],
    exit:
      "Exit status: 0 removed; 1 the package manager's uninstall failed (the entry stands); 2 a usage refusal — no rho.toml above the directory, or a route the [dependencies] table does not declare.",
  },
  {
    name: "deps",
    usage: "deps [<dir>] [--check]",
    summary: "List the [dependencies] table; --check verifies package.json agrees",
    options: [
      { flag: "[<dir>]", text: "the enclosing project, or the one a directory (or rho.toml) names" },
      {
        flag: "--check",
        text: "exit 1 when a declared registry package is missing from package.json, carries a different range or a link spelling, or is not installed — each failure names 'rho add' or 'rho remove'",
      },
    ],
    notes: [
      "One line per entry: the import route, the npm package (or the quoted path dependency), the recorded range, and the tree it resolves into.",
      "rho.toml is the dependency authority; package.json is the package manager's book — the check reads one direction only, and package.json's npm entries the table does not declare are a mixed app's JS dependencies, not drift.",
      "The lockfile is the package manager's own book: 'rho add'/'rho remove' drive it through the install; a package.json the check finds agreeing is the state an install left.",
      "Strict CI runs 'rho deps --check' beside 'rho sync --check'.",
    ],
    examples: [
      { line: "rho deps", comment: "list the enclosing project's dependency table" },
      { line: "rho deps --check", comment: "fail when package.json disagrees with rho.toml" },
    ],
    exit:
      "Exit status: 0 the table (or agreement under --check); 1 drift or an uninstalled package under --check; 2 a usage refusal — an argument that is not a project directory or a rho.toml, a project with no rho.toml at or above it.",
  },
  {
    name: "package",
    usage: "package [<dir>]",
    summary: "Zip a project for distribution",
    options: [
      {
        flag: "[<dir>]",
        text: "the enclosing project, or the one a directory (or rho.toml) names; there is no single-file shape",
      },
      ...BUILD_OVERRIDES_WITH_OPT,
    ],
    notes: [
      "Writes target/package/<name>-<version>.zip: the module, the sources, the manifest, and the used [dependencies] sources at their project-relative paths — unused dependency files stay out.",
      "There is no registry, no git resolution and no lockfile: a [dependencies] entry maps a name to a vendored directory (or an npm tarball), and an import names the dependency.",
      "Ship the declarations too when [build] dts = true.",
      "'rho help build' owns the [build] keys the override flags spell.",
      "package defaults to the release profile when the manifest defines [profiles.release] (the mode and the selection log one INFO line).",
      "Unpack it anywhere and 'rho run' the project it becomes — or run the shipped module as it stands.",
    ],
    examples: [
      { line: "rho package", comment: "zip the enclosing project" },
      { line: "rho package examples/app", comment: "zip a project from anywhere" },
    ],
    exit: "Exit status: 0 the archive written; 1 the manifest's shape refuses (a source outside the project among them), or a write failed; 2 a usage refusal — an argument that is not a project directory or a rho.toml, a project with no rho.toml at or above it.",
  },
  {
    name: "pack",
    usage: "pack [<dir>] [--out <dir>]",
    summary: "Stage the npm publication from rho.toml",
    options: [
      { flag: "[<dir>]", text: "the enclosing project, or the one a directory (or rho.toml) names" },
      { flag: "--out <dir>", text: "the staging directory (default target/pack/)" },
    ],
    notes: [
      "Regenerates package.json from rho.toml into staging — the one-way publication projection: identity and version, dependencies keyed by the actual npm package names with the author's ranges (path dependencies ride as file:<path>), files carrying rho.toml, the configured source tree, the vendored path targets, README and LICENSE.",
      "The projection carries no .rho export wildcard and no toolchain marker: a pure rho package serves rho imports through its files and rho.toml.",
      "Any package.json beside rho.toml is not read: packing regenerates from rho.toml alone.",
      "Several routes mapping to one package need their ranges to agree, or the projection refuses; a path dependency target outside the package refuses.",
      "'npm pack' inside the staging directory builds the tarball.",
    ],
    examples: [
      { line: "rho pack", comment: "stage the enclosing project's npm publication" },
      { line: "rho pack examples/app --out dist/npm", comment: "stage another project elsewhere" },
    ],
    exit: "Exit status: 0 the staging written; 1 the projection refuses (conflicting ranges, an escaping path target, a missing source root) or a write failed; 2 a usage refusal — an argument that is not a project directory or a rho.toml, a project with no rho.toml at or above it.",
  },
  {
    name: "sync",
    usage: "sync [<dir>] [--check] [--force]",
    summary: "Materialize rho.toml's publication projection as package.json",
    options: [
      { flag: "[<dir>]", text: "the enclosing project, or the one a directory (or rho.toml) names" },
      { flag: "--check", text: "verify instead of write: exit 1 when the materialized copy is missing or has drifted" },
      { flag: "--force", text: "rewrite an existing package.json that does not match the projection (a stale materialized copy)" },
    ],
    notes: [
      "Writes the same projection 'rho pack' stages as package.json beside rho.toml — the generated cache a local package manager or workspace tool insists on.",
      "The file is generated, never authored: edit rho.toml and rerun 'rho sync'; rho never reads it to decide identity, routes or dependencies.",
      "The drift check reads the fields the projection owns — identity (name, version, description, license), files, dependencies. Authored npm-surface fields (scripts, engines, keywords, repository, exports and anything else the projection does not own) are the workspace's own; carrying them is not drift.",
      "A package.json rho did not generate is an authored JS surface — 'rho sync' refuses to overwrite it without --force.",
      "Strict CI runs 'rho sync --check': drift or a missing copy fails, and the failure names rerunning 'rho sync' as the fix.",
    ],
    examples: [
      { line: "rho sync", comment: "materialize the publication projection beside rho.toml" },
      { line: "rho sync --check", comment: "fail when the materialized copy has drifted" },
    ],
    exit: "Exit status: 0 synced (or written); 1 drift, a missing copy under --check, an authored package.json without --force, or a write failed; 2 a usage refusal — an argument that is not a project directory or a rho.toml, a project with no rho.toml at or above it.",
  },
  {
    name: "help",
    usage: "help [<command>]",
    summary: "Print the command list, or one command's manual",
    options: [{ flag: "[<command>]", text: "the command whose manual to print; nothing prints the command list" }],
    notes: [
      "'rho <command> --help' prints the same manual — one source, two spellings.",
      "A '--' ends the flags first, so a path named '--help' still reaches the command.",
      "'rho --explain <CODE>' explains a diagnostic code; 'rho --version' prints the version.",
    ],
    examples: [
      { line: "rho help", comment: "the command list" },
      { line: "rho help run", comment: "one command's manual" },
      { line: "rho run --help", comment: "the same manual at the flag" },
    ],
    exit: "Exit status: 0; 2 an unknown command topic (the refusal names the commands).",
  },
];

/** The manual for a command name, or undefined when no such command. */
export function commandManual(cmd: string): CommandManual | undefined {
  return COMMAND_MANUALS.find((manual) => manual.name === cmd);
}

/** Every command name, in help order. */
export function commandNames(): string[] {
  return COMMAND_MANUALS.map((manual) => manual.name);
}

/** The banner line every help output starts with. */
function banner(): string {
  return `rho ${VERSION} — WebAssembly-first programming language`;
}

/**
 * The global output flags' row: rendered on every page by the renderer, so
 * the pages cannot lag the parser's globals and one edit cannot make the
 * fifteen pages drift.
 */
const GLOBAL_OUTPUT_ROW: HelpOption = {
  flag: "-q, --quiet | --verbose",
  text: "global output flags: quiet drops the progress chatter, verbose adds the per-step lines (stderr); diagnostics and refusals always print",
};

/**
 * Render one command's page: the banner, the usage line, the summary, the
 * options in a compact list, the notes, the examples, and the command's own
 * exit-status line. One screen — the test pins the ceiling.
 */
export function renderCommandManual(manual: CommandManual): string {
  const lines: string[] = [];
  lines.push(banner());
  lines.push("");
  lines.push(`Usage: rho ${manual.usage}`);
  lines.push("");
  lines.push(`  ${manual.summary}`);
  lines.push("");
  lines.push("Options:");
  const flagWidth = Math.max(...manual.options.map((option) => option.flag.length), GLOBAL_OUTPUT_ROW.flag.length) + 2;
  for (const option of manual.options) {
    lines.push(`  ${option.flag.padEnd(flagWidth)}${option.text}`);
  }
  lines.push(`  ${GLOBAL_OUTPUT_ROW.flag.padEnd(flagWidth)}${GLOBAL_OUTPUT_ROW.text}`);
  if (manual.notes.length > 0) {
    lines.push("");
    lines.push("Notes:");
    for (const note of manual.notes) lines.push(`  ${note}`);
  }
  lines.push("");
  lines.push("Examples:");
  const exampleWidth = Math.max(...manual.examples.map((example) => example.line.length)) + 2;
  for (const example of manual.examples) {
    const comment = example.comment !== undefined ? `# ${example.comment}` : "";
    lines.push(`  ${example.line.padEnd(exampleWidth)}${comment}`);
  }
  lines.push("");
  lines.push(manual.exit);
  lines.push("See 'rho --help' for the command list.");
  return lines.join("\n");
}

/**
 * Render the command list — `rho help` with no command, `rho --help`, bare
 * `rho`: every command with its one-line summary (the same summary the
 * command's own page carries, so the list cannot drift from the pages),
 * then the dispatcher verbs that are not commands.
 */
export function renderCommandList(): string {
  const lines: string[] = [];
  lines.push(banner());
  lines.push("");
  lines.push("Usage: rho <command> [options]");
  lines.push("");
  lines.push("Commands:");
  const nameWidth = Math.max(...COMMAND_MANUALS.map((manual) => `rho ${manual.name}`.length)) + 2;
  for (const manual of COMMAND_MANUALS) {
    lines.push(`  ${`rho ${manual.name}`.padEnd(nameWidth)}${manual.summary}`);
  }
  lines.push("");
  lines.push("Also:");
  const alsoRows: [string, string][] = [
    ["rho --explain <CODE>", "Explain a diagnostic code ('rho --explain E0208')"],
    ["rho --version", "Print the version (also 'rho version', 'rho -v', 'rho -V')"],
    ["rho <command> --verbose", "Global output flags: --verbose adds the per-step lines, --quiet/-q drops the progress chatter (diagnostics always print)"],
  ];
  const alsoWidth = Math.max(...alsoRows.map(([label]) => label.length)) + 2;
  for (const [label, text] of alsoRows) {
    lines.push(`  ${label.padEnd(alsoWidth)}${text}`);
  }
  lines.push("");
  lines.push("Run 'rho help <command>' for a command's manual — usage, options, examples, exit status.");
  return lines.join("\n");
}

/**
 * The `--explain` topic paragraph: what a diagnostic code's registry entry
 * says and where the generated page lives. `rho --explain --help` prints it.
 */
export const HELP_EXPLAIN =
  "rho --explain <CODE>: prints one diagnostic code's registry entry — the short name, the phase and family, what the family covers, the rule behind the code (its cause), the repair (its fix), a representative message and a minimal reproducer — plus the link to the generated errors page (docs/errors.md), where every code has the same text under its own anchor. 'rho check' prints that link under every report; the LSP attaches it to each diagnostic as the code's 'more information' URL. The registry lives in the compiler (@play-rho/compiler/diagnostics), and a raise site without a registry entry fails the census test, so the page, the explain text and the compiler's codes can never drift apart.";
