#!/bin/sh
# The runtime marker must be in a Debug build of the package and nowhere in a Release one.
set -eu
cd "$(dirname "$0")/../../.."
marker=AGENT_BRIDGE_NATIVE_RUNTIME
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for config in debug release; do
  swift build -c "$config" --scratch-path "$work/$config" >/dev/null
done
objects() { find "$work/$1" -name '*.o' -path '*AgentBridge*'; }
for config in debug release; do
  [ -n "$(objects $config)" ] || { echo "no $config objects found" >&2; exit 1; }
done
objects debug | tr '\n' '\0' | xargs -0 grep -l "$marker" >/dev/null || { echo "$marker missing from the Debug build" >&2; exit 1; }
if objects release | tr '\n' '\0' | xargs -0 grep -l "$marker"; then
  echo "$marker found in the Release build" >&2
  exit 1
fi
echo "$marker: in Debug, not in Release"
