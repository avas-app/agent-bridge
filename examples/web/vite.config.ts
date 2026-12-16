import { defineConfig } from 'vite'

export default defineConfig({
  // The package is linked from this repo (`file:../..`), so it would otherwise load the repo's own React.
  resolve: { dedupe: ['react', 'react-dom'] },
})
