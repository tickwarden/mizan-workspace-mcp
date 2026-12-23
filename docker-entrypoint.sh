#!/bin/sh
set -eu

# Fly.io secrets can provide the complete JSON policy without baking it into
# the image. Keep the generated file readable only by the unprivileged app user.
if [ -n "${MIZAN_CONFIG_JSON:-}" ]; then
  config_path="${MIZAN_CONFIG:-/config/config.json}"
  mkdir -p "$(dirname "$config_path")"
  umask 077
  printf '%s' "$MIZAN_CONFIG_JSON" > "$config_path"
fi

exec "$@"
