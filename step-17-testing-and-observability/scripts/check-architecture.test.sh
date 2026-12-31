#!/usr/bin/env bash
# Tests the architecture check itself: plants one crossing at a time in a throwaway copy of the
# code, and expects the check to stop it and name the right rule. Your own files are not touched.
#
#   bash scripts/check-architecture.test.sh
set -u
cd "$(dirname "$0")/.." || exit 1
copy=$(mktemp -d)
trap 'rm -rf "$copy"' EXIT
mkdir "$copy/scripts"
cp -r src widgets "$copy/"
cp scripts/check-architecture.sh "$copy/scripts/"
failed=0

if ! bash "$copy/scripts/check-architecture.sh" > /dev/null; then
  echo "NOT OK: the check fails on code that has no planted crossing"
  failed=1
fi

# plant <file> <words the check must print> <line of code>
plant() {
  local output
  cp "$copy/$1" "$copy/original"
  printf '%s\n' "$3" >> "$copy/$1"
  if output=$(bash "$copy/scripts/check-architecture.sh"); then
    echo "NOT OK: not caught in $1: $3"
    failed=1
  elif [[ "$output" != *"RULE BROKEN: $2"* || "$output" != *"$1:"* ]]; then
    echo "NOT OK: stopped, but not for rule $2 in $1: $3"
    failed=1
  else
    echo "ok: rule $2 $1: $3"
  fi
  cp "$copy/original" "$copy/$1"
}

plant src/sales-tools.ts "1. only src/db.ts imports" 'import { Client } from "pg";'
plant src/sales-tools.ts "1. only src/db.ts imports" 'import pg from "pg";'
plant src/skills.ts "1. only src/db.ts imports" 'const pg = await import("pg");'
plant src/sales.ts "1. only src/db.ts imports" 'export { Client } from "pg";'
plant src/sales.ts "1. only src/db.ts reads" 'const address = env.HYPERDRIVE_ENTERPRISE;'
plant src/sales.ts "1. only src/db.ts starts" 'await db.query("BEGIN");'
plant src/orders.ts "1. only src/db.ts sets" "await db.query(\"SELECT set_config('app.tenant_id', 'x', true)\");"
plant widgets/sales-chart/main.tsx "2. widgets never" 'import { Client } from "pg";'
plant widgets/sales-chart/main.tsx "2. widgets take" 'import { env } from "../../src/db";'
plant src/settings.ts "3. only src/tenant.ts" 'const key = `org:${orgId}:settings`;'
plant src/settings.ts "3. src/settings.ts uses" 'await env.SETTINGS_CACHE.get("settings", "json");'
plant src/orders.ts "3. only src/settings.ts" 'await env.SETTINGS_CACHE.get(cacheKey(ctx));'
plant src/orders.ts "3. only src/user-state.ts" 'const stub = env.USER_STATE;'
plant src/user-state.ts "3. src/user-state.ts names" 'const stub = env.USER_STATE.getByName(name);'
plant src/orders.ts "4. only src/auth.ts" 'const secret = env.BETTER_AUTH_SECRET;'
plant src/auth.ts "4. only src/confirm.ts" 'const secret = env.CONFIRMATION_SECRET;'
plant src/orders.ts "4. nothing reads" 'const secret = process.env.ANYTHING;'
plant src/sales-tools.ts "5. no input" 'const input = z.strictObject({ orgId: z.string() });'
plant src/event-protocol.ts "5. no input" 'const input = z.object({ "user_id": z.string() });'

# A check that can't look must fail too.
rm -r "$copy/widgets"
if bash "$copy/scripts/check-architecture.sh" > /dev/null 2>&1; then
  echo "NOT OK: the check passes when a folder is missing"
  failed=1
else
  echo "ok: a missing folder fails the check"
fi
exit "$failed"
