#!/usr/bin/env bash
# The dependency audit the gate and CI run. Every advisory counts: ignore one
# (--ignore=<GHSA id>) only when it has no fix this repo can take and reaches
# only build, lint or test tooling, and say so here.
set -euo pipefail
cd "$(dirname "$0")/.."
exec bun audit
