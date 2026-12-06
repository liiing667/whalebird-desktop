#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Node 22+ can strip the type annotations in this dependency-free acceptance
# script. Older Node test runners can use the same script through tsx/esbuild.
node --no-warnings scripts/run_stream_timeline_gap_flow.ts
