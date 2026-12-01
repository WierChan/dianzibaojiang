#!/usr/bin/env bash
set -Eeuo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
website="$fixture/website with spaces"
mkdir -p "$website/.well-known" "$website/_next/static" "$fixture/source/_next/static"
printf 'verification-token\n' > "$website/.well-known/token"
printf 'server-config\n' > "$website/server.conf"
printf 'old-hashed-resource\n' > "$website/_next/static/old.js"

# Git Bash has no flock. Only omit locking for this local filesystem test;
# Linux CI and the production script use the real flock command.
if ! command -v flock > /dev/null; then
  mkdir "$fixture/bin"
  printf '#!/usr/bin/env bash\nexit 0\n' > "$fixture/bin/flock"
  chmod +x "$fixture/bin/flock"
  export PATH="$fixture/bin:$PATH"
fi

stage() {
  local id=$1
  mkdir -p "$website/.deploy/releases/$id"
  tar -C "$fixture/source" -czf "$website/.deploy/releases/$id/site.tar.gz" .
}

printf 'first-page\n' > "$fixture/source/index.html"
printf 'first-asset\n' > "$fixture/source/_next/static/app.js"
printf 'first-release\n' > "$fixture/source/deployment-version.txt"
stage 1-1
bash "$script_dir/deploy.sh" "$website" 1-1
test "$(cat "$website/index.html")" = first-page
test "$(cat "$website/_next/static/app.js")" = first-asset
test "$(cat "$website/deployment-version.txt")" = first-release
test "$(cat "$website/.well-known/token")" = verification-token
test "$(cat "$website/server.conf")" = server-config
test "$(cat "$website/_next/static/old.js")" = old-hashed-resource

# Force an error after resources were changed: a website directory must not be
# replaced by an HTML file. All already-published files must then be restored.
mkdir "$website/blocked.html"
printf 'second-page\n' > "$fixture/source/index.html"
printf 'second-asset\n' > "$fixture/source/_next/static/app.js"
printf 'new-resource\n' > "$fixture/source/_next/static/new.js"
printf 'blocked-page\n' > "$fixture/source/blocked.html"
printf 'second-release\n' > "$fixture/source/deployment-version.txt"
stage 2-1
if bash "$script_dir/deploy.sh" "$website" 2-1; then
  echo 'Expected publishing to reject an existing directory.' >&2
  exit 1
fi
test "$(cat "$website/index.html")" = first-page
test "$(cat "$website/_next/static/app.js")" = first-asset
test ! -e "$website/_next/static/new.js"
test "$(cat "$website/deployment-version.txt")" = first-release
test "$(cat "$website/.deploy/current")" = 1-1
test -d "$website/blocked.html"
test "$(cat "$website/server.conf")" = server-config
echo 'Static publishing, preservation, and failure rollback tests passed.'
