#!/usr/bin/env bash
# Builds the site for Cloudflare Workers (OpenNext) into .open-next/.
#
# NEXT_PUBLIC_* values, INDEXNOW_KEY and NEXT_PUBLIC_PRESENCE_URL are compiled
# in at build time, so the production environment must be present: in CI it
# comes from the job's env, locally from CF_ENV_FILE (see
# scripts/cf-secrets.mjs).
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -z "${CI:-}" || -n "${CF_ENV_FILE:-}" ]]; then
  eval "$(node scripts/cf-secrets.mjs --shell)"
fi

# Nothing Vercel injects may leak into a Cloudflare build: the app would
# believe it runs on Vercel.
while IFS= read -r name; do
  unset "$name"
done < <(env | grep -oE '^(VERCEL[A-Z0-9_]*|TURBO_[A-Z0-9_]*|NX_DAEMON)' || true)

# Next's own type check runs the older TypeScript, single-threaded, inside the
# build; the repo's TypeScript (the CI gate) checks the same files, the route
# types the build generates included, in a third of the time.
NEXT_SKIP_TYPECHECK=1 bunx opennextjs-cloudflare build "$@"
bun run typecheck

# OpenNext copies the working tree's .env files into the bundle as fallback
# values. Runtime configuration comes only from the Worker's own secrets and
# vars, so a developer's local .env must never ship.
printf 'export const production = {};\nexport const development = {};\nexport const test = {};\n' \
  > .open-next/cloudflare/next-env.mjs
find .open-next -name '.env*' -type f -delete

# Half the memory for the server's own script (17 MB in every isolate).
node scripts/cf-plain-script.mjs

# What keeps a new isolate quick to start is still in place.
node scripts/cf-check-server.mjs

# Pictures (next/og) read their fonts from the filesystem on Node; a Worker
# has none, so they ship as static assets: public/og-fonts, which OpenNext
# has copied to assets/og-fonts (src/server/og/e6.tsx).
test -f .open-next/assets/og-fonts/Archivo-Regular.ttf

# The server Worker (wrangler.server.jsonc) reads those fonts through its own
# ASSETS binding; everything else under assets/ is served by the front.
mkdir -p .open-next/server-assets/og-fonts
cp .open-next/assets/og-fonts/* .open-next/server-assets/og-fonts/

# next.config.js headers() for the files Workers Assets serves by itself.
node scripts/cf-asset-headers.mjs

# What this build's MCP server answers to handshakes and lists, for the edge
# Worker to give without asking it (src/lib/mcp-edge.ts).
node scripts/mcp-edge-answers.mjs
