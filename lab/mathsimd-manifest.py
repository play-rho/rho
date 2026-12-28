#!/usr/bin/env python3
"""Rebuild tests/fixtures/mathsimd/manifest.json from the committed tables.

The tables themselves are generated once by lab/mathsimd-refgen.py and
never change after landing; this script recomputes the manifest's
per-table SHA-256 digests and row counts straight from the files (so a
count can never drift the way a stale summary would), and folds the
committed contracts in. A contract row carries the function's domain and
special-value laws (the scalar docs' own statements, spelled here so the
manifest is the per-function contract record in full) and the RHO
IMPLEMENTATION'S measured maximum error against the committed correctly
rounded references, as tools/std-tests-mathsimd.test.mjs's sweeps
observe it: run the suite with RHO_MATHSIMD_MEASURE=<path> and pass the
JSON here. A bound the implementation does not meet is not a contract.

Usage:
  python3 lab/mathsimd-manifest.py --bounds <measured.json>

(without --bounds, keeps the existing manifest's contracts)
"""

import argparse
import hashlib
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIXTURES = os.path.join(ROOT, "packages", "std", "tests", "fixtures", "mathsimd")

FUNCTIONS = [
    "sqrt", "exp", "ln", "log2", "log10", "log1p", "expm1",
    "sin", "cos", "tan", "asin", "acos", "atan", "atan2",
    "sinh", "cosh", "tanh", "cbrt", "hypot", "pow", "erf", "sigmoid",
]

# (domain, special values) per function, the same statements the scalar
# docs and spec/reference/stdlib.md carry. Every lane family answers its
# scalar twin's domain and specials (the f32 arm through the demote seam).
DOMAINS = {
    "sqrt": (
        "x >= 0",
        "sqrt(+-0) = +-0, sqrt(+inf) = +inf, sqrt(x < 0) = NaN",
    ),
    "exp": (
        "all f64",
        "exp(+-0) = 1, exp(+inf) = +inf, exp(-inf) = +0; underflow to +0 below ~-745.13, overflow to +inf above ~709.78",
    ),
    "ln": (
        "x > 0",
        "ln(+-0) = -inf, ln(x < 0) = NaN, ln(1) = +0, ln(+inf) = +inf",
    ),
    "log2": (
        "x > 0",
        "same specials as ln: log2(+-0) = -inf, log2(x < 0) = NaN, log2(+inf) = +inf",
    ),
    "log10": (
        "x > 0",
        "same specials as ln: log10(+-0) = -inf, log10(x < 0) = NaN, log10(+inf) = +inf",
    ),
    "log1p": (
        "x >= -1",
        "log1p(+-0) = +-0, log1p(-1) = -inf, log1p(x < -1) = NaN, log1p(+inf) = +inf",
    ),
    "expm1": (
        "all f64",
        "expm1(+-0) = +-0, expm1(+inf) = +inf, expm1(-inf) = -1",
    ),
    "sin": (
        "all f64 (validated range |x| <= 32pi; beyond it the formula is unchanged and accuracy degrades through the n-rounding)",
        "sin(+-0) = +-0, sin(+-inf) = NaN",
    ),
    "cos": (
        "all f64 (validated range |x| <= 32pi, as sin)",
        "cos(+-0) = 1, cos(+-inf) = NaN",
    ),
    "tan": (
        "all f64 (validated range |x| <= 32pi, as sin; near the pi/2 asymptotes the ulp count grows with tan's magnitude, the absolute error staying below ~3e-12 in range)",
        "tan(+-0) = +-0, tan(+-inf) = NaN",
    ),
    "asin": (
        "[-1, 1]",
        "asin(+-0) = +-0, asin(+-1) = +-pi/2, |x| > 1 = NaN",
    ),
    "acos": (
        "[-1, 1]",
        "acos(1) = +0, acos(-1) = pi, acos(0) = pi/2, |x| > 1 = NaN",
    ),
    "atan": (
        "all f64",
        "atan(+-0) = +-0, atan(+-inf) = +-pi/2",
    ),
    "atan2": (
        "all (y, x) pairs",
        "full IEEE zero/infinity table: atan2(+-0, -0) = +-pi, atan2(+-0, +0) = +-0, either argument infinite picks the quadrant constants",
    ),
    "sinh": (
        "all f64",
        "sinh(+-0) = +-0, sinh(+-inf) = +-inf",
    ),
    "cosh": (
        "all f64",
        "cosh(+-0) = 1, cosh(+-inf) = +inf",
    ),
    "tanh": (
        "all f64",
        "tanh(+-0) = +-0, tanh(+-inf) = +-1 (exact +-1 past 22)",
    ),
    "cbrt": (
        "all f64",
        "cbrt(+-0) = +-0, cbrt(+-inf) = +-inf (odd)",
    ),
    "hypot": (
        "all (a, b) pairs",
        "hypot(+-inf, anything) = +inf (even against a NaN), hypot(x, NaN) = NaN, hypot(+-0, +-0) = +0",
    ),
    "pow": (
        "all (x, y) pairs per the IEEE table (x < 0 with non-integer y = NaN)",
        "full IEEE 754 pow special-case table (zeros, ones, negatives, infinities)",
    ),
    "erf": (
        "all f64",
        "erf(+-0) = +-0, erf(+-inf) = +-1 (exact +-1 for |x| >= 6), odd",
    ),
    "sigmoid": (
        "all f64",
        "sigmoid(+-0) = 0.5, sigmoid(+inf) = 1, sigmoid(-inf) = +0 (the t/(1+t) branch keeps the subnormal tail down to x = -745)",
    ),
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bounds", default=None, help="the suite's measured-maxima JSON")
    args = ap.parse_args()

    manifest_path = os.path.join(FIXTURES, "manifest.json")
    old = json.load(open(manifest_path))

    tables = {}
    for name in sorted(os.listdir(FIXTURES)):
        if not name.endswith(".txt"):
            continue
        data = open(os.path.join(FIXTURES, name), "rb").read()
        text = data.decode()
        rows = len([l for l in text.split("\n") if l != ""])
        tables[name] = {"rows": rows, "sha256": hashlib.sha256(data).hexdigest()}

    bounds = {
        fn: {
            "ulp_f64_max": c.get("ulp_f64_max", 0),
            "ulp_f32_max": c.get("ulp_f32_max", 0),
        }
        for fn, c in old.get("contracts", {}).items()
    }
    if args.bounds:
        measured = json.load(open(args.bounds))
        bounds = {fn: {"ulp_f64_max": 0, "ulp_f32_max": 0} for fn in FUNCTIONS}
        for key, entry in measured.items():
            for fn in FUNCTIONS:
                if key == f"{fn}_f64" and "ulp_f64_max" in entry:
                    bounds[fn]["ulp_f64_max"] = int(entry["ulp_f64_max"])
                if key == f"{fn}_f32" and "ulp_f32_max" in entry:
                    bounds[fn]["ulp_f32_max"] = int(entry["ulp_f32_max"])
    contracts = {}
    for fn in FUNCTIONS:
        domain, special = DOMAINS[fn]
        contracts[fn] = {
            "domain": domain,
            "special": special,
            "ulp_f64_max": bounds[fn]["ulp_f64_max"],
            "ulp_f32_max": bounds[fn]["ulp_f32_max"],
        }

    manifest = {
        "generator": old["generator"],
        "evaluator": old["evaluator"],
        "law": old["law"],
        "quick": False,
        "contracts": contracts,
        "tables": tables,
    }
    with open(manifest_path, "w") as fh:
        json.dump(manifest, fh, indent=2, sort_keys=True)
    print(f"manifest rebuilt: {len(tables)} tables, contracts {'from ' + args.bounds if args.bounds else 'kept'}")
    for fn in FUNCTIONS:
        c = contracts.get(fn)
        if c:
            print(f"  {fn}: f64={c['ulp_f64_max']} f32={c['ulp_f32_max']}")


if __name__ == "__main__":
    main()
