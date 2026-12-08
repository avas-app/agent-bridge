#!/usr/bin/env node
import { fileURLToPath } from 'node:url'

import { backToNode, handOffToBun, trimNodeMemory } from './client/runtime-handoff'
import { leanDaemonFlags } from './daemon/args'
import { leanMcpFlags } from './mcp/args'

const bin = fileURLToPath(import.meta.url)
const argv = process.argv.slice(2)
const entry = leanDaemonFlags(argv) ? 'daemon' : leanMcpFlags(argv) ? 'mcp' : 'cli'
// Daemons stay up for days and MCP servers come one per worker, often on a small machine:
// less memory is worth a re-exec.
const small = entry !== 'cli'
handOffToBun(bin, small)
if (!(await backToNode(bin))) {
  if (small) trimNodeMemory(bin)
  // A non-literal specifier, so the bundler leaves each entry as its own file.
  await import(new URL(`./${entry}.js`, import.meta.url).href)
}
