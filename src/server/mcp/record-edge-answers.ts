import "server-only";

import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/server";

import {
  MCP_NOTIFICATIONS,
  MCP_REQUESTS,
  MODERN_MCP_REQUESTS,
  MODERN_MCP_VERSION,
  mcpAnswerKey,
  type RecordedMcpAnswer,
  type RecordedMcpAnswers,
} from "~/lib/mcp-edge";
import { serveMcp } from "./handler";

// Asks the real MCP server for each answer the edge Worker gives itself
// (src/lib/mcp-edge.ts). Run by every Cloudflare build
// (scripts/mcp-edge-answers.ts), so the two always say the same.

const ID = "gitdiagram-recorded-id";
/** What Next.js and OpenNext put on the route's answers on the way out. */
const ADDED_HEADERS = {
  vary: "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch",
  "x-opennext": "1",
};
const NOT_FOUND_CACHE_CONTROL =
  "private, no-cache, no-store, max-age=0, must-revalidate";
const CLIENT = { name: "gitdiagram-build", version: "1" };

async function ask(
  version: string | null,
  method: string,
): Promise<RecordedMcpAnswer> {
  const notification = method.startsWith("notifications/");
  const modern = version === MODERN_MCP_VERSION;
  const params =
    method === "initialize"
      ? { protocolVersion: version, capabilities: {}, clientInfo: CLIENT }
      : modern && !notification
        ? {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": version,
              "io.modelcontextprotocol/clientInfo": CLIENT,
              "io.modelcontextprotocol/clientCapabilities": {},
            },
            ...(method === "subscriptions/listen"
              ? { notifications: { toolsListChanged: true } }
              : {}),
          }
        : undefined;
  const response = await serveMcp(
    new Request("https://gitdiagram.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(version ? { "mcp-protocol-version": version } : {}),
        ...(modern ? { "mcp-method": method } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        ...(notification ? {} : { id: ID }),
        method,
        ...(params ? { params } : {}),
      }),
    }),
    null,
  );
  const text = await response.text();
  const parts = text.split(JSON.stringify(ID));
  if (notification ? text !== "" : parts.length !== 2)
    throw new Error(
      `The MCP server's answer to ${method} (${version}) cannot be recorded: ${response.status} ${text.slice(0, 200)}`,
    );
  return {
    status: response.status,
    headers: {
      ...Object.fromEntries(response.headers),
      ...ADDED_HEADERS,
      ...(response.status === 404
        ? { "cache-control": NOT_FOUND_CACHE_CONTROL }
        : {}),
    },
    body: notification ? null : [parts[0]!, parts[1]!],
  };
}

export async function recordEdgeAnswers(): Promise<RecordedMcpAnswers> {
  const answers: RecordedMcpAnswer[] = [];
  const index: Record<string, number> = {};
  const seen = new Map<string, number>();
  const record = async (version: string | null, method: string) => {
    const answer = await ask(version, method);
    const same = JSON.stringify(answer);
    if (!seen.has(same)) seen.set(same, answers.push(answer) - 1);
    index[mcpAnswerKey(version, method)] = seen.get(same)!;
  };
  for (const version of [null, ...SUPPORTED_PROTOCOL_VERSIONS])
    for (const method of [...MCP_REQUESTS, ...MCP_NOTIFICATIONS])
      if (version || method !== "initialize") await record(version, method);
  for (const method of [...MODERN_MCP_REQUESTS, ...MCP_NOTIFICATIONS])
    await record(MODERN_MCP_VERSION, method);
  return { index, answers };
}
