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

## doctor

```sh
agent-bridge doctor                    # read-only checks of the setup
agent-bridge doctor --json             # one JSON object
agent-bridge doctor --dir apps/mobile  # from a monorepo root
agent-bridge doctor --device Pixel     # when several apps are connected
```

It checks Node, the package, the bridge file, Metro, the daemon, sessions and the app. It never starts a session or calls a tool. It exits 1 only when a check failed.

What it can't be sure of is a `warn` that says why, such as `not checked`: several apps on one Metro, a session that may hold the debugger, or an app on the daemon that may be another project's. Before React Native 0.85, checking an app over Metro's debugger can disconnect React Native DevTools from it. Each check is `ok`, `warn` or `fail`, and carries a `fix` line unless it is `ok`.

With `--json` it prints `{ ok, checks }` instead of the table. `--metro` and `--device` apply here too. See [troubleshooting](troubleshooting.md).

## --version

`agent-bridge --version` (or `-v`) prints the package version.

## help <command>

`agent-bridge help` prints the full help, and `agent-bridge help <command>` one command's (the same as `<command> --help`). An unknown command is an error that lists the commands.

## Big results and arguments

`call screen.snapshot` prints one line per element (`button #save "Save plant" disabled`) instead of JSON with a rect for each, to keep the output short. `--json` (or `'{"format":"json"}'`, or `--out`) gives the JSON back; `{"kinds":["button"]}` and `{"within":"card"}` narrow it. `connect()` and flows still get the JSON, and so do `call --batch` and the REPL. `--out file` with `'{"format":"text"}'` writes the text; `--json` with `{"format":"text"}` is an error. Text over 32 KB is summarised like JSON (`--full` prints it).

`call` prints a result over 32 KB as a summary (`resultTooLarge`, size, shape, a hint) instead of flooding the terminal: pass `--out <file>` to write it to a file, or `--full` to print it. Flows and `connect()` always get the full value. To keep big values small at the source, `query.get` takes a last `{ pages: [from, to] }` (an infinite query's pages, `to` exclusive, with `totalPages`) or `{ path: "pages.0.items" }`, and `net.mocks` cuts response bodies over ~2 KB like `net.log` (`{ full: true }` returns them whole).

The shell caps one argument at about 128 KB on Linux (`Argument list too long`). `call <tool> @args.json` reads the arguments from a file, and `@-` from stdin, with the inline rules: an array is the argument list, any other JSON value is one argument. With several words each is one argument and `@feed.json` is that file's JSON as it is: `call net.mock '"/feed"' @feed.json`. A bare word that starts with `@` is always a path; write a string like that as JSON (`'"@user"'`). A missing file or invalid JSON fails before connecting and names the path. `call --batch` lines take `@file` as their whole argument list (relative to the cwd; `@-` isn't allowed there, stdin carries the calls).

## Metro address

Commands connect to `--metro host:port`, else `$AGENT_BRIDGE_METRO`, else `localhost:8081`. When nothing listens there, the error checks Metro's `/status` on ports 8081-8090 and 8100-8199 and on running sessions' addresses (within a second) and names what it found, with its apps: `Nothing is listening on localhost:8081. Metro is running on localhost:8131 (app: …). Pass --metro localhost:8131 or set AGENT_BRIDGE_METRO=localhost:8131.` It never connects there on its own, since another agent's Metro may be among them. "No app is connected" and "No app matches" add the likely causes (the app isn't open or hasn't reloaded, another Metro, a `--device` that doesn't match) and any other Metro with apps.

## Daemon

Apps with no Metro or debugger (NitroUI, native) dial out to a daemon instead; a React Native app can too, with `transports: [daemonTransport()]`. See [the daemon](daemon.md).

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

A session holds one connection for all of an agent's calls, and reconnects if the app reloads. `call`, `tools`, `repl` and `run` reuse the project's running session. See [sessions](sessions.md).

## MCP server

`agent-bridge mcp` serves the connected app's tools to an agent that prefers MCP tools over a shell. It speaks MCP over stdio and writes nothing else to stdout. See [the MCP server](mcp.md).

## Runtime

`agent-bridge daemon` loads only the daemon's code and keeps a small heap: `bun --smol`, or `node --max-semi-space-size=1` when it stays on Node (not on Windows, before Node 22.15, or when Node was started with flags).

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

A flow is a module the CLI runs without a model in the loop: `agent-bridge run` takes flow files, directories and globs, and runs them in order on one connection, restoring after each. See [flows](flows.md).

## Flows: where they go

Put flows in `<app>/flows/<name>.flow.mjs`, out of `app/` and test globs, and exclude `**/*.flow.*` from tsconfig and lint configs. See [flows: where they go](flows.md#flows-where-they-go).
