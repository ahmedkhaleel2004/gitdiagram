#!/usr/bin/env bash
# The dependency audit the gate and CI run. Each ignored advisory below has no
# fix this repo can take yet, and only reaches build, lint or test tooling.
#
# GHSA-vfj7-8cjw-p6xm (braces <=3.0.3, stack exhaustion on deeply nested
# patterns) has no patched release yet, so an override cannot fix it. braces
# only arrives through eslint-config-next's fast-glob (lint tooling, our own
# globs). Remove this ignore once braces ships a fix.
# GHSA-5j98-mcp5-4vw2 (glob 10.2-10.4) is in glob's command-line tool
# (-c/--cmd), which nothing here runs: glob 10.3.3 is pinned exactly by
# @node-minify/core, a build-time dependency of OpenNext, and Bun only
# supports top-level overrides. Remove once node-minify moves past it.
# GHSA-g3hv-75wg-m249 (minimatch <11.0.1, slow on crafted patterns) and
# GHSA-3g3m-2fjr-6pw4 (glob <=14.0.1, AbortSignal ignored) only reach lint
# tooling and OpenNext's build step, which match our own fixed patterns and
# pass no abort signal. The fixes are new majors that @eslint/config-array
# (^10) and @opennextjs/cloudflare (^13) do not accept yet, and a top-level
# override would force them on every copy. Remove once those packages move.
# GHSA-fc5q-39xc-vjpf (picomatch <=4.0.7, slow on repeated extglobs) has no
# patched release yet. picomatch only arrives through vite, vitest, knip and
# micromatch (build and test tooling), matching our own fixed patterns.
# Remove once picomatch ships a fix.
set -euo pipefail
cd "$(dirname "$0")/.."
exec bun audit \
  --ignore=GHSA-vfj7-8cjw-p6xm \
  --ignore=GHSA-5j98-mcp5-4vw2 \
  --ignore=GHSA-g3hv-75wg-m249 \
  --ignore=GHSA-3g3m-2fjr-6pw4 \
  --ignore=GHSA-fc5q-39xc-vjpf
