import { describe, expect, test } from 'bun:test'

import { metroHost } from '../discover'

describe('metroHost', () => {
  test('drops the scheme and trailing slashes', () => {
    expect(metroHost('http://localhost:8081//')).toBe('localhost:8081')
  })

  test('stays fast on a long run of slashes that does not end the string', () => {
    const metro = `${'/'.repeat(100_000)}x`
    const started = performance.now()
    expect(metroHost(metro)).toBe(metro)
    expect(performance.now() - started).toBeLessThan(500)
  })
})
