// Who uses GitDiagram, for the Usage tab's People card: everyone who signed
// in with GitHub (the site keeps their public GitHub profile in Redis,
// `people:v1`, since Dec 3, 2026), and every account that installed the
// "GitDiagram Private Repos" GitHub App (read from GitHub with the app's key,
// each account's public profile looked up once a week).

import { createPrivateKey, createSign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const APP_ID = 5127019;
const KEY_FILE =
  process.env.GITHUB_CONNECT_APP_KEY ??
  join(homedir(), ".config/gitdiagram/github-connect-app.pem");
const WEEK = 7 * 24 * 60 * 60_000;

export interface Person {
  id: number;
  login: string;
  name: string | null;
  company: string | null;
  location: string | null;
  blog: string | null;
  email: string | null;
  twitter: string | null;
  bio: string | null;
  followers: number;
  avatar: string | null;
  /** User or Organization. */
  type: string;
  signedIn: boolean;
  installed: boolean;
  /** First and last sign-in (ms), and how many times. */
  first: number | null;
  last: number | null;
  n: number;
  /** When they starred the GitDiagram repo (ms), if they did. */
  starredAt: number | null;
}

export interface PeopleView {
  at: number;
  /** Signed in or installed the app. */
  people: Person[];
  /** Starred the repository, newest first. */
  stars: Person[];
  signedIn: number;
  installed: number;
  /** Why the installs could not be read, if they couldn't. */
  installsError: string | null;
  /** Installers whose profiles are still being looked up. */
  pending: number;
  /** GitHub's install list is still being read (a few minutes). */
  loadingList: boolean;
}

type Secrets = {
  UPSTASH_REDIS_REST_URL: string;
  UPSTASH_REDIS_REST_TOKEN: string;
};

type Profile = Omit<
  Person,
  "signedIn" | "installed" | "first" | "last" | "n" | "starredAt"
>;

/** Stargazers grouped by the company on their profile. */
export interface CompanyRow {
  company: string;
  count: number;
  /** The best-known few, by followers. */
  top: Array<{ login: string; name: string | null; avatar: string | null }>;
}

/** One page of a list, sorted and searched on the server. */
export interface PeoplePage {
  rows: Person[] | CompanyRow[];
  total: number;
  signedIn: number;
  installed: number;
  starred: number;
  withEmail: number;
  pending: number;
  loadingList: boolean;
  installsError: string | null;
}

/** An account to look up: installs by id, stargazers by "@login". */
interface Lookup {
  key: string;
  login: string;
  type: string;
}

export class People {
  private profiles: Record<string, Profile & { at: number }> = {};
  private readonly cacheFile: string;
  private readonly accountsFile: string;
  private view: PeopleView | null = null;
  private reading: Promise<PeopleView> | null = null;
  private ghToken: string | null = null;
  private accounts: Array<{ id: number; login: string; type: string }> = [];
  private accountsAt = 0;
  private listing: Promise<void> | null = null;
  private listError: string | null = null;
  /** Reading GitHub's list right now, with nothing to show yet. */
  get loadingList() {
    return !!this.listing && !this.accounts.length;
  }
  private filling: Promise<void> | null = null;
  /** Profiles still to look up (for the card's "looking up" line). */
  pending = 0;

  constructor(
    private readonly secrets: Secrets,
    stateDir: string,
    /** login -> when they starred the repo (seconds), from the Usage tab's record. */
    private readonly stargazers: () => Record<string, number> = () => ({}),
  ) {
    this.cacheFile = join(stateDir, "people-profiles.json");
    this.accountsFile = join(stateDir, "people-installs.json");
    try {
      this.profiles = JSON.parse(readFileSync(this.cacheFile, "utf8"));
    } catch {
      this.profiles = {};
    }
    // The last install list, so a restart shows it at once (then reads it again).
    try {
      this.accounts = JSON.parse(readFileSync(this.accountsFile, "utf8"));
    } catch {
      this.accounts = [];
    }
  }

  /** One page of a list: "people" (signed in or installed) or "stars". */
  async page(params: {
    view: string;
    sort: string;
    q: string;
    offset: number;
    limit: number;
  }): Promise<PeoplePage> {
    const v = await this.read();
    let list = params.view === "stars" ? v.stars : v.people;
    const q = params.q.trim().toLowerCase();
    if (q)
      list = list.filter((p) =>
        [p.login, p.name, p.company, p.location, p.email, p.bio].some(
          (x) => x && x.toLowerCase().includes(q),
        ),
      );
    // Starred, by company: GitHub companies can't star, so group stargazers
    // by the company their profile names, most stargazers first.
    if (params.view === "stars" && params.sort === "orgs") {
      const groups = companies(v.stars);
      const found = q
        ? groups.filter((g) => g.company.toLowerCase().includes(q))
        : groups;
      const offset = Math.max(0, params.offset | 0);
      return {
        rows: found.slice(
          offset,
          offset + Math.min(200, Math.max(1, params.limit | 0)),
        ),
        total: found.length,
        signedIn: v.signedIn,
        installed: v.installed,
        starred: v.stars.length,
        withEmail: v.stars.filter((p) => p.email).length,
        pending: v.pending,
        loadingList: v.loadingList,
        installsError: v.installsError,
      };
    }
    if (params.sort === "orgs")
      list = list.filter((p) => p.type === "Organization");
    if (params.sort === "new")
      list = [...list].sort((a, b) =>
        params.view === "stars"
          ? (b.starredAt ?? 0) - (a.starredAt ?? 0)
          : (b.last ?? 0) - (a.last ?? 0) || b.id - a.id,
      );
    else if (params.view === "stars")
      list = [...list].sort((a, b) => b.followers - a.followers);
    const offset = Math.max(0, params.offset | 0);
    const limit = Math.min(200, Math.max(1, params.limit | 0));
    const all = params.view === "stars" ? v.stars : v.people;
    return {
      rows: list.slice(offset, offset + limit),
      total: list.length,
      signedIn: v.signedIn,
      installed: v.installed,
      starred: v.stars.length,
      withEmail: all.filter((p) => p.email).length,
      pending: v.pending,
      loadingList: v.loadingList,
      installsError: v.installsError,
    };
  }

  async read(): Promise<PeopleView> {
    if (this.view && Date.now() - this.view.at < 60_000) return this.view;
    this.reading ??= this.build().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  private async build(): Promise<PeopleView> {
    const byId = new Map<number, Person>();
    // Signed in: the site's own record.
    const raw = await this.redis<string[]>(["HGETALL", "people:v1"]);
    for (let i = 1; i < raw.length; i += 2) {
      try {
        const p = JSON.parse(raw[i]!) as Partial<Person> & { id: number };
        byId.set(p.id, {
          id: p.id,
          login: p.login ?? "",
          name: p.name ?? null,
          company: p.company ?? null,
          location: p.location ?? null,
          blog: p.blog ?? null,
          email: p.email ?? null,
          twitter: p.twitter ?? null,
          bio: p.bio ?? null,
          followers: p.followers ?? 0,
          avatar: p.avatar ?? null,
          type: "User",
          signedIn: true,
          installed: false,
          first: p.first ?? null,
          last: p.last ?? null,
          n: p.n ?? 1,
          starredAt: null,
        });
      } catch {
        // A malformed row: skipped.
      }
    }
    // Installed the app: GitHub's list, with each account's public profile.
    let installsError: string | null = null;
    let installed = 0;
    try {
      // GitHub's install list (minutes to read: 134 slow pages), read in the
      // background every 10 minutes; the card shows what it has meanwhile.
      if (Date.now() - this.accountsAt > 10 * 60_000 && !this.listing) {
        this.listing = this.installations()
          .then((list) => {
            this.accounts = list;
            try {
              writeFileSync(this.accountsFile, JSON.stringify(list));
            } catch {
              // Only a head start for the next restart.
            }
            this.accountsAt = Date.now();
            this.listError = null;
            this.view = null;
          })
          .catch((error: unknown) => {
            this.listError =
              error instanceof Error ? error.message : String(error);
            this.accountsAt = Date.now() - 9 * 60_000; // try again in a minute
          })
          .finally(() => {
            this.listing = null;
          });
      }
      if (this.listError) installsError = this.listError;
      const accounts = this.accounts;
      installed = accounts.length;
      for (const account of accounts) {
        const known = byId.get(account.id);
        if (known) {
          known.installed = true;
          continue;
        }
        const cached = this.profiles[account.id];
        byId.set(account.id, {
          ...(cached ?? {
            id: account.id,
            login: account.login,
            name: null,
            company: null,
            location: null,
            blog: null,
            email: null,
            twitter: null,
            bio: null,
            followers: 0,
            avatar: null,
          }),
          type: account.type,
          signedIn: false,
          installed: true,
          first: null,
          last: null,
          n: 0,
          starredAt: null,
        });
      }
      void this.fill();
    } catch (error) {
      installsError = error instanceof Error ? error.message : String(error);
    }
    const starred = this.stargazers();
    const starredAt = new Map(
      Object.entries(starred).map(([login, t]) => [
        login.toLowerCase(),
        t * 1000,
      ]),
    );
    const people = [...byId.values()].sort((a, b) => b.followers - a.followers);
    const byLogin = new Map<string, Person>();
    for (const person of people) {
      person.starredAt = starredAt.get(person.login.toLowerCase()) ?? null;
      byLogin.set(person.login.toLowerCase(), person);
    }
    const stars: Person[] = Object.entries(starred)
      .map(([login, t]): Person => {
        const known = byLogin.get(login.toLowerCase());
        if (known) return { ...known, starredAt: t * 1000 };
        const cached = this.profiles[`@${login.toLowerCase()}`];
        return {
          ...(cached ?? {
            id: 0,
            login,
            name: null,
            company: null,
            location: null,
            blog: null,
            email: null,
            twitter: null,
            bio: null,
            followers: 0,
            avatar: null,
            type: "User",
          }),
          signedIn: false,
          installed: false,
          first: null,
          last: null,
          n: 0,
          starredAt: t * 1000,
        };
      })
      .sort((a, b) => (b.starredAt ?? 0) - (a.starredAt ?? 0));
    this.view = {
      at: Date.now(),
      people,
      stars,
      signedIn: people.filter((p) => p.signedIn).length,
      installed,
      installsError,
      pending: this.pending,
      loadingList: this.loadingList,
    };
    return this.view;
  }

  private async redis<T>(command: unknown[]): Promise<T> {
    const response = await fetch(this.secrets.UPSTASH_REDIS_REST_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.secrets.UPSTASH_REDIS_REST_TOKEN}`,
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json()) as { result?: T; error?: string };
    if (!response.ok || body.error)
      throw new Error(body.error ?? `Redis ${response.status}`);
    return body.result as T;
  }

  /** Every account the GitHub App is installed on. */
  private async installations(): Promise<
    Array<{ id: number; login: string; type: string }>
  > {
    if (!existsSync(KEY_FILE))
      throw new Error("No key for the GitHub app yet.");
    const now = Math.floor(Date.now() / 1000);
    const b64 = (v: unknown) =>
      Buffer.from(JSON.stringify(v)).toString("base64url");
    const body = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: now - 60, exp: now + 540, iss: APP_ID })}`;
    const signer = createSign("RSA-SHA256");
    signer.update(body);
    const jwt = `${body}.${signer.sign(createPrivateKey(readFileSync(KEY_FILE)), "base64url")}`;
    const headers = {
      Authorization: `Bearer ${jwt}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "gitdiagram-dashboard",
    };
    const get = async (url: string): Promise<unknown> => {
      // GitHub is slow on this list (about 5 s a page) and sometimes fails one.
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await fetch(url, {
            headers,
            signal: AbortSignal.timeout(60_000),
          });
          if (response.ok) return await response.json();
          if (attempt >= 6 || response.status < 500)
            throw new Error(`GitHub ${response.status}`);
        } catch (error) {
          if (attempt >= 6) throw error;
        }
        await new Promise((r) => setTimeout(r, 2_000 * (attempt + 1)));
      }
    };
    const app = (await get("https://api.github.com/app")) as {
      installations_count?: number;
    };
    const pages = Math.ceil((app.installations_count ?? 100) / 100) + 1;
    const out: Array<{ id: number; login: string; type: string }> = [];
    for (let p = 1; p <= pages; p += 6) {
      const lists = await Promise.all(
        Array.from({ length: Math.min(6, pages - p + 1) }, (_, i) =>
          get(
            `https://api.github.com/app/installations?per_page=100&page=${p + i}`,
          ),
        ),
      );
      for (const list of lists as Array<
        Array<{ account: { id: number; login: string; type: string } | null }>
      >)
        for (const i of list) if (i.account) out.push(i.account);
    }
    return out;
  }

  /**
   * Looks up the installers' public profiles: 50 accounts per GitHub GraphQL
   * request, the oldest or missing first, refreshed weekly.
   */
  private fill(): Promise<void> {
    if (this.filling) return this.filling;
    // Cleared on the next tick, never synchronously: with nothing to look up
    // the body finishes at once, before this assignment would land.
    this.filling = (async () => {
      await Promise.resolve();
      try {
        const stale = (key: string) =>
          !this.profiles[key] || Date.now() - this.profiles[key]!.at > WEEK;
        const due: Lookup[] = [
          ...this.accounts.map((a) => ({
            key: String(a.id),
            login: a.login,
            type: a.type,
          })),
          ...Object.keys(this.stargazers()).map((login) => ({
            key: `@${login.toLowerCase()}`,
            login,
            type: "User",
          })),
        ].filter((a) => stale(a.key));
        this.pending = due.length;
        for (let i = 0; i < due.length; i += 50) {
          await this.lookUp(due.slice(i, i + 50));
          this.pending = Math.max(0, due.length - i - 50);
          if (i % 1000 === 0) this.saveProfiles();
        }
        this.saveProfiles();
        this.view = null; // the next read shows the new names
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "people_lookup_failed",
            error: String(error),
          }),
        );
      }
    })().finally(() => {
      this.filling = null;
    });
    return this.filling;
  }

  private async lookUp(batch: Lookup[]) {
    if (!this.ghToken) {
      const out = Bun.spawnSync(["gh", "auth", "token"]);
      this.ghToken = out.stdout.toString().trim() || null;
    }
    if (!this.ghToken) throw new Error("No GitHub token.");
    const fields = `login databaseId name location email websiteUrl avatarUrl`;
    const query = `query {${batch
      .map(
        (a, i) =>
          `a${i}: repositoryOwner(login: ${JSON.stringify(a.login)}) { ... on User { ${fields} company bio twitterUsername followers { totalCount } } ... on Organization { ${fields} description twitterUsername membersWithRole { totalCount } } }`,
      )
      .join(" ")}}`;
    const response = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.ghToken}`,
        "Content-Type": "application/json",
        "User-Agent": "gitdiagram-dashboard",
      },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`GitHub GraphQL ${response.status}`);
    const body = (await response.json()) as {
      data?: Record<string, Record<string, unknown> | null>;
    };
    const text = (v: unknown) =>
      typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null;
    batch.forEach((a, i) => {
      const u = body.data?.[`a${i}`];
      const count = (v: unknown) =>
        v &&
        typeof v === "object" &&
        typeof (v as { totalCount?: unknown }).totalCount === "number"
          ? (v as { totalCount: number }).totalCount
          : 0;
      this.profiles[a.key] = {
        id:
          typeof u?.databaseId === "number" ? u.databaseId : Number(a.key) || 0,
        login: a.login,
        name: text(u?.name),
        company: text(u?.company),
        location: text(u?.location),
        blog: text(u?.websiteUrl),
        email: text(u?.email),
        twitter: text(u?.twitterUsername),
        bio: text(u?.bio ?? u?.description),
        // An organization's size stands in for followers.
        followers: count(u?.followers ?? u?.membersWithRole),
        avatar: text(u?.avatarUrl),
        type: a.type,
        at: Date.now(),
      };
    });
  }

  private saveProfiles() {
    try {
      mkdirSync(join(this.cacheFile, ".."), { recursive: true });
      writeFileSync(this.cacheFile, JSON.stringify(this.profiles));
    } catch (error) {
      console.error(
        JSON.stringify({ event: "people_cache_failed", error: String(error) }),
      );
    }
  }
}

/** Words on a profile's company line that name no company. */
const NOT_A_COMPANY = new Set([
  "",
  "none",
  "n/a",
  "na",
  "-",
  "--",
  ".",
  "freelancer",
  "freelance",
  "student",
  "students",
  "self",
  "self-employed",
  "self employed",
  "home",
  "personal",
  "independent",
  "open to work",
  "other",
  "null",
  "nil",
  "no",
  "nothing",
  "unemployed",
  "private",
  "me",
  "myself",
  "solo",
  "indie",
  "learner",
  "undefined",
  "software engineer",
  "software developer",
  "developer",
  "engineer",
  "full stack developer",
  "web developer",
  "university",
  "college",
  "school",
]);

/** The company a profile's company line names: a web address by its domain. */
function companyName(raw: string): string {
  const first = raw.trim();
  const url = /^https?:\/\/(?:www\.)?([^/\s]+)/i.exec(first);
  if (url) return url[1]!;
  return first
    .split(/[|,;]| @| \/ /)[0]!
    .replace(/^@/, "")
    .trim();
}

/** A company's name as a key: no @, no Inc./LLC/Ltd., lower case. */
function companyKey(raw: string): string {
  return companyName(raw)
    .replace(
      /\b(inc|llc|ltd|limited|gmbh|corp|corporation|co|s\.?a|pvt|plc)\.?$/i,
      "",
    )
    .replace(/[.\s]+$/, "")
    .trim()
    .toLowerCase();
}

function companies(stars: Person[]): CompanyRow[] {
  const groups = new Map<
    string,
    { names: Map<string, number>; people: Person[] }
  >();
  for (const p of stars) {
    if (!p.company) continue;
    const key = companyKey(p.company);
    if (NOT_A_COMPANY.has(key) || key.length < 2) continue;
    const g = groups.get(key) ?? {
      names: new Map<string, number>(),
      people: [] as Person[],
    };
    const shown = companyName(p.company);
    g.names.set(shown, (g.names.get(shown) ?? 0) + 1);
    g.people.push(p);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => ({
      // The spelling most of them use.
      company: [...g.names.entries()].sort((a, b) => b[1] - a[1])[0]![0],
      count: g.people.length,
      top: g.people
        .sort((a, b) => b.followers - a.followers)
        .slice(0, 3)
        .map((p) => ({ login: p.login, name: p.name, avatar: p.avatar })),
    }))
    .sort((a, b) => b.count - a.count);
}
