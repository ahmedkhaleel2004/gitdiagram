#!/usr/bin/env bash
# Ships the dashboard on ahmed-vps (vps.ahmedkhaleel.com/gitdiagram/): copies
# workers/admin, the site code it imports (src/features/admin) and the
# Cloudflare cost script it runs from a commit (default origin/main) into
# ~/releases/gitdiagram-admin, installs, runs the tests, then restarts the
# user service gitdiagram-admin.
#
#   workers/admin/deploy.sh [commit]
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
dest="$HOME/releases/gitdiagram-admin"
ref="${1:-origin/main}"
git -C "$repo" fetch -q origin
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
git -C "$repo" archive "$ref" workers/admin src/features/admin src/server/storage/hash-snapshot.ts scripts/cf-usage.mjs | tar -x -C "$tmp"
(cd "$tmp/workers/admin" && bun install --frozen-lockfile --silent && bun test >/dev/null)
mkdir -p "$dest"
rsync -a --delete "$tmp/" "$dest/"
systemctl --user restart gitdiagram-admin
for _ in $(seq 1 20); do
  if curl -sf -o /dev/null http://127.0.0.1:8797/gitdiagram/; then
    echo "live: $(git -C "$repo" rev-parse --short "$ref")"
    exit 0
  fi
  sleep 1
done
echo "the dashboard did not come up: journalctl --user -u gitdiagram-admin" >&2
exit 1
