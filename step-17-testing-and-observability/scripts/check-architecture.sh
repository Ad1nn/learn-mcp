#!/usr/bin/env bash
# Checks the boundaries of ARCHITECTURE.md that a text search can check. CI runs it on every push.
#
#   bash scripts/check-architecture.sh      (Git Bash on Windows)
#
# It prints the rule, the file and the line of each crossing, and ends with 1 if there is any. It
# also fails if a file or folder it searches is missing, or if a search itself goes wrong: a check
# that can't look must not say "all clear".
#
# WHAT IT CANNOT CATCH. It reads text, not meaning. So it misses:
# - a boundary crossed on purpose in disguise: a name put together from pieces, env[someVariable],
#   the driver reached through another package or a new file that passes it on;
# - a call spread over lines in a way the patterns below don't expect;
# - code inside a boundary that is wrong, such as a query in src/sales.ts that forgets its company.
#   Row-level security and the tests in test/tenancy/ and test/tenant-isolation.test.ts are for that.
# It can also stop a comment that merely contains forbidden code. Reword the comment.
set -u
cd "$(dirname "$0")/.." || exit 1

crossings=0
broken=0

for needed in src widgets src/db.ts src/tenant.ts src/user-state.ts src/settings.ts src/auth.ts src/confirm.ts; do
  if [ ! -e "$needed" ]; then
    echo "CHECK BROKEN: $needed is missing, so its rules can't be checked."
    broken=1
  fi
done

# rule "<name>" "<pattern>" "<files that may, as a pattern, or nothing>" <where to search...>
rule() {
  local name="$1" pattern="$2" allowed="$3" found status line file
  shift 3
  found=$(grep -rnE --include='*.ts' --include='*.tsx' -e "$pattern" "$@")
  status=$?
  # grep: 0 found something, 1 found nothing, anything else is an error.
  if [ "$status" -gt 1 ]; then
    echo "CHECK BROKEN: the search for \"$name\" failed."
    broken=1
    return
  fi
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    file="${line%%:*}"
    if [ -n "$allowed" ] && [[ "$file" =~ ^($allowed)$ ]]; then continue; fi
    echo "RULE BROKEN: $name"
    echo "  $line"
    crossings=$((crossings + 1))
  done <<< "$found"
}

# 1. Only src/db.ts opens the database and sets the company.
#    "import type" brings in no code, so any file may name the driver's types.
rule "1. only src/db.ts imports the database driver" \
  "^[[:space:]]*import[[:space:]]+([^t]|t[^y]|type[^[:space:]]).*[\"']pg(/[^\"']*)?[\"']|^[[:space:]]*import[[:space:]]*[\"']pg|(import|require)\([\"']pg|^}[[:space:]]*from[[:space:]]*[\"']pg|^[[:space:]]*export.*from[[:space:]]*[\"']pg" \
  "src/db\.ts" src
rule "1. only src/db.ts reads a database address" "connectionString|env\.HYPERDRIVE" "src/db\.ts" src
rule "1. only src/db.ts starts a transaction" "[\"'\`](BEGIN|START TRANSACTION|COMMIT|ROLLBACK)" "src/db\.ts" src
rule "1. only src/db.ts sets the company" "app\.tenant_id" "src/db\.ts" src

# 2. Tools, resources and widgets never use the driver. Rule 1 covers their code in src. Widgets run
#    in the user's browser: from src they may take only the shapes of the data.
rule "2. widgets never import the database driver" "from[[:space:]]*[\"']pg[\"']|import[[:space:]]*[\"']pg|(import|require)\([\"']pg" "" widgets
rule "2. widgets take nothing from src but widget-data" "[\"'](\.\./)+src/([^w]|w[^i]|widget[^-]|widget-[^d])" "" widgets

# 3. KV keys and Durable Object names come from src/tenant.ts.
rule "3. only src/tenant.ts writes a name that starts with org:" "[\"'\`]org:|[\"'\`]org[\"'\`],[[:space:]]*(ctx|tenant|who)" "src/tenant\.ts" src
rule "3. only src/user-state.ts opens a Durable Object" "env\.USER_STATE|idFromName|getByName|idFromString" "src/user-state\.ts" src
rule "3. src/user-state.ts names it with tenantObjectName" "getByName\(([^t]|t[^e]|te[^n]|tenant[^O])|idFromName|idFromString" "" src
rule "3. only src/settings.ts uses the KV store" "env\.SETTINGS_CACHE" "src/settings\.ts" src
rule "3. src/settings.ts uses only keys made by cacheKey" "SETTINGS_CACHE\.[a-zA-Z]+\(([^c]|c[^a]|cache[^K])" "" src

# 4. Secrets.
rule "4. only src/auth.ts reads BETTER_AUTH_SECRET" "BETTER_AUTH_SECRET" "src/auth\.ts" src
rule "4. only src/confirm.ts reads CONFIRMATION_SECRET" "CONFIRMATION_SECRET" "src/confirm\.ts" src
rule "4. nothing reads process.env, or env by a computed name" "process\.env|[^a-zA-Z.]env\[" "src/db\.ts" src

# 5. No tool, resource or method takes a company or a user as input. tenant.ts describes what our own
#    background messages carry, which no app can write.
rule "5. no input has a company or user ID" "(org_?[iI]d|user_?[iI]d|tenant_?[iI]d|company_?[iI]d|organization_?[iI]d)[\"']?[[:space:]]*:[[:space:]]*z\." "src/tenant\.ts" src

if [ "$broken" -ne 0 ]; then
  echo "The architecture check could not do its job. Fix the check first."
  exit 1
fi
if [ "$crossings" -ne 0 ]; then
  echo "$crossings crossing(s). ARCHITECTURE.md explains each rule. Change the code, or propose a new rule in a change of its own."
  exit 1
fi
echo "Architecture check passed: every boundary in ARCHITECTURE.md that a search can check holds."
