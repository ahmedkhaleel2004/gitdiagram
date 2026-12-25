import { createVerify, generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("~/server/storage/upstash", () => ({ upstashCommand: vi.fn() }));

import { voiceConnection } from "./vertex-voice";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("signing in to Vertex AI", () => {
  it("trades a claim signed with the service account's key for a token", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    vi.stubEnv(
      "VIDEO_VERTEX_CREDENTIALS",
      JSON.stringify({
        client_email: "voice@example.test",
        private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
        project_id: "a-project",
      }),
    );
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ access_token: "short-lived" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    expect((await voiceConnection()).token).toBe("short-lived");
    const body = fetchMock.mock.calls[0]![1].body as URLSearchParams;
    const [header, payload, signature] = body.get("assertion")!.split(".") as [
      string,
      string,
      string,
    ];
    const read = (part: string) =>
      JSON.parse(Buffer.from(part, "base64url").toString()) as unknown;
    expect(read(header)).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = read(payload) as { iat: number; exp: number };
    expect(claims).toMatchObject({
      iss: "voice@example.test",
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: "https://oauth2.googleapis.com/token",
    });
    expect(claims.exp - claims.iat).toBe(600);
    expect(
      createVerify("RSA-SHA256")
        .update(`${header}.${payload}`)
        .verify(publicKey, signature, "base64url"),
    ).toBe(true);
  });
});
