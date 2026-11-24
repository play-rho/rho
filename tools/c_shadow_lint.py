#!/usr/bin/env python3
"""c_shadow_lint.py — the typedef-shadow lint (the A10 class).

A10's root cause (2026-11-24): `emit_divmod` names its parameter
`bool i64`, shadowing rho.h's `typedef int64_t i64`; the body's
`(i64)-1` casts then parse as `(i64_var - 1)` — arithmetic, not a
cast — silently, with -Wall -Wextra -Werror clean (shadow detection
needs -Wshadow, which the tree's CFLAGS do not carry). The i32 lane
survived by coincidence; the i64 lane's guard consts became 0.

This lint walks every function body of every C source and flags:
  - a local or parameter whose NAME equals a file-visible typedef
    name (the shadow itself), and
  - every `(name)` token inside that shadowing scope (the sites
    where the cast silently became an expression).

It is a source-level approximation: brace tracking over simple
function definitions, no preprocessor. That is enough for the
class — the bug needs BOTH halves (a shadow AND a parenthesized
use) inside one body.

Usage: c_shadow_lint.py [dir ...]   (default: boot/src)
Exit 0 = no finding; exit 1 = findings printed (file:line each).
"""

import re
import sys
from pathlib import Path

DEF_HEAD = re.compile(
    r"^[A-Za-z_][A-Za-z0-9_ \t\*]*\b([A-Za-z_][A-Za-z0-9_]*)\s*\([^;{]*\)\s*\{",
    re.MULTILINE,
)
# a declaration that introduces a local named NAME (params handled
# separately from the signature)
DECL = re.compile(r"\b(?:[A-Za-z_][A-Za-z0-9_ \t\*]+[\s\*])([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|;|,|\[)")
CAST_LIKE = re.compile(r"\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)")

# stdbool's macros are not typedefs and never legitimate shadow
# targets (the A10 class is the integer/float typedefs)
EXCLUDE = {"false", "true", "bool", "NULL"}


def mask(text):
    """Blank out comments and string/char literals, keep newlines."""
    out = list(text)
    i = 0
    n = len(text)
    while i < n:
        c = text[i]
        if c == "/" and i + 1 < n and text[i + 1] == "/":
            while i < n and text[i] != "\n":
                out[i] = " "
                i += 1
        elif c == "/" and i + 1 < n and text[i + 1] == "*":
            out[i] = out[i + 1] = " "
            i += 2
            while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                if text[i] != "\n":
                    out[i] = " "
                i += 1
            if i < n:
                out[i] = " "
                if i + 1 < n:
                    out[i + 1] = " "
                i += 2
        elif c == '"' or c == "'":
            q = c
            i += 1
            while i < n and text[i] != q:
                if text[i] == "\\":
                    out[i] = " "
                    i += 1
                if i < n and text[i] != "\n":
                    out[i] = " "
                i += 1
            if i < n:
                out[i] = " "
            i += 1
        else:
            i += 1
    return "".join(out)


def typedef_names(text):
    """The last identifier of every typedef declaration."""
    names = set()
    masked = mask(text)
    for m in re.finditer(r"\btypedef\b[^;{}]*?\b([A-Za-z_][A-Za-z0-9_]*)\s*;", masked):
        if m.group(1) not in EXCLUDE:
            names.add(m.group(1))
    return names


def functions(text):
    """(start_offset, name, header_text, body_end_offset) per function."""
    out = []
    for m in DEF_HEAD.finditer(text):
        name = m.group(1)
        if name in ("if", "for", "while", "switch", "else", "return"):
            continue
        depth = 0
        i = text.find("{", m.start())
        if i < 0:
            continue
        start = i
        while i < len(text):
            if text[i] == "{":
                depth += 1
            elif text[i] == "}":
                depth -= 1
                if depth == 0:
                    out.append((start, name, m.group(0), i))
                    break
            i += 1
    return out


def params_of(header, typedefs):
    """Parameter names in a function header that shadow typedefs."""
    inner = header[header.find("(") + 1 : header.rfind(")")]
    names = set()
    for piece in inner.split(","):
        piece = piece.strip()
        if not piece or piece == "void" or piece.startswith("..."):
            continue
        toks = re.findall(r"[A-Za-z_][A-Za-z0-9_]*", piece)
        # drop array/function suffix tokens; the NAME is the last ident
        if toks and toks[-1] in typedefs:
            names.add(toks[-1])
    return names


def local_decls(body, typedefs):
    """Local declaration names inside the body that shadow typedefs."""
    names = set()
    for m in DECL.finditer(body):
        if m.group(1) in typedefs:
            names.add(m.group(1))
    return names


def lint_file(path, typedefs):
    text = path.read_text(errors="replace")
    masked = mask(text)
    findings = []
    for start, name, header, end in functions(masked):
        shadowed = params_of(header, typedefs) | local_decls(
            masked[start:end], typedefs
        )
        if not shadowed:
            continue
        line0 = text.count("\n", 0, start) + 1
        for tok in CAST_LIKE.finditer(masked[start:end]):
            if tok.group(1) in shadowed:
                ln = line0 + masked.count("\n", start, start + tok.start())
                findings.append(
                    f"{path}:{ln}: '{tok.group(1)}' names a typedef AND a "
                    f"local/param of {name} — this (…) parses as an "
                    f"expression, not a cast (the A10 class)"
                )
        for s in sorted(shadowed):
            findings.append(
                f"{path}:{line0}: {name} declares '{s}' shadowing the "
                f"typedef '{s}' (no cast found in this body — rename "
                f"still advised)"
            )
    return findings


def main():
    roots = [Path(a) for a in sys.argv[1:]]
    if not roots:
        # the boot tree's sources and its include dir — the typedefs
        # live beside the sources, not under them
        roots = [Path("boot/src"), Path("boot/include")]
    typedefs = set()
    files = []
    for root in roots:
        if root.is_dir():
            files.extend(sorted(root.rglob("*.c")) + sorted(root.rglob("*.h")))
        elif root.suffix in (".c", ".h"):
            files.append(root)
    for f in files:
        typedefs |= typedef_names(f.read_text(errors="replace"))
    findings = []
    for f in sorted(files):
        if f.suffix == ".c":
            findings.extend(lint_file(f, typedefs))
    for line in findings:
        print(line)
    if findings:
        print(f"c_shadow_lint: {len(findings)} finding(s)")
        return 1
    print("c_shadow_lint: clean")
    return 0


if __name__ == "__main__":
    sys.exit(main())
