// Writes skills/agent-bridge/references/*.md from their source page under docs/.
//
// Each source page marks the agent-facing part with <!-- agent:start -->/<!-- agent:end -->;
// without those markers the whole page is used. A <!-- agent:skip:start -->/<!-- agent:skip:end -->
// block is left out of the reference (people-only detail).
//
// Relative links are rewritten so they work from the skill folder: a link to a page
// that has a reference points at that reference, anything else points at its GitHub URL.
// SKILL.md is hand-written and is not touched.
//
// With --check, writes nothing and fails when a reference is stale or a link does not resolve.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const refDir = join(root, 'skills/agent-bridge/references')
const blob = 'https://github.com/avas-app/agent-bridge/blob/main/'

const START = '<!-- agent:start -->'
const END = '<!-- agent:end -->'
const SKIP_START = '<!-- agent:skip:start -->'
const SKIP_END = '<!-- agent:skip:end -->'

/** reference file under references/ -> source page under docs/. */
export const references = [
  ['adapters.md', 'docs/adapters.md'],
  ['device.md', 'docs/device-events.md'],
  ['dials.md', 'docs/dials.md'],
  ['diagnostics.md', 'docs/agents/diagnostics.md'],
  ['flows.md', 'docs/agents/flows.md'],
  ['large-data.md', 'docs/agents/large-data.md'],
  ['network.md', 'docs/agents/network.md'],
  ['realtime.md', 'docs/realtime.md'],
  ['restore.md', 'docs/agents/restore.md'],
  ['screen.md', 'docs/agents/screen.md'],
  ['state.md', 'docs/agents/state.md'],
  ['web.md', 'docs/web.md'],
  ['webview.md', 'docs/webviews.md'],
  ['writing-scenarios.md', 'docs/scenarios.md'],
]

const docToRef = new Map(references.map(([ref, doc]) => [doc, ref]))

/** Everything the reference keeps: the agent section, minus any skip block. */
export function extract(docText) {
  let body = docText
  if (body.includes(START)) {
    const from = body.indexOf(START) + START.length
    const to = body.indexOf(END, from)
    if (to === -1) throw new Error(`${START} without ${END}`)
    body = body.slice(from, to)
  }
  let out = ''
  for (let rest = body; ; ) {
    const from = rest.indexOf(SKIP_START)
    if (from === -1) {
      out += rest
      break
    }
    out += rest.slice(0, from)
    const to = rest.indexOf(SKIP_END, from)
    if (to === -1) throw new Error(`${SKIP_START} without ${SKIP_END}`)
    rest = rest.slice(to + SKIP_END.length)
  }
  return out.replace(/^\s+/, '').replace(/\s+$/, '')
}

/** A relative link becomes its reference file, or the page's GitHub URL. */
export function rewriteLinks(text, doc) {
  return text.replace(/(!?\[[^\]]*\]\()([^)\s]+)(\))/g, (whole, open, target, close) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#') || target.startsWith('//'))
      return whole
    const hash = target.indexOf('#')
    const path = hash === -1 ? target : target.slice(0, hash)
    const anchor = hash === -1 ? '' : target.slice(hash)
    const resolved = posix.normalize(posix.join(posix.dirname(doc), path))
    const ref = docToRef.get(resolved)
    return ref ? `${open}${ref}${anchor}${close}` : `${open}${blob}${resolved}${anchor}${close}`
  })
}

/** The generated reference file for one source page. */
export function render(doc, docText) {
  let body = extract(docText)
  if (!/^#\s/.test(body)) {
    const title = docText.match(/^#\s.+$/m)?.[0]
    if (title) body = `${title}\n\n${body}`
  }
  return `<!-- Generated from ${doc}. Edit that file, not this one; run \`bun run generate\`. -->\n\n${rewriteLinks(body, doc)}\n`
}

const slug = (heading) =>
  heading
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')

/** Every relative link in the generated references names a file that exists (and a heading that does). */
function checkLinks() {
  const problems = []
  const headings = (file) =>
    [...readFileSync(file, 'utf8').matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map((m) => slug(m[1]))
  for (const [ref] of references) {
    const text = readFileSync(join(refDir, ref), 'utf8')
    for (const [, target, anchor] of text.matchAll(/\]\(([^)#\s]*)(#[^)\s]+)?\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue
      const file = target === '' ? join(refDir, ref) : join(refDir, target)
      if (target !== '' && !existsSync(file)) {
        problems.push(`${ref}: ${target} does not exist`)
        continue
      }
      if (anchor && !headings(file).includes(anchor.slice(1)))
        problems.push(`${ref}: ${target || ref}${anchor} not found`)
    }
  }
  return problems
}

export function generate() {
  const outputs = []
  for (const [ref, doc] of references) {
    const docText = readFileSync(join(root, doc), 'utf8')
    outputs.push([join(refDir, ref), render(doc, docText)])
  }
  return outputs
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes('--check')
  const outputs = generate()
  const known = new Set(references.map(([ref]) => ref))
  const problems = []

  for (const [file, next] of outputs) {
    const current = existsSync(file) ? readFileSync(file, 'utf8') : null
    if (current === next) continue
    if (check) problems.push(`${posix.relative(root, file)} is stale`)
    else writeFileSync(file, next)
  }
  for (const name of readdirSync(refDir))
    if (name.endsWith('.md') && !known.has(name)) problems.push(`${name} is not in the reference list`)

  if (check) {
    if (!problems.length) problems.push(...checkLinks())
    if (!problems.length) {
      console.log('Generated references are up to date.')
    } else {
      console.error(`${problems.join('\n')}\nRun \`bun run generate\`.`)
      process.exit(1)
    }
  } else {
    console.log(`Generated ${outputs.length} references.`)
  }
}
