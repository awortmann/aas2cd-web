#!/usr/bin/env bash
# Builds the container with Cloud Build and deploys it to Cloud Run. Needs the gcloud CLI,
# logged in (gcloud auth login) with a project selected (gcloud config set project <id>).
#
#   ALLOWED_ORIGINS=https://<user>.github.io scripts/deploy-cloudrun.sh
#
# --no-invoker-iam-check makes the service public without an IAM binding for allUsers, which
# the default policy of new organizations (domain-restricted sharing) refuses.
# WEB_ROOT makes the service also serve the web page itself, under the service URL.
set -euo pipefail
cd "$(dirname "$0")/.."

SERVICE="${SERVICE:-aas2cd-web}"
REGION="${REGION:-europe-west1}"
ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-*}"

gcloud run deploy "$SERVICE" \
  --source . \
  --region "$REGION" \
  --no-invoker-iam-check \
  --memory 1Gi \
  --cpu 1 \
  --cpu-boost \
  --concurrency 4 \
  --min-instances 0 \
  --max-instances 2 \
  --timeout 120 \
  --set-env-vars "^@^ALLOWED_ORIGINS=${ALLOWED_ORIGINS}@MAX_UPLOAD_MB=20@THREADS=4@WEB_ROOT=/app/web"

gcloud run services describe "$SERVICE" --region "$REGION" --format 'value(status.url)'
