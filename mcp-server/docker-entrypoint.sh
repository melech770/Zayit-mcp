#!/bin/sh
# Container start: make sure the database is there, build the search index once,
# then serve MCP over HTTP on $PORT.
set -e

DB="${SEFORIM_DB:-/data/seforim.db}"
PORT="${PORT:-7860}"

if [ ! -f "$DB" ] && [ -n "$SEFORIM_DB_URL" ]; then
  echo "downloading database from $SEFORIM_DB_URL"
  mkdir -p "$(dirname "$DB")"
  if [ -n "$SEFORIM_DB_TOKEN" ]; then
    wget -q -O "$DB.part" --header "Authorization: Bearer $SEFORIM_DB_TOKEN" "$SEFORIM_DB_URL"
  else
    wget -q -O "$DB.part" "$SEFORIM_DB_URL"
  fi
  mv "$DB.part" "$DB"
fi

if [ ! -f "$DB" ]; then
  echo "error: no database at $DB."
  echo "Set SEFORIM_DB_URL to a seforim.db download URL, or mount the file at $DB."
  exit 1
fi

if [ ! -f "$DB.mcp-index.db" ]; then
  echo "building the search index (first start only; this reads every line)"
  node dist/index.js build-index --db "$DB" || echo "index build failed; search will scan the table"
fi

echo "starting zayit-mcp on port $PORT"
exec node dist/index.js serve --db "$DB" --http "$PORT"
