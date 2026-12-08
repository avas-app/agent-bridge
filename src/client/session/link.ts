import { AgentBridgeCallError } from '../call-error'
import type { Timed } from '../index'
import type { SessionResponse } from './protocol'

/** The socket to a session closed or never opened (not an error the app or the session reported). */
export class SessionLinkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionLinkError'
  }
}

/** What a session's reply to `call` means to the caller: the value, or the error to throw. */
export function timedResult<T>(tool: string, res: SessionResponse): Timed<T> {
  if (res.error || !res.result) {
    const why = res.error ?? 'No result'
    if (res.linkLost) throw new SessionLinkError(why)
    // Keep the notice: the reload is often why the call failed.
    throw res.notice
      ? new AgentBridgeCallError(tool, why, [], res.notice)
      : new Error(why)
  }
  const result = res.result
  const logs = result.logs ?? []
  if (!result.ok)
    throw new AgentBridgeCallError(tool, result.error, logs, res.notice)
  // Other extra fields on the result pass through as they are.
  const {
    id: _id,
    from: _from,
    ok: _ok,
    ms: appMs,
    value,
    loadId: _loadId,
    pending: _pending,
    ...extra
  } = result
  return {
    ...extra,
    value: value as T,
    ms: res.ms ?? 0,
    appMs,
    logs,
    ...(res.notice && { notice: res.notice }),
  }
}
