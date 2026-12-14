# Web pages

A page that uses `@avasapp/agent-bridge/web` shows up in `agent-bridge devices`
with runtime `web`. It works like an app over the daemon, with these differences:

- No `screen.*`, `screen.capture` or `diag.*`. The page exposes its own tools for
  what you can read or do (`tools` lists them). If none fits, say so; take a
  browser screenshot with your browser tool instead.
- `app.reload` reloads the page.
- A tool may return an image (`{ image: 'data:image/png;base64,…', … }`). Over
  MCP you get the image itself. `agent-bridge call` saves it and prints its
  `path`: open that file to look at it. `--out shot.png` picks the file.
- The page connects to `agent-bridge daemon` on its own. If `devices` is empty,
  check that the daemon runs and the page is open; for a page on another host
  the daemon needs `--host` and the page's `--token`.
