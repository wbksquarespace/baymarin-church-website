#!/usr/bin/env bash
set -euo pipefail

base="${1%/}"
project="$2"
public="BayMarin_Firebase_Master_V36/public"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
revision="$(git rev-parse --short HEAD)"

check_file() {
  local route="$1"
  local file="$2"
  curl --fail --silent --show-error --retry 5 --retry-all-errors --compressed \
    "$base$route?verification=$revision" --output "$scratch/response"
  if ! cmp -s "$public/$file" "$scratch/response"; then
    printf 'Hosting content for %s differs from %s at %s\n' "$route" "$file" "$revision" >&2
    return 1
  fi
}

check_file / index.html
check_file /directions index.html
check_file /messages index.html
check_file /admin studio/index.html
check_file /updates studio/index.html
check_file /studio/studio.js studio/studio.js
check_file /studio/studio.css studio/studio.css
check_file /assets/baymarin-messages-catalog.json assets/baymarin-messages-catalog.json

curl --fail --silent --show-error --retry 5 --retry-all-errors "$base/__/firebase/init.json" \
  | jq -e --arg project "$project" '.projectId == $project and (.authDomain | type == "string")' >/dev/null
curl --fail --silent --show-error --retry 5 --retry-all-errors "$base/api/studio/public" \
  | jq -e '.items | type == "array"' >/dev/null
test "$(curl --silent --show-error --output "$scratch/response" --write-out '%{http_code}' "$base/api/studio/profile")" = 401
jq -e '.message | type == "string"' "$scratch/response" >/dev/null
printf 'Firebase Hosting and Studio checks passed for %s at %s\n' "$base" "$revision"
