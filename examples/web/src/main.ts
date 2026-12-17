import { registerFrame, webviewTools } from '@avasapp/agent-bridge/dom'
import { dialTools } from '@avasapp/agent-bridge/dials'
import { historyRouterTools } from '@avasapp/agent-bridge/history-router'
import { startAgentBridge, daemonTransport } from '@avasapp/agent-bridge/web'

import { mountCard, theme } from './card'

const status = document.getElementById('status')!

const path = document.getElementById('path')!
const showPath = () => (path.textContent = location.pathname)
window.addEventListener('popstate', showPath)
showPath()

function drawPng(text: string): string {
  const canvas = document.createElement('canvas')
  canvas.width = 240
  canvas.height = 120
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#2d6a4f'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#fff'
  ctx.font = '20px sans-serif'
  ctx.fillText(text, 16, 66)
  return canvas.toDataURL('image/png')
}

// The same server under its other name is a second origin.
const mini = document.getElementById('mini') as HTMLIFrameElement
const other = location.hostname === 'localhost' ? '127.0.0.1' : 'localhost'
mini.src = `${location.protocol}//${other}:${location.port}/frame.html`
registerFrame(mini, { name: 'mini', allowedOrigins: [new URL(mini.src).origin] })

startAgentBridge({
  name: 'web example',
  // Only needed when the daemon runs with --token, e.g. for a page on another host.
  transports: [daemonTransport({ token: import.meta.env.VITE_AGENT_BRIDGE_TOKEN || undefined })],
  tools: {
    ...webviewTools(),
    ...historyRouterTools(),
    // dial.* tools, to tune the card from `agent-bridge dials serve`. An empty object in a release build.
    ...dialTools({ theme }),
    'demo.hello': {
      description: 'Says hello and shows the name on the page. Args: [name?]',
      run: (name = 'agent') => {
        status.textContent = `Hello, ${name}`
        return `Hello, ${name}`
      },
    },
    'demo.png': {
      description: 'A PNG of the given text, drawn in the page. Args: [text?]',
      run: (text = 'agent-bridge') => ({ image: drawPng(String(text)), width: 240, height: 120 }),
    },
  },
})

mountCard(document.getElementById('card')!)
