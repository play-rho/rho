#!/usr/bin/env python3
"""Rebuild tests/fixtures/mathsimd/manifest.json from the committed tables.

The tables themselves are generated once by lab/mathsimd-refgen.py and
never change after landing; this script recomputes the manifest's
per-table SHA-256 digests and row counts straight from the files (so a
count can never drift the way a stale summary would), and folds the
committed contracts in. The contracts are the RHO IMPLEMENTATION'S
measured maximum error against the committed correctly rounded
references, as tools/std-tests-mathsimd.test.mjs's sweeps observe it:
run the suite with RHO_MATHSIMD_MEASURE=<path> and pass the JSON here.
A bound the implementation does not meet is not a contract.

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

    contracts = old.get("contracts", {})
    if args.bounds:
        measured = json.load(open(args.bounds))
        contracts = {fn: {"ulp_f32_max": 0, "ulp_f64_max": 0} for fn in FUNCTIONS}
        for key, entry in measured.items():
            for fn in FUNCTIONS:
                if key == f"{fn}_f64" and "ulp_f64_max" in entry:
                    contracts[fn]["ulp_f64_max"] = int(entry["ulp_f64_max"])
                if key == f"{fn}_f32" and "ulp_f32_max" in entry:
                    contracts[fn]["ulp_f32_max"] = int(entry["ulp_f32_max"])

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
