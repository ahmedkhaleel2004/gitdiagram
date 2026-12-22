import "server-only";
import { createSign } from "node:crypto";
import { upstashCommand } from "~/server/storage/upstash";
import { logEvent } from "~/server/log";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const MODEL = "gemini-3.8-flash-tts";
const BUDGET_KEY = "video:v1:vertex-voice";
const MICROS = 1_000_000;
// A normal take costs a few cents. Reserve a dollar before each attempt,
// including retries. If a request is lost, keep its reservation.
const HOLD = MICROS;

export class VoiceUnavailableError extends Error {}

export function voiceExpiry(): number {
  const date = process.env.VIDEO_VOICE_END_UTC?.trim();
  return date ? Date.parse(date) || 0 : Infinity;
}

function limit() {
  const usd = process.env.VIDEO_VOICE_BUDGET_USD?.trim();
  if (!usd) return null;
  const micros = Math.floor(Number(usd) * MICROS);
  return Number.isSafeInteger(micros) && micros > 0 ? micros : 0;
}

export async function voiceCreditUsd(): Promise<number | null> {
  const cap = limit();
  if (Date.now() >= voiceExpiry()) return 0;
  if (cap === null) return null;
  const used = Number(await upstashCommand(["HGET", BUDGET_KEY, "micros"]));
  if (!Number.isSafeInteger(used) || used < 0)
    throw new Error("Invalid voice usage.");
  return Math.max(0, cap - used) / MICROS;
}

async function adjust(micros: number) {
  const n = await upstashCommand<number>([
    "HINCRBY",
    BUDGET_KEY,
    "micros",
    micros,
  ]);
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error("Voice budget unavailable.");
  return n;
}

export async function reserveVoice() {
  if (Date.now() >= voiceExpiry())
    throw new VoiceUnavailableError("The voice grant expired.");
  const cap = limit();
  if (cap !== null && (await adjust(HOLD)) > cap) {
    await adjust(-HOLD);
    throw new VoiceUnavailableError("The voice budget is used up.");
  }
  return async (costUsd: number) => {
    if (cap === null) return;
    // A lost reply might already have applied the debit. Never retry it.
    await adjust(Math.ceil(costUsd * MICROS) - HOLD).catch(() => {
      logEvent("warn", "video.voice.accounting_failed", {});
    });
  };
}

/** Service account with only aiplatform.endpoints.predict. The token is
 * short lived and never crosses from a render container to a visitor. */
export async function voiceConnection(signal?: AbortSignal) {
  let key: {
    client_email: string;
    private_key: string;
    project_id: string;
  };
  try {
    key = JSON.parse(
      process.env.VIDEO_VERTEX_CREDENTIALS || "{}",
    ) as typeof key;
  } catch {
    // JSON parser errors can include pieces of the credential.
    throw new VoiceUnavailableError("Invalid Vertex voice credentials.");
  }
  if (
    !key?.client_email ||
    !key.private_key ||
    !/^[a-z][a-z0-9-]+$/.test(key.project_id ?? "")
  )
    throw new VoiceUnavailableError("Missing Vertex voice credentials.");
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({
      iss: key.client_email,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: TOKEN_URL,
      iat: now,
      exp: now + 600,
    });
  const signature = createSign("RSA-SHA256")
    .update(unsigned)
    .sign(key.private_key, "base64url");
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: unsigned + "." + signature,
    }),
  });
  if (!response.ok)
    throw new VoiceUnavailableError("Google voice authentication failed.");
  const { access_token: token } = (await response.json()) as {
    access_token?: string;
  };
  if (!token) throw new VoiceUnavailableError("Google voice token missing.");
  const base =
    process.env.VIDEO_VOICE_API_BASE?.trim() ||
    "https://aiplatform.googleapis.com";
  return {
    token,
    url:
      base +
      "/v1/projects/" +
      key.project_id +
      "/locations/global/publishers/google/models/" +
      MODEL +
      ":generateContent",
  };
}

export function voiceResult(body: unknown, at: number) {
  const data = body as {
    candidates?: {
      finishReason?: string;
      content?: {
        parts?: { inlineData?: { data?: string; mimeType?: string } }[];
      };
    }[];
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
    };
  };
  const candidate = data.candidates?.[0];
  const inline = candidate?.content?.parts?.[0]?.inlineData;
  if (candidate?.finishReason && candidate.finishReason !== "STOP")
    throw new Error("Incomplete Google voice response.");
  const mime =
    inline?.mimeType?.toLowerCase().replaceAll(" ", "").split(";") ?? [];
  if (
    mime[0] !== "audio/l16" ||
    !mime.includes("rate=24000") ||
    !mime.includes("channels=1")
  )
    throw new Error("Unexpected Google voice format.");
  const pcm = Buffer.from(inline?.data ?? "", "base64");
  if (!pcm.length || pcm.length % 2)
    throw new Error("The voice returned no audio.");
  const input = data.usageMetadata?.promptTokenCount;
  const output = data.usageMetadata?.candidatesTokenCount;
  if (
    typeof input !== "number" ||
    !Number.isSafeInteger(input) ||
    input < 0 ||
    typeof output !== "number" ||
    !Number.isSafeInteger(output) ||
    output <= 0
  )
    throw new Error("Google voice usage missing.");
  // Gemini 3.8 Flash TTS launch pricing ends on December 31, 2026.
  const price = at < Date.UTC(2027, 0, 1) ? 0.5 : 1;
  return { pcm, costUsd: (price * (input + 18 * output)) / MICROS };
}
