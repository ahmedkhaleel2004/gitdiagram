// The worker assembles each immutable directory off the HTTP thread. Rows stay
// in shared memory. A request decodes only its visible page (usually 60 rows).
import { packPayload, packSharedPayload, type EncodedPayload } from "./payload";
import type { CompanyRow, PeoplePage, Person } from "./people";

type Row = Person | CompanyRow;
type Meta = Omit<PeoplePage, "total" | "rows" | "withEmail">;
type Book = {
  rows: Uint8Array;
  ends: Uint32Array;
  search: Uint8Array;
  searchEnds: Uint32Array;
  withEmail: number;
};
type List = {
  book: "people" | "stars" | "companies";
  order: Uint32Array;
  first: EncodedPayload;
};
export type Directory = {
  books: Record<List["book"], Book>;
  lists: Record<string, List>;
  meta: Meta;
  warm: EncodedPayload;
  archives: Record<string, EncodedPayload<Uint8Array>>;
};
export type PeopleQuery = {
  view: string;
  sort: string;
  q: string;
  offset: number;
  limit: number;
};

function sharedInts(values: number[]) {
  const out = new Uint32Array(new SharedArrayBuffer(values.length * 4));
  out.set(values);
  return out;
}

function packStrings(values: string[]) {
  const strings = values.map((value) => Buffer.from(value));
  const total = strings.reduce((sum, bytes) => sum + bytes.length, 0);
  const bytes = new Uint8Array(new SharedArrayBuffer(total));
  const ends = [0];
  let offset = 0;
  for (const string of strings) {
    bytes.set(string, offset);
    offset += string.length;
    ends.push(offset);
  }
  return { bytes, ends: sharedInts(ends) };
}

function book(rows: Row[], withEmail: number): Book {
  const json = packStrings(rows.map((row) => JSON.stringify(row)));
  const fields = rows.map((row) =>
    "login" in row
      ? [row.login, row.name, row.company, row.location, row.email, row.bio]
          .filter(Boolean)
          .join("\0")
      : row.company,
  );
  // A delimiter between records prevents a match spanning two profiles.
  const index = packStrings(fields.map((v) => v.toLowerCase() + "\0"));
  return {
    rows: json.bytes,
    ends: json.ends,
    search: index.bytes,
    searchEnds: index.ends,
    withEmail,
  };
}

export function buildDirectory(
  people: Person[],
  stars: Person[],
  companies: CompanyRow[],
  meta: Meta,
): Directory {
  const books = {
    people: book(people, people.filter((p) => p.email).length),
    stars: book(stars, stars.filter((p) => p.email).length),
    companies: book(companies, stars.filter((p) => p.email).length),
  };
  const lists: Directory["lists"] = {};
  const pages: Record<string, unknown> = {};
  function list(key: string, name: List["book"], rows: Row[], order: number[]) {
    const page = {
      ...meta,
      withEmail: books[name].withEmail,
      total: order.length,
      rows: order.slice(0, 60).map((i) => rows[i]),
    };
    pages[key] = page;
    lists[key] = {
      book: name,
      order: sharedInts(order),
      first: packPayload(JSON.stringify(page)),
    };
  }
  const byFollowers = people.map((_, i) => i);
  const byStar = stars.map((_, i) => i);
  list("people|followers", "people", people, byFollowers);
  list(
    "people|new",
    "people",
    people,
    [...byFollowers].sort(
      (i, j) =>
        (people[j]!.last ?? 0) - (people[i]!.last ?? 0) ||
        people[j]!.id - people[i]!.id,
    ),
  );
  list(
    "people|orgs",
    "people",
    people,
    byFollowers.filter((i) => people[i]!.type === "Organization"),
  );
  list("stars|new", "stars", stars, byStar);
  list(
    "stars|followers",
    "stars",
    stars,
    [...byStar].sort((i, j) => stars[j]!.followers - stars[i]!.followers),
  );
  list(
    "stars|orgs",
    "companies",
    companies,
    companies.map((_, i) => i),
  );
  const archives: Directory["archives"] = {};
  for (const [name, rows] of Object.entries({ people, stars })) {
    const orders = Object.fromEntries(
      ["followers", "new", "orgs"].map((sort) => [
        sort,
        Array.from(lists[name + "|" + sort]!.order),
      ]),
    );
    const data = {
      rows,
      orders,
      companies: name === "stars" ? companies : [],
      meta: { ...meta, withEmail: books[name as "people" | "stars"].withEmail },
    };
    // A worker in an open People tab can do a complete search without another request.
    const json = JSON.stringify(data);
    archives[name] = packSharedPayload(json);
  }
  return {
    books,
    lists,
    meta,
    archives,
    warm: packPayload(JSON.stringify(pages)),
  };
}

export function directoryPage(
  dir: Directory,
  params: PeopleQuery,
): EncodedPayload | string {
  const key = [
    params.view === "stars" ? "stars" : "people",
    ["new", "orgs"].includes(params.sort) ? params.sort : "followers",
  ].join("|");
  const list = dir.lists[key]!;
  const offset = Math.max(0, Math.trunc(params.offset) || 0);
  const limit = Math.max(1, Math.min(200, Math.trunc(params.limit) || 60));
  const q = params.q.toLowerCase().trim();
  if (!q && !offset && limit === 60) return list.first;
  const b = dir.books[list.book];
  const rowIds: number[] = [];
  let total = list.order.length;
  if (!q) rowIds.push(...list.order.subarray(offset, offset + limit));
  else {
    const matched = new Uint8Array(b.ends.length - 1);
    const search = Buffer.from(b.search.buffer);
    const needle = Buffer.from(q);
    let pos = 0,
      row = 0;
    while (!q.includes("\0") && (pos = search.indexOf(needle, pos)) >= 0) {
      while (b.searchEnds[row + 1]! <= pos) row++;
      matched[row] = 1;
      pos = b.searchEnds[row + 1]!;
    }
    total = 0;
    for (const id of list.order) {
      if (!matched[id]) continue;
      if (total >= offset && rowIds.length < limit) rowIds.push(id);
      total++;
    }
  }
  const bytes = Buffer.from(b.rows.buffer);
  const rows = rowIds.map((id) =>
    JSON.parse(bytes.toString("utf8", b.ends[id], b.ends[id + 1])),
  );
  return JSON.stringify({ ...dir.meta, rows, total, withEmail: b.withEmail });
}
