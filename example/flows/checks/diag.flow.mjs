// Device check for diag.tree, diag.inspect and diag.renders: read the tree,
// inspect the name field, then fill it while recording, under a render budget.
//   npx @avasapp/agent-bridge run flows/checks/diag.flow.mjs
export default async ({ step }) => {
  const name = `Check fern ${Date.now() % 100000}`
  const expect = (ok, message) => {
    if (!ok) throw new Error(message)
  }

  await step('reset', 'bridge.restore')
  await step('open Plants', 'router.navigate', '/')
  await step('plants loaded', 'screen.waitFor', 'plants ·')

  const tree = await step('tree', 'diag.tree')
  expect(tree.nodes.length > 0, `diag.tree returned no components: ${JSON.stringify(tree)}`)

  await step('press +', 'screen.press', 'add-plant')
  await step('form open', 'screen.waitFor', 'save-plant')

  const field = await step('inspect name field', 'diag.inspect', { target: 'plant-name' })
  expect(typeof field.name === 'string' && field.name, `diag.inspect found no component: ${JSON.stringify(field)}`)

  await step('start recording', 'diag.renders.start')
  await step('fill name', 'screen.fill', 'plant-name', name)
  const stop = await step('stop recording', 'diag.renders.stop', { budget: { maxTotalRenders: 1000 } })
  expect(stop.commits >= 1 && stop.renders >= 1, `nothing was recorded: ${JSON.stringify(stop)}`)
  expect(stop.components.some((c) => c.renders > 0), `no component counted a render: ${JSON.stringify(stop.components)}`)

  await step('restore', 'bridge.restore')
}
