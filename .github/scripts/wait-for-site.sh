#!/usr/bin/env bash
# Waits until a published viewer answers with the given label, so the old version does not count.
#
#   wait-for-site.sh <url> <label>
set -euo pipefail

url=$1
label=$2
attempts=${ATTEMPTS:-40}

# A new address can fail for some minutes, until its certificate exists.
for ((attempt = 1; attempt <= attempts; attempt++)); do
  page=$(curl -sS --max-time 20 -w '\nHTTP %{http_code}' "$url" 2>&1) || true
  if [[ $page == *"data-site=\"$label\""* && $page == *$'\nHTTP 200' ]]; then
    echo "$url shows $label"
    exit 0
  fi
  echo "Attempt $attempt of $attempts: ${page##*$'\n'}"
  sleep "${PAUSE:-15}"
done
echo "::error::$url does not show $label. A redirect (HTTP 302) means that a login protects it."
exit 1
