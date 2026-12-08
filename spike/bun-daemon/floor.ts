// Floor: Bun.serve and Bun.listen with no daemon behind them.
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { port: { type: 'string' } } })
Bun.serve({
  port: Number(values.port),
  hostname: '127.0.0.1',
  fetch: (req, server) => (server.upgrade(req, { data: undefined }) ? undefined : new Response(null, { status: 426 })),
  websocket: {
    idleTimeout: 0,
    sendPings: false,
    message: (ws, data) => {
      if (JSON.parse(String(data)).type === 'hello') ws.send('{"type":"welcome","protocolVersion":1}')
    },
  },
})
Bun.listen({ unix: `${process.env.AGENT_BRIDGE_STATE_DIR}/floor.sock`, socket: { data() {} } })
