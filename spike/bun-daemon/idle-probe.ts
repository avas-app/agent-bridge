// A daemon whose heartbeat can be changed. IMPL=server|bun-server, HEARTBEAT_MS, PORT.
const { runAppDaemon } = await (process.env.IMPL === 'server'
  ? import('../../src/daemon/server')
  : import('../../src/daemon/bun-server'))
await runAppDaemon({ port: Number(process.env.PORT), heartbeatMs: Number(process.env.HEARTBEAT_MS ?? 5000) })
