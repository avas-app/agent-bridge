// The React Native entry: core.ts is the same module without react-native.
import { rnDevServerHost } from '../runtime/rn/dev-host'
import { setDevHostFallback } from './state'

// mock() usually runs before the bridge mounts and sets its host.
setDevHostFallback(rnDevServerHost)

export * from './core'
