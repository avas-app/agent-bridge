# Flows

A flow is a module the CLI runs without a model in the loop. `step(label, tool, ...args)` takes the arguments spread, or one array as the whole list, as `call` does:

```js
export const scenario = 'signedIn'   // optional: see scenarios.md

export default async ({ step, expect }) => {
  await step('flag: beta off', 'query.pin', ['features'], { beta: false })
  await step('save empty form', 'screen.press', 'save-plant')
  await expect.text('Name is required')
}
```

## Running several

`run` takes several files, directories (their `*.flow.mjs`, recursively) and globs, and runs them in order on one connection: `agent-bridge run flows/` or `run 'flows/**/*.flow.mjs'`. It prints a line per flow and a summary (`3 passed, 1 failed`) and exits 1 if any flow failed.

A flow is named by its file (`add-plant.flow.mjs` is `add-plant`) or an `export const name = '…'`.

- `--bail` stops at the first failed flow; the rest show as skipped.
- `--grep <text>` runs only flows whose name, or path relative to the folder you ran from, contains the text (case-insensitive).
- `--strict` fails a flow when the app logged an error.

## Restore

**Every flow ends with `bridge.restore`**, pass or fail, not only flows that declare a scenario, so one flow can't leave the app dirty for the next. `bridge.restore` is global: through a session it also undoes what you set up by hand before `run`.

`--keep` skips it, to leave the state for debugging (scenarios from a kept flow stay active, and a reload may be reported on the next flow). A flow doesn't need its own `step('undo', 'bridge.restore')` any more.

If the app stops answering (a timeout or closed connection), `run` prints the error at once, skips the snapshot and restore, and skips the remaining flows with that reason instead of each waiting out a timeout; if the app reloaded, `run` says the changes made before the reload could not be undone.

## On failure

When a flow fails, `run` prints what was on screen: the `screen.snapshot` elements (up to 40, one line each) and `router.current` if the app has it.

## Reports

`--reporter json|junit` prints a report for CI; step lines, the summary and a flow's own `console.log` go to stderr then, so `> report.xml` stays clean (output written straight to `process.stdout` is not redirected).

`--out <file>` writes the report to a file instead: it needs `--reporter`, creates the folder, and writes the file whole or not at all.

A flow file that won't load, a connect failure or a `--grep` with no match is a failed testcase in the report, not a crash. JUnit has one testcase per flow (the classname is its folder, `file` is relative to where you ran), with the failure and screen state in the failure body.

## Output

One flow in text mode prints just its steps, and on failure the reason on stderr. Globs only match `*.flow.mjs`; a file you name must `export default` a function.

## expect

`expect` is the second argument's helper for checks that throw a readable message, each shown as a step:

- `expect.text('Saved')` (waits for it on screen, `{ timeoutMs }`, default 5000);
- `expect.gone('Loading')`;
- `expect.route('/plants')` (needs `router.current`; polls up to 2 s, shown as one step);
- `expect.result('query.get', [['plants']], { length: 2 })` (calls the tool and checks its result contains the object given: objects by the keys you list, arrays and values exactly, a `RegExp` against a string; a `Date`, `Map` or other class instance is an error).

## On a web page

For a web page, `run <flows> --open <url>` opens it in a muted headless browser, waits up to 30 s for its bridge on the daemon, runs the flows and closes the browser, also on a failure. Ctrl-C, or the browser dying, fails the run with that reason, skips the flows not yet started and still writes the report (Ctrl-C again exits at once).

`--headed` shows the window. It connects to that page only, so it takes no `--metro`, `--device` or `--session`.

`dials serve --open <url>` gives the panel a session on the page the same way, and needs no other session running in the project. See [web pages](web.md#flows-on-a-web-page).

## From your own script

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

Put flows in `<app>/flows/<name>.flow.mjs`, as plain ES modules (`.mjs` is what `run` supports).

Keep them out of `app/` (expo-router makes every file there a route) and don't name them `*.test.*` (test runners would pick them up). Exclude `**/*.flow.*` from tsconfig and lint configs; `init` does this for you.

For editor hints, type the default export:

```js
/** @type {import('@avasapp/agent-bridge/client').FlowModule['default']} */
const flow = async ({ step }) => { /* ... */ }
export default flow
```

No device tool is needed. Pair one (such as agent-device) with the bridge for what it can't reach: system alerts, permission prompts, the keyboard, screenshots, and one real tap per flow.
