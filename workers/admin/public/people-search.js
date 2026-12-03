// Read-only worker. Full-text search and pagination run in this tab's memory.
let loaded = null;
let active = null;

self.onmessage = async ({ data }) => {
  if (data.type === "load") {
    if (active) active.abort();
    const request = new AbortController();
    active = request;
    try {
      const response = await fetch(data.url, {
        cache: "no-store",
        signal: request.signal,
      });
      if (!response.ok) throw Error("Could not load the people directory.");
      const body = await response.json();
      const fields = body.rows.map((p) =>
        [p.login, p.name, p.company, p.location, p.email, p.bio]
          .filter(Boolean)
          .join("\0")
          .toLowerCase(),
      );
      if (active !== request) return;
      loaded = { body, fields };
      self.postMessage({
        type: "ready",
        view: data.view,
        rev: Number(response.headers.get("X-Revision")),
      });
    } catch (error) {
      if (!request.signal.aborted) self.postMessage({ type: "unavailable" });
    }
    return;
  }
  if (!loaded) return;
  const { body, fields } = loaded;
  const companies = data.view === "stars" && data.sort === "orgs";
  const order = body.orders[data.sort];
  const q = data.q.trim().toLowerCase();
  const rows = [];
  let total = 0;
  for (const id of order) {
    const row = companies ? body.companies[id] : body.rows[id];
    if (q && !(companies ? row.company.toLowerCase() : fields[id]).includes(q))
      continue;
    if (total >= data.offset && rows.length < 60) rows.push(row);
    total++;
  }
  self.postMessage({
    type: "page",
    seq: data.seq,
    body: { ...body.meta, total, rows },
  });
};
