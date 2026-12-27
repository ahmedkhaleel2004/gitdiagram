// The MCP requests whose answer never changes between two builds, answered by
// the edge Worker (cloudflare/edge-handler.ts) with what the real server
// (src/server/mcp/) said when it was asked at build time
// (src/server/mcp/record-edge-answers.ts): handshakes, pings, notifications
// and lists, which are all but a few hundred of the endpoint's requests a day.
//
// Only a message of exactly the shape its method asks for is taken. Whatever
// is odd in any way (a batch, a cursor, an unknown field, version or header,
// a malformed body) is null here and goes on to the server, as does every
// tool call, so this code never has to know how the server answers it.

/** One recorded answer: the text around the request's id, or no body. */
export interface RecordedMcpAnswer {
  status: number;
  headers: Record<string, string>;
  body: [before: string, after: string] | null;
}

export interface RecordedMcpAnswers {
  /** `"<protocol version> <method>"` to an index in `answers`. */
  index: Record<string, number>;
  answers: RecordedMcpAnswer[];
}

/** The one protocol version whose requests each carry their own handshake. */
export const MODERN_MCP_VERSION = "2026-07-28";

export const MCP_REQUESTS = [
  "initialize",
  "ping",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "prompts/list",
] as const;
export const MODERN_MCP_REQUESTS = [
  "server/discover",
  "ping",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "prompts/list",
  "subscriptions/listen",
] as const;
export const MCP_NOTIFICATIONS = [
  "notifications/initialized",
  "notifications/cancelled",
  "notifications/roots/list_changed",
] as const;

const PREFIX = "io.modelcontextprotocol/";

export const mcpAnswerKey = (version: string | null, method: string) =>
  `${version ?? "none"} ${method}`;

/** Many times the largest message seen; a longer one is the server's. */
const MAX_BODY_BYTES = 8 * 1024;
const MAX_DEPTH = 12;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isObjectOrAbsent = (value: unknown) =>
  value === undefined || isObject(value);
const isStringOrAbsent = (value: unknown) =>
  value === undefined || typeof value === "string";
const isBooleanOrAbsent = (value: unknown) =>
  value === undefined || typeof value === "boolean";
const isRecordOfObjects = (value: unknown) =>
  value === undefined ||
  (isObject(value) && Object.values(value).every(isObject));
const hasOnly = (value: Json, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

function isShallow(value: unknown, depth = MAX_DEPTH): boolean {
  if (typeof value !== "object" || value === null) return true;
  return (
    depth > 0 &&
    Object.values(value).every((inner) => isShallow(inner, depth - 1))
  );
}

function isClientInfo(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.name === "string" &&
    typeof value.version === "string" &&
    isStringOrAbsent(value.title) &&
    isStringOrAbsent(value.description) &&
    isStringOrAbsent(value.websiteUrl) &&
    value.icons === undefined
  );
}

function isCapabilities(value: unknown): boolean {
  if (!isObject(value) || value.tasks !== undefined) return false;
  const { experimental, extensions, sampling, elicitation, roots } = value;
  return (
    isRecordOfObjects(experimental) &&
    isRecordOfObjects(extensions) &&
    (sampling === undefined ||
      (isObject(sampling) &&
        isObjectOrAbsent(sampling.context) &&
        isObjectOrAbsent(sampling.tools))) &&
    (elicitation === undefined ||
      (isObject(elicitation) &&
        isObjectOrAbsent(elicitation.url) &&
        (elicitation.form === undefined ||
          (isObject(elicitation.form) &&
            isBooleanOrAbsent(elicitation.form.applyDefaults))))) &&
    (roots === undefined ||
      (isObject(roots) && isBooleanOrAbsent(roots.listChanged)))
  );
}

/** `_meta` as every version allows it, but for the protocol's own keys. */
function isMeta(value: unknown, ownKeys: readonly string[]): value is Json {
  return (
    isObject(value) &&
    (value.progressToken === undefined || isId(value.progressToken)) &&
    Object.keys(value).every(
      (key) => !key.startsWith(PREFIX) || ownKeys.includes(key),
    )
  );
}

/** The handshake each request of the modern version carries in `_meta`. */
function isModernMeta(value: unknown): boolean {
  return (
    isMeta(value, [
      `${PREFIX}protocolVersion`,
      `${PREFIX}clientInfo`,
      `${PREFIX}clientCapabilities`,
    ]) &&
    value[`${PREFIX}protocolVersion`] === MODERN_MCP_VERSION &&
    (value[`${PREFIX}clientInfo`] === undefined ||
      isClientInfo(value[`${PREFIX}clientInfo`])) &&
    isCapabilities(value[`${PREFIX}clientCapabilities`])
  );
}

function isId(value: unknown): value is string | number {
  return typeof value === "string"
    ? /^[\x20-\x7e]{0,200}$/.test(value)
    : Number.isSafeInteger(value);
}

const includes = (list: readonly string[], value: string) =>
  list.includes(value);

/** What this message is answered with, or null when the server must say. */
function keyFor(
  message: Json,
  version: string | null,
  methodHeader: string | null,
): string | null {
  const { method, params } = message;
  if (
    message.jsonrpc !== "2.0" ||
    typeof method !== "string" ||
    !hasOnly(message, ["jsonrpc", "id", "method", "params"]) ||
    !isObjectOrAbsent(params) ||
    !isShallow(params)
  )
    return null;
  const given = (params ?? {}) as Json;
  const modern = version === MODERN_MCP_VERSION;

  if (includes(MCP_NOTIFICATIONS, method)) {
    if ("id" in message) return null;
    if (modern && methodHeader !== null && methodHeader !== method) return null;
    if (
      given._meta !== undefined &&
      !isMeta(given._meta, []) &&
      !(modern && isModernMeta(given._meta))
    )
      return null;
    return mcpAnswerKey(version, method);
  }

  if (!isId(message.id)) return null;
  if (modern)
    return includes(MODERN_MCP_REQUESTS, method) &&
      methodHeader === method &&
      isModernMeta(given._meta) &&
      hasOnly(
        given,
        method === "subscriptions/listen"
          ? ["_meta", "notifications"]
          : ["_meta"],
      )
      ? mcpAnswerKey(version, method)
      : null;
  if (
    !includes(MCP_REQUESTS, method) ||
    (given._meta !== undefined && !isMeta(given._meta, []))
  )
    return null;
  if (method !== "initialize")
    return hasOnly(given, ["_meta"]) ? mcpAnswerKey(version, method) : null;
  // The version it asks for decides the answer, not the header's.
  return typeof given.protocolVersion === "string" &&
    given.protocolVersion !== MODERN_MCP_VERSION &&
    isCapabilities(given.capabilities) &&
    isClientInfo(given.clientInfo) &&
    hasOnly(given, ["protocolVersion", "capabilities", "clientInfo", "_meta"])
    ? mcpAnswerKey(given.protocolVersion, method)
    : null;
}

/** Whether a request may be one of these, from its address and headers. */
function mayBeRecorded(request: Request, url: URL): boolean {
  const { headers } = request;
  const length = headers.get("content-length") ?? "";
  const accept = headers.get("accept") ?? "";
  return (
    request.method === "POST" &&
    url.pathname === "/mcp" &&
    url.search === "" &&
    /^\d{1,6}$/.test(length) &&
    Number(length) <= MAX_BODY_BYTES &&
    /^application\/json(?:; ?charset=utf-8)?$/i.test(
      headers.get("content-type") ?? "",
    ) &&
    accept.includes("application/json") &&
    accept.includes("text/event-stream") &&
    !headers.has("content-encoding") &&
    !headers.has("mcp-name") &&
    // Next.js reads these two on any route.
    !headers.has("next-action") &&
    !headers.has("rsc")
  );
}

/**
 * The server's answer to an MCP request, when it is one of the recorded ones.
 * `request`'s own body is left unread, so on null (or to send it on anyway)
 * it can be passed along as it came. `handshake`: it starts a session, which
 * the server counts.
 */
export async function recordedMcpAnswer(
  request: Request,
  url: URL,
  recorded: RecordedMcpAnswers,
): Promise<{ response: Response; handshake: boolean } | null> {
  if (!mayBeRecorded(request, url)) return null;
  let message: unknown;
  try {
    message = JSON.parse(await request.clone().text());
  } catch {
    // Not JSON, or the caller hung up: the server's to answer.
    return null;
  }
  if (!isObject(message)) return null;
  const version = request.headers.get("mcp-protocol-version");
  // A version the server would refuse has no recorded ping.
  if (!Object.hasOwn(recorded.index, mcpAnswerKey(version, "ping")))
    return null;
  const key = keyFor(message, version, request.headers.get("mcp-method"));
  if (key === null || !Object.hasOwn(recorded.index, key)) return null;
  const answer = recorded.answers[recorded.index[key]!]!;
  return {
    response: new Response(
      answer.body && answer.body.join(JSON.stringify(message.id)),
      { status: answer.status, headers: answer.headers },
    ),
    handshake:
      message.method === "initialize" || message.method === "server/discover",
  };
}
