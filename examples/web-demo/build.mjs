// Bundles src/ into public/ with esbuild, so the example runs with no framework CLI.
import { build } from 'esbuild'

await build({
  entryPoints: ['src/app.tsx'],
  outdir: 'public',
  bundle: true,
  splitting: true,
  format: 'esm',
  conditions: ['development'],
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
  logLevel: 'info',
})
