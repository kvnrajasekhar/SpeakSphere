#!/usr/bin/env bash
set -euo pipefail
# Deploy only an exact reviewed commit to a no-traffic backend revision.
required=(RELEASE_SHA GCP_PROJECT_ID GCP_REGION CLOUD_RUN_SERVICE_NAME CLOUD_RUN_SERVICE_ACCOUNT
  CLOUD_SQL_INSTANCE CLOUD_RUN_ORIGIN GOOGLE_CLIENT_ID GEMINI_LIVE_MODEL
  DATABASE_URL_SECRET GEMINI_API_KEY_SECRET DASHBOARD_SESSION_SECRET_NAME GCS_BUCKET_NAME)
for name in "${required[@]}"; do
  if [[ -z "${!name:-}" ]]; then echo "Required deployment setting is missing: ${name}" >&2; exit 2; fi
done
command -v gcloud >/dev/null
[[ "$(git rev-parse HEAD)" == "${RELEASE_SHA}" ]] || { echo 'HEAD does not match RELEASE_SHA' >&2; exit 2; }
[[ -z "$(git status --porcelain)" ]] || { echo 'Refusing to deploy a dirty checkout' >&2; exit 2; }
# Resources must already exist; no provisioning, IAM changes, or traffic cutover.
gcloud sql instances describe "${CLOUD_SQL_INSTANCE##*:}" --project "${GCP_PROJECT_ID}" >/dev/null
for secret in "${DATABASE_URL_SECRET}" "${GEMINI_API_KEY_SECRET}" "${DASHBOARD_SESSION_SECRET_NAME}"; do
  gcloud secrets describe "${secret}" --project "${GCP_PROJECT_ID}" >/dev/null
done
gcloud run deploy "${CLOUD_RUN_SERVICE_NAME}" --project "${GCP_PROJECT_ID}" --region "${GCP_REGION}" \
  --source . --service-account "${CLOUD_RUN_SERVICE_ACCOUNT}" --add-cloudsql-instances "${CLOUD_SQL_INSTANCE}" \
  --allow-unauthenticated --no-traffic --tag "release-${RELEASE_SHA:0:8}" --timeout=3600 --min-instances=0 \
  --set-env-vars "DATABASE_BACKEND=postgres,ENVIRONMENT=production,GCP_PROJECT_ID=${GCP_PROJECT_ID},GCP_REGION=${GCP_REGION},TRUSTED_ORIGINS=${CLOUD_RUN_ORIGIN},GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID},GEMINI_LIVE_MODEL=${GEMINI_LIVE_MODEL},GCS_BUCKET_NAME=${GCS_BUCKET_NAME},SPEAKSPHERE_RELEASE_SHA=${RELEASE_SHA}" \
  --set-secrets "DATABASE_URL=${DATABASE_URL_SECRET}:latest,GEMINI_API_KEY=${GEMINI_API_KEY_SECRET}:latest,DASHBOARD_SESSION_SECRET=${DASHBOARD_SESSION_SECRET_NAME}:latest"
echo 'Backend staging revision deployed with zero production traffic. Verify real OAuth and live audio before cutover.'
