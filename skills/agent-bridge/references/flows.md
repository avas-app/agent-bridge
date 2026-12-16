<!-- Generated from docs/agents/flows.md. Edit that file, not this one; run `bun run generate`. -->

# Batches and flows

## A batch of calls

For a sequence of ad-hoc calls, pipe them into `call --batch` (or `repl`, which
behaves the same when stdin isn't a terminal): one process and one connection,
one JSON line back per call.

```sh
printf '%s\n' 'router.navigate /inbox' 'screen.waitFor "Inbox"' 'screen.snapshot' \
  | npx @avasapp/agent-bridge call --batch --stop-on-error
# {"tool":"router.navigate","ok":true,"ms":1.8,"appMs":1,"value":...}
# {"tool":"screen.waitFor","ok":false,"ms":2003.1,"error":"..."}   (plus "logs"/"notice" when present)
```

Each line is `tool args` in the same syntax as `call`; blank lines and `#` lines are
skipped, and arguments that start like JSON (`[`, `{`, `"`) but don't parse come back
as an error line. Lines starting with `.` (`.tools`, `.time <call> xN`, `.pending`,
`.restore`, `.exit`) run locally. `ms` is the round trip, `appMs` the time inside
the app. It exits 1 if any call failed; `--stop-on-error` stops at the first.
Results over 32 KB are summarised as in `call`; `--full` prints them, and
`--out <dir>` (new or empty) writes each call's result to `<dir>/<n>-<tool>.json`
and puts the file summary in `value`. Lines take `@file` as their whole argument
list (see [large-data.md](large-data.md)).

Later calls can't use an earlier result, so decide on the next steps after
reading the output.

## A flow file

Write the steps into a flow file and run it when a step depends on an earlier
result, and for timing checks. Name it `flows/<name>.flow.mjs` in the app: plain
`.mjs`, never under `app/`, never `*.test.*`.

```js
export const scenario = 'signedIn'   // applied first, undone after, even on failure

export default async ({ step, expect }) => {
  await step('open form', 'screen.press', 'add-plant')
  await step('save empty', 'screen.press', 'save-plant')
  await expect.text('Name is required')   // also expect.gone, expect.route, expect.result
}
```

```sh
npx @avasapp/agent-bridge run flows/check.flow.mjs --strict    # --strict fails if the app logged an error
npx @avasapp/agent-bridge run flows/check.flow.mjs --scenario signedIn   # add a scenario the flow doesn't declare
npx @avasapp/agent-bridge run flows/check.flow.mjs --scenario 'signedIn={"user":{"name":"Ada"}}'   # with options
```

A flow can declare several scenarios, with options:
`export const scenarios = ['signedIn', { name: 'cart', options: { items: 2 } }]`.
`run` applies them before the flow and runs `bridge.restore` afterwards, even
when the flow fails. The flow gets what each scenario's `apply` returned as
`scenarios.signedIn`. A failed restorer makes the run exit non-zero.
`--scenario` replaces a declared one of the same name.

Run several at once: `run flows/` (a directory's `*.flow.mjs`), several files, or a
glob, in order on one connection, with a pass/fail line each and a summary; exit 1 if
any failed. `--bail` stops at the first failure, `--grep <text>` filters by name or path
(relative to here), `--reporter json|junit` is for CI: report on stdout with all
other output on stderr, or `--out report.xml`. Globs only match `*.flow.mjs`. Every flow ends with
`bridge.restore`, pass or fail (it is global: through a session it also undoes what
you set up by hand first); `--keep` skips it to debug. A failed flow prints the
screen elements and route. `expect.text(t)`, `expect.gone(t)`, `expect.route(path)`
and `expect.result(tool, args, match)` (a RegExp matches a string) throw readable
messages.

`step` takes the same argument shapes as `call`; see [state.md](state.md).

## Timing

Each separate CLI call is a new process (roughly 90-100 ms with the bin,
280-320 ms with `npx`; machine-dependent), while `run` and `--batch` pay that
once. `run` prints how long each step took, so read step times from its output
or from `ms`, not from wall time around separate calls.
