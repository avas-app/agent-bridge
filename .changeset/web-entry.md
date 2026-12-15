---
'@avasapp/agent-bridge': minor
---

New `@avasapp/agent-bridge/web` entry: drive a browser page (Next.js, Vite or any React page), with a stub in production builds. `screen.*` works on react-dom pages (no DevTools hook needed; `data-testid`, `aria-*`, labels, `onClick` and form fields are read as testID, label, onPress and inputs).
