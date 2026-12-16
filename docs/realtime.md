# Realtime

<!-- agent:start -->

The realtime tools let an agent see realtime messages, send the app a fake one, and stop real ones from overwriting a state it set up. They work with any library.

With Ably or socket.io, pass the client where you create it, **before the app subscribes**. Listeners added earlier stay invisible.

```ts
import { ablyTools } from '@avasapp/agent-bridge/ably'
import { socketIoTools } from '@avasapp/agent-bridge/socket.io'

export const ably = new Ably.Realtime(options)
export const realtimeDevTools = ablyTools(ably)     // or socketIoTools(socket)

// in AgentBridge: tools: { ...realtimeDevTools, ... }
```

## WebSocket and EventSource

For an app that uses the browser APIs directly, pass the instance where you create it:

```ts
import { eventSourceTools } from '@avasapp/agent-bridge/eventsource'
import { webSocketTools } from '@avasapp/agent-bridge/websocket'

export const socket = new WebSocket(url)
export const realtimeDevTools = webSocketTools(socket)   // or eventSourceTools(new EventSource(url))

// in AgentBridge: tools: { ...realtimeDevTools, ... }
```

The channel is the event: `message` on a WebSocket, and `message` or a named event such as `price` on an EventSource. `realtime.emit` delivers a `MessageEvent` (a string goes as is, anything else is JSON), a JSON object or array in a payload is shown parsed in the log so credentials redact, and `realtime.connection` fakes `readyState` and fires the matching events: `open`/`close` on a WebSocket, `open`/`error` on an EventSource. `["closed", {"code": 1006}]` sets the WebSocket close event.

Each listener is wrapped as it is added and keeps its place and options; `realtime.restore` leaves the wrappers passing through, puts `send` and `readyState` back, and the next `realtime.*` call taps again. A listener added with `addEventListener` before the tap stays invisible. On React Native, pass a polyfill such as `react-native-sse`.

With any other library, or your own subscribe layer, wrap each listener:

```ts
import { createRealtimeTap } from '@avasapp/agent-bridge/realtime'

export const realtimeTap = createRealtimeTap()   // tools: { ...realtimeTap.tools }

export function subscribe(channel: string, onMessage: (message: Message) => void) {
  const { listener, unsubscribe } = realtimeTap.wrap(channel, onMessage)
  const off = client.subscribe(channel, listener)
  return () => { off(); unsubscribe() }
}
```

```sh
npx @avasapp/agent-bridge call realtime.channels
npx @avasapp/agent-bridge call realtime.mute '"order-42"'                       # the real feed goes quiet
npx @avasapp/agent-bridge call realtime.emit '["order-42", {"name": "status", "data": {"status": "arrived"}}]'
npx @avasapp/agent-bridge call realtime.log '{"channel": "order-42"}'
npx @avasapp/agent-bridge call realtime.connection '"disconnected"'             # null goes back
```

- `realtime.emit` runs the app's own handlers. Copy the shape of a real message from `realtime.log` before you emit one, and open the screen that subscribes first: `emit` fails and lists the live channels when nothing listens on yours. Ably gets an Ably message shaped like one ably-js decodes (`{ id, name, data, timestamp, action, version, annotations }` plus what you pass, e.g. `clientId`, `connectionId`, `extras`; `name` is the event name, there is no `event` field), socket.io gets the arguments after the event name (`["chat", "a", "b"]` calls `listener("a", "b")`), and `createRealtimeTap` gets the value as is, or what its `toMessage` option builds.
- `realtime.mute` drops real messages; injected ones still get through unless you pass `{ "dropInjected": true }`. `"*"` mutes every channel.
- `realtime.connection` fakes a state through the client's own events (Ably's `connection.on` and `connection.state`, socket.io's `connect` / `disconnect`) and drops real messages until the state is `connected` again. Ably channel states don't follow. `socket.connected` keeps its real value: socket.io reads it itself, and faking it would hold real traffic back until the next reconnect.
- `realtime.log` keeps the last 50 messages, and logs a message once however many listeners get it. Messages the app sends (`socket.emit`, Ably `channel.publish`) are logged too with `sent: true`, so you can check the app sent X. `socket.emit` logs `data` as the list of arguments, once per call even with `retries`. Payloads are copied and cut, and in both directions object keys such as `token`, `password` or `authorization` show `[redacted]` unless you pass `{"full": true}`, which shows everything. Only object keys are redacted: a plain string payload is logged as it is, so a `token=…` inside a string is not hidden. They are logged before the real send, on the channels the adapter has seen. A custom tap logs its own with `tap.sent(channel, {event?, data?})` or `tapOutgoing(tap, target, {methods, channel, describe})`.
- `createRealtimeTap` takes `describe` (what to log), `toMessage` (what `emit` delivers), `channelInfo` (extras for `realtime.channels`), `connection` (to add `realtime.connection`) and `namespace` (for a second tap).
- socket.io `onAny` listeners don't get injected events.
- `bridge.restore` unmutes channels and ends a faked connection state.

<!-- agent:skip:start -->

## Writing an adapter

To patch a client instead of wrapping each listener, name its add and remove methods and say which channel a call is for. `tapListeners` handles the bookkeeping and every remove form (all, by event, by listener). `realtimeAdapter` patches each client once. A Pusher-style `channel.bind(event, fn)` is this much:

```ts
import { createRealtimeTap, realtimeAdapter, tapListeners } from '@avasapp/agent-bridge/realtime'

export const pusherTools = realtimeAdapter((channel: Channel, options: {}) => {
  const tap = createRealtimeTap()
  tapListeners(tap, channel, {
    add: 'bind',
    remove: 'unbind',
    channel: ([event]) => `${channel.name}:${event}`,   // undefined leaves a call alone
  })
  return tap
})
```

Pass `accepts` when a listener filters by event, and `message: 'args'` when the message is every argument (as in socket.io). `fakeableConnection(client, { property, events, states, announce })` adds `realtime.connection`: it fakes the state property and silences the client's own change events while a fake is on. Pass `fakeProperty: false` if the client reads that property itself to decide whether to deliver or send. [`src/adapters/`](../src/adapters) has the Ably and socket.io adapters built this way.

<!-- agent:skip:end -->

<!-- agent:end -->
