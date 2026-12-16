// The README demo flow, ported to the web demo page: the same screen.* tools, on react-dom.
//   npx @avasapp/agent-bridge run flows/demo.flow.mjs              no pauses
//   PACE=paced npx @avasapp/agent-bridge run flows/demo.flow.mjs   holds each step for viewers
const HOLD_MS = { none: 0, paced: 1200 }[process.env.PACE ?? 'none'] ?? Number(process.env.PACE)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const plants = [
  { id: 's1', name: 'Orchid', species: 'Phalaenopsis', emoji: '🥀', waterInDays: -3 },
  { id: 's2', name: 'Fern with a name long enough to wrap', species: 'Nephrolepis', emoji: '🌿', waterInDays: 0 },
  { id: 's3', name: 'Cactus', species: 'Echinopsis', emoji: '🌵', waterInDays: 60 },
]

export default async ({ step, call }) => {
  // Each HUD line goes out alongside the step's own call and carries the
  // previous step's round trip, so a step still costs one round trip.
  let steps = 0
  let last = null
  const shown = async (label, tool, ...args) => {
    const hud = call('hud.push', label, last)
    // Awaited after the step: if both fail, this one must not count as unhandled.
    hud.catch(() => {})
    const t0 = performance.now()
    const value = await step(label, tool, ...args)
    last = performance.now() - t0
    steps += 1
    await hud
    if (HOLD_MS) {
      await call('hud.roundTrip', last)
      await sleep(HOLD_MS)
    }
    return value
  }
  const expectOnScreen = (result, wanted) => {
    if (result.onScreen !== wanted)
      throw new Error(`onScreen is ${result.onScreen}, wanted ${wanted}`)
  }

  // The page may only just have opened: wait for its first fetch.
  await call('screen.waitFor', 'Monstera')
  const flags = await call('query.get', ['flags'])
  await call('hud.show', 'agent-bridge · web-demo.flow.mjs')
  if (HOLD_MS) await sleep(HOLD_MS)
  const t0 = performance.now()

  await shown('open Plants', 'page.navigate', '/')
  await shown('flag: Shop off', 'query.pin', ['flags'], { ...flags, shop: false })
  expectOnScreen(await shown('Shop tab gone?', 'screen.findText', 'Shop', { exact: true }), 0)
  await shown('dark mode', 'store.call', 'settings', 'setTheme', 'dark')
  await shown('tap +', 'screen.press', 'add-plant')
  await shown('save empty form', 'screen.press', 'save-plant')
  await shown('error shown?', 'screen.waitFor', 'Name is required')
  await shown('type name', 'screen.fill', 'plant-name', 'Fiddle leaf fig')
  await shown('type days', 'screen.fill', 'water-days', '7')
  await shown('save', 'screen.press', 'save-plant')
  await shown('new plant listed?', 'screen.waitFor', 'Fiddle leaf fig')
  await shown('seed edge cases', 'query.pin', ['plants'], plants)
  expectOnScreen(await shown('overdue pill?', 'screen.findText', '3 days late'), 1)
  // Realtime: no server needed. Mute the live feed so nothing real lands
  // mid-demo, then send the app a message through its own socket handler.
  await shown('open Inbox', 'page.navigate', '/inbox')
  await shown('mute live feed', 'realtime.mute', 'inbox:new')
  await shown('fake a live message', 'realtime.emit', 'inbox:new', {
    id: 'demo-live', icon: '✨', title: 'Monstera has a new leaf',
    body: 'Spotted just now.', time: 'Now', unread: true,
  })
  await shown('message shown?', 'screen.waitFor', 'Monstera has a new leaf')
  await shown('undo everything', 'bridge.restore')
  // bridge.restore unmutes, but the faked message is app state now; a refetch
  // puts the inbox back to what the backend has.
  await shown('inbox back to real', 'query.refetch', ['inbox'])

  const wall = (performance.now() - t0) / 1000
  const summary = HOLD_MS
    ? `${steps} steps, paced for viewers`
    : `${steps} steps in ${wall.toFixed(1)} s, no pauses`
  await call('hud.setTitle', summary, last)
}
