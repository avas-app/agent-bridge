<!-- Generated from docs/dials.md. Edit that file, not this one; run `bun run generate`. -->

# Dials (beta)

Dials let you change a screen's values (a colour, a size, a theme token, a whole component) while the app runs, then write the ones you keep into the source. You tune in a web panel; a coding agent does the editing.

## Set up

In the dev bridge file, add `useDials` to the tools and return `<DialsOverlay />` from the bridge component:

```tsx
import { DialsOverlay, useDials } from '@avasapp/agent-bridge/dials'

export function AgentBridge() {
  useAgentBridge({
    tools: {
      ...useDials({
        theme: {
          tokens: () => ({ colors: themes.light }),
          labels: { colors: 'Colours', 'colors.accentSoft': 'Leaf tint' },
          file: 'src/theme.ts',
        },
      }),
    },
  })
  return <DialsOverlay />
}
```

- `tokens` returns your theme as an object. Token dials let you pick another token from the same group.
- `labels` gives tokens readable names in the panel, by path or group.
- `file` is where the theme lives, for the agent.
- `screen` tells the panel which screen the app is on, so each dial is listed under the screen it appears on. With react-navigation or expo-router, pass `screen: navScreen(ref)` (import `navScreen` from `@avasapp/agent-bridge/react-navigation` or `@avasapp/agent-bridge/expo-router`) with the navigation container ref. For another router, `screen: (set) => unsubscribe`: call `set(name)` whenever the screen changes. A screen that mounts before you visit it (preloaded stack screens, non-lazy tabs) gets the screen you were on.
- `<DialsOverlay />` draws an outline around an element while you hover its dial.
- `agent-bridge init` adds `.agent-bridge/` to your `.gitignore`. Do not commit it.

Release builds compile all of this to nothing, like the rest of the bridge.

Optional: `react-native-view-shot` in the app makes the before and after crops fast (about 0.5 s). Without it, give the panel a screenshot command: `agent-bridge dials serve --screenshot-cmd 'agent-device screenshot {out}'`.

### On a web page

The same calls work on a react-dom page, with `@avasapp/agent-bridge/web` for the bridge:

```tsx
import { DialsOverlay, dialTools } from '@avasapp/agent-bridge/dials'
import { useAgentBridge } from '@avasapp/agent-bridge/web'

export function AgentBridge() {
  useAgentBridge({ tools: dialTools({ theme }) })
  return <DialsOverlay />
}
```

- The outline is drawn as fixed `div`s appended to `<html>`, in CSS pixels, on react-native-web too; `dial.rects` reports `innerWidth`, `innerHeight` and `devicePixelRatio`. A transform or `zoom` on `<html>` is corrected for; a rotation or skew there is not.
- A dial in an iframe is outlined only by a `<DialsOverlay />` in the app running inside that iframe.
- A commit can change how many hooks a component calls, which Fast Refresh can't survive. The page reloads when that error follows a Fast Refresh within 3 s (or a dial change, on a page without Fast Refresh); any other one shows as usual.
- With the package linked from a workspace or `file:` path, set Vite's `resolve.dedupe: ['react', 'react-dom']` so it shares the app's React.
- Vite and Next.js (webpack or Turbopack) need no plugin, Babel step or config. The React Compiler is optional; with it, use the `dial.use*` names. Production builds get the empty stub.
- In Next.js, render `<AgentBridge />` from a client component (`'use client'`).
- A page has no built-in screenshot, so give the panel `--screenshot-cmd`.
- The panel needs a bridge session with the page: run `agent-bridge daemon`, open the page, then `agent-bridge session start`. Or `agent-bridge dials serve --open <url>`, which opens the page in a headless browser (`--headed` shows it) and needs only the daemon.

## Put dials in the code

```tsx
import { dial } from '@avasapp/agent-bridge/dials'

function PlantName({ plant }) {
  const g = { group: 'Plant card / Name' }
  const size = dial.useNumber('name.size', 17, { min: 12, max: 24, label: 'Size', ...g })
  const color = dial.useToken('name.color', 'colors.text', c.text, { label: 'Colour', ...g })
  return <Text style={[styles.name, { color, fontSize: size }]}>{plant.name}</Text>
}
```

| Call | Returns |
| --- | --- |
| `dial.useNumber(id, default, { min, max, step })` | a number |
| `dial.useColor(id, default)` | a colour string |
| `dial.useEnum(id, default, options)` | one of the options |
| `dial.useBoolean(id, default)` | a boolean |
| `dial.useText(id, default)` | a string |
| `dial.useToken(id, tokenPath, fallback)` | the value of the picked theme token |
| `dial.useVariant(id, { name: Component }, default)` | the picked component |

- They are hooks: call them at the top of a component, not in loops or conditions.
- Older code may use the short names (`dial.number`, `dial.enum`, ...). They still work, but the React Compiler doesn't see them as hooks and the component crashes with "Rendered fewer hooks than expected". Use the `dial.use*` names.
- Put a dial in the component that renders the element. That component is what the panel outlines, so use the smallest one that renders it, and split a component if needed.
- `group` names the part, `'Plant card / Name'`. The screen is found on its own, so leave it out of the group.
- `desc: 'Space between cards in the plant list'` is one line shown under the dial's title in the panel, and the filter box matches it. Add it when the label alone doesn't say what the dial changes.
- Put the alternatives for `dial.useVariant` in a separate file, so the others can be deleted on commit.
- `dial.useVariant` is for whole components: its options are named with a capital letter, and anything else is treated as a plain value.
- Values in `StyleSheet.create` move inline while a dial is tuned: `style={[styles.name, { color, fontSize: size }]}`.

## The panel

```sh
agent-bridge dials serve              # http://localhost:<port>/?key=...
agent-bridge dials serve --tailscale  # reachable from your other machines
```

Open the link it prints. It stays the same across restarts; `--new-key` replaces it.

The panel reads the app through a bridge session. `serve` uses the project's running session, or starts one (`--metro`, `--device`, `--idle 8h`) and stops it with `--keep` when the panel stops; `--no-session` skips that.

A commit reaches the agent one of two ways. Without either, the panel marks it as queued and `dials list` shows it.

- `agent-bridge dials wait --json`, run in the background: it exits with the commit, which wakes an agent whose harness re-invokes it when a background task ends.
- `dials serve --exec '<cmd>'`: `serve` takes each commit and runs the command, with the commit as JSON on stdin and `DIALS_COMMIT_ID`, `DIALS_NOTE` and `DIALS_PROJECT` in its environment. The command should only tell the agent and return (it is stopped after 60 s); if it fails, the commit is marked failed with its error. The agent reads the commit with `agent-bridge dials show --json`. On Windows the command (and `--screenshot-cmd`) runs in `cmd.exe`, so write variables as `%DIALS_COMMIT_ID%`.

`--exec` recipes:

```sh
# Paseo: queued into the agent's chat (--no-wait: plain send blocks until the agent finishes the message)
--exec 'paseo send --no-wait "$PASEO_AGENT_ID" "Dials commit $DIALS_COMMIT_ID: run agent-bridge dials show --json and apply it"'
# A terminal agent in tmux (Claude Code, Codex, OpenCode...): type into its own pane
--exec 'tmux send-keys -t "$TMUX_PANE" "Dials commit $DIALS_COMMIT_ID: run agent-bridge dials show --json and apply it" Enter'
# A fresh headless agent per commit; long jobs go in the background
--exec 'claude -p "Apply the dials commit from agent-bridge dials show --json" > .agent-bridge/commit.log 2>&1 &'
```

- Group by (top bar): Screen, Group (`Section / Element`) or File sets the left list. Screen is the default once any dial has a screen; dials with none sit under "Not on screen".
- This screen (next to the filter box, shown when dials have screens): lists only the dials on the screen the app is on, and follows it as you navigate.
- Both choices are remembered per browser. A dial's small line shows its screens: `shop · card.gap · index.tsx:44`.
- Left: sections and elements, with the number of changed dials. Middle: the element's dials. Right: before and after crops of the element.
- Hover a dial and the element gets blue corner brackets on the device. They hide while the value changes and return 350 ms after the last change. Release the dial and the crop updates in about a second.
- Changes go to every connected device. Picks are saved in `.agent-bridge/dials.json` and come back after a reload or a new session.
- Variant dials show one thumbnail per option (Capture variants).
- Reset all, Copy values (to paste into a chat), and Commit.

Run `dials wait` (or `serve --exec`) in the background: without one, a Commit just sits queued, so a tuning round is not done until the commit reaches the agent.

## Kept as is

A dial you leave alone means its default is fine. A dial is **kept** when its `dial.<type>("id", …)` call is in the project's source, it is still on its default, was never changed (from the panel, `dial.set` or the CLI, and it has no saved pick), and either two newer rounds of dials have arrived since or its call first appeared two hours ago. A round is the dial calls that first appear in source within the same two minutes; opening a screen or another device doesn't start one. A dial whose call isn't found in source is kept only by Keep. The id `~seen` is reserved. Press **Keep** on a dial to keep it by hand, and **Tune again** to bring it back.

Kept dials leave the main list for a collapsed **Kept as is (n)** section below it. Commit includes them: the agent writes the default back as a literal and removes the dial call, the same as for a changed dial. When and where each dial was first seen is saved in `.agent-bridge/dials.json`.

## While the user tunes

Do not edit the files being tuned, unless they ask; adding or removing a dial, or fixing a blocking bug, is fine. Keep about 8 live dials at most: before adding a new batch, if any dials are kept, tell the user they can commit them. Kept dials leave through Commit, so never remove a kept dial yourself.

## Outline colour

The brackets are `#3D7BFF` by default. The first one that is set wins:

1. The dial: `dial.useNumber('card.radius', 16, { outline: { color: '#FF3EA5' } })` (any dial type).
2. The panel session: `agent-bridge dials serve --outline '#FF3EA5'`.
3. The app: `useDials({ theme, outline: { color: '#FF3EA5' } })`.
4. The default.

## Commit

Commit opens a list of the changed and kept dials with the old and new value and the file and line. Tick the ones to keep, add a note, and send. The agent waiting on `dials wait` gets the request and the panel shows each step: sent, taken, writing, done or failed.

The agent writes the ticked values into source (a token dial becomes the token reference, not the hex; a variant dial keeps the chosen component and deletes the others), removes the dial calls, then runs `agent-bridge dials clear <ids>` and `agent-bridge dials check`. `check` lists any `dial.*` call still in source. Read `note` in the request; if `revertOthers` is true, put the unticked dials back to their original value in source. Remove the `dial.use*` calls (and any older `dial.<type>` calls) and move inline values back into `StyleSheet.create`, then restart `dials wait` if the user may commit again.

## Commands

```sh
agent-bridge dials list [--json]     # dials in the app and saved picks; kept ones say why (rounds, age, manual)
agent-bridge dials resume            # put saved picks back after a reload
agent-bridge dials wait [--timeout <s>] [--json]   # block until Commit; exit 2 on timeout
agent-bridge dials commit-status <writing|done|failed|cancelled> [<commit id>] [--message <text>] [--reload]   # --reload also reloads the app: through Metro (a second reload can crash Expo Go; pass --metro host:port if no session is running), or over the bridge for a web page
agent-bridge dials cancel                       # free a stuck commit; the panel has a Cancel button too
agent-bridge dials clear [ids...]    # drop saved picks (all with no ids)
agent-bridge dials check [--live]    # dial calls left in source
```

`dial.list`, `dial.set`, `dial.apply`, `dial.reset` and `dial.restore` also work as normal bridge tools.

## Security

- The panel is on `127.0.0.1` by default. `--tailscale` binds your Tailscale address; `--host` binds one you name.
- Every link carries a key, and the panel rejects requests without it. Anyone with the link can change dials on your devices and send a commit request, so treat it like a password and do not paste it in public places.
- The panel only changes values and sends requests. It does not edit files; the agent does.
- `.agent-bridge/` holds the saved picks and the key. Keep it out of git.
