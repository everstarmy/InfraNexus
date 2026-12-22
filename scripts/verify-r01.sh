#!/usr/bin/env bash
# Exercise the exact release binaries against an isolated, ephemeral PostgreSQL 17.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
old=813f28c2b22decd71d4c49e28388fe1db0d1d336
target=$(git rev-parse HEAD)
if [[ ${1:-} == --worktree ]]; then target=worktree; fi
expected=39
tmp=$(mktemp -d)
cid=
cleanup() {
  if [[ -n $cid ]]; then docker rm -fv "$cid" >/dev/null; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
for rev in "$old" "$target"; do
  if [[ $rev == worktree ]]; then
    mkdir "$tmp/backend"
    cp -R backend/go.mod backend/go.sum backend/internal "$tmp/backend/"
  else
    git archive "$rev" backend | tar -x -C "$tmp"
  fi
  if [[ $rev == "$target" ]] && grep -q '20261214_v40_port_templates' "$tmp/backend/internal/bootstrap/migrate.go"; then
    expected=40
    if grep -q '20261214_v41_port_instances' "$tmp/backend/internal/bootstrap/migrate.go"; then expected=41; fi
    if grep -q '20261214_v42_port_ledger' "$tmp/backend/internal/bootstrap/migrate.go"; then expected=42; fi
    if grep -q '20261214_v43_port_lifecycle' "$tmp/backend/internal/bootstrap/migrate.go"; then expected=43; fi
    if grep -q '20261214_v44_cabling' "$tmp/backend/internal/bootstrap/migrate.go"; then expected=44; fi
    if grep -q 20261215_v45_cabling_trace "$tmp/backend/internal/bootstrap/migrate.go"; then expected=45; fi
    if grep -q 20261215_v46_cabling_work "$tmp/backend/internal/bootstrap/migrate.go"; then expected=46; fi
  fi
  cat > "$tmp/backend/r01.go" <<'GO'
package main
import (
 "log/slog"
 "os"
 "gorm.io/driver/postgres"
 "gorm.io/gorm"
 "gorm.io/gorm/logger"
 "infranexus/internal/bootstrap"
)
func main() {
 db, err := gorm.Open(postgres.Open(os.Getenv("R01_DSN")), &gorm.Config{Logger:logger.Discard})
 if err != nil { panic("connect failed") }
 if bootstrap.Migrate(db) != nil { panic("migration failed") }
 if bootstrap.Seed(db, slog.Default()) != nil { panic("seed failed") }
}
GO
  (cd "$tmp/backend" && GOWORK=off go build -mod=readonly -o "$tmp/$rev" r01.go)
  rm -rf "$tmp/backend"
  echo "built $rev"
done
if [[ ${1:-} == --build-only ]]; then exit 0; fi
password=$(openssl rand -hex 24)
cid=$(POSTGRES_PASSWORD="$password" docker run -d --rm -e POSTGRES_PASSWORD -p 127.0.0.1::5432 postgres:17.11-alpine3.23)
port=$(docker port "$cid" 5432/tcp | awk -F: '{print $NF}')
[[ $port =~ ^[0-9]+$ ]]
for i in {1..60}; do
  if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
for name in fresh upgrade restored; do docker exec "$cid" createdb -U postgres "$name"; done
sql() { docker exec "$cid" psql -XAt -v ON_ERROR_STOP=1 -U postgres -d "$1" -c "$2"; }
run() {
  R01_DSN="host=127.0.0.1 port=$port user=postgres password=$password dbname=$1 sslmode=disable" "$tmp/$2"
  [[ $(sql "$1" 'select count(*) from schema_migrations') == "$3" ]]
}
snapshot() {
  sql "$1" 'select version from schema_migrations order by version; select code,id from roles order by code,id'
}
run fresh "$target" "$expected"
run upgrade "$old" 27
snapshot upgrade > "$tmp/old"
docker exec "$cid" pg_dump -U postgres -Fc upgrade > "$tmp/v27.dump"
run upgrade "$target" "$expected"
snapshot upgrade > "$tmp/new"
diff <(tail -n +28 "$tmp/old") <(tail -n +$((expected+1)) "$tmp/new")
run upgrade "$target" "$expected"
snapshot upgrade > "$tmp/repeat"
diff "$tmp/new" "$tmp/repeat"
for db in fresh upgrade; do
  if [[ $expected -ge 44 ]]; then
    [[ $(sql "$db" "select count(*) from pg_tables where schemaname='public' and tablename in ('cab_odf_frame','cab_odf_port','cab_internal_link','cab_cable','cab_cable_end','cab_fiber_core','cab_connection')") == 7 ]]
  fi
  if [[ $expected -ge 43 ]]; then
    [[ $(sql "$db" "select to_regclass('public.cab_port_module') is not null") == t ]]
  fi
  if [[ $expected -ge 42 ]]; then
    [[ $(sql "$db" "select to_regclass('public.cab_port_record') is not null") == t ]]
  fi
  if [[ $expected -ge 41 ]]; then
    [[ $(sql "$db" "select count(*) from pg_tables where schemaname='public' and tablename in ('cab_device_port','cab_termination')") == 2 ]]
  fi
  if [[ $expected -ge 40 ]]; then
    [[ $(sql "$db" "select count(*) from information_schema.columns where table_schema='public' and table_name in ('ast_device_model_revision','part_model_revision') and column_name='port_templates' and data_type='jsonb' and is_nullable='NO'") == 2 ]]
  fi
  [[ $(sql "$db" "select count(*) from pg_tables where schemaname='public' and tablename in ('ast_equipment_observation','ast_equipment_alert_handling','ast_san_ledger')") == 3 ]]
done
start=$SECONDS
docker exec -i "$cid" pg_restore --exit-on-error -U postgres -d restored < "$tmp/v27.dump"
snapshot restored > "$tmp/restored"
diff "$tmp/old" "$tmp/restored"
[[ $(sql restored "select to_regclass('public.ast_san_ledger') is null") == t ]]
echo "restore verified in $((SECONDS-start))s; synthetic schema and role checks only"
docker exec "$cid" createdb -U postgres api_checks
export INFRANEXUS_TEST_POSTGRES_DSN="host=127.0.0.1 port=$port user=postgres password=$password dbname=api_checks sslmode=disable"
(cd backend && go test -count=1 -v ./internal/bootstrap -run '^Test(DeviceLedgerCategoryBeforePagination|ServerRackFilterOptionsByRoom|EquipmentAlertHandlingAndTelemetryIntegration|ReceivingBrocadePanelMapping|ReceivingSANLedger)$') | tee "$tmp/api.log"
[[ $(grep -c '^--- PASS:' "$tmp/api.log") == 5 ]]
