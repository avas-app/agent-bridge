import { resolve } from 'node:path'

export default {
  build: { rollupOptions: { input: [resolve(import.meta.dirname, 'index.html'), resolve(import.meta.dirname, 'frame.html')] } },
}
