import json, os, statistics as s, collections
rows = collections.defaultdict(dict)
for line in open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "out/runs.jsonl")):
    r = json.loads(line); rows[r["label"]][(r["repo"], r["sample"])] = r
for label, by in rows.items():
    v = list(by.values()); ok = [r for r in v if "failure" not in r]
    m = lambda k, x=v: round(s.median([r.get(k) or 0 for r in x]), 1) if x else "-"
    usd = [r["usd"] for r in v if r.get("usd") is not None]
    print(label.ljust(44), f"ok {len(ok)}/{len(v)}", "sec", round(m("totalMs", ok) / 1000, 1) if ok else "-", "max", round(max([r["totalMs"] for r in ok] or [0]) / 1000), "in", m("in"), "out", m("out"), "nodes", m("nodes", ok), "edges", m("edges", ok), "usd/diagram", f"{sum(usd)/max(1,len(usd)):.5f}", {(r["failure"])[:90] for r in v if "failure" in r} or "")
