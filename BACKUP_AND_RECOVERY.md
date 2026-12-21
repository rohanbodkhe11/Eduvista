# Backup, Export & Disaster Recovery Strategy

This platform **does not assume** Supabase Free Tier provides automatic backups.

## 1. Automated Daily Backups (Free Tier Ready)
- **GitHub Actions Cron**: `.github/workflows/supabase-backup.yml` runs daily at 02:00 IST (`30 20 * * * UTC`).
- Executes `scripts/backup-supabase.sh` using `pg_dump` over `SUPABASE_DB_URL`.
- Compresses with `gzip -9`, encrypts with AES-256 (`BACKUP_ENCRYPTION_PASSPHRASE`), generates a `SHA-256` checksum, and stores with 30-day retention (recommend mirroring to Cloudflare R2 / AWS S3 for off-site immutability).

## 2. In-App On-Demand JSON Export
- Superadmin dashboard includes **Database Backup & Recovery** (`Download Snapshot` and `Verify Schema`).
- Exports normalized table records (excluding binary file blobs, which live in Supabase Storage buckets).

## 3. Restore Procedure (RPO ≤ 24h on Free Tier)
1. Decrypt the target archive:
   `openssl enc -d -aes-256-cbc -pbkdf2 -in coaching_erp_YYYYMMDD.sql.gz.enc -out restore.sql.gz -pass env:BACKUP_ENCRYPTION_PASSPHRASE`
2. Verify checksum: `sha256sum -c coaching_erp_YYYYMMDD.sql.gz.enc.sha256`
3. Restore to a staging Supabase project first: `gunzip -c restore.sql.gz | psql "$STAGING_DB_URL"`
4. Run row-count and RLS verification checks before switching DNS / env vars.

## 4. Seamless Supabase Pro Upgrade Path
When upgrading to **Supabase Pro**:
- Enable **Daily Managed Backups** and **Point-in-Time Recovery (PITR)** in Supabase Dashboard → Project Settings → Database.
- Raise `storage_quota_bytes` and `bandwidth_quota_bytes` inside `platform_settings` — **zero database schema changes required**.
- Retain `scripts/backup-supabase.sh` as a secondary off-site cold-storage copy.
