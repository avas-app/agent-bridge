# Protocol fixtures

[`fixtures/`](fixtures) holds the wire samples that the TypeScript, Swift and Kotlin tests share. A client in another language should test against them too.

Each `<type>.json` has `from` (`app` or `daemon`), `valid` and `invalid` lists of `{ name, message }`. `frames.json` holds raw frames that are invalid or must be ignored.

The spec for these messages is [the app ↔ daemon protocol](../docs/protocol.md).
