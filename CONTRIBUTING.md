# Contributing

```sh
bun install
bun run check   # typecheck, tests, build, release gates, and a consumer typecheck
```

Building and checking needs Node 22.22 or later.

- After changing `native/react-native-android/`, run `native/android/gradlew -p scripts/android-sms-harness verify` (JDK 17 and an Android SDK): it builds the module, runs its Kotlin tests and checks the release build holds only the empty stub.
- After changing how an entry is exported, run `bun run build && (cd examples/expo && npm ci) && bun run check:metro-release`: it release-bundles the Expo example with every entry imported and fails if real code is in it.
- Tests live next to the code in `__tests__`. Client changes need a test against the fake Metro in `src/cli/client/__tests__/fake-metro.ts`.
- A new adapter goes in its group under `src/adapters/`, with a production stub next to it (`<name>.noop.ts`, or `noop.ts` for a folder's `index.ts`) and a line in `src/entries.ts`. `bun run generate` writes the `package.json` subpath from that list, and `bun run check:gates` fails if the stub misses an export.
- Anything users would notice gets a changeset: `bun run changeset`.
- To release: merge a `Release X` PR made with `bunx changeset version`, publish to npm from `main`, then push the tag `@avasapp/agent-bridge@X`. A workflow adds the plain `X` tag that SwiftPM and JitPack install by, and the GitHub release.
- Open an issue before a large change so we can agree on the shape first.

## Using AI tools

AI tools are welcome here; this project was built with a lot of help from them. A few things we ask:

- **You're responsible for the change.** Whatever wrote the code, you're the one proposing it. Review it before asking for a review, and be able to talk through what it does and why.
- **Test it.** Make sure `bun run check` passes, add tests for what you changed, and try it against a real app (the [example app](examples/expo) works). Mention in the pull request how you tested it.
- **Write descriptions and comments yourself.** Pull request descriptions, issues and comments should be in your own words, even short ones. Using AI to help with spelling, grammar or translation is fine.

## Issue titles

Start an issue title with the area of `src/` the fix would touch, in brackets:

| Prefix | Code |
|---|---|
| `[core/screen]` | `src/core/screen`, `src/core/find-text-core.ts` |
| `[core/runtime]` | the rest of `src/core` and the built-in tools |
| `[core/restore]` | undo and restore tracking (`bridge.restore`, `session stop`) |
| `[client/cli]` | `src/cli/cli.ts`, `src/cli/flows/flow.ts` |
| `[client/session]` | `src/cli/session`, `src/cli/client/discover.ts` |
| `[network]` | `src/adapters/network` |
| `[realtime]` | `src/adapters/realtime` |
| `[adapter/<name>]` | `src/adapters/<group>/<name>.ts`, e.g. `[adapter/zustand]` |

For example: `[adapter/zustand] store.set prints the whole store`. If an issue covers two areas, split it.
