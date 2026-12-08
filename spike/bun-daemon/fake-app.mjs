// mem-bench/fake-app.mjs with a NAME, so 10 apps are 10 different pins.
const tools = Array.from({ length: 30 }, (_, i) => ({ name: `t.tool${i}`, description: 'x'.repeat(80) }))
tools.push({ name: 'bridge.ping', description: 'pong' })
const payload = { text: 'row '.repeat(500) }
const deviceId = 'bench' + Math.random().toString(36).slice(2, 8)
const ws = new WebSocket('ws://127.0.0.1:' + process.env.PORT)
ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', protocolVersion: 1, device: { deviceId, name: process.env.NAME, platform: 'ios', protocol: 1, runtime: 'rn', tools } }))
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.type === 'listTools') ws.send(JSON.stringify({ type: 'toolsChanged', tools }))
  else if (m.type === 'call') ws.send(JSON.stringify({ type: 'result', id: m.id, from: deviceId, ok: true, value: m.tool === 'bridge.ping' ? 'pong' : payload, ms: 0.1 }))
  else if (m.type === 'error') { console.error(m); process.exit(1) }
}
ws.onclose = () => process.exit(0)
