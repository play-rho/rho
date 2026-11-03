#!/usr/bin/env python3
# RC re-measure histogram (S1.3 CUT 4 item 3, weak/release-aware)
# Aggregates the RCD/RCS dump lines over the corpus dump dir.
import re, sys, glob, os, collections

DUMP = "/tmp/rcrm/build/rcrm-bank/dump"
fam_of = lambda k: ("tests_ir" if k.startswith("tests_ir") else
                    "weak" if "weak" in k else "s13")

ops = []           # (fixture, fn, dir, ty, imm, owns, brk, xf)
wst = collections.Counter()   # fn -> count
wst_fam = collections.Counter()
sel = collections.Counter()   # (kind) -> count ; also per fn
sel_fn = collections.Counter()
fns = set()
fns_user = set()
fix_failed = []

rcd = re.compile(r"^RCD ([RL]) (\S+) ty(\w) imm(\d+)(?: owns(\d+) brk(\w+) xf(\d+))?")
rcsw = re.compile(r"^RCS W (\S+) (\d+)$")
rcss = re.compile(r"^RCS S (\S+) (\w+)$")

for path in sorted(glob.glob(DUMP + "/*.err")):
    key = os.path.basename(path)[:-4]
    if "weak_none_aggregate" in key:
        body = open(path).read()
        if "isel_arm64" in body:
            fix_failed.append(key)
    for line in open(path):
        m = rcd.match(line)
        if m:
            d, fn, ty, imm = m.group(1), m.group(2), m.group(3), int(m.group(4))
            owns = int(m.group(5)) if m.group(5) else None
            brk = m.group(6) if m.group(6) else ""
            xf = int(m.group(7)) if m.group(7) else 0
            ops.append((key, fn, d, ty, imm, owns, brk, xf))
            fns.add(fn)
            if "<prelude>" not in fn:
                fns_user.add(fn)
            continue
        m = rcsw.match(line)
        if m:
            fn, c = m.group(1), int(m.group(2))
            wst[fn] += c
            wst_fam[fam_of(key)] += c
            continue
        m = rcss.match(line)
        if m:
            sel[m.group(2)] += 1
            sel_fn[m.group(1)] += 1

tot = len(ops)
R = [o for o in ops if o[2] == "R"]
L = [o for o in ops if o[2] == "L"]
print(f"== corpus: {len(set(o[0] for o in ops))} fixtures dumped ({len(fix_failed)} isel-refused: {fix_failed})")
print(f"== fns seen: {len(fns)} (user {len(fns_user)}, prelude {len(fns)-len(fns_user)})")
print(f"== RC ops (uncut population): {tot}  retain {len(R)}  release {len(L)}")
print("== by ty:", dict(collections.Counter(o[3] for o in ops)))
print("== by family:", dict(collections.Counter(fam_of(o[0]) for o in ops)))
print("== weak-refused bucket (ty=w):", len([o for o in ops if o[3]=="w"]),
      " R:", len([o for o in R if o[3]=="w"]), " L:", len([o for o in L if o[3]=="w"]))
print("== weak by family:", dict(collections.Counter(fam_of(o[0]) for o in ops if o[3]=="w")))
print("== retain breaker taxonomy:")
for k, v in sorted(collections.Counter(o[6] for o in R).items(), key=lambda x: -x[1]):
    print(f"   {k or '(none)'}: {v}")
print("== transfer probe (xf=1):", len([o for o in R if o[7]==1]))
for o in R:
    if o[7]:
        print(f"   xf fn={o[1]} fixture={o[0]} ty={o[3]}")
print("== walker-routed (WalkStamp census):", sum(wst.values()), "stamps in", len([f for f,c in wst.items() if c]), "fns;",
      dict(wst_fam))
print("== select-moved census:", dict(sel), "total", sum(sel.values()), "fns", len(sel_fn))
for f, c in sel_fn.most_common():
    print(f"   {f}: {c}")
print("== retains by (ty,brk):")
for k, v in sorted(collections.Counter((o[3],o[6]) for o in R).items(), key=lambda x: -x[1])[:18]:
    print(f"   {k}: {v}")
print("== user-fn-only ops:", len([o for o in ops if "<prelude>" not in o[1]]),
      " retain:", len([o for o in R if "<prelude>" not in o[1]]),
      " xf:", len([o for o in R if o[7] and "<prelude>" not in o[1]]))
