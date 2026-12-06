#!/bin/sh
# The runtime marker and the private-API names must be in a Debug build of examples/ios and nowhere in a Release one.
# Needs Xcode and XcodeGen.
set -eu
sources="$(cd "$(dirname "$0")/.." && pwd)/Sources/AgentBridgeDebugAX"
cd "$(dirname "$0")/../../../examples/ios"
marker=AGENT_BRIDGE_NATIVE_RUNTIME
# Every private name AgentBridgeDebugAX looks up at runtime: a string passed to NSSelectorFromString,
# NSClassFromString, symbol(, method(, call( or `in:`, kept when private (underscore, IOHID, BKS, a path).
private_names=$(grep -rhoE -e '(NSSelectorFromString|NSClassFromString|symbol)\("[^"]+"' -e '(method|call)\([^",]+, "[^"]+"' \
  -e 'in: "[^"]+"' "$sources" | sed -E 's/.*"([^"]+)"$/\1/' | grep -E '^(_|IOHID|BKS)|/' | sort -u)
[ "$(echo "$private_names" | wc -l)" -ge 10 ] || { echo "found too few private names in $sources" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
xcodegen generate >/dev/null
for config in Debug Release; do
  xcodebuild build -project AgentBridgeExample.xcodeproj -scheme AgentBridgeExample -configuration "$config" \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath "$work/$config" -quiet >"$work/$config.log" 2>&1 ||
    { cat "$work/$config.log" >&2; exit 1; }
  [ -x "$work/$config/Build/Products/$config-iphonesimulator/AgentBridgeExample.app/AgentBridgeExample" ] ||
    { echo "no $config app binary" >&2; exit 1; }
done
# The whole bundle: Xcode puts a Debug app's code in a separate dylib.
has_marker() { grep -r -a -l -F -e "$2" "$work/$1/Build/Products/$1-iphonesimulator/AgentBridgeExample.app"; }
for name in $marker $(echo "$private_names"); do
  has_marker Debug "$name" >/dev/null || { echo "$name missing from the Debug app" >&2; exit 1; }
  if has_marker Release "$name" >/dev/null; then
    echo "$name found in the Release app" >&2
    exit 1
  fi
done
echo "$marker and the private API names: in the Debug app, not in the Release app"
