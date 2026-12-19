#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/prepare-ask-board.sh
pnpm install --frozen-lockfile
