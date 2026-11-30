#!/usr/bin/env bash
set -euo pipefail
export COMPOSE_PROJECT_NAME="fam-ci-${GITHUB_RUN_ID:-local}-${BASHPID}"
export FRAME_ART_IMAGE=frame-art-manager:ci
export FRAME_ART_HOST_BIND=127.0.0.1
export FRAME_ART_ASSET_HOST_BIND=127.0.0.1
export FRAME_ART_ADMIN_PORT=18080
export FRAME_ART_ASSET_HOST_PORT=18081
export FRAME_ART_ADMIN_ORIGINS=http://localhost:18080,http://127.0.0.1:18080
admin=http://127.0.0.1:18080
assets=http://127.0.0.1:18081
password_file=$(mktemp)
backup_file=$(mktemp)
cleanup() {
  docker compose down -v --remove-orphans
  rm -f "$password_file" "$backup_file"
}
trap cleanup EXIT
docker compose config --quiet
docker compose up --build -d --wait --wait-timeout 90
test "$(docker compose exec -T frame-art-manager id -u)" = 1000
curl -fsS "$admin/healthz" | jq -e '.status=="ok"'
curl -fsS "$admin/api/artwork" | jq -e '.items==[]'
test "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: attacker.example.org' "$admin/api/artwork")" = 403
test "$(curl -s -o /dev/null -w '%{http_code}' "$assets/api/v1/assets")" = 401
token=$(curl -fsS -X POST -H 'Content-Type: application/json' -d '{"name":"Container smoke fixture"}' "$admin/api/asset-tokens" | jq -er .token)
curl -fsS -H "Authorization: Bearer $token" "$assets/api/v1/assets" | jq -e '.items==[]'
test "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" "$assets/api/artwork")" = 404
# Browser-equivalent backup download/upload and merge of a synthetic library.
backup_id=$(curl -fsS -X POST "$admin/api/backups" | jq -er .id)
curl -fsS "$admin/api/backups/$backup_id/download" -o "$backup_file"
uploaded_id=$(curl -fsS -X POST -H 'Content-Type: application/x-frame-art-backup' --data-binary @"$backup_file" "$admin/api/backups/upload" | jq -er .id)
plan=$(curl -fsS -X POST "$admin/api/backups/$uploaded_id/preview" | jq -er .planId)
jq -n --arg plan "$plan" '{planId:$plan,choices:{},restoreTokens:false}' | curl -fsS -X POST -H 'Content-Type: application/json' --data-binary @- "$admin/api/backups/$uploaded_id/restore" | jq -e '.restored==true'
curl -fsS "$admin/api/backups" | jq -e '.items|length==3'

docker compose restart
for attempt in $(seq 1 30); do
  if curl -fsS "$admin/healthz" >/dev/null && curl -fsS -H "Authorization: Bearer $token" "$assets/api/v1/assets" >/dev/null; then break; fi
  sleep 1
done
curl -fsS -H "Authorization: Bearer $token" "$assets/api/v1/assets" | jq -e '.items==[]'
# Exercise optional credentials with a synthetic CI-only secret.
printf '%s\n' 'synthetic-ci-password' > "$password_file"
chmod 444 "$password_file"
export FRAME_ART_ADMIN_USER=ci
export FRAME_ART_ADMIN_PASSWORD_PATH="$password_file"
docker compose -f compose.yaml -f compose.auth.yaml up -d --no-build --wait --wait-timeout 90
test "$(curl -s -o /dev/null -w '%{http_code}' "$admin/api/artwork")" = 401
curl -fsS -u ci:synthetic-ci-password "$admin/api/artwork" | jq -e '.items==[]'
curl -fsS -H "Authorization: Bearer $token" "$assets/api/v1/assets" | jq -e '.items==[]'
