<!-- Generated from docs/agents/diagnostics.md. Edit that file, not this one; run `bun run generate`. -->

# React diagnostics

Four tools read the React tree of a dev build: find why a screen re-renders,
check one component's props and hooks, or set a render budget in a flow. They
work on React Native, NitroUI and react-dom, and record or track nothing until
you call one.

```sh
npx @avasapp/agent-bridge call diag.tree                                  # the component tree, parents first: id, name, key, depth, child count
npx @avasapp/agent-bridge call diag.tree '{"name":"PlantRow"}'            # only names containing "PlantRow" (any case)
npx @avasapp/agent-bridge call diag.tree '{"root":42,"depth":2}'          # that component and two levels under it
npx @avasapp/agent-bridge call diag.tree '{"hosts":true,"limit":50}'      # add host views, 50 per page
npx @avasapp/agent-bridge call diag.inspect '{"id":42}'                   # props, class state and hooks of that component
npx @avasapp/agent-bridge call diag.inspect '{"target":"save-plant"}'     # nearest app component around what the selector matches
npx @avasapp/agent-bridge call diag.renders.start                         # start recording which components each commit renders
npx @avasapp/agent-bridge call screen.press 'save-plant'                  # do the thing you want to explain
npx @avasapp/agent-bridge call diag.renders.stop                          # what rendered, how often, and why
npx @avasapp/agent-bridge call diag.renders.stop '{"budget":{"maxRenders":{"PlantRow":2}}}'   # fails if PlantRow rendered more than twice
```

## Find why a screen re-renders

`diag.renders.start` records every React commit until `diag.renders.stop`. The
stop reply has `commits`, `renders`, `ms`, and the components with the most
renders first, each with the reasons it rendered: `mount`, `props`, `state`
(class state), `hooks` (hook state), `context`, `parent` (nothing of its own
changed, so its parent made it), and `unknown` (the same, but it read other
contexts than before, or its props could not be read, so one of those may have
changed). It also lists the slowest commits with the components in each. A prop
behind a getter counts as changed (the getter is not called), and `unreadable`
counts renders whose props threw on being read.

```sh
npx @avasapp/agent-bridge call diag.renders.start
npx @avasapp/agent-bridge call screen.press 'add-plant'
npx @avasapp/agent-bridge call diag.renders.stop
```

A component with many `parent` renders follows its parent; one with `props` or
`hooks` changed for its own reasons. `bridge.restore` (and `diag.restore`) drop
a recording.

## Check a component's props and hooks

`diag.tree` gives ids. `diag.inspect` takes an `{id}`, or a `{target}` (any
`screen.*` selector) for the nearest app component around what it matches;
`{target, wrappers:true}` stops at React Native's own component instead.
`owners` lists the components further out, with ids to inspect. Large values are
cut short and functions show by name; props, state and hooks share one cap of
about 20,000 characters per reply, then `[Truncated]`. A `Proxy` that throws or
is revoked shows as `[Unreadable]`.

```sh
npx @avasapp/agent-bridge call diag.tree '{"name":"AddPlantScreen"}'
npx @avasapp/agent-bridge call diag.inspect '{"id":42}'                   # props, state, hooks
npx @avasapp/agent-bridge call diag.inspect '{"target":"plant-name"}'     # by screen selector
```

## Set a render budget

`diag.renders.stop {budget}` makes the call fail and list every breach, so a
flow catches a re-render regression:

```sh
npx @avasapp/agent-bridge call diag.renders.stop '{"budget":{"maxTotalRenders":50}}'
npx @avasapp/agent-bridge call diag.renders.stop '{"budget":{"maxRenders":{"PlantRow":2}}}'
npx @avasapp/agent-bridge call diag.renders.stop '{"budget":{"maxCommitMs":16}}'
```

In a flow, wrap the interaction:

```js
await step('start', 'diag.renders.start')
await step('open', 'screen.press', 'add-plant')
await step('stop', 'diag.renders.stop', { budget: { maxTotalRenders: 200 } })
```

A `maxRenders` name must have rendered during the recording or be mounted at the
stop, so a typo fails and names the closest ones. If the mounted tree is too big
(over 50,000 fibers) or throws on being read, the name is listed in
`budget.unchecked` instead. The budget also fails when it
cannot be checked: a build with no render times and `maxCommitMs`, or
`maxRenders` on a truncated recording. On such a build the reply has
`timing: false`, leaves out `totalMs` / `selfMs`, and ranks `slowest` by
renders.

Past 2000 commits only `commits`, `renders` and `slowest` (without component
names) keep counting; the component list covers the first 2000. Past 2000
component types, new types are left out of the list. Either way the reply says
`truncated: true`, and `maxTotalRenders` and `maxCommitMs` still work.
