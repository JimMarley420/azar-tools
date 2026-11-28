#!/usr/bin/env bash
set -euo pipefail
image=azarremote-relay:ci
container=azarremote-relay-smoke
docker build -t "$image" server
trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$container" -e V2_ALLOWED_ORIGINS=chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa "$image" >/dev/null
for i in $(seq 1 40); do
  state=$(docker inspect --format '{{.State.Health.Status}}' "$container")
  if [ "$state" = healthy ]; then break; fi
  if [ "$state" = unhealthy ] || [ "$(docker inspect --format '{{.State.Running}}' "$container")" != true ]; then
    docker logs "$container"
    exit 1
  fi
  sleep 1
done
test "$(docker inspect --format '{{.State.Health.Status}}' "$container")" = healthy
docker exec "$container" node -e '
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { WebSocket } = require("ws");
(async () => {
  const ws = new WebSocket("ws://127.0.0.1:4051/v2");
  try {
    await once(ws, "open", {signal: AbortSignal.timeout(3000)});
    const reply = once(ws, "message", {signal: AbortSignal.timeout(3000)});
    ws.send(JSON.stringify({id:"smoke", type:"create"}));
    assert.equal(JSON.parse((await reply)[0]).type,"result");
  } finally { ws.terminate(); }
})().catch(e => { console.error(e.message); process.exitCode=1; });'
