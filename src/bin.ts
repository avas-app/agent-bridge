#!/usr/bin/env node
import { fileURLToPath } from 'node:url'

import { backToNode, handOffToBun } from './client/runtime-handoff'

const bin = fileURLToPath(import.meta.url)
handOffToBun(bin)
if (!(await backToNode(bin)))
  // A non-literal specifier, so the bundler leaves the CLI as its own file.
  await import(new URL('./cli.js', import.meta.url).href)
