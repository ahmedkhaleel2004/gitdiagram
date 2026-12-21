"""Median and tail times, cost and failures per lane."""
import json
import sys
from pathlib import Path
from statistics import median

rows = [json.loads(x) for x in (Path(__file__).parent / "out/runs.jsonl").open()]
if len(sys.argv) > 1:
    rows = [r for r in rows if r["label"] == sys.argv[1]]
for arm in sorted({r["arm"] for r in rows}):
    mine = [r for r in rows if r["arm"] == arm]
    ok = [r for r in mine if "error" not in r]
    print(arm, f"{len(ok)}/{len(mine)} ok", "valid", sum(r["valid"] for r in ok))
    for field in ("firstMs", "totalMs"):
        xs = sorted(r[field] / 1000 for r in ok)
        print(f"  {field} median {median(xs):.1f} p90 {xs[int(len(xs) * 0.9)]:.1f} max {xs[-1]:.1f}")
    print("  over 18 s:", sum(r["totalMs"] > 18000 for r in ok))
    print("  usd/diagram", round(sum(r["usd"] for r in ok) / len(ok), 5),
          {k: sum(r[k] for r in ok) // len(ok) for k in ("in", "read", "write", "out")})
    for r in mine:
        if "error" in r:
            print("  ERR", r.get("code"), r["error"][:120])
