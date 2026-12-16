// Bundles the web gate with Rollup, as a resolver that sets neither export condition would.
// Rollup's commonjs hoists both requires, so only a replaced NODE_ENV keeps the bridge out.
import commonjs from '@rollup/plugin-commonjs'
import nodeResolve from '@rollup/plugin-node-resolve'
import replace from '@rollup/plugin-replace'
import { rollup } from 'rollup'

const MARKER = '@avasapp/agent-bridge/runtime'

async function bundle(define) {
  const build = await rollup({
    input: 'dist/entries/web.cjs',
    external: ['react'],
    onwarn: () => {},
    plugins: [
      define &&
        replace({ preventAssignment: true, values: { 'process.env.NODE_ENV': JSON.stringify('production') } }),
      nodeResolve(),
      commonjs(),
    ],
  })
  const { output } = await build.generate({ format: 'es' })
  return output.map((chunk) => chunk.code ?? '').join('\n')
}

const problems = []
if ((await bundle(true)).includes(MARKER)) problems.push('rollup with replace: the bridge is in the bundle')
if (!(await bundle(false)).includes(MARKER))
  problems.push('rollup without replace: no bridge in the bundle; update this check and docs/web.md')

if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log('Rollup release bundle OK.')
