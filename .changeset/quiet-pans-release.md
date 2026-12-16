---
'@avasapp/agent-bridge': patch
---

`/web` no longer ends up in Metro release bundles. Its ESM build is now picked by the `development` export condition instead of `import`, and React Native gets the CommonJS gate. A bundler that sets neither `development` nor `production` now gets the CommonJS gate, which reads `process.env.NODE_ENV` and picks the stub where neither that nor `process` exists.
