"""Summarize matched first runs. A rejected or incomplete diagram stays in the failure count."""

import json
from collections import defaultdict
from pathlib import Path
from statistics import median

root = Path(__file__).parent / "out"
runs = json.loads((root / "summary.json").read_text())
scores = {
    (r["repo"], r["label"]): r
    for r in json.loads((root / "score.json").read_text())
    if r["run"].endswith("__1")
}
for arms in [("luna", "extended"), ("luna", "extended", "full")]:
    keys = [
        k
        for k, row in runs.items()
        if all((k, a) in scores and not row[a].get("failure") for a in arms)
    ]
    if not keys:
        continue
    print("Matched", len(keys), ", ".join(k.split("/")[1] for k in keys))
    for arm in arms:
        rs = [runs[k][arm] for k in keys]
        counts = defaultdict(int)
        for k in keys:
            for field in [
                "covered",
                "modules",
                "internal",
                "staticSupported",
                "nodes",
                "edges",
            ]:
                counts[field] += scores[k, arm][field]
        print(arm, dict(counts))
        print(
            "seconds",
            [
                round(median(r[field] for r in rs) / 1000, 1)
                for field in ["firstExplanationMs", "totalMs"]
            ],
            "at or below 18s",
            sum(r["totalMs"] <= 18000 for r in rs),
            "usd",
            round(sum(r["costUsd"] for r in rs), 5),
        )
        if all("support" in r for r in rs):
            print(
                "supported",
                sum(r["support"] for r in rs),
                "pct",
                round(sum(r["support"] for r in rs) / counts["edges"] * 100, 1),
                "contradicted",
                sum(r["wrong"] for r in rs),
            )
    if all("support" in runs[k][a] for k in keys for a in arms):
        for a in arms[1:]:

            def rate(k, a):
                r = runs[k][a]
                return r["support"] / r["edges"]

            print(
                a,
                "higher share than Luna on",
                sum(rate(k, a) > rate(k, "luna") for k in keys),
                "of",
                len(keys),
            )
