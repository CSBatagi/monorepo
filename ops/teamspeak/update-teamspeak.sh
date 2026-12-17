#!/usr/bin/env bash
# TeamSpeak 6 server image update & recovery script.
# Pulls the configured image, skips restarts while healthy voice clients are connected,
# stages and verifies a WAL-safe tsserver.sqlitedb backup, recreates the container,
# guarantees the container is brought back up if stopped, and prunes the old image.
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
FORCE_RECOVERY="${FORCE_RECOVERY:-false}"

for arg in "$@"; do
  case "$arg" in
    --force-recovery)
      FORCE_RECOVERY=true
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

stopped_for_update=false

log() {
  printf '[%s] %s\n' "$(date -u +'%Y-%m-%d %H:%M:%SZ')" "$*"
}

cleanup() {
  local exit_code=$?
  if [ "$stopped_for_update" = "true" ]; then
    log "WARNING: Exiting after stopping '${SERVICE_NAME}' (code=${exit_code}); restarting existing container without upgrading..."
    docker compose -f "$COMPOSE_FILE" start "$SERVICE_NAME" >/dev/null 2>&1 || true
  fi
  exit "$exit_code"
}
trap cleanup EXIT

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
  # Stage the DB (+ any WAL/SHM files) into a writable temp dir before opening with sqlite3.
  # DATA_DIR is owned by 9987:9987, so opening a WAL database directly as clawd fails when
  # SQLite tries to create/open -shm after a clean container shutdown.
  python3 - "$db_path" "$backup_path" <<'PY'
import os
import shutil
import sqlite3
import sys
import tempfile

src_db, dst_db = sys.argv[1], sys.argv[2]
backup_dir = os.path.dirname(dst_db)
tmp_backup = os.path.join(backup_dir, f".{os.path.basename(dst_db)}.tmp")

stage_dir = tempfile.mkdtemp(prefix="ts-db-stage-")
try:
    for suffix in ("", "-wal", "-shm"):
        candidate = f"{src_db}{suffix}"
        if os.path.isfile(candidate):
            shutil.copy2(candidate, os.path.join(stage_dir, os.path.basename(candidate)))

    staged_db = os.path.join(stage_dir, os.path.basename(src_db))
    src = sqlite3.connect(staged_db)
    dst = sqlite3.connect(tmp_backup)
    try:
        src.backup(dst)
        check = dst.execute("PRAGMA quick_check").fetchone()
        if not check or check[0] != "ok":
            raise RuntimeError(f"SQLite backup integrity check failed: {check}")
    finally:
        dst.close()
        src.close()

    if os.path.getsize(tmp_backup) <= 0:
        raise RuntimeError("SQLite backup produced an empty file")
    os.replace(tmp_backup, dst_db)
finally:
    if os.path.exists(tmp_backup):
        os.remove(tmp_backup)
    shutil.rmtree(stage_dir, ignore_errors=True)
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
  if [ "$FORCE_RECOVERY" = "true" ]; then
    log "ERROR: Latest image (${target_image}) matches the expired container image; no newer image available yet."
    exit 1
  fi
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

if [ "$FORCE_RECOVERY" = "true" ]; then
  log "Forced recovery mode enabled; bypassing voice-client deferral and recreating container."
elif [ "$container_state" = "true false" ]; then
  if voice_count="$(count_voice_clients)"; then
    if [ "$voice_count" -gt 0 ]; then
      log "Deferring update: ${voice_count} voice client(s) currently connected."
      exit 0
    fi
    log "No voice clients connected; proceeding with update."
  else
    log "WARNING: Could not query connected clients; skipping restart while healthy."
    exit 0
  fi
else
  log "Container is not healthy (${container_state}); proceeding with immediate recovery update."
fi

log "Stopping '${SERVICE_NAME}' before database backup..."
stopped_for_update=true
docker compose -f "$COMPOSE_FILE" stop "$SERVICE_NAME"

backup_sqlite_db

log "Starting '${SERVICE_NAME}' with updated image..."
docker compose -f "$COMPOSE_FILE" up -d "$SERVICE_NAME"
stopped_for_update=false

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
