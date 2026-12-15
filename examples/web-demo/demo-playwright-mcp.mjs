// The web demo without agent-bridge: the same checks as flows/demo.flow.mjs,
// done the way an agent does them with Playwright MCP alone. It looks up refs
// in a snapshot and clicks and types through the UI, changes the fake backend
// and reloads to change the flag and the data, and has the backend push the
// live message. No model in the loop on either side.
//   PORT=5301 BRIDGE=0 npm run serve        # in another terminal: a page without the bridge
//   npm run demo:playwright-mcp             # CDP=9222 drives a Chrome you started instead
import { tmpdir } from 'node:os'
import { playwrightMcp } from './mcp.mjs'

const BASE = process.env.BASE ?? 'http://localhost:5301'
const browser = process.env.CDP ? ['--cdp-endpoint', `http://127.0.0.1:${process.env.CDP}`] : ['--headless', '--isolated']
const mcp = await playwrightMcp([...browser, '--output-dir', `${tmpdir()}/web-demo-playwright-mcp`])

const admin = (path, body) =>
  fetch(`${BASE}/admin/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })

// Snapshot, then find the ref of `role "name"` the way an agent reads one.
const snapshot = () => mcp.call('browser_snapshot')
const refOf = async (role, name) => {
  const snap = await snapshot()
  const line = snap.split('\n').find((l) => l.includes(`${role} "${name}`) && l.includes('[ref='))
  if (!line) throw new Error(`no ${role} "${name}" in the snapshot`)
  return line.match(/\[ref=([^\]]+)\]/)[1]
}
const click = async (role, name) => mcp.call('browser_click', { element: `${role} ${name}`, target: await refOf(role, name) })
const type = async (name, text) => mcp.call('browser_type', { element: name, target: await refOf('textbox', name), text })
const waitFor = (text) => mcp.call('browser_wait_for', { text })
const waitGone = (textGone) => mcp.call('browser_wait_for', { textGone })
const reload = () => mcp.call('browser_evaluate', { function: '() => location.reload()' })

const plants = [
  { id: 's1', name: 'Orchid', species: 'Phalaenopsis', emoji: '🥀', waterInDays: -3 },
  { id: 's2', name: 'Fern with a name long enough to wrap', species: 'Nephrolepis', emoji: '🌿', waterInDays: 0 },
  { id: 's3', name: 'Cactus', species: 'Echinopsis', emoji: '🌵', waterInDays: 60 },
]

const timings = []
const t0 = performance.now()
const step = async (label, action) => {
  const start = performance.now()
  try {
    await action()
  } catch (error) {
    throw new Error(`${label}: ${error.message}`)
  }
  const ms = performance.now() - start
  timings.push({ label, atMs: Math.round(start - t0), ms: Math.round(ms) })
  console.log(`${String(timings.length).padStart(2, '0')} ${label.padEnd(24)} ${(ms / 1000).toFixed(2).padStart(6)} s`)
}

try {
  await step('open Plants', async () => {
    await mcp.call('browser_navigate', { url: `${BASE}/#/` })
    await waitFor('3 plants')
  })
  await step('flag: Shop off', async () => {
    await admin('state', { flags: { shop: false } })
    await reload()
    await waitGone('Shop')
  })
  await step('Shop tab gone?', async () => {
    if ((await snapshot()).includes('link "Shop"')) throw new Error('Shop tab still there')
  })
  await step('dark mode', async () => {
    await click('link', 'Settings')
    await click('button', 'Dark')
    await click('link', 'Plants')
  })
  await step('tap +', () => click('button', '+ Add plant'))
  await step('save empty form', () => click('button', 'Save plant'))
  await step('error shown?', () => waitFor('Name is required'))
  await step('type name', () => type('Name', 'Fiddle leaf fig'))
  await step('type days', () => type('Water every days', '7'))
  await step('save', () => click('button', 'Save plant'))
  await step('new plant listed?', () => waitFor('Fiddle leaf fig'))
  await step('seed edge cases', async () => {
    await admin('state', { plants })
    await reload()
    await waitFor('3 plants')
  })
  await step('overdue pill?', () => waitFor('3 days late'))
  await step('open Inbox', () => click('link', 'Inbox'))
  await step('fake a live message', () =>
    admin('push', {
      channel: 'inbox:new',
      data: { id: 'demo-live', icon: '✨', title: 'Monstera has a new leaf', body: 'Spotted just now.', time: 'Now', unread: true },
    }),
  )
  await step('message shown?', () => waitFor('Monstera has a new leaf'))
  await step('undo everything', async () => {
    await admin('reset')
    await click('link', 'Settings')
    await click('button', 'Light')
    await click('link', 'Inbox')
    await reload()
  })
  await step('inbox back to real', async () => {
    await waitFor('Fern is thirsty')
    await waitGone('Monstera has a new leaf')
  })
} finally {
  mcp.close()
}
const wall = (performance.now() - t0) / 1000
console.log(`${timings.length} steps, ${wall.toFixed(1)} s wall`)
