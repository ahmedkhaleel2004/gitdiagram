// Who uses GitDiagram, for the Usage tab's People card: everyone who signed
// in with GitHub (the site keeps their public GitHub profile in Redis,
// `people:v1`, since Dec 3, 2026), and every account that installed the
// "GitDiagram Private Repos" GitHub App (read from GitHub with the app's key,
// each account's public profile looked up once a week).

import {
  readHashSnapshot,
  type HashSnapshot,
} from "../../../src/server/storage/hash-snapshot";
import { createPrivateKey, createSign } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildDirectory, type Directory } from "./people-directory";

const APP_ID = 5127019;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
/** Installs are asked for again from this long before the last read. */
const OVERLAP = 5 * 60_000;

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
  signedInAt?: number;
  starsAt?: number;
  rows: Person[] | CompanyRow[];
  total: number;
  signedIn: number;
  installed: number;
  starred: number;
  withEmail: number;
  pending: number;
  loadingList: boolean;
  installsError: string | null;
  signedInError?: string | null;
}

/** An account that installed the GitHub App. */
interface Account {
  id: number;
  login: string;
  type: string;
}

/** How the saved install list was read, so a restart carries on from there. */
interface InstallsRead {
  /** When the last good read began (ms): the next asks for installs since. */
  at: number;
  /** When the last read of the whole list began (ms). */
  fullAt: number;
  /** GitHub's own count minus our list right after that. Rarely 0. */
  gap: number;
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
  private readonly installsReadFile: string;
  private readonly signedInFile: string;
  private signedInRows: Person[] = [];
  private signedInAt = 0;
  private signedInError: string | null = null;
  private starsRevision: Record<string, number> | null = null;
  directory!: Directory;
  private refreshing: Promise<void> | null = null;
  private ghToken: string | null = null;
  private accounts: Account[] = [];
  private installsRead: InstallsRead | null = null;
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
    private readonly onChange: () => void = () => {},
    private readonly starsReadAt: () => number = () => 0,
  ) {
    this.cacheFile = join(stateDir, "people-profiles.json");
    this.accountsFile = join(stateDir, "people-installs.json");
    this.installsReadFile = join(stateDir, "people-installs-read.json");
    this.signedInFile = join(stateDir, "people-signedin.json");
    try {
      this.profiles = JSON.parse(readFileSync(this.cacheFile, "utf8"));
    } catch {
      this.profiles = {};
    }
    // The last install list, so a restart shows it at once and asks GitHub only
    // for what is new. Without a good record of that read, all of it is read.
    try {
      this.accounts = onePerAccount(
        JSON.parse(readFileSync(this.accountsFile, "utf8")),
      );
      const read = JSON.parse(
        readFileSync(this.installsReadFile, "utf8"),
      ) as InstallsRead;
      if (
        this.accounts.length &&
        [read.at, read.fullAt, read.gap].every(Number.isFinite) &&
        Math.max(read.at, read.fullAt) <= Date.now()
      )
        this.installsRead = read;
    } catch {
      // No list yet, or one from before its reads were recorded.
    }
    try {
      this.signedInRows = JSON.parse(readFileSync(this.signedInFile, "utf8"));
      this.signedInAt = statSync(this.signedInFile).mtimeMs;
    } catch {
      this.signedInRows = [];
    }
    // Build an initial in-memory index synchronously from disk so even the
    // very first request after a restart answers in under 1 ms.
    this.rebuildIndex(false);
  }

  /** Starts background refreshes so no request ever waits on Redis or GitHub. */
  start() {
    void this.refresh();
    setInterval(() => void this.refresh(), 60_000).unref();
  }

  /** Background refresh from Redis + GitHub; swaps the in-memory index atomically. */
  async refresh(): Promise<void> {
    this.refreshing ??= (async () => {
      let changed = this.starsRevision !== this.stargazers();
      try {
        this.snapshot = await readHashSnapshot(
          this.redis.bind(this),
          "people:v1",
          this.snapshot,
        );
        const nextSignedIn: Person[] = [];
        for (const value of Object.values(this.snapshot.rows)) {
          try {
            const p = JSON.parse(value) as Partial<Person> & { id: number };
            nextSignedIn.push({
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
        const prevJson = JSON.stringify(this.signedInRows);
        const nextJson = JSON.stringify(nextSignedIn);
        this.signedInRows = nextSignedIn;
        this.signedInAt = Date.now();
        changed ||= this.signedInError !== null;
        this.signedInError = null;
        if (nextJson !== prevJson) {
          changed = true;
          try {
            mkdirSync(join(this.signedInFile, ".."), { recursive: true });
            writeFileSync(this.signedInFile, nextJson);
          } catch {
            // Only a head start for the next restart.
          }
        }
      } catch (error) {
        changed ||= this.signedInError === null;
        this.signedInError = "Could not refresh sign-ins";
        console.error(
          JSON.stringify({
            event: "people_redis_failed",
            error: String(error),
          }),
        );
      }

      // GitHub's install list, read in the background every 10 minutes; the
      // card shows what it has meanwhile.
      if (Date.now() - this.accountsAt > 10 * 60_000 && !this.listing) {
        this.listing = this.readInstalls()
          .then(() => {
            this.accountsAt = Date.now();
          })
          .catch((error: unknown) => {
            this.listError =
              error instanceof Error ? error.message : String(error);
            this.accountsAt = Date.now() - 9 * 60_000; // try again in a minute
            this.rebuildIndex(true);
          })
          .finally(() => {
            this.listing = null;
          });
      }
      if (changed || this.loadingList !== this.directory.meta.loadingList)
        this.rebuildIndex(true);
      void this.fill();
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  /** Rebuilds all sorted/grouped views and pre-serialized default pages in memory. */
  private rebuildIndex(notify = true): void {
    const byId = new Map<number, Person>();
    for (const p of this.signedInRows) byId.set(p.id, { ...p });

    const installsError = this.listError;
    const accounts = this.accounts;
    const installed = accounts.length;
    for (const account of accounts) {
      const known = byId.get(account.id);
      if (known) {
        known.installed = true;
        continue;
      }
      const cached = this.profiles[account.id];
      byId.set(account.id, {
        id: cached?.id ?? account.id,
        login: cached?.login ?? account.login,
        name: cached?.name ?? null,
        company: cached?.company ?? null,
        location: cached?.location ?? null,
        blog: cached?.blog ?? null,
        email: cached?.email ?? null,
        twitter: cached?.twitter ?? null,
        bio: cached?.bio ?? null,
        followers: cached?.followers ?? 0,
        avatar: cached?.avatar ?? null,
        type: account.type,
        signedIn: false,
        installed: true,
        first: null,
        last: null,
        n: 0,
        starredAt: null,
      });
    }

    const starred = this.stargazers();
    this.starsRevision = starred;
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
          id: cached?.id ?? 0,
          login: cached?.login ?? login,
          name: cached?.name ?? null,
          company: cached?.company ?? null,
          location: cached?.location ?? null,
          blog: cached?.blog ?? null,
          email: cached?.email ?? null,
          twitter: cached?.twitter ?? null,
          bio: cached?.bio ?? null,
          followers: cached?.followers ?? 0,
          avatar: cached?.avatar ?? null,
          type: cached?.type ?? "User",
          signedIn: false,
          installed: false,
          first: null,
          last: null,
          n: 0,
          starredAt: t * 1000,
        };
      })
      .sort((a, b) => (b.starredAt ?? 0) - (a.starredAt ?? 0));

    this.directory = buildDirectory(people, stars, companies(stars), {
      signedInAt: this.signedInAt,
      starsAt: this.starsReadAt(),
      installed,
      signedIn: people.filter((p) => p.signedIn).length,
      starred: stars.length,
      pending: this.pending,
      loadingList: this.loadingList,
      installsError,
      signedInError: this.signedInError,
    });
    if (notify) this.onChange();
  }

  private snapshot?: HashSnapshot;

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

  /**
   * Brings the list of accounts that installed the GitHub App up to date.
   *
   * The whole list is hundreds of slow pages (minutes), so a normal read asks
   * only for installs since the last one. GitHub documents `since` as "last
   * updated after", but it goes by when the app was installed (measured Dec 24,
   * 2026), so uninstalls and renames never show up in it. GitHub's count of
   * installs gives uninstalls away, though it is always a little off the list
   * itself: what matters is that the difference moved since the last whole
   * read. Then the whole list is read again, at most every 6 hours (uninstalls
   * come many times a day), and once a day whatever the count says.
   */
  private async readInstalls(): Promise<void> {
    const at = Date.now();
    const { installations_count: count } = (await this.askGitHub("app")) as {
      installations_count?: number;
    };
    if (typeof count !== "number")
      throw new Error("GitHub gave no count of installs.");

    const last = this.installsRead;
    if (last) {
      const since = new Date(last.at - OVERLAP)
        .toISOString()
        .replace(/\.\d+Z$/, "Z");
      const fresh: Account[] = [];
      for (let page = 1; ; page++) {
        const rows = await this.installsPage(page, since);
        for (const row of rows) if (row.account) fresh.push(row.account);
        if (rows.length < 100) break;
      }
      // Newest first, like GitHub's list.
      this.keepInstalls([...fresh, ...this.accounts], { ...last, at });
      const age = at - last.fullAt;
      const moved = count - this.accounts.length !== last.gap;
      if (age < 6 * HOUR || (age < DAY && !moved)) return;
    }

    const pages = Math.ceil(count / 100) + 1;
    const all: Account[] = [];
    for (let p = 1; p <= pages; p += 6) {
      const lists = await Promise.all(
        Array.from({ length: Math.min(6, pages - p + 1) }, (_, i) =>
          this.installsPage(p + i),
        ),
      );
      for (const row of lists.flat()) if (row.account) all.push(row.account);
    }
    const list = onePerAccount(all);
    // The two differ by a handful; far fewer is a broken answer, not uninstalls.
    if (list.length < count * 0.95)
      throw new Error(`GitHub listed ${list.length} of ${count} installs.`);
    this.keepInstalls(list, { at, fullAt: at, gap: count - list.length });
  }

  /** Shows a good read of the install list and saves it for the next restart. */
  private keepInstalls(list: Account[], read: InstallsRead) {
    this.accounts = onePerAccount(list);
    this.installsRead = read;
    this.listError = null;
    try {
      mkdirSync(join(this.accountsFile, ".."), { recursive: true });
      // Each file is swapped in whole, and the list goes first: stopping in
      // between only means asking for a few installs twice.
      for (const [file, value] of [
        [this.accountsFile, this.accounts],
        [this.installsReadFile, read],
      ] as const) {
        writeFileSync(`${file}.tmp`, JSON.stringify(value));
        renameSync(`${file}.tmp`, file);
      }
    } catch (error) {
      console.error(
        JSON.stringify({ event: "people_cache_failed", error: String(error) }),
      );
    }
    this.rebuildIndex(true);
  }

  /** One page of 100 installs, newest first: all of them, or those since. */
  private async installsPage(page: number, since?: string) {
    return (await this.askGitHub(
      `app/installations?per_page=100&page=${page}${since ? `&since=${since}` : ""}`,
    )) as Array<{ account: Account | null }>;
  }

  /** A GET as the GitHub App, whose list is slow and sometimes fails a page. */
  private async askGitHub(path: string): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      // Signed per request: a token lasts 9 minutes, a long read can be longer.
      const token = appToken();
      let refused = false;
      try {
        const response = await fetch(`https://api.github.com/${path}`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "gitdiagram-dashboard",
          },
          signal: AbortSignal.timeout(60_000),
        });
        if (response.ok) return await response.json();
        // A 4xx (a wrong key, a rate limit) says the same if asked again.
        refused = response.status < 500;
        throw new Error(`GitHub ${response.status}`);
      } catch (error) {
        if (refused || attempt >= 6) throw error;
      }
      await new Promise((r) => setTimeout(r, 2_000 * (attempt + 1)));
    }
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
        if (!due.length) return;
        for (let i = 0; i < due.length; i += 50) {
          await this.lookUp(due.slice(i, i + 50));
          this.pending = Math.max(0, due.length - i - 50);
          if (i % 1000 === 0) {
            this.saveProfiles();
            this.rebuildIndex(true);
          }
        }
        this.saveProfiles();
        this.rebuildIndex(true);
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
    // Replaced or revoked: the next pass asks gh for the token it has now.
    if (response.status === 401) this.ghToken = null;
    if (!response.ok) throw new Error(`GitHub GraphQL ${response.status}`);
    const body = (await response.json()) as {
      data?: Record<string, Record<string, unknown> | null> | null;
      errors?: Array<{ message?: string }>;
    };
    // A rate limit comes as a 200 with only errors. (An account that is gone
    // gives an error too, beside the others' data.)
    if (!body.data)
      throw new Error(
        `GitHub GraphQL: ${body.errors?.[0]?.message ?? "no data"}`,
      );
    const { data } = body;
    const text = (v: unknown) =>
      typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null;
    batch.forEach((a, i) => {
      const u = data[`a${i}`];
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

/** The accounts with only what is used of them, each once, the first one kept. */
function onePerAccount(list: Account[]): Account[] {
  const byId = new Map<number, Account>();
  for (const { id, login, type } of list)
    if (!byId.has(id)) byId.set(id, { id, login, type });
  return [...byId.values()];
}

/** A short-lived token that signs a request in as the GitHub App. */
function appToken(): string {
  const file =
    process.env.GITHUB_CONNECT_APP_KEY ??
    join(homedir(), ".config/gitdiagram/github-connect-app.pem");
  if (!existsSync(file)) throw new Error("No key for the GitHub app yet.");
  const now = Math.floor(Date.now() / 1000);
  const b64 = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const body = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: now - 60, exp: now + 540, iss: APP_ID })}`;
  const signer = createSign("RSA-SHA256");
  signer.update(body);
  return `${body}.${signer.sign(createPrivateKey(readFileSync(file)), "base64url")}`;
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
