---
'@avasapp/agent-bridge': patch
'@avasapp/agent-bridge-nitro': minor
---

`screen.swipe` and `screen.pan` on NitroUI for iOS drag with real touch events, so they reach any view, fire real recognizers and fling. They used to move the scroll view under the start point and failed anywhere else. The reply says `via: "touch"`. Release builds have none of the touch code. Rebuild the app to get it.
