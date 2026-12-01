#!/usr/bin/env bash
set -Eeuo pipefail

for name in DEPLOY_PATH SSH_HOST SSH_PRIVATE_KEY SSH_USER APP_IMAGE RELEASE_ID; do
  if [[ -z ${!name:-} ]]; then
    echo "Missing required setting: $name" >&2
    exit 1
  fi
done
SSH_PORT=${SSH_PORT:-22}
[[ $SSH_PORT =~ ^[0-9]{1,5}$ ]] && (( 10#$SSH_PORT > 0 && 10#$SSH_PORT <= 65535 ))
[[ $SSH_HOST =~ ^[a-zA-Z0-9][a-zA-Z0-9.:-]*$ ]]
[[ $SSH_USER =~ ^[a-zA-Z0-9_][a-zA-Z0-9_-]*$ ]]
[[ $RELEASE_ID =~ ^[0-9]+-[0-9]+$ ]]
[[ $APP_IMAGE =~ ^dianzibaojiang:[a-f0-9]{40}-[0-9]+-[0-9]+$ ]]
if [[ $DEPLOY_PATH != /* || $DEPLOY_PATH == / || $DEPLOY_PATH =~ [[:cntrl:]] ]]; then
  echo 'DEPLOY_PATH must be an absolute, dedicated directory (not /).' >&2
  exit 1
fi

umask 077
work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
printf '%s\n' "$SSH_PRIVATE_KEY" | tr -d '\r' > "$work_dir/key"
unset SSH_PRIVATE_KEY
# Fail immediately for an invalid or passphrase-protected key.
ssh-keygen -y -P '' -f "$work_dir/key" > /dev/null

if [[ -n ${SSH_KNOWN_HOSTS:-} ]]; then
  printf '%s\n' "$SSH_KNOWN_HOSTS" > "$work_dir/known_hosts"
else
  echo '::warning::SSH_KNOWN_HOSTS is unset; trusting the host key scanned for this run. Set this repository variable to pin a verified host key.'
  ssh-keyscan -T 10 -p "$SSH_PORT" -H "$SSH_HOST" > "$work_dir/known_hosts"
fi
test -s "$work_dir/known_hosts"
ssh_options=(
  -i "$work_dir/key" -p "$SSH_PORT" -l "$SSH_USER"
  -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes
  -o "UserKnownHostsFile=$work_dir/known_hosts" -o ConnectTimeout=15
  -o ServerAliveInterval=15 -o ServerAliveCountMax=4
)

# Quote for the remote login shell, including paths containing spaces or quotes.
quote() { printf "'%s'" "${1//\'/\'\\\'\'}"; }
release_dir="${DEPLOY_PATH%/}/releases/$RELEASE_ID"
quoted_root=$(quote "$DEPLOY_PATH")
quoted_release=$(quote "$release_dir")
quoted_script=$(quote "$release_dir/deploy.sh")

mkdir "$work_dir/bundle"
docker image save "$APP_IMAGE" | gzip -1 > "$work_dir/bundle/image.tar.gz"
printf '%s\n' "$APP_IMAGE" > "$work_dir/bundle/image.txt"
cp compose.yaml deploy/deploy.sh "$work_dir/bundle/"

# The server receives a built image; it needs neither Git/Node nor registry access.
tar -C "$work_dir/bundle" -cf - . | ssh "${ssh_options[@]}" "$SSH_HOST" \
  "umask 077; mkdir -p -- $quoted_root/releases && mkdir -- $quoted_release && tar -xf - -C $quoted_release"
ssh "${ssh_options[@]}" "$SSH_HOST" \
  "bash $quoted_script $quoted_root '$RELEASE_ID'"
