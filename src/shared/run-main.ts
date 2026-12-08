/** Runs a command line entry: a failure prints its message and exits 1. */
export function runMain(main: () => Promise<unknown>): void {
  // `call --batch | head -1`: the reader left, so stop quietly. Not a stdout
  // 'error' listener: under bun that truncates large output.
  process.on('uncaughtException', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(process.exitCode ?? 0)
    // Rethrowing here would exit 7, not the 1 a crash normally gives.
    console.error(error)
    process.exit(1)
  })
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
