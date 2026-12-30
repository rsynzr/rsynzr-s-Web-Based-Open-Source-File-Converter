#!/bin/sh
# Round-trips an image through every supported format and checks that bad input is refused.
set -eu
base=${1:-http://127.0.0.1:8080}
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
echo 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' | base64 -d > "$tmp/in"
src="$tmp/in"
for to in jpg webp avif png; do
  id=$(curl -fsS -F "file=@$src" "$base/api/jobs?to=$to" | sed 's/.*"id":"\([^"]*\)".*/\1/')
  n=0
  until curl -fsS "$base/api/jobs/$id" | grep -q '"completed"'; do
    n=$((n+1)); [ $n -lt 60 ] || { echo "FAIL $to"; exit 1; }; sleep 1
  done
  curl -fsS -o "$tmp/out.$to" "$base/api/jobs/$id/result"
  src="$tmp/out.$to"; echo "ok $to"
done
echo '<svg xmlns="http://www.w3.org/2000/svg"/>' > "$tmp/fake.png"
code=$(curl -s -o /dev/null -w '%{http_code}' -F "file=@$tmp/fake.png" "$base/api/jobs?to=jpg")
[ "$code" = 415 ] && echo "ok fake file refused" || { echo "FAIL got $code"; exit 1; }
