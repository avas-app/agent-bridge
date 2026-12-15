// Serves the demo page and its fake backend. One process per side, so the two
// recordings never share state.  PORT=5301 BRIDGE=0 node server.mjs
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const PORT = Number(process.env.PORT ?? 5301)
const BRIDGE = process.env.BRIDGE !== '0'
const LATENCY_MS = Number(process.env.LATENCY_MS ?? 150)
const dir = new URL('./public/', import.meta.url)

const initial = () => ({
  flags: { shop: true },
  plants: [
    { id: 'p1', name: 'Monstera', species: 'Monstera deliciosa', emoji: '🪴', waterInDays: 2 },
    { id: 'p2', name: 'Basil', species: 'Ocimum basilicum', emoji: '🌿', waterInDays: 0 },
    { id: 'p3', name: 'Snake plant', species: 'Dracaena trifasciata', emoji: '🌱', waterInDays: 9 },
  ],
  inbox: [
    { id: 'm1', icon: '💧', title: 'Fern is thirsty', body: 'Water it today to keep the fronds green.', time: '8:30', unread: true },
    { id: 'm2', icon: '☀️', title: 'Move Basil to the window', body: 'Sunny all afternoon.', time: 'Yesterday', unread: true },
    { id: 'm3', icon: '🌱', title: 'Snake plant is thriving', body: 'No water needed for 9 days.', time: 'Mon', unread: false },
  ],
})
let state = initial()
const streams = new Set()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const body = async (req) => {
  let s = ''
  for await (const chunk of req) s += chunk
  return s ? JSON.parse(s) : {}
}
const json = (res, value, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}
const push = (channel, data) => {
  for (const res of streams) res.write(`data: ${JSON.stringify({ channel, data })}\n\n`)
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const route = `${req.method} ${url.pathname}`
  try {
    if (route === 'GET /api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      res.write(': hi\n\n')
      streams.add(res)
      req.on('close', () => streams.delete(res))
      return
    }
    if (url.pathname.startsWith('/api/')) await sleep(LATENCY_MS)
    if (route === 'GET /api/flags') return json(res, state.flags)
    if (route === 'GET /api/plants') return json(res, state.plants)
    if (route === 'GET /api/inbox') return json(res, state.inbox)
    if (route === 'POST /api/plants') {
      const plant = { id: `p${Date.now()}`, emoji: '🪴', ...(await body(req)) }
      state.plants = [...state.plants, plant]
      return json(res, plant, 201)
    }
    // What an agent without the bridge has: change the backend, then reload.
    if (route === 'POST /admin/state') {
      Object.assign(state, await body(req))
      return json(res, { ok: true })
    }
    if (route === 'POST /admin/push') {
      const { channel, data } = await body(req)
      state.inbox = [data, ...state.inbox]
      push(channel, data)
      return json(res, { ok: true })
    }
    if (route === 'POST /admin/reset') {
      state = initial()
      return json(res, { ok: true })
    }
    if (req.method === 'GET') {
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
      let data = await readFile(new URL(file, dir))
      if (file === 'index.html') data = String(data).replace('%BRIDGE%', String(BRIDGE))
      const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
      return res.end(data)
    }
    json(res, { error: 'not found' }, 404)
  } catch (error) {
    console.error('Unhandled server error:', error)
    json(res, { error: 'internal server error' }, 500)
  }
}).listen(PORT, '127.0.0.1', () => console.log(`demo on http://localhost:${PORT} bridge=${BRIDGE}`))
