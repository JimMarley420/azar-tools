#!/usr/bin/env bash
set -euo pipefail
image=azarremote-relay:ci
container=azarremote-relay-smoke
docker build -t "$image" server
archive_dir=$(mktemp -d)
trap 'docker rm -f "$container" >/dev/null 2>&1 || true; rm -rf "$archive_dir"' EXIT
docker run -d --name "$container" -e V2_ALLOWED_ORIGINS=chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa -e V2_SOURCE_DOWNLOAD=true "$image" >/dev/null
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
docker cp "$container:/app/relay-source.tar.gz" "$archive_dir/relay-source.tar.gz"
expected=(.dockerignore Dockerfile LICENSE.txt SOURCE-README.md package.json package-lock.json v2/overlay.html v2/overlay.js v2/server.cjs)
diff <(printf '%s\n' "${expected[@]}" | LC_ALL=C sort) <(tar -tzf "$archive_dir/relay-source.tar.gz" | LC_ALL=C sort)
for file in "${expected[@]}"; do
  tar -xOzf "$archive_dir/relay-source.tar.gz" "$file" | cmp - "server/$file"
done
docker exec "$container" node -e '
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { WebSocket } = require("ws");
(async () => {
  const source = await fetch("http://127.0.0.1:4051/source", {signal: AbortSignal.timeout(3000)});
  assert.equal(source.status, 200);
  assert.deepEqual(Buffer.from(await source.arrayBuffer()), readFileSync("/app/relay-source.tar.gz"));
  const ws = new WebSocket("ws://127.0.0.1:4051/v2");
  try {
    await once(ws, "open", {signal: AbortSignal.timeout(3000)});
    const reply = once(ws, "message", {signal: AbortSignal.timeout(3000)});
    ws.send(JSON.stringify({id:"smoke", type:"create"}));
    assert.equal(JSON.parse((await reply)[0]).type,"result");
  } finally { ws.terminate(); }
})().catch(e => { console.error(e.message); process.exitCode=1; });'
