#!/bin/bash
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export KUZU_DB_PATH="${KUZU_DB_PATH:-$DIR/data/ehr-tier200.kuzu}"
cd "$DIR"
exec npx tsx src/mcp-ehr/index.ts
