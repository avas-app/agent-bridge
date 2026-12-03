# App ↔ daemon protocol, version 1

How an app talks to `agent-bridge daemon`. Golden messages for every kind are in
[`protocol/fixtures/`](../protocol/fixtures); clients in any language should test against them.

## Transport

The app is the WebSocket client. It connects to `ws://<machine>:8099` (the daemon's
default is `127.0.0.1:8099`). Each text frame is one JSON object with a `type`.
Nothing else here depends on WebSocket.

- A receiver ignores a `type` it doesn't know, and extra fields.
- A malformed message from a connected app is ignored; a malformed first message is refused.
- The daemon sends WebSocket pings every 5 s and drops an app that stops answering.
- Without `--token`, the daemon rejects an upgrade whose `Origin` header is not a
  loopback or emulator host (`localhost`, `127.0.0.1`, `[::1]`, `10.0.2.2`, `10.0.3.2`).
  Sending no `Origin` is fine.

## Connection

1. The app opens the socket and sends `hello`.
2. The daemon answers `welcome`, or `error` and closes (code 1008).
3. The daemon sends `call` and `listTools`; the app sends `result`, `toolsChanged` and `event`.
4. When the socket drops, the app reconnects with backoff (the JS transport waits
   250 ms, doubling to 3 s, and resets after `welcome`) and sends `hello` again.
   Calls that were in flight are already failed; never replay their results.

## App → daemon

### `hello`

| field | | |
|---|---|---|
| `protocolVersion` | integer | `1` |
| `token` | string, optional | must equal the daemon's `--token`, when it has one |
| `device` | DeviceInfo | |

DeviceInfo:

| field | | |
|---|---|---|
| `deviceId` | string | random, new on every bridge start; unchanged when only the socket reconnects |
| `name` | string | the app's name |
| `platform` | string | `ios`, `android`, `web`, … |
| `protocol` | number | same as `protocolVersion` |
| `runtime` | optional | `rn`, `nitroui`, `ios`, `android` or `web` |
| `loadId` | string, optional | id of this code load; a JS reload or app restart changes it |
| `tools` | `{ name, description? }[]` | |

`name`, `platform` and `runtime` form the app's **pin**: how the CLI finds the same
app again after a reload or restart. Give two apps that run side by side different names.
When an app connects with the pin of one already connected, the daemon sends the older
one `listTools` and drops it if no `toolsChanged` arrives within 2 s.

### `result`

The answer to one `call`: `id` (the call's), `from` (`deviceId`), `ok`, `ms` (time spent
in the app). With `ok: true`, `value` is any JSON, or absent. With `ok: false`, `error` is a string.

Optional: `logs` (errors logged since the previous reply: `level` `error`|`warn`,
`message`, `at` in epoch ms, and optional `stack`, `during`, `after`), `loadId`,
`pending` (areas with something to undo), `journal` (number) and `journalData`
(see `src/shared/protocol.ts`).

### `toolsChanged`

`tools`: the full list. Send it in answer to every `listTools`, and whenever the list changes.

### `event`

`name` (string) and optional `data` (any JSON). Forwarded to clients attached to the app;
nothing is stored.

## Daemon → app

- `welcome`: `protocolVersion`.
- `error`: `code` (`unauthorized`, `protocol` or `bad-message`) and `message`.
- `call`: `id`, `tool`, optional `args` (array), and optional `journalAck` / `journalKey`
  strings that only the JS runtime's undo journal uses. Reply with exactly one `result`.
  Calls may overlap, and replies may come in any order.
- `listTools`: reply with `toolsChanged`.

## Fixtures

Each `<type>.json` has `from` (`app` or `daemon`), `valid` and `invalid` lists of
`{ name, message }`. `frames.json` holds raw frames that are invalid or must be ignored.

The CLI and MCP side of the daemon (its unix socket) is internal and may change.
