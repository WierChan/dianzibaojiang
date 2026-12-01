#!/usr/bin/env bash
set -Eeuo pipefail
umask 022

deploy_root=$(realpath -e -- "${1:?Website directory is required}")
release_id=${2:?Release ID is required}
[[ $deploy_root != / && $release_id =~ ^[0-9]+-[0-9]+$ ]]
release_dir="$deploy_root/.deploy/releases/$release_id"
[[ -d $release_dir && ! -L $release_dir ]]

exec 9> "$deploy_root/.deploy/deploy.lock"
flock --wait 120 9
site_dir="$release_dir/site"
backup_dir="$release_dir/backup"
mkdir -- "$site_dir" "$backup_dir"
tar -xzf "$release_dir/site.tar.gz" -C "$site_dir"
test -s "$site_dir/index.html"
test -s "$site_dir/deployment-version.txt"
test -z "$(find "$site_dir" -type l -print -quit)"

# Only generated files are replaced. Keep .well-known, server configuration,
# unrelated files, and old hashed assets still used by open browser tabs.
changed=()
temporary_file=''
rollback() {
  local status=$?
  trap - ERR
  set +e
  echo 'Publishing failed; restoring files replaced by this release.' >&2
  [[ -z $temporary_file ]] || rm -f -- "$temporary_file"
  local relative
  for relative in "${changed[@]}"; do
    if [[ -f $backup_dir/$relative ]]; then
      cp -p -- "$backup_dir/$relative" "$deploy_root/$relative"
    else
      rm -f -- "$deploy_root/$relative"
    fi
  done
  exit "$status"
}
trap rollback ERR

publish_file() {
  local source=$1 relative target
  relative=${source#"$site_dir/"}
  target="$deploy_root/$relative"
  mkdir -p -- "$(dirname -- "$target")"
  if [[ -e $target || -L $target ]]; then
    # Do not replace directories or follow an existing file symlink.
    test -f "$target"
    test ! -L "$target"
    mkdir -p -- "$(dirname -- "$backup_dir/$relative")"
    cp -p -- "$target" "$backup_dir/$relative"
  fi
  changed+=("$relative")
  temporary_file=$(mktemp "$(dirname -- "$target")/.deploy-file.XXXXXX")
  install -m 644 -- "$source" "$temporary_file"
  mv -fT -- "$temporary_file" "$target"
  temporary_file=''
}

# Upload resources first; HTML and the public release marker are switched last.
while IFS= read -r -d '' file; do
  publish_file "$file"
done < <(find "$site_dir" -type f ! -name '*.html' ! -name deployment-version.txt -print0)
while IFS= read -r -d '' file; do
  publish_file "$file"
done < <(find "$site_dir" -type f -name '*.html' -print0)
publish_file "$site_dir/deployment-version.txt"
trap - ERR
rm -f -- "$release_dir/site.tar.gz"
printf '%s\n' "$release_id" > "$deploy_root/.deploy/current"
echo "Published ${#changed[@]} static files to the configured website directory."
