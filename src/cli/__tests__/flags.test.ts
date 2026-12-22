import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { connect } from '../client/index'

const cli = join(import.meta.dir, '../cli.ts')
let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ab-flags-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const run = async (...args: string[]) => {
  const proc = Bun.spawn([process.execPath, cli, ...args], {
    cwd: dir,
    env: { ...process.env, AGENT_BRIDGE_STATE_DIR: dir, AGENT_BRIDGE_METRO: '127.0.0.1:1' },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  return { stdout, stderr, code: await proc.exited }
}

describe('--timeout and --transport', () => {
  const commands = [['call', 'a'], ['tools'], ['run', 'x.flow.mjs'], ['repl'], ['scenarios'], ['session', 'start'], ['mcp']]
  for (const command of commands) {
    test(`${command[0]} rejects bad values before connecting`, async () => {
      const bad = await run(...command, '--timeout=5s')
      expect(bad.stderr).toContain('--timeout must be a positive number of milliseconds, got "5s"')
      expect(bad.stderr).not.toContain('Nothing is listening')
      expect(bad.code).toBe(1)
      const transport = await run(...command, '--transport=bogus')
      expect(transport.stderr).toContain('--transport must be auto, daemon, expo or cdp, got "bogus"')
      expect(transport.code).toBe(1)
    })
  }

  for (const value of ['0', '-1', 'Infinity', '1e12']) {
    test(`--timeout="${value}" is rejected`, async () => {
      expect((await run('tools', `--timeout=${value}`)).stderr).toContain('--timeout must be')
    })
  }

  test('an empty flag, as from an unset variable, is not given', async () => {
    const { stderr } = await run('tools', '--timeout=', '--transport=')
    expect(stderr).toContain('Nothing is listening')
    expect(stderr).not.toContain('must be')
  })

  test('commands that have no use for a flag do not check it', async () => {
    expect((await run('devices', '--timeout=0')).stderr).not.toContain('--timeout must be')
    const { stdout, stderr } = await run('doctor', '--json', '--timeout=5s', '--transport=bogus')
    expect(stderr).toBe('')
    expect(JSON.parse(stdout).checks.length).toBeGreaterThan(0)
  })

  test('dials wait keeps its own --timeout in seconds, 0 included', async () => {
    const result = await run('dials', 'wait', '--timeout=0')
    expect(result.stderr).not.toContain('milliseconds')
    expect(result.code).toBe(2)
  })

  test('connect() rejects a bad timeoutMs or transport', async () => {
    for (const timeoutMs of [0, -5, Number.NaN, Number.POSITIVE_INFINITY])
      await expect(connect({ timeoutMs, metro: '127.0.0.1:1' })).rejects.toThrow('timeoutMs must be')
    await expect(connect({ transport: 'bogus' as never })).rejects.toThrow('transport must be auto, daemon, expo or cdp, got "bogus"')
  })
})
