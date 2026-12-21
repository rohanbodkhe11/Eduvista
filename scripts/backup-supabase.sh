#!/usr/bin/env bash
set -euo pipefail

# Scheduled PostgreSQL backup script for Supabase (Free & Pro compatible)
# Requires SUPABASE_DB_URL and optional BACKUP_ENCRYPTION_PASSPHRASE in environment.

: "${SUPABASE_DB_URL:?SUPABASE_DB_URL must be set}"

TIMESTAMP="$(date -u +%Y%m%d_%H%M%S)"
BACKUP_DIR="backups"
mkdir -p "$BACKUP_DIR"

DUMP_FILE="$BACKUP_DIR/coaching_erp_${TIMESTAMP}.sql.gz"
ENC_FILE="${DUMP_FILE}.enc"

echo "Starting schema + data pg_dump at $TIMESTAMP UTC..."
pg_dump "$SUPABASE_DB_URL" \
  --schema=public \
  --no-owner \
  --no-privileges \
  --format=plain \
  | gzip -9 > "$DUMP_FILE"

if [ -n "${BACKUP_ENCRYPTION_PASSPHRASE:-}" ]; then
  echo "Encrypting backup with AES-256-CBC (PBKDF2)..."
  openssl enc -aes-256-cbc -salt -pbkdf2 \
    -in "$DUMP_FILE" \
    -out "$ENC_FILE" \
    -pass env:BACKUP_ENCRYPTION_PASSPHRASE
  sha256sum "$ENC_FILE" > "${ENC_FILE}.sha256"
  rm -f "$DUMP_FILE"
  echo "Encrypted backup created: $ENC_FILE"
else
  sha256sum "$DUMP_FILE" > "${DUMP_FILE}.sha256"
  echo "Compressed backup created (unencrypted — set BACKUP_ENCRYPTION_PASSPHRASE for production): $DUMP_FILE"
fi
