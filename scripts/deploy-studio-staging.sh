#!/usr/bin/env bash
set -euo pipefail

project="${1:-}"
site="${2:-}"
if [[ ! "$project" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ || ! "$site" =~ ^[a-z0-9][a-z0-9-]+$ ]]; then
  printf 'Usage: bash scripts/deploy-studio-staging.sh STAGING_PROJECT_ID STAGING_SITE_ID\n' >&2
  exit 2
fi

cd "$(dirname "$0")/.."
production="$(jq -er '.projects.default' .firebaserc)"
if [[ "$project" == "$production" || "$site" == "$production" || "$project" == demo-* ]] \
  || jq -e --arg project "$project" '.projects | has($project)' .firebaserc >/dev/null; then
  printf 'Choose the separate staging Firebase project and site.\n' >&2
  exit 2
fi
if [[ -n "${FIRESTORE_EMULATOR_HOST:-}${FIREBASE_AUTH_EMULATOR_HOST:-}${FIREBASE_STORAGE_EMULATOR_HOST:-}" ]]; then
  printf 'Clear emulator host variables before deploying staging.\n' >&2
  exit 2
fi

firebase=("./node_modules/.bin/firebase")
if [[ ! -x "${firebase[0]}" || ! -d functions/node_modules ]]; then
  printf 'Install the pinned repository and Functions dependencies before deploying.\n' >&2
  exit 2
fi

# Confirm the named Hosting site belongs to the selected project before making any deployment.
"${firebase[@]}" hosting:sites:list --project "$project" --non-interactive --json \
  | jq -e --arg site "$site" '.result.sites | any(.name | split("/") | last == $site)' >/dev/null

# Keep the temporary configuration beside firebase.json so relative source paths are preserved.
config="$(mktemp "$PWD/.firebase-staging.XXXXXX")"
trap 'rm -f "$config"' EXIT
jq --arg site "$site" '.hosting.site = $site' firebase.json > "$config"

# Scope the deployment to the Studio and its public readers. Visitor mail and third-party sync
# use their own setup and approval because they can contact church inboxes or connected systems.
"${firebase[@]}" deploy --project "$project" --config "$config" --non-interactive \
  --only firestore:rules,firestore:indexes,storage,functions:studioApi,functions:processStudio,functions:sermonShare,functions:latestMessage,functions:listGroupEvents
"${firebase[@]}" deploy --project "$project" --config "$config" --non-interactive --only hosting
bash scripts/verify-hosting.sh "https://$site.web.app" "$project"
