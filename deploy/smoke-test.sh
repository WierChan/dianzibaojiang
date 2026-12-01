#!/usr/bin/env bash
set -Eeuo pipefail

: "${APP_IMAGE:?APP_IMAGE is required}"
export BIND_ADDRESS=127.0.0.1 HOST_PORT=8080
compose=(docker compose --project-name dianzibaojiang-ci --file compose.yaml)
cleanup() {
  "${compose[@]}" logs --tail=100 || true
  "${compose[@]}" down || true
}
trap cleanup EXIT

"${compose[@]}" up --detach --wait --wait-timeout 90 --pull never
base_url=http://127.0.0.1:8080
for path in / /robots.txt /sitemap.xml /google0b57f6075fe6786f.html; do
  curl --fail --silent --show-error --max-time 10 "$base_url$path" --output /dev/null
done

# A successful HTML response alone cannot catch a broken asset copy.
html=$(curl --fail --silent --show-error --max-time 10 "$base_url/")
asset=$(printf '%s' "$html" | grep -oE '/_next/static/[^"<> ]+\.js' | sort -u | sed -n '1p')
test -n "$asset"
curl --fail --silent --show-error --max-time 10 "$base_url$asset" --output /dev/null
test "$(curl --silent --show-error --max-time 10 --output /dev/null --write-out '%{http_code}' "$base_url/__ci_missing_page__")" = 404
echo 'Container smoke tests passed.'
