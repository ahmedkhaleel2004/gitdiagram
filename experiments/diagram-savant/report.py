import json
import sqlite3
import statistics
from collections import Counter
from pathlib import Path

out = Path(__file__).parent / "out"
db = sqlite3.connect(out / "budget.sqlite")
print(
    db.execute(
        "select settled,count(*),round(sum(usd),6) from ledger group by settled"
    ).fetchall()
)
data = {}
for f in sorted(out.glob("runs/*/*/result.json")):
    r = json.loads(f.read_text())
    a = r["arm"]
    key = r["repo"]
    if r["sample"] != 1:
        continue
    row = data.setdefault(key, {})
    row[a] = r
    j = out / (key.replace("/", "__") + ".audit.json")
    if j.exists():
        audit = json.loads(j.read_text())
        if a in audit["arms"] and not r.get("failure"):
            claims = [
                (ref, v["status"])
                for v in audit["audit"]
                for ref in v["refs"]
                if ref.startswith(a + "/")
            ]
            graph = json.loads(f.with_name("graph.json").read_text())
            assert sorted(int(ref.split("/")[1]) for ref, _ in claims) == list(
                range(len(graph["edges"]))
            )
            c = Counter(status for _, status in claims)
            r.update(support=c["yes"], edges=c.total(), wrong=c["wrong"])
    if a in ("savant", "extended"):
        assert (
            r["promptHash"]
            == json.loads(
                (out / "runs" / "luna" / f.parent.name / "result.json").read_text()
            )["promptHash"]
        )


def display(r):
    if not r:
        return "-"
    dt = round(r["totalMs"] / 1000, 1)
    return (
        f"{dt}"
        + ("!" if r.get("failure") else "")
        + (f" {r['support']}/{r['edges']}" if "support" in r else "")
    )


arms = ["luna", "savant", "extended", "full", "packages", "brief"]
print(" " * 16, *[a.ljust(14) for a in arms])
for key, row in data.items():
    print(key.split("/")[-1].ljust(16), *[display(row.get(a)).ljust(14) for a in arms])
for a in arms:
    rs = [row[a] for row in data.values() if a in row and not row[a].get("failure")]
    if rs:
        print(
            a,
            len(rs),
            round(statistics.median(r["totalMs"] for r in rs) / 1000, 1),
            round(
                statistics.median(r["firstExplanationMs"] or r["totalMs"] for r in rs)
                / 1000,
                1,
            ),
            sum(r.get("support", 0) for r in rs),
            sum(r.get("edges", 0) for r in rs),
            sum(r.get("wrong", 0) for r in rs),
        )
for labels in [("luna", "extended"), ("luna", "extended", "full")]:
    matched = [
        key
        for key, row in data.items()
        if all("support" in row.get(a, {}) for a in labels)
    ]
    if not matched:
        continue
    print("matched", len(matched))
    for a in labels:
        rs = [data[k][a] for k in matched]
        print(
            a,
            sum(r["support"] for r in rs),
            sum(r["edges"] for r in rs),
            sum(r["wrong"] for r in rs),
        )
for row in data.values():
    for a, r in row.items():
        if r.get("failure") and a != "savant":
            print(a, r["repo"], r.get("failureDetail", "")[:90])
(out / "summary.json").write_text(json.dumps(data))
