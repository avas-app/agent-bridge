import { afterEach, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { cdpTransport } from '../../../core/transports/cdp-transport'
import { createRegistry } from '../../../core/registry'
import {
  type CallMessage,
  type DeviceInfo,
  PROTOCOL_VERSION,
} from '../../../shared/protocol'
import { OUTPUT_LIMIT_BYTES, renderResult, renderText, shapeOf } from '../output'
import { bigValue } from './big-value'
import { startFakeMetro } from './fake-metro'

const dirs: string[] = []
const cleanups: Array<() => unknown> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'ab-out-'))
  dirs.push(d)
  return d
}

describe('renderText', () => {
  test('prints small text as it is, writes it to --out, and summarises big text', async () => {
    expect(await renderText('button #a')).toBe('button #a')
    const file = join(tmp(), 'snap.txt')
    const summary = JSON.parse(await renderText('button #a', { out: file }))
    expect(summary.file).toBe(file)
    expect(readFileSync(file, 'utf8')).toBe('button #a\n')
    const big = 'é'.repeat(OUTPUT_LIMIT_BYTES)
    expect(JSON.parse(await renderText(big)).resultTooLarge).toBe(true)
    expect(await renderText(big, { full: true })).toBe(big)
  })
})

describe('renderResult', () => {
  test('prints small results as they are', async () => {
    expect(await renderResult({ a: 1 })).toBe('{\n  "a": 1\n}')
  })

  test('summarises a big result as valid JSON with the size and a hint', async () => {
    const value = bigValue(OUTPUT_LIMIT_BYTES * 2)
    const summary = JSON.parse(await renderResult(value))
    expect(summary.resultTooLarge).toBe(true)
    expect(summary.bytes).toBeGreaterThan(OUTPUT_LIMIT_BYTES)
    expect(summary.shape).toEqual({ rows: `array(${value.rows.length})` })
    expect(summary.hint).toContain('--out')
  })

  test('--full prints it all, --out writes it and prints the shape', async () => {
    const value = bigValue(OUTPUT_LIMIT_BYTES * 2)
    expect(JSON.parse(await renderResult(value, { full: true }))).toEqual(value)
    const file = join(tmp(), 'r.json')
    const printed = JSON.parse(await renderResult(value, { out: file }))
    expect(printed).toMatchObject({ file, shape: { rows: expect.any(String) } })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(value)
    expect(printed.bytes).toBeGreaterThan(OUTPUT_LIMIT_BYTES)
  })

  test('shapeOf describes the top level', () => {
    expect(shapeOf([{ a: 1 }, 2])).toEqual({
      type: 'array(2)',
      first: 'object(1 keys)',
    })
    expect(shapeOf({ a: 'xy', b: null })).toEqual({ a: 'string(2)', b: 'null' })
    expect(shapeOf(5)).toEqual({ type: 'number' })
  })
})

describe('agent-bridge call with an image result', () => {
  const PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII='
  const bytes = Buffer.from(PNG, 'base64')
  const JPEG = '/9j/4AAQSkZJRg=='

  const run = (args: string[], stdin = '') =>
    new Promise<{ stdout: string; stderr: string; code: number | null }>((done) => {
      const child = spawn('bun', [resolve(import.meta.dir, '../../cli.ts'), ...args], {
        env: { ...process.env, AGENT_BRIDGE_STATE_DIR: tmp() },
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (c) => (stdout += c))
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (c) => (stderr += c))
      child.on('close', (code) => done({ stdout, stderr, code }))
      child.stdin.end(stdin)
    })

  async function setup() {
    const registry = createRegistry(() => ({
      'demo.image': () => ({ image: `data:image/png;base64,${PNG}`, name: 'shot' }),
      'demo.jpeg': () => ({ image: `data:image/jpeg;base64,${JPEG}` }),
    }))
    const info = (): DeviceInfo => ({
      deviceId: 'dev',
      name: 'Fake Phone',
      platform: 'ios',
      protocol: PROTOCOL_VERSION,
      tools: registry.list(),
    })
    const metro = await startFakeMetro({ acceptOrigin: (port) => `http://localhost:${port}` })
    cleanups.push(
      metro.close,
      cdpTransport().start({
        info,
        dispatch: (call: CallMessage) => registry.dispatch(call, 'dev'),
      }),
    )
    return ['--metro', metro.metro, '--transport', 'cdp', '--no-session']
  }

  test('call prints the value with image replaced by path, mimeType and bytes', async () => {
    const base = await setup()
    const res = await run(['call', 'demo.image', ...base])
    expect(res.code).toBe(0)
    const value = JSON.parse(res.stdout)
    expect(value.name).toBe('shot')
    expect(value.image.mimeType).toBe('image/png')
    expect(value.image.bytes).toBe(bytes.length)
    expect(value.image.path).toMatch(/agent-bridge[\\/]+demo\.image-\d+-[0-9a-f]{6}\.png$/)
    expect(readFileSync(value.image.path)).toEqual(bytes)
  })

  test('--out shot.png puts the bytes there; --out shot.json writes the replaced value and the image beside it', async () => {
    const base = await setup()
    const png = join(tmp(), 'shot.png')
    const out = await run(['call', 'demo.image', '--out', png, ...base])
    expect(JSON.parse(out.stdout).image.path).toBe(png)
    expect(readFileSync(png)).toEqual(bytes)

    const jsonFile = join(tmp(), 'shot.json')
    const summary = await run(['call', 'demo.image', '--out', jsonFile, ...base])
    expect(JSON.parse(summary.stdout).file).toBe(jsonFile)
    const written = JSON.parse(readFileSync(jsonFile, 'utf8'))
    expect(written.image.path).toBe(join(dirname(jsonFile), 'shot.png'))
    expect(readFileSync(written.image.path)).toEqual(bytes)
  })

  test('call --batch saves the image and prints its path in the line', async () => {
    const base = await setup()
    const res = await run(['call', '--batch', ...base], 'demo.image\n')
    expect(res.code).toBe(0)
    const line = JSON.parse(res.stdout.trim())
    expect(line.ok).toBe(true)
    expect(line.value.image.mimeType).toBe('image/png')
    expect(readFileSync(line.value.image.path)).toEqual(bytes)
  })

  test('call --batch --out <dir> writes the replaced value to the per-call file', async () => {
    const base = await setup()
    const outDir = join(tmp(), 'out')
    const res = await run(['call', '--batch', '--out', outDir, ...base], 'demo.image\n')
    const line = JSON.parse(res.stdout.trim())
    expect(line.value.file).toBe(join(outDir, '1-demo.image.json'))
    const saved = JSON.parse(readFileSync(line.value.file, 'utf8'))
    expect(saved.image.path).toBe(join(outDir, '1-demo.image.png'))
    expect(readFileSync(saved.image.path)).toEqual(bytes)
  })

  test('call --batch gives two images from one tool their own files', async () => {
    const base = await setup()
    const res = await run(['call', '--batch', ...base], 'demo.image\ndemo.image\n')
    const [a, b] = res.stdout.trim().split('\n').map((l) => JSON.parse(l).value.image.path)
    expect(a).not.toBe(b)
  })

  test('--out shot.png with a JPEG result gets a .jpg name', async () => {
    const base = await setup()
    const png = join(tmp(), 'shot.png')
    const out = await run(['call', 'demo.jpeg', '--out', png, ...base])
    const jpg = png.replace(/\.png$/, '.jpg')
    expect(JSON.parse(out.stdout).image.path).toBe(jpg)
    expect(readFileSync(jpg)).toEqual(Buffer.from(JPEG, 'base64'))
  })
})

describe('agent-bridge call with a 2 MB result', () => {
  const run = (args: string[], env: Record<string, string> = {}) =>
    new Promise<{ stdout: string; code: number | null }>((done) => {
      const child = spawn(
        'bun',
        [resolve(import.meta.dir, '../../cli.ts'), ...args],
        { env: { ...process.env, ...env } },
      )
      let stdout = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (c) => {
        stdout += c
      })
      child.on('close', (code) => done({ stdout, code }))
    })

  test('prints a summary, or the whole valid JSON with --full, or writes --out', async () => {
    const registry = createRegistry(() => ({
      'demo.big': (bytes: number) => bigValue(bytes),
    }))
    const info = (): DeviceInfo => ({
      deviceId: 'dev',
      name: 'Fake Phone',
      platform: 'ios',
      protocol: PROTOCOL_VERSION,
      tools: registry.list(),
    })
    const metro = await startFakeMetro({
      acceptOrigin: (port) => `http://localhost:${port}`,
    })
    cleanups.push(
      metro.close,
      cdpTransport().start({
        info,
        dispatch: (call: CallMessage) => registry.dispatch(call, 'dev'),
      }),
    )
    const base = ['--metro', metro.metro, '--transport', 'cdp', '--no-session']
    const call = ['call', 'demo.big', '2000000']
    const value = bigValue(2_000_000)
    const env = { AGENT_BRIDGE_STATE_DIR: tmp() }

    const summary = await run([...call, ...base], env)
    expect(summary.code).toBe(0)
    expect(summary.stdout.length).toBeLessThan(2000)
    expect(JSON.parse(summary.stdout).resultTooLarge).toBe(true)

    const full = await run([...call, '--full', ...base], env)
    expect(JSON.parse(full.stdout)).toEqual(value)

    const file = join(tmp(), 'out.json')
    const out = await run([...call, '--out', file, ...base], env)
    expect(JSON.parse(out.stdout).file).toBe(file)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(value)
  })
})
