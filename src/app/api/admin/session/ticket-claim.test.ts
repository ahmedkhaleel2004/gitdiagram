import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// Operator mode in a browser: the dashboard makes a one-time link while
// signed in, and opening it signs that browser in once.

const store = vi.hoisted(() => new Map<string, string>());
vi.mock("~/server/storage/upstash", () => ({
  upstashCommand: vi.fn(async (command: unknown[]) => {
    const [name, key, value] = command as [string, string, string];
    if (name === "GET") return "0"; // the session generation
    if (name === "SET") {
      store.set(key, value);
      return "OK";
    }
    if (name === "GETDEL") {
      const found = store.get(key) ?? null;
      store.delete(key);
      return found;
    }
    throw new Error(`unexpected ${name}`);
  }),
}));
vi.mock("~/server/admin/live-events", () => ({
  emitLiveEvent: vi.fn(async () => undefined),
  requestOrigin: () => ({}),
}));

import {
  ADMIN_SESSION_COOKIE,
  ADMIN_TOOLS_COOKIE,
  createAdminSession,
} from "~/server/admin/operator";
import { GET as claim } from "./claim/route";
import { POST as ticket } from "./ticket/route";

const TOKEN = "a".repeat(40);
const originalEnv = process.env;
let cookie: string;

beforeEach(async () => {
  process.env = { ...originalEnv, VIDEO_ADMIN_TOKEN: TOKEN };
  cookie = `${ADMIN_SESSION_COOKIE}=${(await createAdminSession())!.value}`;
  store.clear();
});
afterEach(() => {
  process.env = originalEnv;
});

const ask = (headers: Record<string, string>) =>
  ticket(
    new Request("https://gitdiagram.com/api/admin/session/ticket", {
      method: "POST",
      headers,
    }),
  );
const open = (value: string) =>
  claim(
    new Request(
      `https://gitdiagram.com/api/admin/session/claim?ticket=${encodeURIComponent(value)}`,
    ),
  );

describe("operator links", () => {
  it("are made only for a signed-in operator, from the site's origin", async () => {
    expect((await ask({ origin: "https://gitdiagram.com" })).status).toBe(401);
    expect((await ask({ origin: "https://evil.example", cookie })).status).toBe(
      403,
    );
    const response = await ask({ origin: "https://gitdiagram.com", cookie });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ticket: string };
    expect(body.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Only a digest of the secret is stored.
    expect([...store.keys()].join()).not.toContain(body.ticket);
  });

  it("sign a browser in once, with the tools on, then stop working", async () => {
    const response = await ask({ origin: "https://gitdiagram.com", cookie });
    const { ticket: value } = (await response.json()) as { ticket: string };
    const first = await open(value);
    expect(first.status).toBe(303);
    expect(first.headers.get("location")).toBe("/");
    const cookies = first.headers.getSetCookie().join("\n");
    expect(cookies).toContain(`${ADMIN_SESSION_COOKIE}=v2.`);
    expect(cookies).toContain("HttpOnly");
    expect(cookies).toContain(`${ADMIN_TOOLS_COOKIE}=1`);
    const again = await open(value);
    expect(again.status).toBe(403);
    expect(again.headers.getSetCookie()).toEqual([]);
  });

  it("refuse made-up and malformed tickets", async () => {
    expect((await open("x".repeat(43))).status).toBe(403);
    expect((await open("not a ticket")).status).toBe(403);
    expect((await open("")).status).toBe(403);
  });
});
