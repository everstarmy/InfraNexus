#!/usr/bin/env bash
# Standalone HTTPS replay with its own disposable database and filtered output.
set -euo pipefail
: "${DORADO_CAPTURE_ROOT:?set the offline Dorado capture directory}"
cd "$(dirname "$0")/../backend"
export INFRANEXUS_SATELLITE_SECONDS=${INFRANEXUS_SATELLITE_SECONDS:-86400}
export INFRANEXUS_REQUIRE_TIMESCALE=1 INFRANEXUS_SOAK_DEDICATED=1 INFRANEXUS_HTTPS_RECOVERY=1
export POSTGRES_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 24)
db=$(docker run --rm -d --memory=2g --cpus=2 --log-opt max-size=10m -e POSTGRES_PASSWORD -p 127.0.0.1::5432 timescale/timescaledb:latest-pg17)
trap 'docker stop "$db" >/dev/null' EXIT
port=$(docker port "$db" 5432/tcp | cut -d: -f2)
for i in {1..60}; do
 if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
 sleep 1
done
docker exec "$db" psql -U postgres -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS timescaledb" >/dev/null
export INFRANEXUS_TEST_POSTGRES_DSN="postgres://postgres:$POSTGRES_PASSWORD@127.0.0.1:$port/postgres?sslmode=disable"
unset POSTGRES_PASSWORD
date -u '+start=%FT%TZ'
go test -count=1 -timeout 26h -v ./internal/bootstrap -run '^TestSatelliteHTTPS$/^dorado$' 2>&1 |
 awk '/collection_(soak|https)_test.go:[0-9]+: (soak |growth |cycles |recovered performance|history series)|--- (PASS|FAIL|SKIP): TestSatelliteHTTPS|^panic: test timed out|^FAIL/ { print; fflush() }
 /--- PASS: TestSatelliteHTTPS\/dorado / { passed=1 }
 END { if (!passed) exit 1 }'
date -u '+finish=%FT%TZ'
