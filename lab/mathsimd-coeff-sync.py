#!/usr/bin/env python3
"""Splice the derived erf/cbrt coefficients into the rho sources.

Reads lab/mathsimd-refgen-coefficients.txt (written by
lab/mathsimd-refgen.py, the committed generator) and rebuilds:

  - packages/std/src/math.rho       erfAbs (three polynomial branches)
                                    and cbrt's four seed literals;
  - packages/std/src/mathsimd/f64x2.rho
                                    laneErfAbs (the same branches on
                                    F64x2 lanes, the same operation
                                    order) and cbrtF64x2's seeds.

The bodies are REBUILT, not patched, so the coefficient count may change
between generator runs without touching this script. The operation order
on each side mirrors the generator's simulators exactly (the scalar side
horner-from-the-top into the anchor fold; the lane side the same folds on
splatted vectors), which is what the bit-identity sweep pins.

Usage: python3 lab/mathsimd-coeff-sync.py
"""

import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COEFF = os.path.join(ROOT, "lab", "mathsimd-refgen-coefficients.txt")
MATH = os.path.join(ROOT, "packages", "std", "src", "math.rho")
LANE = os.path.join(ROOT, "packages", "std", "src", "mathsimd", "f64x2.rho")


def parse_coefficients(text):
    """The coefficient file's const blocks -> named python lists/strings."""
    values = {}

    def array(name):
        m = re.search(rf"const {name}: \[f64\] = \[(.*?)\];", text, re.S)
        assert m, f"missing array {name}"
        items = [s.strip() for s in m.group(1).split(",") if s.strip()]
        values[name] = items

    def scalar(name):
        m = re.search(rf"const {name}: f64 = (-?[0-9][0-9.e+-]*);", text)
        assert m, f"missing scalar {name}"
        values[name] = m.group(1)

    array("ERF_PA")
    scalar("ERF_PB_C0")
    array("ERF_PB")
    scalar("ERF_PC_C1")
    scalar("ERF_PC_SCALE")
    array("ERF_PC")
    array("CBRT_SEED")
    return values


def replace_fn(source, signature, new_text):
    """Replace the function starting at `signature` (brace-balanced)."""
    start = source.index(signature)
    open_idx = source.index("{", start)
    depth = 0
    i = open_idx
    while True:
        if source[i] == "{":
            depth += 1
        elif source[i] == "}":
            depth -= 1
            if depth == 0:
                break
        i += 1
    return source[:start] + new_text + source[i + 1:]


def scalar_erf_abs(v):
    """The scalar erfAbs: the generator sim's op order, named locals."""
    pa, pb, pc = v["ERF_PA"], v["ERF_PB"], v["ERF_PC"]
    c0, c1, scale = v["ERF_PB_C0"], v["ERF_PC_C1"], v["ERF_PC_SCALE"]
    out = []
    out.append("fn erfAbs(ax: f64) -> f64 {")
    out.append("  if ax >= 6.0 {")
    out.append("    return 1.0;")
    out.append("  }")
    # Branch A: erf(x) = x + x*PA(x*x), |x| < 0.84375.
    out.append("  if ax < 0.84375 {")
    out.append("    let s = ax * ax;")
    for i in range(len(pa)):
        out.append(f"    let p{i} = {pa[i]};")
    out.append(f"    let p = p{len(pa) - 1};")
    for i in range(len(pa) - 2, -1, -1):
        out.append(f"    let p = p{i} + s * p;")
    out.append("    return ax + ax * p;")
    out.append("  }")
    # Branch B: 1 - erfc, erfc(x) = C0 + u*PB(u), u = x - 1.046875.
    out.append("  if ax < 1.25 {")
    out.append("    let u = ax - 1.046875;")
    for i in range(len(pb)):
        out.append(f"    let q{i} = {pb[i]};")
    out.append(f"    let q = q{len(pb) - 1};")
    for i in range(len(pb) - 2, -1, -1):
        out.append(f"    let q = q{i} + u * q;")
    out.append(f"    let erfc = {c0} + u * q;")
    out.append("    return 1.0 - erfc;")
    out.append("  }")
    # Branch C: 1 - exp(-x^2)*(C1 + u*PC(u)), u = (x - 3.625)*scale.
    out.append(f"  let u = (ax - 3.625) * {scale};")
    for i in range(len(pc)):
        out.append(f"    let c{i} = {pc[i]};")
    out.append(f"    let pc = c{len(pc) - 1};")
    for i in range(len(pc) - 2, -1, -1):
        out.append(f"    let pc = c{i} + u * pc;")
    out.append(f"    let bracket = {c1} + u * pc;")
    out.append("    1.0 - exp(-(ax * ax)) * bracket")
    out.append("}")
    return "\n".join(out)


def lane_erf_abs(v):
    """The lane erfAbs: the same folds on splatted vectors, same order."""
    pa, pb, pc = v["ERF_PA"], v["ERF_PB"], v["ERF_PC"]
    c0, c1, scale = v["ERF_PB_C0"], v["ERF_PC_C1"], v["ERF_PC_SCALE"]
    out = []
    out.append("fn laneErfAbs(ax: F64x2) -> F64x2 {")
    out.append("  let six = ax.ge(F64x2.splat(6.0));")
    out.append("  let bandA = ax.lt(F64x2.splat(0.84375));")
    out.append("  let bandB = ax.lt(F64x2.splat(1.25));")
    # Branch A: erf(x) = x + x*PA(x*x), |x| < 0.84375.
    out.append("  let s = ax * ax;")
    out.append(f"  let p = F64x2.splat({pa[len(pa) - 1]});")
    for i in range(len(pa) - 2, -1, -1):
        out.append(f"  let p = F64x2.splat({pa[i]}) + s * p;")
    out.append("  let ansA = ax + ax * p;")
    # Branch B: 1 - erfc, erfc(x) = C0 + u*PB(u), u = x - 1.046875.
    out.append("  let u = ax - F64x2.splat(1.046875);")
    out.append(f"  let q = F64x2.splat({pb[len(pb) - 1]});")
    for i in range(len(pb) - 2, -1, -1):
        out.append(f"  let q = F64x2.splat({pb[i]}) + u * q;")
    out.append(f"  let q = F64x2.splat({c0}) + u * q;")
    out.append("  let ansB = F64x2.splat(1.0) - q;")
    # Branch C: 1 - exp(-x^2)*(C1 + u*PC(u)), u = (x - 3.625)*scale.
    out.append(f"  let u2 = (ax - F64x2.splat(3.625)) * F64x2.splat({scale});")
    out.append(f"  let pc = F64x2.splat({pc[len(pc) - 1]});")
    for i in range(len(pc) - 2, -1, -1):
        out.append(f"  let pc = F64x2.splat({pc[i]}) + u2 * pc;")
    out.append(f"  let bracket = F64x2.splat({c1}) + u2 * pc;")
    out.append("  let ansC = F64x2.splat(1.0) - expF64x2(-(ax * ax)) * bracket;")
    out.append("  let mut core = ansC;")
    out.append("  core = ansB.select(core, bandB);")
    out.append("  core = ansA.select(core, bandA);")
    out.append("  F64x2.splat(1.0).select(core, six)")
    out.append("}")
    return "\n".join(out)


def splice_seeds(source, seed, lane):
    """Replace the four cbrt seed literals (scalar or lane spelling)."""
    for i, lit in enumerate(seed):
        if lane:
            old = f"let s{i} = F64x2.splat("
            # find the existing line's literal span
            m = re.search(rf"let s{i} = F64x2\.splat\((-?[0-9][0-9.e+-]*)\);", source)
        else:
            m = re.search(rf"let s{i} = (-?[0-9][0-9.e+-]*);", source)
        assert m, f"cbrt seed s{i} not found ({'lane' if lane else 'scalar'})"
        if lane:
            source = source[:m.start()] + f"let s{i} = F64x2.splat({lit});" + source[m.end():]
        else:
            source = source[:m.start()] + f"let s{i} = {lit};" + source[m.end():]
    return source


def main():
    v = parse_coefficients(open(COEFF).read())
    print(f"PA={len(v['ERF_PA'])} PB={len(v['ERF_PB'])} PC={len(v['ERF_PC'])} seed={len(v['CBRT_SEED'])}")

    math_src = open(MATH).read()
    math_src = replace_fn(math_src, "fn erfAbs(ax: f64) -> f64 {", scalar_erf_abs(v))
    math_src = splice_seeds(math_src, v["CBRT_SEED"], lane=False)
    open(MATH, "w").write(math_src)
    print("math.rho: erfAbs + cbrt seeds spliced")

    lane_src = open(LANE).read()
    lane_src = replace_fn(lane_src, "fn laneErfAbs(ax: F64x2) -> F64x2 {", lane_erf_abs(v))
    lane_src = splice_seeds(lane_src, v["CBRT_SEED"], lane=True)
    open(LANE, "w").write(lane_src)
    print("f64x2.rho: laneErfAbs + cbrt seeds spliced")


if __name__ == "__main__":
    sys.exit(main())
