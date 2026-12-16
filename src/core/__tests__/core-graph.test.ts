import { expect, test } from 'bun:test'

/** Every react-native* import reachable from the entries, however it is written. */
async function reactNativeImports(...entrypoints: string[]) {
  const found: string[] = []
  const result = await Bun.build({
    entrypoints: entrypoints.map((e) => `${import.meta.dir}/${e}`),
    outdir: undefined,
    external: ['react', 'nitro-ui-core', 'nitro-ui-dev', 'nitro-networking', 'nitro-ui-renderer/hybrids'],
    plugins: [
      {
        name: 'spot-react-native',
        setup(build) {
          build.onResolve({ filter: /^(@react-native[\w-]*\/|react-native)/ }, (args) => {
            found.push(`${args.path} from ${args.importer}`)
            return { path: args.path, external: true }
          })
        },
      },
    ],
  })
  expect(result.success).toBe(true)
  return found
}

test('the core never imports react-native', async () => {
  expect(await reactNativeImports('../core.ts', '../public.ts', '../../adapters/network/core.ts')).toEqual([])
})

test('the NitroUI entry never imports react-native', async () => {
  expect(await reactNativeImports('../../hosts/nitro-ui/index.ts', '../../hosts/nitro-ui/noop.ts')).toEqual([])
})

test('the React Native entry does, so the check can see it', async () => {
  expect((await reactNativeImports('../index.ts')).join('\n')).toContain('react-native')
})
