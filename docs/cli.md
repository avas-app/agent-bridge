# The CLI, flows and the client

```sh
npx @avasapp/agent-bridge session start            # hold one connection; call/tools/run reuse it
npx @avasapp/agent-bridge tools
npx @avasapp/agent-bridge scenarios                # setups the app defines, e.g. signedIn
npx @avasapp/agent-bridge call scenario.apply '["signedIn", {"user": {"name": "Ada"}}]'
npx @avasapp/agent-bridge call query.pin '[["features"], {"beta": false}]'
npx @avasapp/agent-bridge call screen.press '"add-plant"'
npx @avasapp/agent-bridge call screen.fill '["plant-name", "Fiddle leaf fig"]'
npx @avasapp/agent-bridge call screen.waitFor '"Name is required"'
npx @avasapp/agent-bridge call query.get '["feed"]' --out feed.json   # big result to a file; prints size and shape
npx @avasapp/agent-bridge run flows/add-plant.flow.mjs --strict   # fail if the app logged an error
npx @avasapp/agent-bridge session stop             # runs bridge.restore, then disconnects
npx @avasapp/agent-bridge session stop --dry-run   # lists what it would undo, keeps the session
```

**Skip npx for agents.** `npx` loads npm's config on every call. If the project's `.npmrc` has keys npm doesn't know, each call prints `npm warn Unknown project config …` into the agent's output, and npx adds process startup. The installed bin does neither: run `./node_modules/.bin/agent-bridge …` (with bun too: `bunx agent-bridge` fetches an unrelated npm package of that name) in place of `npx @avasapp/agent-bridge` in every command here.

**Timing checks and long sequences.** Every CLI call is a new process, roughly 90–100 ms with the bin and 280–320 ms through `npx` on one Linux box ([benchmarks](benchmarks.md#cli-overhead)), all of it startup rather than the bridge. For a timing check, or more than a handful of calls, write a flow file and use `agent-bridge run`: it pays startup once and prints how long each step took.

```js
// flows/back-nav.flow.mjs
export default async ({ step }) => {
  await step('open detail', 'router.navigate', '/plants/1')
  await step('go back', 'router.back')          // its time is printed in the step list
  await step('list shown', 'screen.waitFor', 'My plants')
}
```

```sh
./node_modules/.bin/agent-bridge run flows/back-nav.flow.mjs   # one line per step: number, label, time
```

## init

```sh
npx @avasapp/agent-bridge init                 # in the app; --dir apps/mobile from a monorepo root
npx @avasapp/agent-bridge init --dry-run       # print the actions and the files; change nothing
npx @avasapp/agent-bridge init --json          # for agents: a report on stdout, no prompts
```

It exits 1 outside a React Native app, and at a monorepo root it names the workspaces to pass with `--dir`. Otherwise it:

- installs `@avasapp/agent-bridge` as a dev dependency with the app's package manager (`--no-install` prints the command);
- writes `src/dev/agent-bridge.tsx` (`dev/` without a `src/`, `.js` without TypeScript, `--out` to choose, relative to the current directory and inside the app; never under `app/`), wired for what it finds: Expo transports, expo-router, TanStack Query and WebViews. Zustand stores, MMKV instances, AsyncStorage, SecureStore and (in a React Navigation app without expo-router) `navTools(navigationRef)` go in as comments: Zustand and MMKV often hold tokens, so add `redact` first (AsyncStorage and SecureStore have no `redact`: list only the keys the agent needs), and `navTools` needs the container ref from your own code, which `init` cannot import. Ably and socket.io get a TODO naming the file that creates the client, or are wired directly if that file already exports `socketIoTools(…)` / `ablyTools(…)`;
- asks once whether to wire `networkTools()`, which patches `fetch` and `XMLHttpRequest` in dev builds. `--network` / `--no-network` answer up front. With `--json`, `--yes`, `CI=true` or no terminal it stays off and the report lists it under `choices`. With it on, the file gets an `offline` scenario;
- scaffolds `flows/smoke.flow.mjs`, `flows/README.md` and a `"flow": "agent-bridge run"` script, and keeps flows out of oxlint and a simple ESLint flat config (other configs get the line to add printed). It adds `**/*.flow.*` to tsconfig `exclude` only when that config would type check `.mjs` files at all, and prints the change instead when the config `extends` another without its own `exclude` (one here would replace the inherited list);
- runs `npx skills add avas-app/agent-bridge` (`--no-skill` skips it). The install and the skill each time out (5 and 2 minutes) with a warning;
- prints the two lines to mount it in your root layout, never editing it, and the first commands to run.

If the app already calls `useAgentBridge` or imports `@avasapp/agent-bridge`, it writes no bridge file (pass `--out` to get one anyway) and reports where under `existing`.

A second run skips files that exist and reports libraries added since then, and whether the root component imports the bridge file yet. Generated files carry a hash in their first line: `--force` regenerates one only while it is unedited, and otherwise writes `<file>.new` beside it to compare. `--network` and `--no-network` only change a bridge file init writes in that run; for one that exists, the report gives the lines to add by hand.

`--json` prints one object:

```ts
{
  ok: boolean,                    // false when the install failed (the exit code is then 1)
  version: string, dryRun: boolean,
  app: { dir, name, packageManager, detected: string[] },
  files: [{ path, status: 'written' | 'skipped' | 'patched' | 'unchanged' | 'manual' | 'appended', note? }],
  install: { status: 'present' | 'installed' | 'not-run' | 'failed', command, error? },
  skill: { status: 'added' | 'not-run' | 'failed', command, plugin: string[], error? },
  mount: { file: string | null, mounted: boolean, snippet, note },
  choices: { network: { enabled, open, why, flag?, lines?, note? } },  // open: ask the user
  commented: [{ adapter, items: string[], why }],
  todos: string[],
  missing: string[],              // re-run: detected libraries the bridge file doesn't wire
  existing: string[],             // files that already use the bridge
  scenarios: string[],            // what the bridge file defines, e.g. ['offline']
  runFrom: string,                // run `next` from here, relative to the cwd
  next: [{ step, command? }],
  prompt: string,
}
```

On an error it prints `{ ok: false, error, workspaces? }` and exits 1. With `--dry-run` it adds `contents`: each file it would write.

## Big results and arguments

`call screen.snapshot` prints one line per element (`button #save "Save plant" disabled`) instead of JSON with a rect for each, to keep the output short. `--json` (or `'{"format":"json"}'`, or `--out`) gives the JSON back; `{"kinds":["button"]}` and `{"within":"card"}` narrow it. `connect()` and flows still get the JSON, and so do `call --batch` and the REPL. `--out file` with `'{"format":"text"}'` writes the text; `--json` with `{"format":"text"}` is an error. Text over 32 KB is summarised like JSON (`--full` prints it).

`call` prints a result over 32 KB as a summary (`resultTooLarge`, size, shape, a hint) instead of flooding the terminal: pass `--out <file>` to write it to a file, or `--full` to print it. Flows and `connect()` always get the full value. To keep big values small at the source, `query.get` takes a last `{ pages: [from, to] }` (an infinite query's pages, `to` exclusive, with `totalPages`) or `{ path: "pages.0.items" }`, and `net.mocks` cuts response bodies over ~2 KB like `net.log` (`{ full: true }` returns them whole).

The shell caps one argument at about 128 KB on Linux (`Argument list too long`). `call <tool> @args.json` reads the arguments from a file, and `@-` from stdin, with the inline rules: an array is the argument list, any other JSON value is one argument. With several words each is one argument and `@feed.json` is that file's JSON as it is: `call net.mock '"/feed"' @feed.json`. A bare word that starts with `@` is always a path; write a string like that as JSON (`'"@user"'`). A missing file or invalid JSON fails before connecting and names the path. `call --batch` lines take `@file` as their whole argument list (relative to the cwd; `@-` isn't allowed there, stdin carries the calls).

## Metro address

Commands connect to `--metro host:port`, else `$AGENT_BRIDGE_METRO`, else `localhost:8081`. When nothing listens there, the error checks Metro's `/status` on ports 8081-8090 and 8100-8199 and on running sessions' addresses (within a second) and names what it found, with its apps: `Nothing is listening on localhost:8081. Metro is running on localhost:8131 (app: …). Pass --metro localhost:8131 or set AGENT_BRIDGE_METRO=localhost:8131.` It never connects there on its own, since another agent's Metro may be among them. "No app is connected" and "No app matches" add the likely causes (the app isn't open or hasn't reloaded, another Metro, a `--device` that doesn't match) and any other Metro with apps.

## Daemon

Apps with no Metro or debugger (NitroUI, native) dial out to a daemon instead; a React Native app can too, with `transports: [daemonTransport()]`.

```sh
agent-bridge daemon                                    # apps connect to ws://127.0.0.1:8099
agent-bridge daemon --host 0.0.0.0 --token "$SECRET"   # other machines; apps pass daemonTransport({ token })
agent-bridge daemon --host 0.0.0.0 --token auto        # makes a token and prints the line for the app
```

It runs until Ctrl-C or SIGTERM, or with `--idle <duration>` until it has had no app, client or session for that long (`agent-bridge mcp` [starts one this way](#mcp-server)); `--port` changes the port. It also holds the MCP servers' sessions: stopping it runs `bridge.restore` for each (not for those started with `--keep`), while killing it with SIGKILL restores none. A token must be at least 16 characters. While it runs, every command, flow and the MCP server list its apps first, then Expo's, then CDP's (`--transport daemon` skips Metro). An app keeps its place across reloads and restarts by its name, platform and runtime, so give apps that run side by side different names.

The CLI and MCP reach it only through a unix socket with mode 0600, never TCP: `apps@daemon.sock` in the state directory (`$AGENT_BRIDGE_STATE_DIR`, else `$XDG_RUNTIME_DIR/agent-bridge`, else `<tmp>/agent-bridge-<uid>`; a path too long for a socket moves to `/tmp/agent-bridge-<uid>/`). Start it and the client with the same environment. The app side is in [protocol.md](protocol.md).

## Batch and REPL

For a sequence of ad-hoc calls where a flow file is too much, `call --batch` reads one call per line from stdin (`tool args`, args as in `call`; blank lines and `#` lines are skipped; arguments that start like JSON but don't parse are reported as an error line rather than sent as a string) and prints one JSON line per call over a single connection:

```sh
printf '%s\n' 'router.navigate /inbox' 'screen.waitFor "Inbox"' | agent-bridge call --batch
# {"tool":"router.navigate","ok":true,"ms":1.8,"appMs":1,"value":{...}}
# {"tool":"screen.waitFor","ok":false,"ms":2003.1,"error":"..."}
```

`ms` is the client's round trip and `appMs` the time inside the app. `logs` and `notice` (what `call` prints on stderr) are added when present. It uses the running session under the same rules as `call`, or one direct connection. `--stop-on-error` stops at the first failed call; the exit code is 1 if any call failed. Results over 32 KB are summarised (`--full` prints them); `--out <dir>` (a new or empty directory) writes each call's full result to `<dir>/<n>-<tool>.json` and puts the file summary in `value`. Lines starting with `.` are the REPL's dot commands, run locally (`.tools`, `.time`, `.pending`, `.restore`, `.exit`), never sent to the app. Exiting early (`--stop-on-error`, or the reader closing stdout) doesn't wait for stdin.

`agent-bridge repl` is the same loop with a prompt: history (`~/.agent-bridge/repl_history`, last 500 lines, saved as you type), tab completion of tool names and dot commands, pretty-printed values with their timings, and errors in red. Dot commands: `.help`, `.tools [prefix]`, `.time <call> [xN]` (N runs, min/median/max), `.pending`, `.restore`, `.exit`. Ctrl-C clears the line, or, during a call or `.time`, stops waiting for it (the app may still finish the call); Ctrl-D or `.exit` leaves. `.time` runs at most 1000 times. When stdin is not a terminal, `repl` behaves exactly like `call --batch`, so piping into it is safe; prompt and colours also need stdout to be a terminal. `repl` takes no `--out`.

## Activity hook

`AGENT_BRIDGE_ON_ACTIVITY="<shell command>"`, or `--on-activity "<command>"` on `session start`, `call`, `run`, `repl` and `mcp`, runs a command after a tool call, for example to keep a leased simulator or a VPN session alive while an agent works. It runs at most once a minute per process (a session counts as one), in the project directory (the nearest `package.json`), in its own process group, with output discarded. A command still running after 30 s is stopped with everything it started, also when a one-off call has already exited. The session's 5 s health check and `bridge.ping` never trigger it. A call is never delayed or failed by the command. The first failure (a non-zero exit, a stop after 30 s, a command that can't start) is printed once on stderr, or logged for a session; a one-off call exits before its command ends, so it leaves a failure in a small file in the state directory and the next call in that project prints it (`... (on an earlier call)`). One-off calls without a session run it too. The command is shown in those warnings and, for the shell that runs it, in process lists: don't put secrets in it, use a script or a file. The daemon and the runner get it through the environment, not their arguments.

Through a session, the variable is read where `session start` runs and the session runs the command for every client's calls; `--on-activity` on a client (`call`, `run`, `repl`, `mcp`) adds a command run by that client. A session started without the variable has no hook: a client that has the variable set (and no `--on-activity`) warns once that nothing runs and tells you to stop the session and start it again with the variable. Only the environment variable and the flag set it; an app can't.

## Sessions

Where a session lives depends on what started it. `session start` runs it in a background process of its own. `agent-bridge mcp` has the [app daemon](#daemon) hold it, so that many MCP servers share one process; `session list` marks those `daemon pid <n>`, and `session status` and `session stop` work on both. One session drives one app, whichever kind it is.

A session stops itself, restore included, after 15 minutes without calls (`--idle`), and reconnects if the app reloads. It only reconnects to the app it started on (same name and platform; its deviceId changes on every reload): with that app gone, calls fail with `<app> is not connected; connected: …` rather than going to another app on the same Metro. After a reload the old runtime's undo state is gone, except what lives in storage: the session keeps a journal in its own memory (never in a file or the log) of string `mmkv.set`/`mmkv.delete` changes and of persisted zustand stores, and hands it to the new runtime, which then undoes them on `bridge.restore` as before. The next call's output says `app reloaded; kept N undos across the reload (...)`, and names keys the app changed since your write (left alone) or already back to the original, store keys that are not plain JSON or are hidden by `redact` (`not kept across reload`) and MMKV entries for a different instance id. For the rest it warns `app reloaded; N pending restores lost: query` (the areas that had something to undo), in the next call's output, failed or not, and in `session stop`. `session stop` right after a reload hands the journal over first (up to three tries if a store is still hydrating), so the restore still undoes it, and so does a mid-session `bridge.restore`, and a restore whose reply is lost is run again only if `bridge.pending` still shows something. One-off calls without a session have no journal and lose everything on a reload, as before. Every step of a reconnect is time-bounded (12 s per transport: daemon, Expo, then CDP), so a Metro that stops answering can't wedge the session: calls fail with `app not connected; reconnecting` or `The app is gone (...)` instead of hanging, the daemon's health check (every 5 s) and the next call each try again until the idle timeout, and `session stop` and SIGTERM always finish (a stop still tries one reconnect so `bridge.restore` can run). If the connection drops while a call is running, the session runs it again on the new connection only when it is read-only (`screen.snapshot`, `screen.findText`, `screen.waitFor`, `store.get`, `query.get`, `mmkv.get`, `net.log` without `clear`, and similar; a `screen.waitFor` repeat gets the time left, and a `{gone: true}` wait is not repeated after a reload). Any other tool, `bridge.restore` included, fails with `the app reloaded during <tool>; it may or may not have run` (`the app disconnected` or `the connection dropped` when no reload is known; a failed reconnect adds its reason), with the reload warning attached, so a press or submit never runs twice. The health check doesn't take the app's logged errors: they arrive with the next real call.

A `timeoutMs` in the options of `screen.waitFor` or `webview.waitFor`, longer than the call timeout (`--timeout`, default 10 s), such as `screen.waitFor '["Done", {"timeoutMs": 15000}]'`, stretches the call timeout to that plus 2 s (7 s for `webview.waitFor`, at most 10 minutes), so the app's own timeout error arrives instead of the client's. Other tools' arguments never change it. This applies to the CLI, sessions and `connect()`.

## MCP server

`agent-bridge mcp` serves the connected app's tools to an agent that prefers MCP tools over a shell. It speaks MCP over stdio (protocol 2025-06-18 and 2024-11-05; no batches) and writes nothing else to stdout. Connect failures go to stderr, once per distinct message.

```sh
claude mcp add agent-bridge -- ./node_modules/.bin/agent-bridge mcp   # Claude Code
codex mcp add agent-bridge -- ./node_modules/.bin/agent-bridge mcp    # Codex
```

Cursor, in `.cursor/mcp.json` (Codex also reads `[mcp_servers.agent-bridge]` with `command` and `args` in `~/.codex/config.toml`):

```json
{ "mcpServers": { "agent-bridge": { "command": "./node_modules/.bin/agent-bridge", "args": ["mcp"] } } }
```

Add `"--metro", "host:port"` to the args when Metro isn't on `localhost:8081`, and start the server in the app's project directory: the directory picks the session. Use the installed binary rather than `npx`, which can fetch a newer release than the one in the app (if you must, `npx -y @avasapp/agent-bridge@<the app's version> mcp`). It takes the same `--metro`, `--device`, `--transport`, `--timeout`, `--session` and `--no-session` options as the other commands.

- **Session.** It uses the project's running session, like `call`, and stays on that one by name once attached, even if another session starts. It never attaches to another server's `mcp-*` session. With none running it has the [app daemon](#daemon) open one for it, and when the server exits, or its process dies, that session runs `bridge.restore` (`--keep` leaves the app as it is). Reload notices, pending restores and the lost-reply rules are the session's. Servers attached to one session share it: stopping it (`session stop`, or its 15-minute idle time running out) runs `bridge.restore` for all of them, and only the first call to see a reload gets its notice. If the session a server was using stops, its next call fails once with a message saying so, and the call after that uses a new session.
- **Daemon.** With no daemon running, the server starts `agent-bridge daemon --idle 15m` in the background (apps connect to `127.0.0.1:8099`; its output is in `apps@daemon.log` in the state directory). To run your own with `--token`, `--host` or `--port`, start it before the agent, or stop the background one first (`ps` shows it as `agent-bridge … daemon --idle 15m`); it also exits by itself after 15 minutes with no app, client or session. A running daemon from an older release is replaced when it holds no session, has no token and listens on the default address. When no daemon can be used (it can't start, or an older one can't be replaced), the server says so once on stderr and holds the session in its own process, as before.
- **Opting out.** `--no-session` connects to the app directly, with no session and no daemon started. To keep a session out of the daemon, run `agent-bridge session start` in the project first: the server then uses that one, and `session stop` is what restores.
- **Tools.** Each app tool is an MCP tool with a dot-free name: `screen.snapshot` is `screen_snapshot` (the tool's `title` keeps the real name; a clash gets `_2`). Every tool takes `args`, an array of its arguments in order, and `full`. `screen_snapshot` returns one line per element; pass `args: [{"format": "json"}]` for JSON with rects. Whenever the list a client last received differs from the current one (the app reloaded, a different app connected, or an app connected whose tools differ from the list shown before), the server sends `notifications/tools/list_changed`. With no app connected the list is the built-in tools (`screen_*`, `app_*`, `bridge_*`, and `scenario_*`, which only an app that defines scenarios has), with their real descriptions, so a client that never re-reads the list still sees them; calling one then fails with `Not connected to the app` and the reason. Once an app connects the list is that app's own tools: built-ins it doesn't have (`scenario_*` when it defines no scenarios) drop out, and calling one anyway returns an error result saying the app has no such tool. `screen_capture` stays listed and errors without `react-native-view-shot`. Its adapter tools (`query_*`, `store_*`, `net_*`, ...) appear. `agent_bridge_status` is always listed, even with no app: it returns whether the server is connected, the app, the session and the last connect error.
- **Results.** The value as JSON text. A result over 32 KB is a summary of its size and shape unless the call passes `full: true`. `screen.capture` with `{base64: true}` comes back as an image, typed by its content (PNG, JPEG, WebP or GIF); no other tool's output becomes an image. App errors logged during the call and the session's reload notice are added as extra text.
- **Errors.** A failed call is a result with `isError` and the app's or session's own error text, such as `may or may not have run`, unchanged. Only when the socket to the session closes mid-call does the server say the connection was lost and that the call may not have run; it reconnects on the next call. A client's `notifications/cancelled` stops the wait and drops the reply, but a call already sent to the app still runs.

## Runtime

`agent-bridge daemon` and `agent-bridge mcp` load only their own code and keep a small heap: `bun --smol`, or `node --max-semi-space-size=1` when it stays on Node (not on Windows, before Node 22.15, or when Node was started with flags).

When [Bun](https://bun.sh) 1.2 or newer is on `PATH`, the CLI runs itself on Bun: the daemon, sessions and the MCP server then use about half the memory (roughly 35–55 MB a process instead of 65–80 MB). It needs Node 22.15 or newer (`process.execve`). It stays on Node on Windows, when Node is started with flags or `NODE_OPTIONS`, and with `AGENT_BRIDGE_RUNTIME=node`. Only absolute `PATH` folders outside `node_modules` count, so a project's own `bun` is never picked up; an older Bun hands the run back to Node.

## From code

```ts
import { connect } from '@avasapp/agent-bridge/client'

const app = await connect({ metro: 'localhost:8081' })
await app.call('router.navigate', '/add')
await app.call('screen.fill', 'plant-name', 'Fiddle leaf fig')
await app.call('screen.press', 'save-plant')
```

`connect()` tries a running [daemon](#daemon) first, then the Expo dev-tools socket, then CDP.

## Flows

A flow is a module the CLI runs without a model in the loop. `step(label, tool, ...args)` takes the arguments spread, or one array as the whole list, as `call` does:

```js
export const scenario = 'signedIn'   // optional: see scenarios.md

export default async ({ step, expect }) => {
  await step('flag: beta off', 'query.pin', ['features'], { beta: false })
  await step('save empty form', 'screen.press', 'save-plant')
  await expect.text('Name is required')
}
```

`run` takes several files, directories (their `*.flow.mjs`, recursively) and globs, and runs them in order on one connection: `agent-bridge run flows/` or `run 'flows/**/*.flow.mjs'`. It prints a line per flow and a summary (`3 passed, 1 failed`) and exits 1 if any flow failed. A flow is named by its file (`add-plant.flow.mjs` is `add-plant`) or an `export const name = '…'`.

- `--bail` stops at the first failed flow; the rest show as skipped. `--grep <text>` runs only flows whose name, or path relative to the folder you ran from, contains the text (case-insensitive). `--strict` fails a flow when the app logged an error.
- **Every flow ends with `bridge.restore`**, pass or fail, not only flows that declare a scenario, so one flow can't leave the app dirty for the next. `bridge.restore` is global: through a session it also undoes what you set up by hand before `run`. `--keep` skips it, to leave the state for debugging (scenarios from a kept flow stay active, and a reload may be reported on the next flow). A flow doesn't need its own `step('undo', 'bridge.restore')` any more. If the app stops answering (a timeout or closed connection), `run` prints the error at once, skips the snapshot and restore, and skips the remaining flows with that reason instead of each waiting out a timeout; if the app reloaded, `run` says the changes made before the reload could not be undone.
- When a flow fails, `run` prints what was on screen: the `screen.snapshot` elements (up to 40, one line each) and `router.current` if the app has it.
- `--reporter json|junit` prints a report for CI; step lines, the summary and a flow's own `console.log` go to stderr then, so `> report.xml` stays clean (output written straight to `process.stdout` is not redirected). `--out <file>` writes the report to a file instead: it needs `--reporter`, creates the folder, and writes the file whole or not at all. A flow file that won't load, a connect failure or a `--grep` with no match is a failed testcase in the report, not a crash. JUnit has one testcase per flow (the classname is its folder, `file` is relative to where you ran), with the failure and screen state in the failure body.
- One flow in text mode prints just its steps, and on failure the reason on stderr. Globs only match `*.flow.mjs`; a file you name must `export default` a function.

`expect` is the second argument's helper for checks that throw a readable message, each shown as a step: `expect.text('Saved')` (waits for it on screen, `{ timeoutMs }`, default 5000), `expect.gone('Loading')`, `expect.route('/plants')` (needs `router.current`; polls up to 2 s, shown as one step), and `expect.result('query.get', [['plants']], { length: 2 })` (calls the tool and checks its result contains the object given: objects by the keys you list, arrays and values exactly, a `RegExp` against a string; a `Date`, `Map` or other class instance is an error).

To run flows from your own script or CI job, import them and pass them to `runFlow`. It applies declared [scenarios](scenarios.md), restores afterwards (`{ keep: true }` skips that), and throws what the flow threw:

```ts
import { connect, runFlow } from '@avasapp/agent-bridge/client'
import * as mainTabs from './flows/main-tabs.flow.mjs'

const app = await connect({ metro: 'localhost:8081' })
const { errors, restoreErrors } = await runFlow(app, mainTabs, { scenarios: [{ name: 'signedIn' }] })
app.close()
if (errors || restoreErrors.length) process.exit(1)
```

## Flows: where they go

Put flows in `<app>/flows/<name>.flow.mjs`, as plain ES modules (`.mjs` is what `run` supports). Keep them out of `app/` (expo-router makes every file there a route) and don't name them `*.test.*` (test runners would pick them up). Exclude `**/*.flow.*` from tsconfig and lint configs; `init` does this for you. For editor hints, type the default export:

```js
/** @type {import('@avasapp/agent-bridge/client').FlowModule['default']} */
const flow = async ({ step }) => { /* ... */ }
export default flow
```

No device tool is needed. Pair one (such as agent-device) with the bridge for what it can't reach: system alerts, permission prompts, the keyboard, screenshots, and one real tap per flow.
