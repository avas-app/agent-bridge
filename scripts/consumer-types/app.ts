// Consumes the built package the way an Expo app does: its types through
// `exports`, and the app's own imports resolving each library's ESM types.
import * as Ably from 'ably'
import { QueryClient } from '@tanstack/query-core'
import { io } from 'socket.io-client'
import { createStore } from 'zustand/vanilla'
import { configureStore } from '@reduxjs/toolkit'
import { createStore as createJotaiStore, atom } from 'jotai'

import { startAgentBridge, daemonTransport } from '@avasapp/agent-bridge/nitro-ui'
import { startAgentBridge as startWebBridge, useAgentBridge as useWebBridge } from '@avasapp/agent-bridge/web'
import { ablyTools } from '@avasapp/agent-bridge/ably'
import { socketIoTools } from '@avasapp/agent-bridge/socket.io'
import { queryTools } from '@avasapp/agent-bridge/tanstack-query'
import { jotaiTools } from '@avasapp/agent-bridge/jotai'
import { bridgeReducer, reduxTools } from '@avasapp/agent-bridge/redux'
import { storeTools } from '@avasapp/agent-bridge/zustand'
import { createStorageTools } from '@avasapp/agent-bridge/storage'
import { localStorageTools, sessionStorageTools } from '@avasapp/agent-bridge/web-storage'
import { createStoreTools } from '@avasapp/agent-bridge/store'
import { dial, DialsOverlay, useDials } from '@avasapp/agent-bridge/dials'
import { wrapFetch } from '@avasapp/agent-bridge/network'

queryTools(new QueryClient())
ablyTools(new Ably.Realtime({ key: 'app.key:secret', autoConnect: false }))
socketIoTools(io('http://localhost:1', { autoConnect: false }))
storeTools({ settings: createStore(() => ({ theme: 'dark' })) })
jotaiTools(createJotaiStore(), { count: atom(0), double: atom((get) => 1) })
reduxTools(configureStore({ reducer: bridgeReducer((s: { n: number } = { n: 0 }) => s) }))

const cache = new Map<string, string>()
createStorageTools({
  name: 'cache',
  keys: () => [...cache.keys()],
  read: (key) => cache.get(key),
  write: (key, value) => cache.set(key, value),
  remove: (key) => cache.delete(key),
})
localStorageTools({ redact: ['token'] })
sessionStorageTools()
let state = { n: 0 }
createStoreTools({ get: () => state, set: (next) => (state = next as typeof state) })

useDials({ theme: { tokens: () => ({ a: 1 }), labels: { a: 'A' } } })
export const overlay = DialsOverlay()
export const Card: () => string = dial.variant('card', { a: () => 'a', b: () => 'b' }, 'a')
export const accent: string = dial.token('accent', 'color.accent', '#fff')
export const size: number = dial.number('size', 4, { min: 0 })
export const Card2: () => string = dial.useVariant('card2', { a: () => 'a', b: () => 'b' }, 'a')
export const accent2: string = dial.useToken('accent2', 'color.accent', '#fff')
export const size2: number = dial.useNumber('size2', 4, { min: 0 })
export const mode: 'a' | 'b' = dial.useEnum('mode', 'a', ['a', 'b'])
export const on: boolean = dial.useBoolean('on', true)
export const label: string = dial.useText('label', 'x') + dial.useColor('tint', '#000')

export const apiFetch: (url: string) => Promise<Response> = wrapFetch(
  (url: string, _init?: { stream?: boolean }) => fetch(url),
)

// @ts-expect-error not a QueryClient
queryTools({})

startAgentBridge({ transports: [daemonTransport()], tools: { ping: () => 'pong' } })

export const stopWeb: () => void = startWebBridge({ name: 'page' })
export const webHook: () => void = () => useWebBridge()
