#!/bin/bash
# Export the local Zixuan MySQL database to an encrypted archive outside the repository.
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

CONFIG_DIR="${ZIXUAN_LOCAL_CONFIG_DIR:-$HOME/.config/zixuan-local}"
ENV_FILE="${ZIXUAN_BACKUP_ENV_FILE:-$CONFIG_DIR/mysql-backup.env}"
if [ ! -r "$ENV_FILE" ]; then
  echo "missing backup config: $ENV_FILE" >&2
  exit 2
fi
. "$ENV_FILE"

: "${ZIXUAN_MYSQL_CONTAINER:?set ZIXUAN_MYSQL_CONTAINER in $ENV_FILE}"
: "${ZIXUAN_MYSQL_DATABASE:?set ZIXUAN_MYSQL_DATABASE in $ENV_FILE}"
: "${ZIXUAN_MYSQL_USER:?set ZIXUAN_MYSQL_USER in $ENV_FILE}"
: "${ZIXUAN_MYSQL_PASSWORD_FILE:?set ZIXUAN_MYSQL_PASSWORD_FILE in $ENV_FILE}"
: "${ZIXUAN_BACKUP_PASSPHRASE_FILE:?set ZIXUAN_BACKUP_PASSPHRASE_FILE in $ENV_FILE}"
: "${ZIXUAN_BACKUP_DIR:?set ZIXUAN_BACKUP_DIR in $ENV_FILE}"

umask 077
mkdir -p "$ZIXUAN_BACKUP_DIR"
password="$(cat "$ZIXUAN_MYSQL_PASSWORD_FILE")"
if [ -z "$password" ]; then
  echo "empty MySQL password file" >&2
  exit 2
fi
if [ ! -s "$ZIXUAN_BACKUP_PASSPHRASE_FILE" ]; then
  echo "missing backup passphrase file" >&2
  exit 2
fi

timestamp="$(date '+%Y%m%d-%H%M%S')"
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/zixuan-mysql-backup.XXXXXX")"
trap 'rm -rf "$tmp_dir"' EXIT
raw="$tmp_dir/zixuan-${timestamp}.sql.gz"
out="$ZIXUAN_BACKUP_DIR/zixuan-${timestamp}.sql.gz.enc"

if ! docker exec -e MYSQL_PWD="$password" "$ZIXUAN_MYSQL_CONTAINER" \
  mysqldump --single-transaction --routines --events --triggers --hex-blob \
  -u"$ZIXUAN_MYSQL_USER" "$ZIXUAN_MYSQL_DATABASE" | gzip -c > "$raw"; then
  echo "mysqldump failed" >&2
  exit 1
fi
openssl enc -aes-256-cbc -pbkdf2 -salt \
  -in "$raw" -out "$out" -pass "file:$ZIXUAN_BACKUP_PASSPHRASE_FILE"

find "$ZIXUAN_BACKUP_DIR" -type f -name 'zixuan-*.sql.gz.enc' -mtime +14 -delete
printf 'backup=%s size=%s\n' "$out" "$(stat -f '%z' "$out" 2>/dev/null || stat -c '%s' "$out")"
