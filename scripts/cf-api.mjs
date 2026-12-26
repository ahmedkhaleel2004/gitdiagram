// What the Cloudflare scripts share: the account, the API token and calls to
// the API and to wrangler.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ACCOUNT = "8a4f309f2639721dc9f4f0d1790fd6d5";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The API token from the environment or the token file, or "". */
function savedToken() {
  const file = join(homedir(), ".config/gitdiagram/cloudflare-api-token");
  return (
    process.env.CLOUDFLARE_API_TOKEN ??
    (existsSync(file) ? readFileSync(file, "utf8").trim() : "")
  );
}

/** The API token, for a script that cannot work without one. */
export function cloudflareToken() {
  const token = savedToken();
  if (!token) throw new Error("CLOUDFLARE_API_TOKEN is not set");
  return token;
}

export async function cfApi(method, path, body) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: {
      authorization: `Bearer ${cloudflareToken()}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const answer = await response.json();
  if (!answer.success)
    throw new Error(`${method} ${path}: ${JSON.stringify(answer.errors)}`);
  return answer.result;
}

/** wrangler's environment; without a token it uses its stored login. */
export function wranglerEnv(token = savedToken()) {
  return {
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    ...(token
      ? {
          CLOUDFLARE_API_TOKEN: token,
          // See scripts/cf-deploy.sh: a stored login must not shadow the token.
          XDG_CONFIG_HOME: mkdtempSync(join(tmpdir(), "wrangler-")),
        }
      : {}),
  };
}

/** Runs a command in the checkout and stops the script if it fails. */
export function run(command, args, env = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
