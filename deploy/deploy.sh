#!/usr/bin/env bash
set -Eeuo pipefail

deploy_root=$(realpath -e -- "${1:?Deployment directory is required}")
release_id=${2:?Release ID is required}
[[ $deploy_root != / && $release_id =~ ^[0-9]+-[0-9]+$ ]]
release_dir="$deploy_root/releases/$release_id"
[[ -d $release_dir && ! -L $release_dir ]]

# This lock also protects against deployments started outside GitHub Actions.
exec 9> "$deploy_root/.deploy.lock"
flock --wait 120 9
docker info > /dev/null
docker compose version

previous_release=''
if [[ -L $deploy_root/current ]]; then
  previous_release=$(readlink -f -- "$deploy_root/current")
  [[ $previous_release == "$deploy_root/releases/"* && -f $previous_release/compose.yaml ]]
elif [[ -e $deploy_root/current ]]; then
  echo 'Refusing to overwrite an existing non-symlink current path.' >&2
  exit 1
fi

image=$(cat "$release_dir/image.txt")
[[ $image =~ ^dianzibaojiang:[a-f0-9]{40}-[0-9]+-[0-9]+$ ]]
if [[ ! -f $deploy_root/.env ]]; then
  printf 'BIND_ADDRESS=127.0.0.1\nHOST_PORT=8080\n' > "$deploy_root/.env"
fi
# Snapshot port settings so rollback restores the old Compose configuration too.
cp -- "$deploy_root/.env" "$release_dir/.env"
compose() {
  local directory=$1
  shift
  env -u BIND_ADDRESS -u HOST_PORT APP_IMAGE="$(cat "$directory/image.txt")" \
    docker compose --project-name dianzibaojiang \
    --env-file "$directory/.env" --file "$directory/compose.yaml" "$@"
}

compose "$release_dir" config --quiet
docker image load --input "$release_dir/image.tar.gz"
docker image inspect "$image" > /dev/null
rm -f -- "$release_dir/image.tar.gz"

if compose "$release_dir" up --detach --wait --wait-timeout 90 --pull never; then
  if [[ -n $previous_release ]]; then
    ln -sfn -- "$previous_release" "$deploy_root/previous"
  fi
  ln -sfn -- "$release_dir" "$deploy_root/.current-next"
  mv -Tf -- "$deploy_root/.current-next" "$deploy_root/current"
  echo "Deployed $image successfully."
else
  echo 'New container failed its health check.' >&2
  compose "$release_dir" logs --tail=100 || true
  if [[ -n $previous_release ]]; then
    echo 'Restoring the previous release.' >&2
    if ! compose "$previous_release" up --detach --wait --wait-timeout 90 --pull never; then
      echo 'Rollback also failed; inspect Docker logs and available disk/ports.' >&2
    fi
  else
    compose "$release_dir" down || true
  fi
  exit 1
fi
