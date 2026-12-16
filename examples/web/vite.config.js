import { resolve } from 'node:path'

export default {
  build: { rollupOptions: { input: [resolve(import.meta.dirname, 'index.html'), resolve(import.meta.dirname, 'frame.html')] } },
  // The package is linked from this repo (`file:../..`), so it would otherwise load the repo's own React.
  resolve: { dedupe: ['react', 'react-dom'] },
}
