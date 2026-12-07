#!/usr/bin/env node
import { fileURLToPath } from 'node:url'

import { handOffToBun } from './client/runtime-handoff'

const cli = new URL('./cli.js', import.meta.url)
handOffToBun(fileURLToPath(cli))
// A non-literal specifier, so the bundler leaves the CLI as its own file.
await import(cli.href)
