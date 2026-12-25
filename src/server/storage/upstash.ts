import { stateRequest, type StateNamespace } from "~/lib/runtime-state";
import { cloudflareContext } from "~/server/cloudflare-context";
import {
  assertLiveStorageAllowedForTests,
  readRequiredEnv,
} from "~/server/storage/config";

const UPSTASH_REQUEST_TIMEOUT_MS = 5_000;

function getBaseUrl() {
  return readRequiredEnv("UPSTASH_REDIS_REST_URL").replace(/\/$/, "");
}

function getHeaders(): HeadersInit {
  return {
    Authorization: `Bearer ${readRequiredEnv("UPSTASH_REDIS_REST_TOKEN")}`,
    "Content-Type": "application/json",
  };
}

async function execute<T>(path: string, body: unknown): Promise<T> {
  assertLiveStorageAllowedForTests("Upstash");

  const timeoutSignal = AbortSignal.timeout(UPSTASH_REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await stateRequest(
      cloudflareContext()?.env.RUNTIME_STATE as StateNamespace | undefined,
      `${getBaseUrl()}${path}`,
      {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify(body),
        signal: timeoutSignal,
      },
    );
  } catch (error) {
    if (timeoutSignal.aborted) {
      throw new Error("Upstash request timed out. Please retry.");
    }
    throw error;
  }

  if (!response.ok) {
    throw new Error(
      `Upstash request failed (${response.status}): ${await response.text()}`,
    );
  }

  const payload = (await response.json()) as { result?: T; error?: string };
  if (payload.error) {
    throw new Error(`Upstash command failed: ${payload.error}`);
  }

  return payload.result as T;
}

export async function upstashCommand<T>(command: unknown[]): Promise<T> {
  return execute<T>("", command);
}

/**
 * Several commands in one request (Upstash's /pipeline endpoint). Not a
 * transaction: each command's result or error comes back in order.
 */
export async function upstashPipeline(
  commands: unknown[][],
): Promise<Array<{ result?: unknown; error?: string }>> {
  assertLiveStorageAllowedForTests("Upstash");
  const response = await stateRequest(
    cloudflareContext()?.env.RUNTIME_STATE as StateNamespace | undefined,
    `${getBaseUrl()}/pipeline`,
    {
      method: "POST",
      headers: getHeaders(),
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(UPSTASH_REQUEST_TIMEOUT_MS),
    },
  );
  if (!response.ok)
    throw new Error(
      `Upstash pipeline failed (${response.status}): ${await response.text()}`,
    );
  return (await response.json()) as Array<{ result?: unknown; error?: string }>;
}

interface EvalParams {
  script: string;
  keys?: string[];
  args?: Array<string | number>;
}

export type UpstashEval = <T>(params: EvalParams) => Promise<T>;

function evalCommand(params: EvalParams): unknown[] {
  const keys = params.keys ?? [];
  const args = params.args ?? [];
  return ["EVAL", params.script, keys.length, ...keys, ...args];
}

export async function upstashEval<T>(params: EvalParams): Promise<T> {
  return execute<T>("", evalCommand(params));
}

/**
 * Scripts that share one trip to the store. Hand `evaluate` to what would
 * otherwise call upstashEval, then `send` once, after everything has asked. Each
 * script settles on its own reply, so one that fails says nothing about the
 * others. When the call itself fails they all reject, and any of them may still
 * have run.
 */
export function createUpstashEvalBatch(): {
  evaluate: UpstashEval;
  send: () => Promise<void>;
} {
  const commands: unknown[][] = [];
  const waiting: Array<{
    resolve: (result: unknown) => void;
    reject: (error: unknown) => void;
  }> = [];
  return {
    evaluate: <T>(params: EvalParams) =>
      new Promise<T>((resolve, reject) => {
        commands.push(evalCommand(params));
        waiting.push({ resolve: (result) => resolve(result as T), reject });
      }),
    send: async () => {
      if (!commands.length) return;
      try {
        const replies = await upstashPipeline(commands);
        waiting.forEach(({ resolve, reject }, index) => {
          const reply = replies[index];
          if (reply && !reply.error) resolve(reply.result);
          else
            reject(
              new Error(
                `Upstash command failed: ${reply?.error ?? "no reply"}`,
              ),
            );
        });
      } catch (error) {
        for (const { reject } of waiting) reject(error);
      }
    },
  };
}

export async function checkUpstashConnection(): Promise<void> {
  // PING is exempt from Upstash's command quota and still succeeds when real
  // application reads and writes are blocked. Probe a regular, read-only command.
  const response = await upstashCommand<number>([
    "EXISTS",
    "gitdiagram:readiness",
  ]);
  if (response !== 0 && response !== 1) {
    throw new Error("Upstash did not return a valid readiness response.");
  }
}
