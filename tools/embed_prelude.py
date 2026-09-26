#!/usr/bin/env python3
"""Embed boot/prelude/prelude.rho into boot/src/prelude_src.c.

Deterministic: byte-identical output for identical input. Regenerate
with `make prelude` after editing the prelude; never edit the result.
"""
import sys

src_path, out_path = sys.argv[1], sys.argv[2]
data = open(src_path, "rb").read().decode("utf-8")


def c_escape(s: str) -> str:
    out = []
    hexdigits = "0123456789abcdefABCDEF"
    for i, ch in enumerate(s):
        b = ord(ch)
        if ch == '"':
            out.append('\\"')
        elif ch == "\\":
            out.append("\\\\")
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\t":
            out.append("\\t")
        elif ch == "\r":
            out.append("\\r")
        elif 32 <= b < 127:
            out.append(ch)
        else:
            for j, byte in enumerate(ch.encode("utf-8")):
                out.append(f"\\x{byte:02x}")
            # a hex escape must not swallow a following hex digit
            nxt = s[i + 1] if i + 1 < len(s) else ""
            if nxt and nxt in hexdigits:
                out.append('\\" \\"')
    return "".join(out)


lines = data.split("\n")
body = "\n".join('  "%s\\n"' % c_escape(line) for line in lines[:-1])
if lines[-1]:
    body += '\n  "%s"' % c_escape(lines[-1])
with open(out_path, "w") as f:
    f.write("// prelude_src.c — generated from boot/prelude/prelude.rho"
            " (tools/embed_prelude.py); do not edit.\n")
    f.write("#include \"rho.h\"\n\n")
    f.write("const char PRELUDE_SRC[] =\n%s;\n" % body)
print(f"embedded {len(data)} bytes -> {out_path}")
