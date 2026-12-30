#!/usr/bin/env sh
# Khôi phục PostgreSQL từ file dump định dạng custom (.dump)
# Dùng: sh docker/postgres/restore.sh backups/cadence-YYYYMMDD-HHMMSS.dump
# CẢNH BÁO: --clean --if-exists sẽ ghi đè các object hiện có. Dừng API/worker trước khi khôi phục.
set -eu

DIR="$(cd "$(dirname "$0")/../.." && pwd)"
FILE="${1:-}"
if [ -z "$FILE" ] || [ ! -f "$FILE" ]; then
  echo "Cách dùng: sh docker/postgres/restore.sh <đường-dẫn-file.dump>" >&2
  exit 1
fi
FILE="$(cd "$(dirname "$FILE")" && pwd)/$(basename "$FILE")"
DB_USER="${PG_USER:-cadence}"
DB_NAME="${PG_DB:-cadence}"

if [ -n "${DATABASE_URL:-}" ] && command -v pg_restore >/dev/null 2>&1; then
  pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" "$FILE"
elif command -v docker >/dev/null 2>&1; then
  # pipe file vào container để pg_restore đọc từ stdin
  docker compose exec -T postgres pg_restore --clean --if-exists --no-owner -U "$DB_USER" -d "$DB_NAME" < "$FILE"
else
  echo "Cần DATABASE_URL + pg_restore hoặc Docker để khôi phục." >&2
  exit 1
fi

echo "Đã khôi phục $FILE vào $DB_NAME."
echo "Bước tiếp theo: khởi động lại api/worker và kiểm tra GET /readyz."