import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { version } from '../../../package.json'
import { COMMANDS, HELP, commandHelp } from '../help'

const cli = join(import.meta.dir, '../cli.ts')

const run = async (...args: string[]) => {
  const proc = Bun.spawn([process.execPath, cli, ...args], { stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  return { stdout, stderr, code: await proc.exited }
}

describe('help', () => {
  test('every command in the switch has help, and every help has a command', () => {
    const cases = [...readFileSync(cli, 'utf8').matchAll(/^ {4}case '([\w-]+)':/gm)].map((m) => m[1]!)
    expect(cases.length).toBeGreaterThan(10)
    expect([...cases, 'help'].sort()).toEqual([...COMMANDS].sort())
  })

  test('each command help is part of the full help', () => {
    for (const command of COMMANDS) {
      const [usage, options] = commandHelp(command).split('\nOptions\n')
      expect(HELP).toContain(usage!.replace(/^Usage\n/, '').trimEnd())
      for (const line of options?.trimEnd().split('\n') ?? []) expect(HELP).toContain(line)
    }
  })

  test('call --help and help call print only call', async () => {
    const flag = await run('call', '--help')
    expect(flag).toEqual(await run('help', 'call'))
    expect(flag.code).toBe(0)
    expect(flag.stdout).toContain('agent-bridge call --batch')
    expect(flag.stdout).toContain('--stop-on-error')
    expect(flag.stdout).not.toContain('agent-bridge session start')
    expect(flag.stdout).not.toContain('--grep')
  })

  test('dials help lists the per-call timeout as well as the one of dials wait', () => {
    expect(commandHelp('dials')).toContain('--timeout <ms>')
    expect(commandHelp('dials')).toContain('dials wait [--timeout <s>]')
  })

  test('doctor help does not claim it changes nothing', () => {
    expect(commandHelp('doctor')).not.toContain('without changing anything')
  })

  test('--help alone prints everything', async () => {
    for (const args of [['--help'], ['help'], []]) expect((await run(...args)).stdout).toBe(HELP)
  })

  test('an unknown command gets one line, not the manual', async () => {
    for (const args of [['nope'], ['help', 'nope'], ['nope', '--help']]) {
      const { stderr, code } = await run(...args)
      expect(code).toBe(1)
      expect(stderr.trim().split('\n')).toHaveLength(1)
      expect(stderr).toContain('Unknown command "nope"')
      expect(stderr).toContain('call, repl')
    }
  })

  test('--version and -v print the package version', async () => {
    for (const flag of ['--version', '-v']) expect(await run(flag)).toEqual({ stdout: `${version}\n`, stderr: '', code: 0 })
  })
})
