#!/usr/bin/env bash
# Run from the repository root:  bash mizan-deploy.sh
#
# Layout:  Codespaces port -> proxy (FRONT_PORT) -> Mizan (BACKEND_PORT)
# BACKEND_PORT must match admin.port in your Mizan policy file.
#
# Deploys origin/$BRANCH (default: main). Never edits, commits or pushes.
#
# Options:
#   BRANCH=name     deploy another branch from origin
#   PUBLIC_PORT=1   make the forwarded port public
#   OPEN_LINK=0     print the Claude connector link without opening it
set -euo pipefail

# Everything is inside main() so that updating this file mid-run is safe.
main() {

FRONT_PORT="${FRONT_PORT:-8787}"
BACKEND_PORT="${BACKEND_PORT:-8788}"
BRANCH="${BRANCH:-main}"
LOG="${LOG:-$HOME/mizan-server.log}"
PROXY_LOG="${PROXY_LOG:-$HOME/mizan-proxy.log}"
CONNECTOR_NAME="${CONNECTOR_NAME:-Mizan}"

die() { echo "ERROR: $*" >&2; exit 1; }
listening() { ss -ltnH "sport = :$1" | grep -q .; }

[[ -f src/cli.js && -f src/input.js ]] || die "Not in the repository root."

# 1) Check required variables BEFORE stopping anything
if [[ -z "${MIZAN_PUBLIC_URL:-}" ]]; then
  : "${CODESPACE_NAME:?MIZAN_PUBLIC_URL is unset and this is not a Codespace}"
  MIZAN_PUBLIC_URL="https://${CODESPACE_NAME}-${FRONT_PORT}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
fi
export MIZAN_PUBLIC_URL="${MIZAN_PUBLIC_URL%/}"
: "${MIZAN_ADMIN_PASSWORD:?not exported in this terminal}"
: "${MIZAN_GITHUB_CLIENT_SECRET:?not exported in this terminal}"
HOST="${MIZAN_PUBLIC_URL#https://}"

# 2) Run exactly what is on origin/$BRANCH
[[ -z "$(git status --porcelain --untracked-files=no)" ]] ||
  die "Uncommitted changes. Review with 'git diff HEAD', then 'git stash' them."
git fetch origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"
git switch "$BRANCH" 2>/dev/null || git switch -c "$BRANCH" --track "origin/$BRANCH"
git merge --ff-only "origin/$BRANCH" || die "Local $BRANCH has diverged from origin/$BRANCH."
[[ "$(git rev-parse HEAD)" == "$(git rev-parse "origin/$BRANCH")" ]] ||
  die "Local $BRANCH has commits that are not on origin/$BRANCH."
echo "Deploying: $(git log -1 --format='%h %s')"

# 3) Stop the old Mizan server (the proxy is left running)
PATTERN='(cli\.js|mizan) +(serve .*--http|admin)'
if pgrep -f "$PATTERN" >/dev/null; then
  pkill -TERM -f "$PATTERN" || true
  for _ in {1..20}; do pgrep -f "$PATTERN" >/dev/null || break; sleep 0.5; done
  pgrep -f "$PATTERN" >/dev/null && die "The old server did not stop."
fi
listening "$BACKEND_PORT" && die "Port $BACKEND_PORT is still in use."

# 4) Start Mizan in the background
nohup setsid node src/cli.js serve --http >>"$LOG" 2>&1 &

check() {
  curl -fsS -o /dev/null -H "Host: $HOST" \
    "http://127.0.0.1:$1/.well-known/oauth-authorization-server" 2>/dev/null
}
ok=0
for _ in {1..20}; do check "$BACKEND_PORT" && { ok=1; break; }; sleep 0.5; done
[[ $ok == 1 ]] || { tail -n 20 "$LOG"; die "Mizan is not answering on port $BACKEND_PORT."; }

# 5) Start the proxy only if nothing is on the front port
if ! listening "$FRONT_PORT"; then
  PROXY_JS='
const http=require("http");
const host=new URL(process.env.MIZAN_PUBLIC_URL).host;
const [front,back]=process.argv.slice(1).map(Number);
http.createServer((q,s)=>{
  const path=q.url.split("?")[0].replace(/[A-Za-z0-9_-]{32,}/,"***");
  const log=c=>console.log(new Date().toISOString(),q.method,path,c,q.headers.origin||"-");
  const p=http.request({host:"127.0.0.1",port:back,path:q.url,method:q.method,headers:{...q.headers,host}},r=>{
    log(r.statusCode);s.writeHead(r.statusCode,r.headers);s.flushHeaders();r.pipe(s);
  });
  p.on("error",()=>{log(502);s.writeHead(502);s.end();});
  q.pipe(p);
}).listen(front,"127.0.0.1");
'
  nohup setsid node -e "$PROXY_JS" "$FRONT_PORT" "$BACKEND_PORT" >>"$PROXY_LOG" 2>&1 &
  sleep 1
fi
check "$FRONT_PORT" || die "The proxy on port $FRONT_PORT is not reaching Mizan."

# 6) Optional: port visibility
if [[ "${PUBLIC_PORT:-0}" == 1 && -n "${CODESPACE_NAME:-}" ]]; then
  gh codespace ports visibility "${FRONT_PORT}:public" -c "$CODESPACE_NAME"
fi

# 7) Claude "Add custom connector" link, prefilled
ENCODED_URL="$(node -p 'encodeURIComponent(process.argv[1])' "${MIZAN_PUBLIC_URL}/mcp")"
ENCODED_NAME="$(node -p 'encodeURIComponent(process.argv[1])' "$CONNECTOR_NAME")"
LINK="https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${ENCODED_NAME}&connectorUrl=${ENCODED_URL}"

cat <<EOF

Server is up. Logs: $LOG (proxy, if started by this script: $PROXY_LOG)

GitHub OAuth App > Authorization callback URL (GitHub only allows manual edits):
  ${MIZAN_PUBLIC_URL}/oauth/github/callback
  https://github.com/settings/developers

Add to Claude (you still confirm and sign in):
  ${LINK}
EOF

if [[ "${OPEN_LINK:-1}" == 1 && -n "${BROWSER:-}" ]]; then
  "$BROWSER" "$LINK" || true
fi
}

main "$@"; exit
