// Run by compiler.test.ts in its own process: dials.test.ts mocks `react`, and bun shares module mocks across files.
// Compiles a component with the React Compiler, renders it twice, sets a dial and prints JSON: { ok, texts, error? }.
import { transformSync } from '@babel/core'
import { Window } from 'happy-dom'

const source = process.argv[2]!

const window = new Window()
Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })

const out = transformSync(source, {
  filename: 'Probe.js',
  babelrc: false,
  configFile: false,
  plugins: [['babel-plugin-react-compiler', { panicThreshold: 'all_errors' }]],
})!.code!

const React = await import('react')
const runtime = await import('react/compiler-runtime')
const { createRoot } = await import('react-dom/client')
const { dial, dialTools } = await import('../index')

const modules: Record<string, unknown> = { react: React, 'react/compiler-runtime': runtime, dials: { dial } }
// Turn `import { a as b } from 'x'` into a lookup so the compiled code can run through `new Function`.
const body = out
  .replace(/import \{([^}]*)\} from ["']([^"']+)["'];?/g, (_, names: string, from: string) => {
    const binds = names.split(',').map((n) => n.trim().replace(/\s+as\s+/, ': '))
    return `const { ${binds.join(', ')} } = __modules[${JSON.stringify(from)}];`
  })
  .replace(/export function (\w+)/, 'return function $1')

const Probe = new Function('__modules', body)(modules) as (p: { n: number }) => unknown
const compiled = out.includes('compiler-runtime')

const container = document.createElement('div')
const root = createRoot(container as never)
const texts: string[] = []
let error: string | undefined
const errors: string[] = []
console.error = (...a: unknown[]) => errors.push(a.map(String).join(' '))
try {
  for (const n of [1, 2]) {
    await React.act(() => root.render(React.createElement(Probe as never, { n })))
    texts.push(container.textContent ?? '')
  }
  const set = dialTools()['dial.set'] as { run: (...a: unknown[]) => unknown }
  await React.act(() => void set.run('probe.mode', 'b'))
  texts.push(container.textContent ?? '')
} catch (e) {
  error = (e as Error).message
}
error ??= errors.find((e) => /hooks/i.test(e))
process.stdout.write(JSON.stringify({ ok: !error, compiled, texts, error }))
process.exit(0)
