// A bare MCP stdio client for Playwright MCP: one JSON-RPC request per tool call.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export async function playwrightMcp(args = []) {
  const bin = new URL('./node_modules/.bin/playwright-mcp', import.meta.url).pathname
  const proc = spawn(bin, args, { stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = new Map()
  let id = 0
  createInterface({ input: proc.stdout }).on('line', (line) => {
    const msg = JSON.parse(line)
    waiting.get(msg.id)?.(msg)
    waiting.delete(msg.id)
  })
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const n = ++id
      waiting.set(n, (msg) => (msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)))
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n')
    })
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'web-demo', version: '0' } })
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  return {
    list: () => request('tools/list', {}),
    call: async (name, args = {}) => {
      const result = await request('tools/call', { name, arguments: args })
      const text = result.content.map((c) => c.text ?? '').join('\n')
      if (result.isError) throw new Error(`${name}: ${text.slice(0, 400)}`)
      return text
    },
    close: () => proc.kill(),
  }
}
