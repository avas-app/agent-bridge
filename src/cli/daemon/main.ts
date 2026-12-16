import { runMain } from '../../shared/run-main'
import { leanDaemonFlags } from './args'
import { appDaemonCommand } from './cli'

// bin.ts only loads this when the arguments parse.
runMain(() => appDaemonCommand(leanDaemonFlags(process.argv.slice(2)) as NonNullable<ReturnType<typeof leanDaemonFlags>>))
