---
'@avasapp/agent-bridge': minor
---

Dials: hook names that work with the React Compiler. Call `dial.useNumber`, `dial.useColor`, `dial.useEnum`, `dial.useBoolean`, `dial.useText`, `dial.useToken` and `dial.useVariant`. The short names (`dial.number`, ...) still work but are deprecated: the React Compiler memoised them as plain calls and the component crashed with "Rendered fewer hooks than expected". `dials check` and the panel's file grouping find both forms.
