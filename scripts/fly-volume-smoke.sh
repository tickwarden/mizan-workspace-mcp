#!/usr/bin/env bash
set -euo pipefail

image="${1:-mizan-fly-smoke}"
suffix="${GITHUB_RUN_ID:-local}-$$"
volume="mizan-state-smoke-$suffix"
container="mizan-volume-smoke-$suffix"

cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker volume create "$volume" >/dev/null
# Match a freshly provisioned Fly volume: the mount root is owned by root.
docker run --rm --user 0:0 --entrypoint sh --volume "$volume:/state" "$image" -c 'chown root:root /state'

docker run --detach --name "$container" \
  --volume "$volume:/state" \
  --env MIZAN_ADMIN_PASSWORD=ci-only-temporary-password \
  --env MIZAN_PUBLIC_URL=https://127.0.0.1:8787 \
  "$image" >/dev/null

for attempt in $(seq 1 20); do
  if docker exec "$container" node --input-type=module -e 'const r=await fetch("http://127.0.0.1:8787/healthz");const d=await r.json();if(!r.ok||d.ok!==true||d.service!=="mizan-workspace-mcp")process.exit(1);' 2>/dev/null; then
    docker exec "$container" node --input-type=module -e 'import fs from "node:fs";import {execFileSync} from "node:child_process";const actual=Number(/^Uid:\s+(\d+)/m.exec(fs.readFileSync("/proc/1/status","utf8"))[1]);const expected=Number(execFileSync("id",["-u","node"],{encoding:"utf8"}).trim());if(actual!==expected)process.exit(1);'
    test "$(docker exec "$container" stat -c %U /state)" = "node"
    echo "Fly volume startup smoke test passed."
    docker exec --user node "$container" sh -c "$(cat "$(dirname "$0")/image-tools.sh")"
    exit 0
  fi
  sleep 1
done

docker logs "$container"
echo "::error::The image did not start with a root-owned persistent volume."
exit 1
