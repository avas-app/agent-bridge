// The help text, once: the full help and each command's help are built from the same pieces.

/** Commands in the order the full help lists them; `session` and `dials` have their own blocks. */
const USAGE = {
  init: `  agent-bridge init                       Set up this app: install, write the dev-only bridge
                                          file and a smoke flow, print the line to mount it. In a NitroUI
                                          or native iOS/Android project it only prints the steps`,
  devices: `  agent-bridge devices                    Apps connected to the daemon or to Metro`,
  doctor: `  agent-bridge doctor [--json] [--dir <app>]
                                          Check the setup (Node, package, bridge file, Metro, daemon,
                                          sessions, app) without touching the app or starting a session.
                                          Exits 1 on a failed check`,
  tools: `  agent-bridge tools                      Tools the app exposes`,
  call: `  agent-bridge call <tool> [args]         Call a tool. args: a JSON array, or one JSON value
  agent-bridge call <tool> @args.json     Same, read from a file (@- is stdin): no argv size limit
  agent-bridge call <tool> '"/feed"' @feed.json
                                          With several words each is one argument; @file is
                                          that file's JSON. A string starting with @: '"@user"'
  agent-bridge call --batch               Read \`tool args\` lines from stdin (args may be @file); one JSON line per call, one connection`,
  repl: `  agent-bridge repl                       Interactive prompt (history, tab completion, .help). With
                                          stdin not a terminal it behaves like call --batch`,
  run: `  agent-bridge run <flow|dir|glob>...     Run flows in order on one connection: export default
                                          async ({ step, call, expect }) => {}. A directory means
                                          its *.flow.mjs. Each flow ends with bridge.restore, even
                                          on failure (--keep skips it); a scenario export is
                                          applied first. Exits 1 if any flow failed
  agent-bridge run <flow...> --open <url> [--headed]
                                          Open a web page in a muted headless browser, wait for its
                                          bridge on the daemon, run the flows, close the browser`,
  scenarios: `  agent-bridge scenarios                  Scenarios the app defines (scenario.apply applies one)`,
  mcp: `  agent-bridge mcp                        Serve the app's tools as an MCP server on stdio (add to your agent's MCP
                                          config). Uses this project's session, or starts one and
                                          runs bridge.restore on exit (--keep: don't)`,
  daemon: `  agent-bridge daemon [--host <addr>] [--port <n>] [--token <secret>|auto]
                                          For apps that dial out with daemonTransport() (see docs/protocol.md).
                                          Listens on 127.0.0.1:8099; any other --host needs --token
                                          (16+ characters, or auto to make one)`,
  'assert-absent': `  agent-bridge assert-absent <files...>   Fail if a release build contains the bridge: JS bundles,
                                          .apk, .aab, .ipa, .app, .xcarchive`,
  session: `  agent-bridge session start [--name n] [--idle 15m]   Connect once in the background
  agent-bridge session stop [--name n] [--keep]        bridge.restore (unless --keep), then end
  agent-bridge session stop --dry-run                  List what bridge.restore would undo; keep running
  agent-bridge session list | status [--name n]
  call, tools, repl and run use this project's running session (the only one, or the one
  matching --metro/--device), and print its name. With several, pass --session <name>.`,
  dials: `  agent-bridge dials list [--json]        App dials merged with the saved picks
  agent-bridge dials resume               Apply the saved picks to the app
  agent-bridge dials clear [id...]        Drop saved picks (after the values are committed)
  agent-bridge dials check [--live]       Exit 1 if dial.* calls are left in source (--live: app dials with no source call)
  agent-bridge dials serve [--port N] [--host H] [--tailscale] [--screenshot-cmd '<cmd {out}>'] [--outline <color>] [--new-key] [--idle 8h] [--no-session] [--open <url> [--headed]] [--exec '<cmd>']
                                          Panel server; prints one URL with a key (kept in .agent-bridge/dials-key; --new-key replaces it).
                                          Starts a session (--metro/--device) if the project has none and stops it on exit; --no-session skips that.
                                          --open opens a web page (as run --open does) and keeps it open with the panel.
                                          --exec runs <cmd> on each Commit (JSON on stdin, $DIALS_COMMIT_ID), in place of dials wait
  agent-bridge dials wait [--timeout <s>] [--json]   Block until the panel asks for a commit (exit 2 on timeout)
  agent-bridge dials show [--json]                    The current commit request and its status
  agent-bridge dials commit-status <writing|done|failed|cancelled> [<id>] [--message <text>] [--reload]
  agent-bridge dials cancel                            Cancel a commit that is stuck`,
  help: `  agent-bridge help [command]             This text, or one command's (same as <command> --help)
  agent-bridge --version                  The package version (-v)`,
}

export type Command = keyof typeof USAGE

export const COMMANDS = Object.keys(USAGE) as Command[]

const CONNECTS = ['tools', 'call', 'repl', 'run', 'scenarios', 'mcp', 'session'] as const

type Option = [text: string, commands: readonly Command[]]

const OPTIONS: Option[] = [
  ['  --metro <host:port>    Metro dev server (env AGENT_BRIDGE_METRO, default localhost:8081)', ['devices', 'doctor', 'dials', ...CONNECTS]],
  ['  --device <text>        Pick an app when several are connected', ['doctor', 'dials', ...CONNECTS]],
  ['  --transport <name>     auto (default), daemon, expo or cdp', ['dials', ...CONNECTS]],
  ['  --timeout <ms>         Per-call timeout (default 10000; also dials list and resume)', ['dials', ...CONNECTS]],
  ['  --on-activity <cmd>    Shell command run after a call, at most once a minute (env AGENT_BRIDGE_ON_ACTIVITY)', ['call', 'repl', 'run', 'mcp', 'session', 'dials']],
  [`  --out <file>           call: write the result to a file and print its size and shape
                         (--batch: a directory, one <n>-<tool>.json per call)
                         run: the report file (with --reporter json|junit)
                         a result with an \`image\` data URL is saved to a file and printed as { path, mimeType, bytes }`, ['call', 'run']],
  ['  --stop-on-error        call --batch: stop after the first failed call', ['call']],
  ['  --full                 call: print results over 32 KB instead of a summary', ['call', 'repl']],
  [`  --json                 call screen.snapshot: print JSON with rects, not one line per element (call --batch and repl stay JSON)
                         (--out also writes JSON)`, ['call']],
  ['  --strict               run: fail a flow if the app logged an error', ['run']],
  ['  --bail                 run: stop at the first failed flow', ['run']],
  ['  --grep <text>          run: only flows whose name or path (relative to here) contains text', ['run']],
  ['  --open <url>           run, dials serve: open this web page and use it (needs `agent-bridge daemon`)', ['run', 'dials']],
  ['  --headed               with --open: show the browser window', ['run', 'dials']],
  ['  --keep                 run: no bridge.restore after each flow (session stop: keep the session)', ['run', 'session', 'mcp']],
  ['  --reporter <name>      run: text (default), json or junit; step lines and flow output go to stderr', ['run']],
  [`  --scenario <name>      run: also apply this scenario (repeatable). Options as
                         JSON after "=": --scenario 'signedIn={"user":{"name":"Ada"}}'`, ['run']],
  ['  --session <name>       Use this session (env AGENT_BRIDGE_SESSION)', ['dials', ...CONNECTS]],
  ['  --no-session           Connect directly even if a session is running', ['dials', ...CONNECTS]],
]

const INIT_OPTIONS = `  --dir <path>           The app (default: the current directory)
  --out <file>           Bridge file path, inside the app (default src/dev/agent-bridge.tsx, or dev/)
  --dry-run              Print what it would do and the files; change nothing
  --force                Regenerate files init wrote that are still unedited (edited ones get a .new copy)
  --no-install           Print the install command instead of running it
  --no-skill             Don't run \`npx skills add avas-app/agent-bridge\`
  --network, --no-network  Wire networkTools into a new bridge file (asked in a terminal; off otherwise)
  --json                 Machine-readable report on stdout; never prompts
  --yes, -y              Never prompt`

const APART: Command[] = ['session', 'dials']

export const HELP = `agent-bridge: drive a running React Native app from an agent

Usage
${COMMANDS.filter((c) => !APART.includes(c))
  .map((c) => USAGE[c])
  .join('\n')}

Sessions: one connection for all of an agent's calls
${USAGE.session}

Dials: tune values live from a web panel (see docs/dials.md)
${USAGE.dials}

Options
${OPTIONS.map(([text]) => text).join('\n')}

init options
${INIT_OPTIONS}
`

export const isCommand = (name: string): name is Command => (COMMANDS as string[]).includes(name)

export function commandHelp(command: Command): string {
  const options =
    command === 'init' ? [INIT_OPTIONS] : OPTIONS.filter(([, commands]) => commands.includes(command)).map(([text]) => text)
  return `Usage\n${USAGE[command]}\n${options.length ? `\nOptions\n${options.join('\n')}\n` : ''}`
}

export const unknownCommand = (name: string) =>
  `Unknown command "${name}". Run \`agent-bridge help\` for the full text. Commands: ${COMMANDS.join(', ')}`
