#!/usr/bin/env bash
set -euo pipefail
export SM75_CONSOLE_HOST="${SM75_CONSOLE_HOST:-0.0.0.0}"
export SM75_CONSOLE_PORT="${SM75_CONSOLE_PORT:-1615}"
export SM75_CONSOLE_ROOT="${SM75_CONSOLE_ROOT:-/var/lib/gpustack/panel}"
exec node /opt/sm75-workbench/console/server.mjs
