# Troubleshooting

Run `agent-bridge doctor` first. It checks the whole setup without calling a tool, and each `fail` or `warn` comes with a fix. The entries below are the messages and symptoms the CLI and the daemon report.

## `Nothing is listening on localhost:8081. Metro is running on localhost:8131 (app: …).`

Nothing is on the default Metro address, and the CLI found Metro on another port (8081-8090, 8100-8199, or a running session's address).

Pass `--metro localhost:8131` or set `AGENT_BRIDGE_METRO=localhost:8131` on every command that doesn't go through the session. The CLI never connects there on its own, since another agent's Metro may be among them.

## `Nothing is listening on <host:port>, and no Metro answered on <host> ports 8081-8090 or 8100-8199.`

Metro isn't running anywhere the CLI looks on that host.

Start Metro, or if it runs elsewhere pass `--metro <host:port>` or set `AGENT_BRIDGE_METRO=<host:port>`.

## `No app is connected to Metro.` / `No app matches "<device>". Connected: …`

Metro is up but no app is attached, or the `--device` text matched nothing. The likely causes are added: the app isn't open or hasn't reloaded since the bridge was mounted, it uses another Metro, or `--device` doesn't match.

Open the app (or reload it) with the bridge mounted, or fix `--device`.

## `Mount useAgentBridge and reload; a release build has no bridge`

Metro sees a debugger target but the bridge doesn't answer: the hook isn't mounted, or the build is a release build (every entry compiles to an empty stub).

Mount `useAgentBridge` in a dev-only component and reload. A `tools` call fails with "agent-bridge isn't running" for the same reason.

## `Metro sees <app>; <app>: not checked (…)`

`doctor` found apps on Metro but didn't open a debugger to ask them: there are several, or a session may be using it.

Pass `--device <text>` to pick one, or run `agent-bridge tools`.

## `--timeout must be a positive number of milliseconds` / an unknown `--transport`

`--timeout` takes milliseconds without a unit: `5000`, not `5s`. Only `dials wait --timeout` is in seconds. `--transport` is `auto`, `daemon`, `expo` or `cdp`.

## `<app> is not connected; connected: …`

A session's app is gone (its deviceId changes on every reload, or it closed). A session never moves to another app on the same Metro.

Open the app; the next call reconnects, or run `agent-bridge session stop --name <name>`.

## `Metro closed the debugger socket. Origin sent: <origin>. Is that the host Metro advertises?`

Metro accepted the CDP upgrade and then dropped the socket, usually because the Origin isn't the host Metro advertises.

Check the Origin against the host Metro advertises (for Expo, the dev server's host).

## `the app reloaded during <tool>; it may or may not have run`

The connection dropped mid-call. Only read-only tools are repeated; a tool that changes state is not, so it may or may not have run. It also reads `the app disconnected` or `the connection dropped` when no reload is known.

Check the screen or state before calling again, so a press or submit never runs twice.

## `app reloaded; N pending restores lost: query`

A reload threw away the old runtime's undo state for everything not in storage. The session keeps only string `mmkv.set`/`mmkv.delete` changes and persisted zustand stores across a reload.

Redo that setup; those changes will not be undone. What was kept is reported as `app reloaded; kept N undos across the reload (...)`.

## `app not connected; reconnecting. Try again in a moment` / `The app is gone (...). Reconnecting failed: ...`

The session lost the app: Metro or the app is down, or it is mid-reload.

Wait a few seconds and call again; the session retries on its 5 s health check and on your next call. `session stop` still works.

## `No agent-bridge daemon answers on <path>`

A command tried the daemon first and none is running, or it runs with a different state directory.

Run `agent-bridge daemon`, and start it and the client with the same environment (`$AGENT_BRIDGE_STATE_DIR`).

## `No app is connected to the daemon on <listening>.` / `<app> is not connected to the daemon; connected: …`

No app has dialled in, or the app a session pinned is gone. An app keeps its place across reloads by its name, platform and runtime.

Open the app with `daemonTransport()`, and give apps that run side by side different names.

## `--host 0.0.0.0 is reachable by other machines, so it needs --token <secret>` / `--token must be at least 16 characters; --token auto makes one`

A non-loopback daemon host without a token, or a token under 16 characters.

Pass `--token <16+ characters>` or `--token auto` (which prints the line for the app); apps pass the same token to `daemonTransport({ token })`.

## `No Fabric UIManager found (React Native's old architecture, or a test renderer), so elements can't be measured.`

The screen tools measure with Fabric and need React Native's New Architecture.

`snapshot {all: true}` and `findText` still return text, without rects; enable the New Architecture for the tools that need positions.

## A bare React Native app on `--transport cdp` and another debugger tool take the socket from each other

Before React Native 0.85, Metro's debugger socket takes one client at a time, so the bridge and a tool that holds the debugger open (Argent's debugger tools, React Native DevTools) can take it from each other.

Use Expo's dev-tools socket, or React Native 0.85 and later, which let several debuggers attach.

## `Several sessions match (...); pick one by name`

More than one running session matches the project, Metro, device or transport.

Pass `--session <name>` (or `--name` for `session stop`/`status`), or narrow with `--metro`/`--device`.
