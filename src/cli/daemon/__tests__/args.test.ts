import { expect, test } from 'bun:test'

import { leanDaemonFlags } from '../args'

test('takes a plain daemon run', () => {
  expect(leanDaemonFlags(['daemon'])).toEqual({})
  expect(leanDaemonFlags(['daemon', '--port', '0', '--token=auto', '--host', '0.0.0.0'])).toEqual({
    port: '0',
    token: 'auto',
    host: '0.0.0.0',
  })
})

test('leaves everything else to the full CLI', () => {
  expect(leanDaemonFlags([])).toBeNull()
  expect(leanDaemonFlags(['devices'])).toBeNull()
  expect(leanDaemonFlags(['--port', '1', 'daemon'])).toBeNull()
  expect(leanDaemonFlags(['daemon', '--help'])).toBeNull()
  expect(leanDaemonFlags(['daemon', '--metro', 'x'])).toBeNull()
  expect(leanDaemonFlags(['daemon', 'extra'])).toBeNull()
  expect(leanDaemonFlags(['daemon', '--port'])).toBeNull()
})
