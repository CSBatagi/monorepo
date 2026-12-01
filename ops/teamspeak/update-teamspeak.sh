#!/usr/bin/env bash
# Automated TeamSpeak 6 server image update script.
# Pulls the configured image, skips restarts while voice clients are connected
# (unless the container is unhealthy/not running), backs up tsserver.sqlitedb,
# recreates the container, and prunes the superseded image.
set -euo pipefail

COMPOSE_FILE="${COMPOSE_FILE:-/srv/csbatagi/docker-compose.yml}"
SERVICE_NAME="${SERVICE_NAME:-teamspeak}"
CONTAINER_NAME="${CONTAINER_NAME:-teamspeak-server}"
IMAGE_NAME="${IMAGE_NAME:-teamspeaksystems/teamspeak6-server:latest}"
DATA_DIR="${DATA_DIR:-/srv/csbatagi/teamspeak6/data}"
BACKUP_DIR="${BACKUP_DIR:-/srv/csbatagi/teamspeak6-backups}"
SECRETS_FILE="${SECRETS_FILE:-/srv/csbatagi/.teamspeak6_server_secrets}"
QUERY_BASE_URL="${QUERY_BASE_URL:-http://127.0.0.1:10080}"
KEEP_BACKUPS="${KEEP_BACKUPS:-5}"

log() {
  printf '[%s] %s\n' "$(date -u +'%Y-%m-%d %H:%M:%SZ')" "$*"
}

for cmd in docker curl python3; do
  command -v "$cmd" >/dev/null 2>&1 || { log "ERROR: $cmd command not found"; exit 1; }
done

if [ ! -f "$COMPOSE_FILE" ]; then
  log "ERROR: Compose file not found: $COMPOSE_FILE"
  exit 1
fi

read_api_key() {
  [ -f "$SECRETS_FILE" ] || return 0
  grep -m1 '^TSSERVER_QUERY_ADMIN_API_KEY=' "$SECRETS_FILE" | cut -d= -f2- | tr -d '\r'
}

count_voice_clients() {
  local api_key
  api_key="$(read_api_key)"
  [ -n "$api_key" ] || return 1

  local response
  response="$(curl -fsS -m 5 -H "x-api-key: ${api_key}" "${QUERY_BASE_URL}/1/clientlist" 2>/dev/null)" || return 1

  python3 - "$response" <<'PY'
import json
import sys

data = json.loads(sys.argv[1])
if data.get("status", {}).get("code") != 0:
    sys.exit(1)
voice_clients = sum(
    1 for client in data.get("body", [])
    if str(client.get("client_type", "")) == "0"
)
print(voice_clients)
PY
}

backup_sqlite_db() {
  local db_path="${DATA_DIR}/tsserver.sqlitedb"
  [ -f "$db_path" ] || { log "WARNING: Database file not found at ${db_path}, skipping backup"; return 0; }

  mkdir -p "$BACKUP_DIR"
  local timestamp backup_path
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
  backup_path="${BACKUP_DIR}/tsserver-${timestamp}.sqlitedb"

  log "Backing up TeamSpeak database to ${backup_path}..."
  python3 - "$db_path" "$backup_path" <<'PY'
import sqlite3
import sys

src_path, dst_path = sys.argv[1], sys.argv[2]
src = sqlite3.connect(src_path)
dst = sqlite3.connect(dst_path)
try:
    src.backup(dst)
finally:
    dst.close()
    src.close()
PY

  # Keep only the most recent backups
  if [ "$KEEP_BACKUPS" -gt 0 ]; then
    ls -1t "${BACKUP_DIR}"/tsserver-*.sqlitedb 2>/dev/null | tail -n "+$((KEEP_BACKUPS + 1))" | xargs -r rm -f
  fi
}

old_image="$(docker inspect --format '{{.Image}}' "$CONTAINER_NAME" 2>/dev/null || true)"
container_state="$(docker inspect --format '{{.State.Running}} {{.State.Restarting}}' "$CONTAINER_NAME" 2>/dev/null || echo 'false false')"

log "Pulling latest image for service '${SERVICE_NAME}'..."
docker compose -f "$COMPOSE_FILE" pull "$SERVICE_NAME"

target_image="$(docker image inspect --format '{{.Id}}' "$IMAGE_NAME")"

if [ "$old_image" = "$target_image" ]; then
  if [ "$container_state" = "true false" ]; then
    log "Already running latest image (${target_image}); no update needed."
    exit 0
  fi
  if [ "$container_state" = "false false" ]; then
    log "Container is stopped on latest image (${target_image}); starting it..."
    docker compose -f "$COMPOSE_FILE" up -d "$SERVICE_NAME"
    exit 0
  fi
  log "ERROR: Container is unhealthy/restarting (${container_state}) even on latest image (${target_image})."
  exit 1
fi

log "New image available: ${old_image:-none} -> ${target_image}"

if [ "$container_state" = "true false" ]; then
  if voice_count="$(count_voice_clients)"; then
    if [ "$voice_count" -gt 0 ]; then
      log "Deferring update: ${voice_count} voice client(s) currently connected."
      exit 0
    fi
    log "No voice clients connected; proceeding with update."
  else
    log "WARNING: Could not query connected clients; proceeding because update is scheduled off-peak."
  fi
else
  log "Container is not healthy (${container_state}); proceeding with immediate recovery update."
fi

log "Stopping '${SERVICE_NAME}' before database backup..."
docker compose -f "$COMPOSE_FILE" stop "$SERVICE_NAME"

backup_sqlite_db

log "Starting '${SERVICE_NAME}' with updated image..."
docker compose -f "$COMPOSE_FILE" up -d "$SERVICE_NAME"

healthy=false
for _ in 1 2 3 4 5; do
  sleep 3
  new_state="$(docker inspect --format '{{.State.Running}} {{.State.Restarting}}' "$CONTAINER_NAME" 2>/dev/null || echo 'false false')"
  if [ "$new_state" = "true false" ]; then
    healthy=true
    break
  fi
done

if [ "$healthy" != "true" ]; then
  log "ERROR: Container failed to reach healthy running state after update (${new_state:-unknown})."
  exit 1
fi

if [ -n "$old_image" ] && [ "$old_image" != "$target_image" ]; then
  log "Removing superseded image ${old_image}..."
  docker image rm "$old_image" >/dev/null 2>&1 || true
fi

log "TeamSpeak update completed successfully (now on ${target_image})."
