// Kept apart from screen-capture.ts: bundlers resolve this require, and
// react-native-view-shot brings react-native with it.
import type { ViewShot } from './screen-capture'

export { captureTools, type ViewShot } from './screen-capture'

/**
 * Loads react-native-view-shot if the app already has it. The literal
 * `require` inside try/catch is what makes it optional to Metro: Metro treats
 * a require in a try block as an optional dependency and does not fail the
 * bundle when the package is missing. A dynamic `require(name)` would not
 * resolve at all, and a top-level import would break apps without the package.
 */
export function loadViewShot(): ViewShot | undefined {
  try {
    const mod = require('react-native-view-shot')
    return typeof mod?.captureScreen === 'function' ? mod : undefined
  } catch {
    return undefined
  }
}
