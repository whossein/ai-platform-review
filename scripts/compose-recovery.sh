#!/usr/bin/env bash
# Operate on explicitly named, stopped Compose data volumes.
set -euo pipefail
usage() { echo 'Usage: compose-recovery.sh backup VOLUME ARCHIVE | restore ARCHIVE NEW_VOLUME' >&2; exit 2; }
[[ $# == 3 ]] || usage
: "${AI_REVIEW_BACKUP_KEY:?Set AI_REVIEW_BACKUP_KEY}"
root="$(cd "$(dirname "$0")/.." && pwd)"
action=$1
case "$action" in
  backup) volume=$2; archive=$3 ;;
  restore) archive=$2; volume=$3 ;;
  *) usage ;;
esac
[[ "$volume" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || usage
[[ "$archive" == /* && "$archive" != *","* && "$root" != *","* ]] || usage
parent="$(cd "$(dirname "$archive")" && pwd -P)"
archive="$parent/$(basename "$archive")"
if [[ "$action" == backup ]]; then
  docker volume inspect "$volume" >/dev/null
  [[ ! -e "$archive" ]] || { echo 'Archive exists' >&2; exit 1; }
  [[ -z "$(docker ps -q --filter "volume=$volume")" ]] || { echo 'Volume is in use' >&2; exit 1; }
  docker run --rm --network none -e AI_REVIEW_BACKUP_KEY --mount "type=volume,src=$volume,dst=/source/.data,readonly" --mount "type=bind,src=$parent,dst=/backup" --mount "type=bind,src=$root/scripts,dst=/scripts,readonly" node:22-alpine node /scripts/backup.mjs backup /source/.data "/backup/$(basename "$archive")"
else
  [[ -f "$archive" ]] || { echo 'Archive missing' >&2; exit 1; }
  if docker volume inspect "$volume" >/dev/null 2>&1; then echo 'Destination volume already exists' >&2; exit 1; fi
  docker volume create "$volume" >/dev/null
  # Restore into a subdirectory, then copy into the new volume with application ownership.
  docker run --rm --network none -e AI_REVIEW_BACKUP_KEY --mount "type=volume,src=$volume,dst=/dest" --mount "type=bind,src=$parent,dst=/backup,readonly" --mount "type=bind,src=$root/scripts,dst=/scripts,readonly" node:22-alpine sh -ec 'node /scripts/backup.mjs restore "/backup/$1" /tmp/.data; cp -a /tmp/.data/. /dest/; chown -R node:node /dest' sh "$(basename "$archive")"
fi
