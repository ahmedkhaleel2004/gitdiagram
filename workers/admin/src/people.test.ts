import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { directoryPage } from "./people-directory";
import { People } from "./people";

describe("People in-memory index", () => {
  it("builds sorted views, company groups, search and warm payloads synchronously from disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "gd-people-test-"));
    try {
      writeFileSync(
        join(dir, "people-installs.json"),
        JSON.stringify([
          { id: 1, login: "alice", type: "User" },
          { id: 2, login: "acme", type: "Organization" },
        ]),
      );
      writeFileSync(
        join(dir, "people-signedin.json"),
        JSON.stringify([
          {
            id: 3,
            login: "bob",
            name: "Bob Builder",
            company: "Google",
            location: "Toronto",
            blog: null,
            email: "bob@example.com",
            twitter: null,
            bio: "Builds tools",
            followers: 50,
            avatar: null,
            type: "User",
            signedIn: true,
            installed: false,
            first: 1000,
            last: 5000,
            n: 2,
            starredAt: null,
          },
        ]),
      );
      writeFileSync(
        join(dir, "people-profiles.json"),
        JSON.stringify({
          "1": {
            id: 1,
            login: "alice",
            name: "Alice Smith",
            company: "Stripe Inc.",
            location: "NYC",
            blog: null,
            email: "alice@stripe.com",
            twitter: null,
            bio: "Systems",
            followers: 500,
            avatar: null,
            type: "User",
            at: Date.now(),
          },
          "2": {
            id: 2,
            login: "acme",
            name: "Acme Corp",
            company: null,
            location: null,
            blog: null,
            email: null,
            twitter: null,
            bio: null,
            followers: 200,
            avatar: null,
            type: "Organization",
            at: Date.now(),
          },
          "@carol": {
            id: 4,
            login: "carol",
            name: "Carol",
            company: "@Stripe",
            location: null,
            blog: null,
            email: null,
            twitter: null,
            bio: null,
            followers: 1000,
            avatar: null,
            type: "User",
            at: Date.now(),
          },
        }),
      );

      const people = new People(
        {
          UPSTASH_REDIS_REST_URL: "http://127.0.0.1:1",
          UPSTASH_REDIS_REST_TOKEN: "test",
        },
        dir,
        () => ({ alice: 100, carol: 200 }),
      );

      const page = (params: Parameters<typeof directoryPage>[1]) => {
        const response = directoryPage(people.directory, params);
        return JSON.parse(
          typeof response === "string" ? response : response.json,
        ) as import("./people").PeoplePage;
      };

      // Default people|followers sorted by followers desc, without leaked "at"
      const pFol = page({
        view: "people",
        sort: "followers",
        q: "",
        offset: 0,
        limit: 60,
      });
      expect(pFol.total).toBe(3);
      expect(pFol.rows.map((r) => ("login" in r ? r.login : ""))).toEqual([
        "alice",
        "acme",
        "bob",
      ]);
      expect("at" in pFol.rows[0]!).toBe(false);
      expect(pFol.withEmail).toBe(2);

      // people|new puts most recently signed in first
      const pNew = page({
        view: "people",
        sort: "new",
        q: "",
        offset: 0,
        limit: 60,
      });
      expect(pNew.rows.map((r) => ("login" in r ? r.login : ""))).toEqual([
        "bob",
        "acme",
        "alice",
      ]);

      // people|orgs filters to Organization
      const pOrgs = page({
        view: "people",
        sort: "orgs",
        q: "",
        offset: 0,
        limit: 60,
      });
      expect(pOrgs.total).toBe(1);
      expect("login" in pOrgs.rows[0]! && pOrgs.rows[0]!.login).toBe("acme");

      // stars|orgs groups "Stripe Inc." and "@Stripe" together
      const sOrgs = page({
        view: "stars",
        sort: "orgs",
        q: "",
        offset: 0,
        limit: 60,
      });
      expect(sOrgs.total).toBe(1);
      expect("count" in sOrgs.rows[0]! && sOrgs.rows[0]!.count).toBe(2);

      // Search filters synchronously across fields
      const found = page({
        view: "people",
        sort: "followers",
        q: "toronto",
        offset: 0,
        limit: 60,
      });
      expect(found.total).toBe(1);
      expect("login" in found.rows[0]! && found.rows[0]!.login).toBe("bob");

      // Warm bundle contains all 6 default views
      const warm = JSON.parse(people.directory.warm.json) as Record<
        string,
        unknown
      >;
      expect(Object.keys(warm).sort()).toEqual([
        "people|followers",
        "people|new",
        "people|orgs",
        "stars|followers",
        "stars|new",
        "stars|orgs",
      ]);
      expect(
        page({ view: "stars", sort: "followers", q: "i", offset: 1, limit: 1 })
          .rows.length,
      ).toBe(1);
      expect(
        page({
          view: "stars",
          sort: "orgs",
          q: "no match",
          offset: 0,
          limit: 60,
        }).total,
      ).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
