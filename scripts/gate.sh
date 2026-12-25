#!/usr/bin/env bash
# The gate: everything CI checks, run side by side (about 35 s instead of a
# minute and a half one after another). Run it before every push to main.
#
#   bun run gate           every check, the two Workers' included
#   bun run gate test lint only the named checks (names below)
#
# Each check writes its own log; a failing one is printed whole, the rest as
# one line each. The exit status is non-zero when any check failed.
set -uo pipefail
cd "$(dirname "$0")/.."

# A slow machine can hand the whole gate to a faster one: a `gate-runner` on the
# PATH runs it there and returns its output and exit code. GATE_HERE=1 skips it.
if [[ -z "${GATE_HERE:-}" ]] && command -v gate-runner >/dev/null; then
  export GATE_HERE=1
  exec gate-runner bash scripts/gate.sh "$@"
fi

# Run together first. The type check waits for the build, which writes the
# route types (.next/types) and next-env.d.ts it reads; the two size checks
# read the build's output.
first=(lint format knip audit test build presence render admin state browse-search)
after_build=(typecheck tracing perf fonts)

is_wanted() {
  local name
  for name in "${wanted[@]}"; do [[ "$name" == "$1" ]] && return 0; done
  return 1
}

command_for() {
  case "$1" in
    lint) echo "bun run lint" ;;
    format) echo "bun run format:check" ;;
    knip) echo "bun run knip" ;;
    audit) echo "bun run audit" ;;
    test) echo "bun run test" ;;
    # Next's own type check runs the older TypeScript, single-threaded. The
    # typecheck below reads the same files right after, route types included,
    # so the build skips its own (as scripts/cf-build.sh does) unless it runs
    # without that one.
    build)
      if is_wanted typecheck; then echo "NEXT_SKIP_TYPECHECK=1 bun run build"; else echo "bun run build"; fi
      ;;
    typecheck) echo "bun run typecheck" ;;
    tracing) echo "bun run check:video-tracing" ;;
    perf) echo "bun run perf:budget" ;;
    fonts) echo "bun run check:diagram-fonts" ;;
    # The Workers have their own lockfiles; the install is a no-op once done.
    presence | render | admin | state | browse-search)
      echo "cd workers/$1 && bun install --frozen-lockfile --silent && bun run typecheck && if grep -q '\"test\"' package.json; then bun run test; fi"
      ;;
    *) return 1 ;;
  esac
}

wanted=("$@")
if ((${#wanted[@]} == 0)); then
  wanted=("${first[@]}" "${after_build[@]}")
fi
for name in "${wanted[@]}"; do
  command_for "$name" >/dev/null || {
    echo "Unknown check: $name (one of: ${first[*]} ${after_build[*]})" >&2
    exit 2
  }
done
logs="$(mktemp -d)"
start=$SECONDS
failed=()

run_group() {
  local name pids=() names=()
  for name in "$@"; do
    is_wanted "$name" || continue
    (
      began=$SECONDS
      bash -c "$(command_for "$name")" >"$logs/$name.log" 2>&1
      status=$?
      echo "$status $((SECONDS - began))" >"$logs/$name.status"
    ) &
    pids+=($!)
    names+=("$name")
  done
  local i
  for i in "${!pids[@]}"; do
    wait "${pids[$i]}"
    name="${names[$i]}"
    read -r status took <"$logs/$name.status"
    if ((status == 0)); then
      printf '  ok    %-10s %3ss\n' "$name" "$took"
    else
      printf '  FAIL  %-10s %3ss\n' "$name" "$took"
      failed+=("$name")
    fi
  done
}

run_group "${first[@]}"
run_group "${after_build[@]}"

for name in "${failed[@]}"; do
  printf '\n===== %s: %s\n' "$name" "$(command_for "$name")"
  cat "$logs/$name.log"
done
if ((${#failed[@]})); then
  printf '\nGATE FAILED (%s) in %ss. Logs: %s\n' "${failed[*]}" "$((SECONDS - start))" "$logs"
  exit 1
fi
printf 'GATE OK in %ss\n' "$((SECONDS - start))"
rm -rf "$logs"
