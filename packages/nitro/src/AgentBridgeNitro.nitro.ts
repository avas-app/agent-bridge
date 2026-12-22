import { Android, iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/AgentBridgeNitro'

/** Where a scroll view is, in points. `max` is the furthest offset; offsets start at 0. */
export type ScrollState = {
  offsetX: number
  offsetY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

/**
 * Debug-only helpers for agent-bridge. Points are window points. In a release
 * build `enabled` is false and every method throws.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridAgentBridgeNitro' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridAgentBridgeNitro' } })
export declare class AgentBridgeNitro extends HybridObject {
  /** Whether this is a debug build, where the other methods work. */
  static readonly enabled: boolean
  /** The scroll view under a window point (or the nearest one above it). */
  static scrollState(x: number, y: number): ScrollState
  /** Scrolls it to an offset from its start, clamped to its range. */
  static scrollTo(x: number, y: number, offsetX: number, offsetY: number, animated: boolean): ScrollState
  /**
   * Drags a finger between two window points over `durationMs`, in `steps` moves. Resolves to false when
   * iOS lacks the private touch API and the scroll view under the start point was moved instead.
   */
  static swipe(fromX: number, fromY: number, toX: number, toY: number, durationMs: number, steps: number): Promise<boolean>
}
