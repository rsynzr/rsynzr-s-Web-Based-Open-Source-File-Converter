#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ ! -f .env ]; then
  umask 077
  echo "REDIS_PASSWORD=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" > .env
fi
docker compose up -d --build --wait
echo "OmniConvert: http://127.0.0.1:8080"
