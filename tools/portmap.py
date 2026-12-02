#!/usr/bin/env python3
"""portmap.py — the H0.3 port-map tool.

Counts the test functions in every boot selftest suite file and
emits tests/self/portmap.md: one row per boot case with the rho
counterpart that ports it (self's white-box `test` blocks and
*_test.rho fixtures). Porting is selective (TODO Phase H): rows
whose case is corpus-covered or boot-internal-only may be marked
`skip` with the reason; every other row must name its rho
counterpart once the porting wave lands.

Suites whose porting wave HAS landed are listed in LANDED below;
for those the gate refuses empty counterpart rows. Count drift —
a suite gaining or losing cases without the map being regenerated
— is refused for every suite.

Usage:  python3 tools/portmap.py [--check] [--root DIR]
        --check: regenerate to a temp file and diff against the
        committed map; exit 1 on drift (the gate's leg), 0 clean.
        --root DIR re-points the tree (the battery's miniature
        rows ride it; the committed map lives under <root>/tests).
"""

import argparse
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# suite file -> (ported already?, wave)
# waves flip these to True as H1.x lands them; until then empty
# counterpart rows in that suite are legal scaffolding
LANDED = {
    "lex": (True, "H1.2"),
    "parse": (True, "H1.3/H1.4"),
    "mod": (True, "H1.5"),
    "check": (True, "H1.6-H1.10"),
    "wasm": (True, "H1.11"),
}

# committed hand-marks: case -> (counterpart, note). The tool never
# invents counterparts; humans (or the porting waves) fill these in
# by editing this table — the map regenerates deterministically.
# Facade white-box blocks are named `facade:"<block title>"`.
MARKS = {
    ("check", "b3_labels_law"): ('facade:"make, the ? channel, labels, and unknown types refuse by name" - the B3 sigil-law rows joined it in cut 2; the floor run rows ride battery_selfrun_floor', ""),
    ("check", "b5_derive_law"): ('facade:"make, the ? channel, labels, and unknown types refuse by name" - the B5 derive-law rows joined it (the check_src twins in battery_stmt)', ""),
    ("fmt", "b3_labels_authored"): ('facade:"fmt: the B3 sigil labels print authored (value break, loop expr)" - battery_selfrun_floor, cut 2', ""),
    ("parse", "line_table_edges"): ('facade:"the line table edges: empty and multi-line texts"', ""),

    ("wasm", "atomic_opcode_pins"): ('facade:"wasm h4: the atomic family\'s bytes and the single-threaded exec fold"',
                                     "the byte-pin half; boot pins 13 seats, self pins 14 (adds §27-6 i64.atomic.rmw.or)"),
    ("wasm", "atomic_exec_fold"): ('facade:"wasm h4: the atomic family\'s bytes and the single-threaded exec fold"',
                                   "the exec half: store/add/sub/xchg/wait/notify fold to 152"),
    ("wasm", "atomic_loader_refusals"): ('facade:"wasm h4: loader refusals + the shared-memory flags law"', ""),

    ("kernel", "alloc_basics"): ('facade:"kernel alloc: distinct, zero-fresh, heap-based, aligned"', ""),
    ("kernel", "retain_release_reuse"): ('facade:"kernel release: the freed block is reused and zeroed"', ""),
    ("kernel", "weak_pinning"): ('facade:"kernel weak: a view pins a dead block until the last view dies"', ""),
    ("kernel", "panic_exit"): ('facade:"kernel panic: one stderr line, exit 101"', ""),
    ("kernel", "decimal_printer"): ('facade:"kernel decimal printer: digits, sign, zero, MIN, u64 max"', ""),
    ("kernel", "bodies_end_cleanly"): ('facade:"kernel bodies end cleanly and stay bisectable"', "slice 1: over the core fn set"),
    ("wasm", "roundtrip_add"): ('facade:"wasm roundtrip: add(i32, i32) through writer, loader, executor"', ""),
    ("wasm", "loop_factorial"): ('facade:"wasm roundtrip: an iterative factorial through a loop"', ""),
    ("wasm", "wasi_hello"): ('facade:"wasm wasi: fd_write captures, proc_exit stops"', ""),
    ("wasm", "depth_cap"): ('facade:"wasm depth cap: the trip is panic: stack overflow (exit 101)"', ""),
    ("wasm", "locals_pool_capacity"): ('facade:"wasm locals pool capacity: a 1600-deep dive with 600-local frames returns clean"',
                                       "session 56 added the boot case without regenerating the map; the row landed with session 58's gate heal"),
    ("wasm", "malformed_refused"): ('facade:"wasm loader: bad magic, truncated section, empty module"', ""),
    ("wasm", "indirect_call"): ('facade:"wasm call_indirect dispatches through the table"', ""),
    ("wasm", "opcode_pins"): ('facade:"wasm opcode bytes pinned against the spec"', ""),
    ("wasm", "imported_memory"): ('facade:"wasm writer: the imported memory rides the import section"',
                                  "W.R10\'s writer tail left this row unmarked"),
    ("lex", "keywords"): ('facade:"the keyword table is total"', ""),
    ("lex", "type_keywords"): ('facade:"the keyword table is total"',
                               "the 15 type words ride the same sweep"),
    ("lex", "idents"): ('facade:"the scanner resolves keywords against identifiers"', ""),
    ("lex", "ints"): ("facade:\"int literals scan with boot's bases\"",
                      "the 0X/0B pair rides this row and facade:\"W.FMT-BASE: 0X/0B lex with 0x/0b (the prefix-case pair)\""),
    ("fmt", "literal_base_law"): ('facade:"fmt: the integer base law (W.FMT-BASE, formatting.md §4.1)"',
                                  "landed WITH its counterpart; the §4.1 golden is boot byte output"),
    ("lex", "floats"): ("facade:\"floats scan with boot's shapes\"",
                        "zero-mantissa law in \"zero mantissas never underflow\""),
    ("lex", "float_rounding_anchors"): ("facade:\"float values round correctly (half-even on the exact value)\"",
                                        "self pins value == against boot-strtod literals (two rounding paths); boot pins raw bits"),
    ("lex", "not_floats"): ("facade:\"int literals scan with boot's bases\"",
                            "the 1. .5 1..5 tail"),
    ("lex", "strings"): ('facade:"strings decode the escape set"', ""),
    ("lex", "triple_strings"): ('facade:"strings decode the escape set"',
                                "the triple-quoted case"),
    ("lex", "operators"): ('facade:"the punctuation inventory scans one-for-one"', ""),
    ("lex", "qmark_postfix_and_labels"): ('facade:"the punctuation inventory scans one-for-one"',
                                          "the trailing ?i32/label case"),
    ("lex", "attr_opener"): ('facade:"the attribute opener is one two-byte token (W.0.4.0 31)"', ""),
    ("lex", "comments_side_table"): ('facade:"comments ride the side-table, never the stream"', ""),
    ("lex", "block_comments_side_table"): ("tests/lang/block_comments_test.rho (re-host floor row)",
                                           "W.R8 landed the row without a counterpart; the floor grew to close it"),
    ("lex", "spans_are_bytes"): ('facade:"spans are byte offsets into the text"',
                                 "span.file is boot-internal (diag rendering); the self Span carries off/len"),
    ("lex", "crlf_normalized"): ('facade:"normalize rewrites CRLF and validates UTF-8"',
                                 "the loader and every dump verb run source through it; parity sweeps stay \\n-only by law (tools/tokparity.sh)"),
    ("lex", "diag_unknown_escape"): ('facade:"string refusals are named"', ""),
    ("lex", "diag_unterminated"): ('facade:"string refusals are named"', ""),
    ("lex", "diag_raw_newline"): ('facade:"string refusals are named"',
                                  "the raw-newline case"),
    ("lex", "diag_bad_x_u"): ('facade:"string refusals are named"',
                              "\\x4/\\u41/\\u{}/\\u{110000} cases"),
    ("lex", "diag_stray"): ('facade:"stray characters refuse in boot\'s three forms"', ""),
    ("lex", "diag_numbers"): ('facade:"number refusals are named"', ""),
    ("lex", "diag_utf8"): ('facade:"stray characters refuse in boot\'s three forms"',
                           "the two-byte stray case"),
    ("parse", "fn_forms"): ('facade:"fn forms parse into the model"', ""),
    ("parse", "generics_bounds_grammar"): ('facade:"generics bounds grammar follows §4.1"', ""),
    ("parse", "aggregate_decls"): ('facade:"aggregate declarations parse"', ""),
    ("parse", "const_static_extern_use"): ('facade:"const static extern use and test parse"', ""),
    ("parse", "precedence"): ('facade:"the precedence ladder parses level by level"', ""),
    ("parse", "blocks_and_tails"): ('facade:"blocks parse statements and tail expressions (full)"',
                                    "the H1.3-floor block of the same family rides alongside"),
    ("parse", "if_match_loops"): ('facade:"if chains, match arms, loops, labels, and defer parse"', ""),
    ("parse", "patterns_full"): ('facade:"the full pattern grammar parses"', ""),
    ("parse", "expr_misc"): ('facade:"the aggregate expressions parse"', ""),
    ("parse", "assign_ops"): ('facade:"every compound assignment parses"', ""),
    ("parse", "end_line_stamps"): ('facade:"end_line stamps ride the constructs (B2.3)"', ""),
    ("parse", "comment_side_table_rides"): ('facade:"end_line stamps ride the constructs (B2.3)"',
                                            "the comment-count/line asserts"),
    ("parse", "parse_errors"): ('facade:"the B2.2 error battery is named"',
                                "plus declaration refusals are named (H1.3)"),
    ("mod", "module_vs_item"): ('facade:"the module loader binds modules and items"',
                                "the CRLF load rides the same block (tests/self/modfix)"),
    ("mod", "two_bases_user_shadows"): ("facade:\"the user's directory shadows the entry's\"", ""),
    ("mod", "package_facade_and_privacy"): ('facade:"facades own packages; interiors stay private"', ""),
    ("mod", "subpackages_closed"): ('facade:"subpackages bind, their interiors stay closed"', ""),
    ("mod", "pub_use_forms"): ('facade:"pub use re-exports in its four forms"', ""),
    ("mod", "ambiguity_names_both"): ('facade:"ambiguity names both matching paths"', ""),
    ("mod", "main_only_in_root"): ('facade:"main exists only in the root module"', ""),
    ("mod", "cycles_detected"): ('facade:"module cycles refuse by name"', ""),
    ("mod", "std_reserved"): ('facade:"std is reserved for the std base"',
                              "the self base is the nearest cwd ancestor with std/io/lib.rho"),
    ("mod", "use_closure_transitive"): ('facade:"the use closure is transitive"', ""),
    ("mod", "use_dup_collision"): ('tests/diag/use_dup_identical_test.rho (+ use_dup_targets/alias/own_item — the A8 fixture family)', ""),

    ("check", "prelude_identity"): ('facade:"the prelude installs and its types resolve from user modules"',
                                    "the embedded prelude rides check/prelude_text.rho (one source, two embeddings)"),
    ("check", "duplicate_type_refused"): ('facade:"duplicate types refuse by name"', ""),
    ("check", "method_candidates_native"): ('facade:"method candidates: native methods, not free fns"', ""),
    ("check", "method_candidates_extension_scoped"): ('facade:"extension methods participate only through the use closure"', ""),
    ("check", "resolution_ladder"): ('facade:"the resolution ladder: items, root consts, prelude"', ""),
    ("check", "overloads_share_name"): ('facade:"overloads share a name as one candidate set"', ""),
    ("check", "literal_fit"): ('facade:"consumer-typed literals fit their annotation"', ""),
    ("check", "same_type_law"): ('facade:"operators need both sides the same type"', ""),
    ("check", "as_matrix"): ('facade:"the as conversion matrix"', ""),
    ("check", "eq_law"): ('facade:"the eq law: defaults, never-comparable slots, ordering"',
                          "plus the hash half and the impl-retire case"),
    ("check", "expr17"): ('facade:"blocks carry values; arms unify; bodies return or diverge"', ""),
    ("check", "calls_and_variants"): ('facade:"calls resolve overloads exactly and uniquely"',
                                      "plus the variant half: \"variant constructors type their payloads\""),
    ("check", "methods_fields"): ('facade:"methods and fields type through struct references"', ""),
    ("check", "scopes_and_patterns"): ('facade:"patterns bind at the scrutinee\'s type; nested shadowing is legal"',
                                       "the H1.8 slice-1 block"),
    ("check", "misc_laws"): ('facade:"make, the ? channel, labels, and unknown types refuse by name"', ""),
    ("check", "mut_view_law"): ('facade:"stores go through mut handles"', ""),
    ("check", "mut_markers_pair"): ('facade:"mut argument markers pair with mut params"', ""),
    ("check", "captures_law"): ('facade:"closures capture anything but mut values"', ""),
    ("check", "exhaustiveness_law"): ('facade:"exhaustiveness messages name what is missing"',
                                      "plus the binder laws ride the same block"),
    ("check", "binder_laws"): ('facade:"exhaustiveness messages name what is missing"',
                               "the dup-binder and or-set cases"),
    ("check", "satisfaction_law"): ('facade:"satisfaction is the impl block"', ""),
    ("check", "operator_trait_laws"): ('facade:"operator trait laws: impls replace defaults, homes own impls"',
                                       "the home-module case runs over tests/self/checkfix/oth"),
    ("check", "generics_basic"): ('facade:"generics infer at the call site and check bounds"', ""),
    ("check", "folding_basics"): ('facade:"consts fold: literals, references, wrapping, content =="', ""),
    ("check", "set_overrides"): ('facade:"--set overrides root consts, range-checked"',
                                 "check_src_set over the same in-memory surface"),
    ("check", "dead_branch_pruning"): ('facade:"dead branches prune before checking"', ""),
    ("check", "advisories_warn_not_refuse"): ('facade:"diag errors are visible, warnings are not fatal"',
                                              "D7b left this row unmarked; tests/lang/lints_test rides both runners"),
    ("check", "for_access_check_free"): ('facade:"W.R5: the for desugar\'s own access carries no bounds check"',
                                         "W.R5 cut 1 left this row unmarked"),
    ("check", "while_guard_check_free"): ('facade:"W.R5 cut 2: a while len-guard proves the prefix\'s accesses"',
                                           "the drop/keep pins; the signed-idiom row flipped free by cut 3"),
    ("check", "while_guard_fuzz"): ("skip: boot-internal twin differential at the CLI level (len(s) vs len(s) + 0 through rho run); the self side rides the battery cut-2 row",
                                    ""),
    ("check", "while_signed_check_free"): ('facade:"W.R5 cut 3: the signed idiom proves through the sign induction"',
                                           "the drop/keep matrix; mirrored row in the same battery file"),
    ("check", "while_signed_guard_fuzz"): ("skip: boot-internal twin differential at the CLI level (len(s) as i32 vs len(s) as i32 + 0 through rho run); the self side rides the corpus's 98 signed sites through superdiff",
                                           ""),
    ("check", "while_snapshot_check_free"): ('facade:"W.R5 cut 4: a snapshot let n = len(s) proves like the call form"',
                                              "the drop/keep matrix; mirrored row in the same battery file"),
    ("check", "while_snapshot_guard_fuzz"): ("skip: boot-internal twin differential at the CLI level (let n = len(s) vs let n = len(s) + 0 through rho run); the self side rides the corpus's 33 snapshot sites through superdiff",
                                              ""),
    ("check", "pattern_shadow_keeps_check"): ('facade:"defect 86: a pattern binding of a tracked name never forges a proof"',
                                              "the drop/keep matrix + the trap/run behavior; mirrored row in the same battery file"),
    ("check", "if_guard_check_free"): ('facade:"W.R5 cut 5: an if len-guard proves its branch, the sign rides the enclosing while"',
                                       "the drop/keep matrix + the run behavior; mirrored row in the same battery file"),
    ("check", "if_guard_fuzz"): ("skip: boot-internal twin differential at the CLI level (if i < len(p) as i32 vs if i < len(p) as i32 + 0 through rho run); the self side rides the battery cut-5 row",
                                 ""),
    ("check", "const_width_check_free"): ('facade:"W.R5 cut 6: const-width windows prove their constant-index accesses"',
                                          "the drop/keep matrix + the run behavior; mirrored rows in the same battery file"),
    ("check", "const_width_fuzz"): ("skip: boot-internal twin differential at the CLI level (make([]i32, W, F) vs W + 0 through rho run); the self side rides the battery cut-6 rows",
                                    ""),
    ("check", "comptime_width_fuzz"): ("skip: boot-internal twin differential at the CLI level (the folded comptime-if vs the same values through fn params, rho run); the self side rides tests/params/comptime_width_test.rho under both runners (legs 2 + 2d)",
                                       ""),
    ("check", "frame_slot_check_free"): ("skip: boot-side of W.R3 (the frame-slot emitter law); the self side is the escape IR pass, pinned by the battery's cut-1/cut-2 rows",
                                         ""),
    ("check", "cmp_steps_on_demand"): ("skip: boot-only cut (W.R4 T2) — the mirror registers cmp steps at its == lowering sites by construction; behavior rides the corpus eq/hash family through superdiff",
                                       ""),
    ("check", "repr_c_layout_pins"): ('facade:"repr(C) parses, dumps, formats, and pins the C layout (W.0.4.0 31, 3a)"',
                                      "the same declaration, the same offsets on both roads: P [0,8,16,18] 24/8, Q [0,4] 8/4"),
}

SUITE_FILES = [
    "util", "ty", "diag", "cli", "lex", "parse", "mod",
    "check", "wasm", "kernel", "fmt", "dump", "emit",
    "testrun", "sym",
]


def suite_cases(root, name):
    path = os.path.join(root, "boot", "src", f"{name}test.c")
    if not os.path.exists(path):
        return None
    src = open(path).read()
    # test functions: `static void NAME(void) {`
    fns = re.findall(r"^static void (\w+)\(void\) \{", src, re.M)
    return fns


def gen_map(root):
    lines = [
        "# tests/self/portmap.md — the boot -> self port map (H0.3)",
        "",
        "Generated by tools/portmap.py; regenerate after adding or",
        "removing boot selftest cases (`python3 tools/portmap.py`).",
        "Counterparts land with the H1.x porting waves; `skip` rows",
        "carry the reason (boot-internal assertion, corpus-covered).",
        "",
        "| suite | case | counterpart | note |",
        "|---|---|---|---|",
    ]
    for name in SUITE_FILES:
        fns = suite_cases(root, name)
        if fns is None:
            continue
        for fn in fns:
            counterpart, note = MARKS.get((name, fn), ("", ""))
            if (name, fn) not in MARKS and LANDED.get(name, (False,))[0]:
                counterpart = counterpart or "MISSING"
            lines.append(f"| {name} | {fn} | {counterpart} | {note} |")
    lines.append("")
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser(description="the H0.3 port map")
    ap.add_argument("--check", action="store_true",
                    help="diff the regenerated map against the committed"
                    " one; exit 1 on drift")
    ap.add_argument("--root", default=ROOT,
                    help="the tree to scan (default: this checkout)")
    args = ap.parse_args()
    check = args.check
    out = gen_map(args.root)
    path = os.path.join(args.root, "tests", "self", "portmap.md")
    if check:
        if not os.path.exists(path):
            print("portmap: tests/self/portmap.md missing — regenerate")
            return 1
        have = open(path).read()
        if have != out:
            print("portmap: count drift — regenerate "
                  "(python3 tools/portmap.py)")
            return 1
        # the empty-row law over landed suites
        for line in have.splitlines():
            m = re.match(r"\| (\w+) \| \w+ \| (.*?) \|", line)
            if not m:
                continue
            suite, counterpart = m.group(1), m.group(2).strip()
            if LANDED.get(suite, (False,))[0] and (
                    counterpart in ("", "MISSING")):
                print(f"portmap: empty counterpart row in landed suite "
                      f"{suite}: {line}")
                return 1
        print(f"portmap: clean ({path})")
        return 0
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "w").write(out)
    print(f"portmap: wrote {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
