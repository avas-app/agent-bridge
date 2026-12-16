import { defineConfig } from 'vite'

// Only needed because the package is linked from this repo (`file:../..`): an installed copy
// is pre-bundled and shares the app's React without it.
export default defineConfig({
  resolve: { dedupe: ['react', 'react-dom'] },
  optimizeDeps: { include: ['@avasapp/agent-bridge/dials'] },
})
