#!/usr/bin/env bash
# The existing daemon tests with their imports pointed at the Bun-native daemon, then every fixture through both.
set -euo pipefail
cd "$(dirname "$0")/../.."
gen=src/daemon/__tests__/zz-bun-native.gen.test.ts
# The one added line: the native daemon fails the call before the test starts listening for it.
trap 'rm -f "$gen"' EXIT
sed -e "s#'\.\./server'#'../bun-server'#" -e "s#'\.\./\.\./cli\.ts'#'../bun-cli.ts'#g" \
  -e "s#const call = b.call('hang')\$#&; call.catch(() => {})#" src/daemon/__tests__/daemon.test.ts >"$gen"
bun run generate >/dev/null
bun test "$gen"
bun test ./src/daemon/__tests__/daemon.test.ts
for impl in server bun-server; do DAEMON_IMPL=$impl bun test ./spike/bun-daemon/fixtures.test.ts; done
