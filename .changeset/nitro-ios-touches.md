---
'@avasapp/agent-bridge': patch
'@avasapp/agent-bridge-nitro': minor
---

On NitroUI for iOS, `screen.swipe` drags with real touch events, and so does `screen.pan` on a view with no pan recognizer. A drag now reaches any view, fires real recognizers and flings; it used to move the scroll view under the start point and fail anywhere else. The reply says `via: "touch"`. Release builds have none of the touch code. Update both packages and rebuild the app.
