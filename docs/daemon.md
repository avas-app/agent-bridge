# Daemon

Apps with no Metro or debugger (NitroUI, native) dial out to a daemon instead. A React Native app can too, with `transports: [daemonTransport()]`.

```sh
agent-bridge daemon                                    # apps connect to ws://127.0.0.1:8099
agent-bridge daemon --host 0.0.0.0 --token "$SECRET"   # other machines; apps pass daemonTransport({ token })
agent-bridge daemon --host 0.0.0.0 --token auto        # makes a token and prints the line for the app
```

## Flags

- It runs until Ctrl-C or SIGTERM.
- `--port` changes the port.
- A token must be at least 16 characters.

## Discovery

While it runs, every command, flow and the MCP server list its apps first, then Expo's, then CDP's. `--transport daemon` skips Metro.

An app keeps its place across reloads and restarts by its name, platform and runtime, so give apps that run side by side different names.

## The client's side

The CLI and MCP reach it only through a unix socket with mode 0600, never TCP: `apps@daemon.sock` in the state directory (`$AGENT_BRIDGE_STATE_DIR`, else `$XDG_RUNTIME_DIR/agent-bridge`, else `<tmp>/agent-bridge-<uid>`; a path too long for a socket moves to `/tmp/agent-bridge-<uid>/`).

Start it and the client with the same environment. The app side is in [protocol.md](protocol.md).
