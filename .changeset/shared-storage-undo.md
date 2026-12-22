---
'@avasapp/agent-bridge': patch
---

`createStorageTools` and `localStorageTools` / `sessionStorageTools` used under the same name on a web page now share one undo record, so `bridge.restore` puts back changes made through either.
