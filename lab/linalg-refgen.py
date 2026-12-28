#!/usr/bin/env python3
"""The linalg unit's arbitrary-precision reference generator.

Computes the reference values the ndarray linalg suites pin against
systems whose exact answers are rational: the Hilbert matrices' inverse
and determinant (the classic ill-conditioned family, exact inverses
integer), the Wilkinson 4x4 growth matrix's determinant, and a small
integer system's inverse. Everything rides Python's `fractions.Fraction`
— the elimination is the same partial-pivoting walk at exact precision,
so a red pin means the rho row's arithmetic broke, not a rounding story.

Usage:  python3 -I lab/linalg-refgen.py          (writes stdout)
        python3 -I lab/linalg-refgen.py --check  (diff the committed table)

The committed table is lab/results/linalg-reference.json; the test that
pins its rows is tests/ndarray/linalg-factor.test.rho (the rows ride the
test source as literals beside the comment naming this script).
"""

import argparse
import json
import sys
from fractions import Fraction


def exact_lu(a):
    """Exact partial-pivoting LU; answers (lu, piv, swaps)."""
    n = len(a)
    lu = [row[:] for row in a]
    piv = [0] * n
    swaps = 0
    for k in range(n):
        p = max(range(k, n), key=lambda i: abs(lu[i][k]))
        piv[k] = p
        if p != k:
            lu[k], lu[p] = lu[p], lu[k]
            swaps += 1
        for i in range(k + 1, n):
            lu[i][k] = lu[i][k] / lu[k][k]
            for j in range(k + 1, n):
                lu[i][j] -= lu[i][k] * lu[k][j]
    return lu, piv, swaps


def exact_det(a):
    """Exact determinant through the same walk."""
    n = len(a)
    lu, _piv, swaps = exact_lu(a)
    det = Fraction(1)
    for k in range(n):
        det *= lu[k][k]
    return -det if swaps % 2 else det


def exact_solve(a, b):
    """Exact solution of A x = b through the exact LU."""
    n = len(a)
    lu, piv, _ = exact_lu(a)
    x = [Fraction(v) for v in b]
    for k in range(n):
        if piv[k] != k:
            x[k], x[piv[k]] = x[piv[k]], x[k]
    for i in range(1, n):
        for t in range(i):
            x[i] -= lu[i][t] * x[t]
    for i in range(n - 1, -1, -1):
        for t in range(i + 1, n):
            x[i] -= lu[i][t] * x[t]
        x[i] /= lu[i][i]
    return x


def exact_inv(a):
    """Exact inverse: one solve per basis vector."""
    n = len(a)
    cols = []
    for k in range(n):
        e = [Fraction(1) if i == k else Fraction(0) for i in range(n)]
        cols.append(exact_solve(a, e))
    inv = [[cols[j][i] for j in range(n)] for i in range(n)]
    return inv


def hilbert(n):
    return [[Fraction(1, i + j + 1) for j in range(n)] for i in range(n)]


def wilkinson4():
    """The 4x4 whose partial-pivoting elimination doubles the entries."""
    return [
        [Fraction(1), Fraction(0), Fraction(0), Fraction(1)],
        [Fraction(1), Fraction(1), Fraction(0), Fraction(1)],
        [Fraction(1), Fraction(1), Fraction(1), Fraction(1)],
        [Fraction(-1), Fraction(1), Fraction(1), Fraction(1)],
    ]


def small_int():
    return [
        [Fraction(4), Fraction(2), Fraction(2)],
        [Fraction(2), Fraction(2), Fraction(1)],
        [Fraction(2), Fraction(1), Fraction(3)],
    ]


def dec(x, digits=20):
    """A decimal string of an exact rational, digits significant."""
    if x == 0:
        return "0"
    s = f"{float(x):.{digits}g}"
    return s


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()

    tables = {}

    h4 = hilbert(4)
    inv4 = exact_inv(h4)
    tables["hilbert4Inverse"] = {
        "matrix": "H4[i][j] = 1/(i+j+1), 0-based",
        "entries": [
            [dec(inv4[i][j], 15) for j in range(4)] for i in range(4)
        ],
        "exactIntegers": [[int(inv4[i][j]) for j in range(4)] for i in range(4)],
    }
    h5 = hilbert(5)
    tables["hilbert5Det"] = {
        "det": dec(exact_det(h5), 15),
    }
    tables["wilkinson4Det"] = {
        "det": dec(exact_det(wilkinson4()), 15),
    }
    tables["small3Inverse"] = {
        "matrix": "[[4,2,2],[2,2,1],[2,1,3]]",
        "entries": [
            [dec(exact_inv(small_int())[i][j], 18) for j in range(3)]
            for i in range(3)
        ],
    }
    tables["small3Det"] = {
        "det": dec(exact_det(small_int()), 15),
    }
    # A solved system with a rational (non-integer) answer: H5 x = H5·1
    # is x = 1 trivially; the reference worth pinning is a rhs whose
    # exact answer is NOT integers: solve H4 x = e1.
    e1 = [Fraction(1)] + [Fraction(0)] * 3
    x = exact_solve(h4, e1)
    tables["hilbert4SolveE1"] = {
        "rhs": "e1",
        "entries": [dec(v, 18) for v in x],
        "conditionNote": "cond(H4) ~ 1.55e4 at f64; the forward-error pin scales with it",
    }

    record = {
        "generator": "lab/linalg-refgen.py",
        "law": "every value here is an exact rational rendered as a decimal string (Python fractions.Fraction through the same partial-pivoting walk); the rho suites pin their answers against these within the forward-error bounds the conditional numbers name",
        "tables": tables,
    }
    text = json.dumps(record, indent=1) + "\n"
    if args.check:
        committed = open("lab/results/linalg-reference.json").read()
        if committed != text:
            print("--check: the committed table moved", file=sys.stderr)
            return 1
        print("--check: the committed table matches")
        return 0
    sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
