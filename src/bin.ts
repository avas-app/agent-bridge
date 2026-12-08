#!/usr/bin/env node
import { fileURLToPath } from 'node:url'

import { backToNode, handOffToBun, trimNodeMemory } from './client/runtime-handoff'
import { leanDaemonFlags } from './daemon/args'

const bin = fileURLToPath(import.meta.url)
// The daemon stays up for days, often on a small machine: less memory is worth a re-exec.
const daemon = leanDaemonFlags(process.argv.slice(2)) !== null
handOffToBun(bin, daemon)
if (!(await backToNode(bin))) {
  if (daemon) trimNodeMemory(bin)
  // A non-literal specifier, so the bundler leaves each entry as its own file.
  await import(new URL(daemon ? './daemon.js' : './cli.js', import.meta.url).href)
}
