#!/usr/bin/env bash
# Deploys the translation service to Cloud Run and checks that it runs the aas2cd version of the
# Dockerfile. Assumes the gcloud CLI is logged in (gcloud auth login).
#
#   scripts/deploy.sh
#
# Defaults, each can be overridden by an environment variable of the same name:
#   PROJECT          aas2cd-web
#   REGION           europe-west1
#   SERVICE          aas2cd-web
#   ALLOWED_ORIGINS  https://awortmann.github.io
set -euo pipefail
cd "$(dirname "$0")/.."

export CLOUDSDK_CORE_PROJECT="${PROJECT:-aas2cd-web}"
export REGION="${REGION:-europe-west1}"
export SERVICE="${SERVICE:-aas2cd-web}"
export ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-https://awortmann.github.io}"

VERSION="$(sed -n 's/^ARG AAS2CD_VERSION=//p' Dockerfile)"
echo "Deploying ${SERVICE} with aas2cd ${VERSION} to ${CLOUDSDK_CORE_PROJECT} (${REGION}) ..."

# the last line of deploy-cloudrun.sh is the service URL
URL="$(scripts/deploy-cloudrun.sh | tail -n 1)"
echo "Service: ${URL}"

# the first request after the deployment may hit a cold start
for attempt in 1 2 3 4 5; do
  if HEALTH="$(curl -fsS --max-time 60 "${URL}/api/health")"; then
    break
  fi
  echo "Health check failed (attempt ${attempt}), retrying ..."
  sleep 5
done
echo "Health: ${HEALTH:-none}"

if [[ "${HEALTH:-}" == *"\"aas2cd\":\"${VERSION}\""* ]]; then
  echo "OK: the service runs aas2cd ${VERSION}."
else
  echo "ERROR: expected aas2cd ${VERSION}." >&2
  exit 1
fi
