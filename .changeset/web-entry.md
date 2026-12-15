---
'@avasapp/agent-bridge': minor
---

New `@avasapp/agent-bridge/web` entry: drive a plain browser page, with a stub in production builds. `screen.*` works on react-dom pages (no DevTools hook needed; `data-testid`, `aria-*`, labels, `onClick` and form fields are read as testID, label, onPress and inputs).
