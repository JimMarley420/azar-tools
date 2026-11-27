#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

echo "[azar-skip] rebuild: npm install"
npm install --no-audit --no-fund

echo "[azar-skip] starting server.js"
exec node server.js
