---
'@avasapp/agent-bridge': minor
---

`screen.*` works on web pages that use `@avasapp/agent-bridge/web` and react-dom, with no DevTools hook needed: `data-testid`, `aria-*`, labels, `onClick` and form fields are read as testID, label, onPress and inputs. `style` and `script` contents are not read as text.
