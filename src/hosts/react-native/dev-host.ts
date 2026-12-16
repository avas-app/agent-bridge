import { hostOf } from '../../shared/url'

/** Metro's host:port from the bundle URL, on native. Null on web and in tests. */
export function rnDevServerHost(): string | null {
  try {
    // Required lazily so importers load without React Native (tests, web).
    // oxlint-disable-next-line no-require-imports
    const rn = require('react-native') as {
      TurboModuleRegistry?: { get?: (name: string) => unknown }
      NativeModules?: Record<string, unknown>
    }
    type SourceCode = {
      scriptURL?: string
      getConstants?: () => { scriptURL?: string }
    }
    const module = (rn.TurboModuleRegistry?.get?.('SourceCode') ??
      rn.NativeModules?.SourceCode) as SourceCode | undefined
    const scriptURL = module?.getConstants?.().scriptURL ?? module?.scriptURL
    return typeof scriptURL === 'string' && /^https?:/i.test(scriptURL)
      ? hostOf(scriptURL) || null
      : null
  } catch {
    return null
  }
}
