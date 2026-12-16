import { expect, test } from 'bun:test'

import { loadsModule } from '../../../scripts/esm-loads.mjs'

test('a stub that loads another module is caught', () => {
  for (const text of [
    "import { a } from './a.js'",
    "export { a } from './a.js'",
    'export * from "./a.js"',
    'export * as a from "./a.js"',
    'export {\n  a,\n  b\n} from "./a.js"',
    "const a = () => import('./a.js')",
    '"use strict";import{a}from"./x.js"',
    '/*!lic*/export{a}from"./x.js"',
  ])
    expect(loadsModule(text)).toBe(true)
  expect(loadsModule("const from = 'x'\nexport function a() { return \"from 'y'\" }\nexport { from };")).toBe(false)
})
