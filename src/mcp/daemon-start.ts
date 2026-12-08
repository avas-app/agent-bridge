// Reaching the app daemon from the MCP: connect, start one if none runs, replace an older one.
import { spawn } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { type Link, openLink } from '../client/daemon-link'
import { olderThan } from '../client/runtime-handoff'
import { stateDir } from '../client/session/state'
import { DAEMON_PROTOCOL, type DaemonResponse } from '../daemon/protocol'
import { DAEMON_PORT } from '../shared/wire'

const START_MS = 5000
const AUTO_IDLE = '15m'

/** A daemon that can't hold this process's session; the caller keeps it in-process. */
export class NoDaemonSessions extends Error {}

/** `agent-bridge daemon`, detached; resolves false once the process has exited. */
export function spawnDaemon(): Promise<false> {
  const log = openSync(join(stateDir(), 'apps@daemon.log'), 'w', 0o600)
  try {
    const flags = process.versions.bun ? ['--smol'] : process.execArgv
    const child = spawn(
      process.execPath,
      [...flags, resolve(process.argv[1] as string), 'daemon', '--idle', AUTO_IDLE],
      { detached: true, stdio: ['ignore', log, log], cwd: stateDir(), windowsHide: true },
    )
    child.unref()
    return new Promise((done) => {
      child.once('exit', () => done(false))
      child.once('error', () => done(false))
    })
  } finally {
    closeSync(log)
  }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

export type DaemonStart = {
  version: string
  /** Start one when none answers. */
  start: boolean
  spawn?: () => Promise<false>
  startMs?: number
}

async function startAndOpen(options: DaemonStart): Promise<Link> {
  let exited: Promise<false>
  try {
    exited = (options.spawn ?? spawnDaemon)()
  } catch (error) {
    throw new NoDaemonSessions(`can't start the daemon (${(error as Error).message})`)
  }
  let deadline = Date.now() + (options.startMs ?? START_MS)
  let gone = false
  void exited.then(() => {
    gone = true
    // Another starter may have won the socket, so give that one a moment.
    deadline = Math.min(deadline, Date.now() + 1000)
  })
  for (;;) {
    await pause(25)
    try {
      return await openLink()
    } catch (error) {
      if (Date.now() < deadline) continue
      throw new NoDaemonSessions(
        gone
          ? `the daemon exited at start (see ${join(stateDir(), 'apps@daemon.log')})`
          : `the daemon didn't answer (${(error as Error).message})`,
      )
    }
  }
}

const hello = async (link: Link): Promise<DaemonResponse> => {
  try {
    return await link.request({ op: 'list' }, 3000)
  } catch (error) {
    link.close()
    throw new NoDaemonSessions((error as Error).message)
  }
}

const outdated = (res: DaemonResponse, version: string) =>
  !res.daemon || res.daemon.protocol < DAEMON_PROTOCOL || olderThan(res.daemon.version, version)

/**
 * A link to a daemon that can hold sessions for this version. An older one is
 * replaced when nothing is lost by it: no session open, and no flags (a token,
 * another address) that a fresh one wouldn't get.
 */
export async function openSessionDaemon(options: DaemonStart): Promise<Link> {
  let link: Link
  try {
    link = await openLink()
  } catch (error) {
    if (!options.start) throw error
    link = await startAndOpen(options)
  }
  let res = await hello(link)
  if (!outdated(res, options.version)) return link
  const replaceable =
    options.start && res.daemon && !res.daemon.token && res.listening === `ws://127.0.0.1:${DAEMON_PORT}`
  const exited =
    replaceable &&
    (await link.request({ op: 'daemon.exit' }).then(
      () => true,
      // Closed under us: another client asked first.
      (error: Error) => /closed the connection/.test(error.message),
    ))
  link.close()
  if (exited) {
    // The old one removes its socket as it goes; wait, or the new one finds it taken.
    for (const until = Date.now() + 3000; Date.now() < until; await pause(50)) {
      const still = await openLink().catch(() => null)
      if (!still) break
      still.close()
    }
    link = await startAndOpen(options)
    res = await hello(link)
    if (!outdated(res, options.version)) return link
    link.close()
  }
  throw new NoDaemonSessions(
    `the running daemon is older (${res.daemon?.version ?? 'before sessions'}); restart it to share one process between workers`,
  )
}
