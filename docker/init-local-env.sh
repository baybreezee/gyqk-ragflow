#!/usr/bin/env bash
# Initialize a fresh local deployment. Never replace an existing configuration.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
if [[ -e .env || -L .env ]]; then
  echo 'docker/.env already exists. Keeping it unchanged.' >&2
  exit 1
fi
tmp="$(mktemp .env.local.XXXXXXXX)"
trap 'rm -f "$tmp"' EXIT
while IFS= read -r line || [[ -n "$line" ]]; do
  case "$line" in
    *_PASSWORD=__GENERATE__)
      random="$(openssl rand -hex 16)"
      line="${line%%=*}=Gy9${random}"
      ;;
  esac
  printf '%s\n' "$line"
done < .env.example > "$tmp"
ln "$tmp" .env
printf '%s\n' 'Created docker/.env. Keep this file private and back it up separately.'
