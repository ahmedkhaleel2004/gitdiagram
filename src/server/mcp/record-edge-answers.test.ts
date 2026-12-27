import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const flags = vi.hoisted(() => ({ videos: true }));
const upstashEval = vi.hoisted(() => vi.fn(async () => 1));

vi.mock("~/lib/video-flag", () => ({
  get VIDEOS_ENABLED() {
    return flags.videos;
  },
}));
vi.mock("~/server/storage/upstash", () => ({ upstashEval }));

import { recordedMcpAnswer, type RecordedMcpAnswers } from "~/lib/mcp-edge";
import { handleMcpRequest } from "./handler";
import { recordEdgeAnswers } from "./record-edge-answers";
import { MCP_SERVER_VERSION } from "./server";

// The edge Worker answers some MCP requests with what the server said at build
// time. Whatever it answers must be the server's own answer, byte for byte,
// and whatever it is not sure of it must leave to the server.

const MODERN = "2026-07-28";
const P = "io.modelcontextprotocol/";
const CLIENT = { name: "claude-code", version: "2.1.0" };

type Headers_ = Record<string, string | null>;
interface Case {
  body: string;
  headers?: Headers_;
  url?: string;
  method?: string;
}

function toRequest({ body, headers = {}, url, method }: Case): Request {
  const all: Headers_ = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "content-length": String(Buffer.byteLength(body)),
    ...headers,
  };
  return new Request(url ?? "https://gitdiagram.com/mcp", {
    method: method ?? "POST",
    headers: Object.entries(all).filter(
      (entry): entry is [string, string] => entry[1] !== null,
    ),
    ...(method === "GET" ? {} : { body }),
  });
}

const read = async (response: Response) => ({
  status: response.status,
  headers: Object.fromEntries(response.headers),
  body: await response.text(),
});

let recorded: RecordedMcpAnswers;

/** The edge's answer, checked against the server's; null when it has none. */
async function edge(test: Case) {
  const request = toRequest(test);
  const answer = await recordedMcpAnswer(
    request,
    new URL(request.url),
    recorded,
  );
  // Answered or not, the request can still be sent on as it came.
  expect(request.bodyUsed).toBe(false);
  if (!answer) return null;
  const given = await read(answer.response);
  const { vary, "x-opennext": openNext, ...headers } = given.headers;
  expect([vary, openNext]).toEqual([expect.stringContaining("rsc"), "1"]);
  const said = await read(await handleMcpRequest(toRequest(test)));
  if (said.status === 404)
    said.headers["cache-control"] = expect.stringContaining("no-store");
  expect({ ...given, headers }).toEqual(said);
  return { ...given, handshake: answer.handshake };
}

const rpc = (method: string, params?: unknown, id: unknown = 1) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });
const note = (method: string, params?: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", method, params });
const meta = (more: Record<string, unknown> = {}) => ({
  [`${P}protocolVersion`]: MODERN,
  [`${P}clientInfo`]: CLIENT,
  [`${P}clientCapabilities`]: {},
  ...more,
});
const init = (more: Record<string, unknown> = {}) => ({
  protocolVersion: LATEST_PROTOCOL_VERSION,
  capabilities: {},
  clientInfo: CLIENT,
  ...more,
});
const modernHeaders = (method: string): Headers_ => ({
  "mcp-protocol-version": MODERN,
  "mcp-method": method,
});
const modern = (
  method: string,
  params: Record<string, unknown> = { _meta: meta() },
  id: unknown = 1,
): Case => ({
  body: rpc(method, params, id),
  headers: modernHeaders(method),
});

beforeAll(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  recorded = await recordEdgeAnswers();
});
beforeEach(() => upstashEval.mockClear());

const LISTS = [
  "ping",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "prompts/list",
];
const NOTIFICATIONS = [
  "notifications/initialized",
  "notifications/cancelled",
  "notifications/roots/list_changed",
];
const IDS = [0, 1, -7, 2 ** 53 - 1, "", "a", "0", 'q"\\/$&$1', "x".repeat(200)];
/** Capabilities real clients send, and odd ones the server also takes. */
const CAPABILITIES = [
  {},
  { roots: {} },
  { roots: { listChanged: true }, sampling: {}, elicitation: {} },
  { elicitation: { form: {}, url: {} }, roots: { listChanged: false } },
  { elicitation: { form: { applyDefaults: true, x: 1 }, more: [1, null] } },
  { sampling: { context: {}, tools: { a: 1 } }, tools: true, logging: false },
  { experimental: { a: { b: [1, { c: null }] } }, extensions: { "x/y": {} } },
];

describe("the edge Worker's MCP answers", () => {
  it("are the server's for every version, message and id", async () => {
    for (const version of [null, ...SUPPORTED_PROTOCOL_VERSIONS]) {
      const headers = { "mcp-protocol-version": version };
      for (const method of LISTS)
        for (const params of [undefined, {}, { _meta: { progressToken: 3 } }])
          expect(
            await edge({ body: rpc(method, params), headers }),
          ).not.toBeNull();
      for (const method of NOTIFICATIONS)
        for (const params of [undefined, {}, { requestId: 1, reason: "x" }])
          expect(
            await edge({ body: note(method, params), headers }),
          ).toMatchObject({ status: 202, body: "", handshake: false });
      for (const protocolVersion of SUPPORTED_PROTOCOL_VERSIONS)
        expect(
          await edge({
            body: rpc("initialize", init({ protocolVersion })),
            headers,
          }),
        ).toMatchObject({ status: 200, handshake: true });
    }
    for (const id of IDS) {
      expect(await edge({ body: rpc("tools/list", {}, id) })).not.toBeNull();
      expect(
        await edge(modern("tools/list", { _meta: meta() }, id)),
      ).not.toBeNull();
    }
    for (const method of [...LISTS, "server/discover"])
      expect(await edge(modern(method))).toMatchObject({
        handshake: method === "server/discover",
      });
    for (const notifications of [undefined, {}, { toolsListChanged: true }, 7])
      expect(
        await edge(
          modern("subscriptions/listen", { _meta: meta(), notifications }),
        ),
      ).not.toBeNull();
    for (const method of NOTIFICATIONS)
      for (const params of [undefined, {}, { _meta: meta() }])
        for (const headers of [
          modernHeaders(method),
          { "mcp-protocol-version": MODERN },
        ])
          expect(
            await edge({ body: note(method, params), headers }),
          ).toMatchObject({ status: 202 });
  });

  it("are the server's whatever the client says it can do", async () => {
    for (const capabilities of CAPABILITIES) {
      const clientInfo = { ...CLIENT, title: "T", websiteUrl: "", extra: [] };
      expect(
        await edge({
          body: rpc("initialize", init({ capabilities, clientInfo })),
        }),
      ).not.toBeNull();
      expect(
        await edge(
          modern("server/discover", {
            _meta: meta({
              [`${P}clientCapabilities`]: capabilities,
              [`${P}clientInfo`]: clientInfo,
              traceparent: "00-a-b-01",
              progressToken: "t",
            }),
          }),
        ),
      ).not.toBeNull();
    }
    const unnamed = meta({ [`${P}clientInfo`]: undefined });
    expect(await edge(modern("tools/list", { _meta: unnamed }))).not.toBeNull();
  });

  it("leave everything else to the server", async () => {
    const list = rpc("tools/list");
    const v = { "mcp-protocol-version": "2025-06-18" };
    const left: Record<string, Case> = {
      "a tool call": {
        body: rpc("tools/call", { name: "find_repository_diagrams" }),
      },
      "a modern tool call": modern("tools/call", { _meta: meta(), name: "x" }),
      "a resource": { body: rpc("resources/read", { uri: "ui://x" }) },
      "an unknown method": { body: rpc("nope") },
      "a method of Object's": { body: rpc("constructor") },
      "a batch": { body: `[${list}]` },
      "an empty body": { body: "" },
      "no JSON": { body: "{nope" },
      null: { body: "null" },
      "a cursor": { body: rpc("tools/list", { cursor: "x" }) },
      "a modern cursor": modern("tools/list", { _meta: meta(), cursor: "x" }),
      "a null id": { body: rpc("ping", {}, null) },
      "a fraction as id": { body: rpc("ping", {}, 1.5) },
      "an unsafe id": { body: rpc("ping", {}, 2 ** 60) },
      "an object as id": { body: rpc("ping", {}, {}) },
      "a long id": { body: rpc("ping", {}, "x".repeat(201)) },
      "an accented id": { body: rpc("ping", {}, "é") },
      "no id": { body: note("ping") },
      "a notification with an id": { body: rpc("notifications/initialized") },
      "another JSON-RPC": { body: list.replace("2.0", "1.0") },
      "an extra field": { body: list.replace("{", '{"a":1,') },
      "a list as params": { body: rpc("ping", []) },
      "a bad progress token": {
        body: rpc("ping", { _meta: { progressToken: {} } }),
      },
      "a task": {
        body: rpc("ping", { _meta: { [`${P}related-task`]: {} } }),
      },
      "a modern envelope without its header": {
        body: rpc("tools/list", { _meta: meta() }),
      },
      "a modern envelope under an old header": {
        body: rpc("tools/list", { _meta: meta() }),
        headers: v,
      },
      "a modern header without the envelope": {
        body: list,
        headers: modernHeaders("tools/list"),
      },
      "no Mcp-Method": {
        ...modern("tools/list"),
        headers: { "mcp-protocol-version": MODERN },
      },
      "another Mcp-Method": {
        ...modern("tools/list"),
        headers: modernHeaders("ping"),
      },
      "another Mcp-Method on a notification": {
        body: note("notifications/initialized"),
        headers: modernHeaders("ping"),
      },
      "an Mcp-Name": {
        body: list,
        headers: { "mcp-name": "x" },
      },
      "a version nobody has": {
        body: list,
        headers: { "mcp-protocol-version": "1999-01-01" },
      },
      "a handshake for a version nobody has": {
        body: rpc("initialize", init({ protocolVersion: "1999-01-01" })),
      },
      "an old handshake for the modern version": {
        body: rpc("initialize", init({ protocolVersion: MODERN })),
      },
      "an old handshake under a modern header": {
        body: rpc("initialize", init()),
        headers: modernHeaders("initialize"),
      },
      "server/discover from an old client": { body: rpc("server/discover") },
      "a client without a version": {
        body: rpc("initialize", init({ clientInfo: { name: "x" } })),
      },
      "a client with icons": {
        body: rpc("initialize", init({ clientInfo: { ...CLIENT, icons: 1 } })),
      },
      "no capabilities": {
        body: rpc("initialize", init({ capabilities: undefined })),
      },
      "bad roots": {
        body: rpc("initialize", init({ capabilities: { roots: true } })),
      },
      "bad experiments": {
        body: rpc(
          "initialize",
          init({ capabilities: { experimental: { a: 1 } } }),
        ),
      },
      "bad modern capabilities": modern("tools/list", {
        _meta: meta({ [`${P}clientCapabilities`]: { sampling: 1 } }),
      }),
      "a log level": modern("tools/list", {
        _meta: meta({ [`${P}logLevel`]: "nope" }),
      }),
      "deep nesting": {
        body: `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"_meta":{"a":${"[".repeat(900)}${"]".repeat(900)}}}}`,
      },
      "a large body": {
        body: rpc("ping", { _meta: { a: "x".repeat(9_000) } }),
      },
      "an unknown length": { body: list, headers: { "content-length": null } },
      "a compressed body": {
        body: list,
        headers: { "content-encoding": "br" },
      },
      "another type": { body: list, headers: { "content-type": "text/plain" } },
      "JSON only": { body: list, headers: { accept: "application/json" } },
      "any type": { body: list, headers: { accept: "*/*" } },
      "a Server Action": { body: list, headers: { "next-action": "x" } },
      "a Next.js payload": { body: list, headers: { rsc: "1" } },
      "a query": { body: list, url: "https://gitdiagram.com/mcp?a=1" },
      "a slash": { body: list, url: "https://gitdiagram.com/mcp/" },
      "a GET": { body: "", method: "GET" },
      "a DELETE": { body: list, method: "DELETE" },
    };
    for (const capabilities of [
      { roots: { listChanged: 1 } },
      { sampling: { context: [] } },
      { sampling: { tools: 1 } },
      { elicitation: { url: [] } },
      { elicitation: { form: { applyDefaults: 1 } } },
      { extensions: { a: null } },
      { tasks: { list: 1 } },
    ])
      left[JSON.stringify(capabilities)] = {
        body: rpc("initialize", init({ capabilities })),
      };
    for (const [name, test] of Object.entries(left))
      expect(await edge(test), name).toBeNull();
  });

  // Every message above with one or two parts swapped for something odd.
  // The edge may answer or not; `edge` fails when it answers wrongly.
  it("are never wrong on thousands of damaged messages", async () => {
    let seed = 7;
    const pick = <T>(list: readonly T[]): T => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return list[Math.floor((seed / 2_147_483_648) * list.length)]!;
    };
    const odd = [
      null,
      true,
      0,
      1.5,
      -1,
      "",
      "x",
      "2025-06-18",
      MODERN,
      [],
      [{}],
      {},
      { a: 1 },
      { a: {} },
      { listChanged: 1 },
      { form: 1 },
      { url: [] },
      meta(),
    ];
    const damage = (value: unknown): unknown => {
      if (typeof value !== "object" || value === null || pick([0, 0, 0, 1]))
        return pick(odd);
      const copy = { ...(value as Record<string, unknown>) };
      const key = pick([
        ...Object.keys(copy),
        ...Object.keys(copy),
        "id",
        "_meta",
        "cursor",
        "tasks",
        "elicitation",
        `${P}logLevel`,
      ]);
      if (pick([0, 0, 1])) delete copy[key];
      else copy[key] = damage(copy[key]);
      return copy;
    };
    const versions = [null, ...SUPPORTED_PROTOCOL_VERSIONS, MODERN, "x"];
    const methods = [
      ...LISTS,
      ...NOTIFICATIONS,
      "initialize",
      "server/discover",
      "subscriptions/listen",
    ];
    let answered = 0;
    let left = 0;
    for (let round = 0; round < 12_000; round += 1) {
      const method = pick(methods);
      const version = pick(versions);
      const isModern = version === MODERN;
      const whole = {
        jsonrpc: "2.0",
        ...(method.startsWith("notifications/") ? {} : { id: pick(IDS) }),
        method,
        params:
          method === "initialize"
            ? init({ capabilities: pick(CAPABILITIES) })
            : isModern
              ? {
                  _meta: meta({
                    [`${P}clientCapabilities`]: pick(CAPABILITIES),
                  }),
                }
              : pick([undefined, {}, { _meta: { progressToken: 1 } }]),
      };
      const message = pick([0, 0, 1]) ? damage(damage(whole)) : damage(whole);
      const result = await edge({
        body: JSON.stringify(message),
        headers: {
          "mcp-protocol-version": version,
          "mcp-method": pick([method, method, method, null, "ping"]),
        },
      });
      if (result) answered += 1;
      else left += 1;
    }
    expect(answered).toBeGreaterThan(300);
    expect(left).toBeGreaterThan(300);
  }, 60_000);

  it("carry the server's version and this build's tools", async () => {
    const names = async () => {
      const { body } = (await edge(modern("tools/list")))!;
      const { result } = JSON.parse(body) as {
        result: { tools: Array<{ name: string }> };
      };
      return result.tools.map((tool) => tool.name);
    };
    const { body } = (await edge({ body: rpc("initialize", init()) }))!;
    expect(body).toContain(`"version":"${MCP_SERVER_VERSION}"`);
    expect(await names()).toContain("get_explainer_video");
    const withVideos = recorded;
    try {
      flags.videos = false;
      recorded = await recordEdgeAnswers();
      expect(await names()).toEqual([
        "get_repository_diagram",
        "find_repository_diagrams",
      ]);
    } finally {
      flags.videos = true;
      recorded = withVideos;
    }
  });

  it("are recorded without counting a session", async () => {
    await recordEdgeAnswers();
    expect(upstashEval).not.toHaveBeenCalled();
  });

  it.each(["legacy", "auto"] as const)(
    "serve a real client (%s negotiation)",
    async (mode) => {
      const answeredBy: string[] = [];
      const client = new Client(CLIENT, { versionNegotiation: { mode } });
      await client.connect(
        new StreamableHTTPClientTransport(
          new URL("https://gitdiagram.com/mcp"),
          {
            fetch: async (input, init) => {
              const request = new Request(input, init);
              // fetch() adds the length on the wire.
              if (typeof init?.body === "string")
                request.headers.set(
                  "content-length",
                  String(Buffer.byteLength(init.body)),
                );
              const answer = await recordedMcpAnswer(
                request,
                new URL(request.url),
                recorded,
              );
              answeredBy.push(
                `${request.method} ${answer ? "edge" : "server"}`,
              );
              return answer?.response ?? handleMcpRequest(request);
            },
          },
        ),
      );
      expect((await client.listTools()).tools).toHaveLength(3);
      expect((await client.listResources()).resources).toHaveLength(1);
      if (mode === "legacy") await client.ping();
      expect(client.getServerVersion()).toMatchObject({ name: "gitdiagram" });
      await client.close();
      expect(answeredBy.length).toBeGreaterThan(2);
      expect(answeredBy.filter((by) => by === "POST server")).toEqual([]);
    },
  );
});
