#!/usr/bin/env bash
set -euo pipefail
umask 077
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$RUNNER_OS-$RUNNER_ARCH" = Linux-X64
test "$(id -u)" -gt 0
test "$(node --version)" = v26.15.0
test "$(pnpm --version)" = 12.29.0
root=$(mktemp -d "$RUNNER_TEMP/rv39.XXXXXXXX")
trap 'rm -rf -- "$root"' EXIT
cp -R .github/rv39 "$root/verifier"
cd "$root"
mkdir empty-home
base=0f99996ed52eac8017dabedb8b5d7e00677a8284
head=0f7e339823480796003dea8969c90e1edf5815da
fork=2d7792d8149d8cdbde4b4585c608678157057e10
git init -q base
git -C base fetch -q --no-tags --depth=64 https://github.com/Takazudo/zudo-patterns.git \
  refs/heads/main:refs/remotes/origin/main refs/pull/109/head:refs/remotes/origin/set39 refs/pull/112/head:refs/remotes/origin/css
test "$(git -C base rev-parse origin/main)" = "$base"
test "$(git -C base rev-parse origin/set39)" = "$head"
test "$(git -C base rev-parse origin/css)" = 56b401f5676acfd512a7712c21404a6840d59d9c
test "$(git -C base rev-parse 'origin/css^{tree}')" = a1fbf7328852c640e09d8237d60dde576650f282
test "$(git -C base diff --name-only origin/main origin/css)" = packages/lab/workbench/styles.css
git -C base show origin/css:packages/lab/workbench/styles.css > candidate.css
git -C base checkout -q --detach "$base"
git -C base worktree add --quiet --detach ../head "$head"
test "$(git -C head merge-base origin/main HEAD)" = "$fork"
tree=$(git -C head rev-parse 'HEAD^{tree}')
test "$tree" = cc381b6cad8cd3055927efd2e2a9a3baf430cc3e
printf '{"base":"%s","head":"%s","mergeBase":"%s","tree":"%s"}\n' "$base" "$head" "$fork" "$tree" > subject.json
cat subject.json
for cmd in Xvfb xvfb-run xauth; do command -v "$cmd" >/dev/null; done
test -x /opt/google/chrome/chrome
version=$(dpkg-query -W -f='${Version}' google-chrome-stable)
version=${version%%-*}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
sha=$(sha256sum /opt/google/chrome/chrome | cut -d' ' -f1)
printf '{"version":"%s","sha256":"%s"}\n' "$version" "$sha" > host.json
cat host.json
printf 'image=%s cpu=%s\n' "$ImageVersion" "$(nproc)"
free -m
df -m .
for d in base head verifier; do
  opts=(--frozen-lockfile)
  if [[ "$d" == verifier ]]; then opts+=(--ignore-scripts); fi
  echo "Installing $d"
  (cd "$d" && env -i PATH="$PATH" HOME="$HOME" CI=true LANG=C.UTF-8 timeout -k 5s 5m pnpm install "${opts[@]}") > "$d.install.log" 2>&1
done
(cd verifier && node guard.test.mjs)
# The stock hosted VM creates one transient, network-isolated service.
# All verifier and project code runs under the unprivileged runner identity.
code=0
sudo -n /usr/bin/systemd-run --quiet --wait --pipe --collect \
  --uid="$(id -u)" --gid="$(id -g)" --working-directory="$root" \
  -p PrivateNetwork=yes -p KillMode=control-group -p RuntimeMaxSec=5400 -p TimeoutStopSec=12s \
  /usr/bin/env -i PATH="$PATH" HOME="$root/empty-home" LANG=C.UTF-8 TZ=UTC \
  CI=true LIBGL_ALWAYS_SOFTWARE=1 /bin/bash verifier/run.sh > isolated.log 2>&1 || code=$?
if [[ -f proof/final-stage.tsv ]]; then
  IFS=$'\t' read -r phase status < proof/final-stage.tsv || true
  case "$phase" in
    preflight|host|lab-base|lab-head|build|servers|server-health|order|browser|manual-review-pending) echo "::notice::RV39 stage $phase" ;;
  esac
fi
if [[ -f proof/widths.json ]]; then
  node verifier/width-report.mjs 2>summary.stderr || exit 1
else
  echo "::notice::RV112 incomplete"
  exit 1
fi
exit "$code"
