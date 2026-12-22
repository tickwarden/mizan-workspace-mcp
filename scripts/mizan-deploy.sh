#!/usr/bin/env bash
# Run from the repository root:  bash mizan-deploy.sh
#
# Layout:  Codespaces port -> proxy (FRONT_PORT) -> Mizan (BACKEND_PORT)
# BACKEND_PORT must match admin.port in your Mizan policy file.
#
# Options:
#   PUBLIC_PORT=1   make the forwarded port public
#   OPEN_LINK=0     print the Claude connector link without opening it
set -euo pipefail

FRONT_PORT="${FRONT_PORT:-8787}"
BACKEND_PORT="${BACKEND_PORT:-8788}"
BRANCH="${BRANCH:-fix/origin-check}"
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

# 2) Remove the temporary debug line (never commit it), then apply the fix
sed -i 's|console.error("ORIGIN-DEBUG",[^;]*);||' src/input.js
sed -i "s/'referrer-policy':'no-referrer'/'referrer-policy':'same-origin'/" src/input.js

# 3) Test
env -u MIZAN_PUBLIC_URL npm test

# 4) Commit and push to a separate branch, not main
if [[ "$(git branch --show-current)" == "main" ]]; then
  git switch "$BRANCH" 2>/dev/null || git switch -c "$BRANCH"
fi
if ! git diff --quiet HEAD -- src/input.js; then
  git commit \
    -m "fix: send Origin on input form submit (referrer-policy same-origin)" \
    -m "Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01B1X3XfdMPFfSTz7Z2fngWS" \
    -- src/input.js
fi
git push -u origin HEAD

# 5) Stop the old Mizan server (the proxy is left running)
PATTERN='(cli\.js|mizan) +(serve .*--http|admin)'
if pgrep -f "$PATTERN" >/dev/null; then
  pkill -TERM -f "$PATTERN" || true
  for _ in {1..20}; do pgrep -f "$PATTERN" >/dev/null || break; sleep 0.5; done
  pgrep -f "$PATTERN" >/dev/null && die "The old server did not stop."
fi
listening "$BACKEND_PORT" && die "Port $BACKEND_PORT is still in use."

# 6) Start Mizan in the background
nohup setsid node src/cli.js serve --http >>"$LOG" 2>&1 &

check() {
  curl -fsS -o /dev/null -H "Host: $HOST" \
    "http://127.0.0.1:$1/.well-known/oauth-authorization-server" 2>/dev/null
}
ok=0
for _ in {1..20}; do check "$BACKEND_PORT" && { ok=1; break; }; sleep 0.5; done
[[ $ok == 1 ]] || { tail -n 20 "$LOG"; die "Mizan is not answering on port $BACKEND_PORT."; }

# 7) Start the proxy only if nothing is on the front port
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

# 8) Optional: port visibility
if [[ "${PUBLIC_PORT:-0}" == 1 && -n "${CODESPACE_NAME:-}" ]]; then
  gh codespace ports visibility "${FRONT_PORT}:public" -c "$CODESPACE_NAME"
fi

# 9) Claude "Add custom connector" link, prefilled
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
