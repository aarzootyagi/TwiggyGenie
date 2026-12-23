#!/usr/bin/env sh
set -eu

TEST_DB="${POSTGRES_TEST_DB:-twiggy_genie_test}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set=test_db="$TEST_DB" <<'EOSQL'
CREATE DATABASE :"test_db";
EOSQL
