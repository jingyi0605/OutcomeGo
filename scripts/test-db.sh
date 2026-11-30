#!/usr/bin/env bash
# Run tests against a throwaway PostgreSQL container, which is removed afterwards.
#
#   bash scripts/test-db.sh                               every workspace test, one package at a time
#   bash scripts/test-db.sh apps/server/test/a.test.ts    only what these `bun test` arguments name
#
# Tests delete and truncate data: this is the way to give them a database.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
image=${OUTCOMEGO_TEST_DATABASE_IMAGE:-postgres:17-alpine}
container=outcomego-test-db-$$
# The server only listens on the loopback interface and is discarded, so one fixed word is enough.
login=outcomego

die() { echo "error: $*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "docker is required"
docker info >/dev/null 2>&1 || die "the docker daemon is not running"

trap 'docker rm -f -v "$container" >/dev/null 2>&1 || true' EXIT
# An empty host port lets Docker pick a free one; the data lives in memory.
docker run -d --name "$container" -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_DB="$login" -e POSTGRES_USER="$login" -e POSTGRES_PASSWORD="$login" \
  "$image" -c fsync=off >/dev/null

ready=
for ((attempt = 0; attempt < 60; attempt++)); do
  # TCP only answers once initialization is over; the local socket answers earlier.
  if docker exec "$container" pg_isready -h 127.0.0.1 -U "$login" -d "$login" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
[[ -n $ready ]] || { docker logs "$container" >&2; die "PostgreSQL did not become ready"; }
address=$(docker port "$container" 5432/tcp | head -n 1)
url="postgresql://$login:$login@$address/$login"

# Nothing inherited from the shell may name another database.
for name in $(compgen -e); do
  if [[ $name == DATABASE_URL || $name == *_TEST_DATABASE_URL ]]; then unset "$name"; fi
done

cd "$root"
bun run db:generate
bun run prepare:plugins
# deploy-schema also reads the repo .env, which never overrides a variable that is already set.
(cd packages/db && DATABASE_URL=$url bun --no-env-file scripts/deploy-schema.ts)

export OUTCOMEGO_TEST_DATABASE_URL=$url OPENTEAM_TEST_DATABASE_URL=$url OUTCOMEGO_RECOVERY_TEST_DATABASE_URL=$url
if (($#)); then
  bun --no-env-file test "$@"
else
  bun --no-env-file run test --force --continue=always --concurrency=1
fi
