#!/bin/sh
# The runtime marker must be in a Debug build of examples/ios and nowhere in a Release one.
# Needs Xcode and XcodeGen.
set -eu
cd "$(dirname "$0")/../../../examples/ios"
marker=AGENT_BRIDGE_NATIVE_RUNTIME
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
has_marker() { grep -r -a -l "$marker" "$work/$1/Build/Products/$1-iphonesimulator/AgentBridgeExample.app"; }
has_marker Debug >/dev/null || { echo "$marker missing from the Debug app" >&2; exit 1; }
if has_marker Release; then
  echo "$marker found in the Release app" >&2
  exit 1
fi
echo "$marker: in the Debug app, not in the Release app"
