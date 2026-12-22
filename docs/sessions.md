# Sessions

A session holds one connection for all of an agent's calls. `agent-bridge session start` starts it in the background, and `call`, `tools`, `repl` and `run` reuse it.

## Lifecycle

A session stops itself, restore included, after 15 minutes without calls (`--idle`), and reconnects if the app reloads.

It only reconnects to the app it started on (same name and platform; its deviceId changes on every reload). With that app gone, calls fail with `<app> is not connected; connected: …` rather than going to another app on the same Metro.

## What survives a reload

After a reload the old runtime's undo state is gone, except what lives in storage. The session keeps a journal in its own memory (never in a file or the log) of string `mmkv.set`/`mmkv.delete` changes and of persisted zustand stores, and hands it to the new runtime, which then undoes them on `bridge.restore` as before.

The next call's output says `app reloaded; kept N undos across the reload (...)`, and names:

- keys the app changed since your write (left alone) or already back to the original;
- store keys that are not plain JSON or are hidden by `redact` (`not kept across reload`);
- MMKV entries for a different instance id.

For the rest it warns `app reloaded; N pending restores lost: query` (the areas that had something to undo), in the next call's output, failed or not, and in `session stop`.

`session stop` right after a reload hands the journal over first (up to three tries if a store is still hydrating), so the restore still undoes it, and so does a mid-session `bridge.restore`. A restore whose reply is lost is run again only if `bridge.pending` still shows something.

One-off calls without a session have no journal and lose everything on a reload, as before.

## Reconnecting

Every step of a reconnect is time-bounded (12 s per transport: daemon, Expo, then CDP), so a Metro that stops answering can't wedge the session: calls fail with `app not connected; reconnecting` or `The app is gone (...)` instead of hanging.

The daemon's health check (every 5 s) and the next call each try again until the idle timeout. `session stop` and SIGTERM always finish (a stop still tries one reconnect so `bridge.restore` can run).

## When a call drops mid-flight

If the connection drops while a call is running, the session runs it again on the new connection only when it is read-only: `screen.snapshot`, `screen.findText`, `screen.waitFor`, `store.get`, `query.get`, `mmkv.get`, `net.log` without `clear`, and similar. A `screen.waitFor` repeat gets the time left, and a `{gone: true}` wait is not repeated after a reload.

Any other tool, `bridge.restore` included, fails with `the app reloaded during <tool>; it may or may not have run` (`the app disconnected` or `the connection dropped` when no reload is known; a failed reconnect adds its reason), with the reload warning attached, so a press or submit never runs twice.

The health check doesn't take the app's logged errors: they arrive with the next real call.

## Longer waits

A `timeoutMs` in the options of `screen.waitFor` or `webview.waitFor`, longer than the call timeout (`--timeout`, default 10 s), such as `screen.waitFor '["Done", {"timeoutMs": 15000}]'`, stretches the call timeout to that plus 2 s (7 s for `webview.waitFor`, at most 10 minutes), so the app's own timeout error arrives instead of the client's. Other tools' arguments never change it. This applies to the CLI, sessions and `connect()`.
