#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
V=$PWD
cd ..
B=0f99996ed52eac8017dabedb8b5d7e00677a8284
M=2d7792d8149d8cdbde4b4585c608678157057e10
H=0f7e339823480796003dea8969c90e1edf5815da
T=cc381b6cad8cd3055927efd2e2a9a3baf430cc3e
test ! -e proof
mkdir proof
stage=preflight
pids=()
active=
finish() {
  code=$?
  trap - EXIT
  trap '' INT TERM
  set +e
  if [[ -n "$active" ]]; then
    kill -TERM -- "-$active" 2>/dev/null || kill -TERM "$active" 2>/dev/null
    sleep 1
    kill -KILL -- "-$active" 2>/dev/null
    wait "$active" 2>/dev/null
  fi
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null; done
  printf '%s\t%s\n' "$stage" "$code" > proof/final-stage.tsv
  printf '%s\n' "$code" > proof/exit-code
  (cd proof && find . -type f ! -name hashes -print0 | sort -z | xargs -0 sha256sum > hashes) || exit 1
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
phase(){
  stage=$1
  local dir=$2 limit=$3 rc=0
  shift 3
  printf '%s\n' "$stage" >> proof/stages
  # Explicit stdin preserves the scripts fed through redirection in background jobs.
  (cd "$dir" && exec timeout -k 5s "$limit" "$@") <&0 &
  active=$!
  wait "$active" || rc=$?
  if ((rc!=0)); then
    kill -KILL -- "-$active" 2>/dev/null || true
  fi
  active=
  return "$rc"
}
test "$(id -u)" != 0
test "$(ls -1 /sys/class/net)" = lo
test "$HOME" = "$PWD/empty-home"
test -d "$HOME"
test -z "$(ls -A "$HOME")"
test ! -e slugs
test -f subject.json
test -f "$V/pnpm-lock.yaml"
test "$(node --version)" = v26.15.0
test "$(pnpm --version)" = 12.29.0
test "$(git -C base rev-parse HEAD)" = "$B"
test "$(git -C base rev-parse 'HEAD^{tree}')" = 716839fa21a155b3d2d441a51d0da4ab745d075c
test "$(git -C head rev-parse HEAD)" = "$H"
test "$(git -C head rev-parse 'HEAD^{tree}')" = "$T"
test "$(git -C head merge-base origin/main HEAD)" = "$M"
test "$(git -C head diff --name-only "$M" origin/main)" = pnpm-workspace.yaml
for d in head base; do
  test "$(git -C "$d" rev-parse origin/main)" = "$B"
  test -z "$(git -C "$d" status --porcelain)"
  test ! -e "$d/.pattern-lab"
done
(cd "$V" && sha256sum -c SHA256SUMS)
phase host . 30s node "$V/preflight.mjs"
cp "$V/slugs" slugs
mkdir proof/web
phase lab-base base 15m pnpm lab:build --label "$B"
phase lab-head head 15m pnpm lab:build --label "$H"
phase build head 20m pnpm build
stage=servers
for spec in base:4174 head:4173; do
  python3 -I -B -m http.server "${spec#*:}" --bind 127.0.0.1 --directory "${spec%:*}/.pattern-lab/site" >/dev/null 2>&1 &
  pids+=("$!")
done
mapfile -t ids < slugs
test "${#ids[@]}" = 50
stage=server-health
for pid in "${pids[@]}"; do kill -0 "$pid"; done
phase order head 3m node --input-type=module < "$V/order.mjs"
phase browser . 45m xvfb-run -a -s "-screen 0 1920x1080x24 -nolisten tcp" node "$V/browser.mjs"
stage=manual-review-pending
