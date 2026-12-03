import { describe, expect, test } from 'bun:test'

import { FREE_FAILURES, LOCKOUT_MS, MAX_LOCKOUT_MS, MAX_WAITING, MAX_WAITING_PER_ADDRESS, createGate } from '../gate'

describe('gate', () => {
  test('one remote address cannot hold more than its share of hello slots', () => {
    const gate = createGate()
    for (let i = 0; i < MAX_WAITING_PER_ADDRESS; i++) expect(gate.admit('192.168.1.50')).toBeDefined()
    expect(gate.admit('192.168.1.50')).toBeUndefined()
    expect(gate.admit('192.168.1.51')).toBeDefined()
  })

  test('strangers filling every remote slot never lock out loopback apps', () => {
    const gate = createGate()
    for (let i = 0; gate.admit(`10.1.0.${i}`); i++);
    expect(gate.admit('10.1.9.9')).toBeUndefined()
    expect(gate.admit('127.0.0.1')).toBeDefined()
    expect(gate.admit('::ffff:127.0.0.1')).toBeDefined()
    expect(gate.admit('::1')).toBeDefined()
  })

  test('the remote pool is capped as a whole', () => {
    const gate = createGate()
    let admitted = 0
    for (let i = 0; i < MAX_WAITING * 2; i++) if (gate.admit(`10.2.0.${i}`)) admitted++
    expect(admitted).toBe(MAX_WAITING)
  })

  test('a released slot can be used again, and releasing twice frees only one', () => {
    const gate = createGate()
    const releases = Array.from({ length: MAX_WAITING_PER_ADDRESS }, () => gate.admit('10.3.0.1'))
    releases[0]?.()
    releases[0]?.()
    expect(gate.admit('10.3.0.1')).toBeDefined()
    expect(gate.admit('10.3.0.1')).toBeUndefined()
  })

  test('wrong tokens lock a remote address out, for longer each time, and a good hello clears it', () => {
    let now = 0
    const gate = createGate(() => now)
    const guess = () => gate.failed('203.0.113.7')
    const admitted = (address: string) => {
      const release = gate.admit(address)
      release?.()
      return release !== undefined
    }
    for (let i = 0; i < FREE_FAILURES - 1; i++) guess()
    expect(admitted('203.0.113.7')).toBe(true)
    guess()
    expect(admitted('203.0.113.7')).toBe(false)
    expect(admitted('203.0.113.8')).toBe(true)
    now += LOCKOUT_MS + 1
    expect(admitted('203.0.113.7')).toBe(true)
    guess()
    now += LOCKOUT_MS + 1
    expect(admitted('203.0.113.7')).toBe(false)
    now += LOCKOUT_MS
    expect(admitted('203.0.113.7')).toBe(true)
    for (let i = 0; i < 20; i++) guess()
    now += MAX_LOCKOUT_MS + 1
    expect(admitted('203.0.113.7')).toBe(true)
    gate.succeeded('203.0.113.7')
    guess()
    expect(admitted('203.0.113.7')).toBe(true)
  })

  test('loopback is never locked out', () => {
    const gate = createGate()
    for (let i = 0; i < FREE_FAILURES * 3; i++) gate.failed('127.0.0.1')
    expect(gate.admit('127.0.0.1')).toBeDefined()
  })
})
