#!/usr/bin/env bash
#
# Runs the desktop notification identity / focus dedupe verification without
# requiring node_modules: the self-contained modules and the test are copied
# into a temporary directory, relative imports are rewritten with explicit
# .ts extensions and Node's native TypeScript support executes them.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_DIR="${ROOT_DIR}/renderer/utils/desktop-notification"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/desktop-notification-test.XXXXXX")"
trap 'rm -rf "${WORK_DIR}"' EXIT

cp "${SRC_DIR}"/*.ts "${WORK_DIR}/"

# Node ESM needs explicit file extensions; the project sources intentionally
# use bundler style extensionless imports.
for file in "${WORK_DIR}"/*.ts; do
  sed -i -E "s|from '(\\./[a-zA-Z-]+)'|from '\\1.ts'|g" "${file}"
done

node --experimental-strip-types "${WORK_DIR}/desktop-notification.test.ts"
