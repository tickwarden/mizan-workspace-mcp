#!/bin/sh
# AI-written (Claude). A new volume is owned by root; hand it to the unprivileged user.
set -eu
mkdir -p /data/state /data/workspace
chown -R node:node /data
exec su-exec node "$@"
