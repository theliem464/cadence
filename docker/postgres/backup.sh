#!/usr/bin/env sh
# Sao lưu PostgreSQL (định dạng custom, nén) ra thư mục backups/
# Dùng: sh docker/postgres/backup.sh [tên-file-tuỳ-chọn]
#   - Trong Docker Compose: docker compose exec -T postgres sh -c 'pg_dump -U cadence -d cadence -Fc' > backups/cadence-$(date +%Y%m%d-%H%M%S).dump
#   - Trên máy có pg_dump: sh docker/postgres/backup.sh
set -eu

DIR="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="${BACKUP_DIR:-$DIR/backups}"
mkdir -p "$OUT_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="${1:-cadence-$STAMP.dump}"
CONTAINER="${PG_CONTAINER:-cadence-postgres-1}"
DB_USER="${PG_USER:-cadence}"
DB_NAME="${PG_DB:-cadence}"

if [ -n "${DATABASE_URL:-}" ] && command -v pg_dump >/dev/null 2>&1; then
  pg_dump -Fc -f "$OUT_DIR/$OUT_FILE" --dbname="$DATABASE_URL"
elif command -v docker >/dev/null 2>&1; then
  docker compose exec -T postgres pg_dump -U "$DB_USER" -d "$DB_NAME" -Fc > "$OUT_DIR/$OUT_FILE"
else
  echo "Cần DATABASE_URL + pg_dump hoặc Docker để sao lưu." >&2
  exit 1
fi

echo "Đã sao lưu: $OUT_DIR/$OUT_FILE"
# Giữ 14 bản gần nhất
ls -1t "$OUT_DIR"/cadence-*.dump 2>/dev/null | tail -n +15 | xargs -r rm -f --