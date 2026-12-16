// A page's errors and navigations, for the injected boot script and exposeFrame.
export function watchPage(
  win: any, // oxlint-disable-line no-explicit-any -- the page's window
  stringify: (value: unknown) => string | undefined,
  hooks: { error: (message: string) => void; navigated: () => void },
): () => void {
  const text = (value: unknown): string => {
    if (typeof value === 'string') return value
    if (value && typeof value === 'object' && 'message' in value) {
      const error = value as { name?: string; message?: string; stack?: string }
      const head = `${error.name || 'Error'}: ${error.message}`
      // WebKit's stack has no message line ("onclick@http://…"): keep both.
      return error.stack && error.stack.startsWith(head) ? error.stack : error.stack ? `${head}\n${error.stack}` : head
    }
    try {
      const json = stringify(value)
      return json === undefined ? String(value) : json
    } catch {
      return String(value)
    }
  }
  const report = (message: string) => hooks.error(message.slice(0, 2000))

  const originalError = win.console.error
  const patchedError = function (this: unknown, ...args: unknown[]) {
    report(args.map(text).join(' '))
    return originalError.apply(this, args)
  }
  win.console.error = patchedError
  const onError = (event: { error?: unknown; message?: string; filename?: string; lineno?: number }) => {
    if (event.error) report(`Uncaught ${text(event.error)}`)
    else report(`Uncaught ${event.message} (${event.filename}:${event.lineno})`)
  }
  const onRejection = (event: { reason?: unknown }) => report(`Unhandled promise rejection: ${text(event.reason)}`)
  const onNavigate = () => hooks.navigated()
  win.addEventListener('error', onError)
  win.addEventListener('unhandledrejection', onRejection)
  win.addEventListener('popstate', onNavigate)
  win.addEventListener('hashchange', onNavigate)
  const history: Array<[string, unknown, unknown]> = []
  for (const method of ['pushState', 'replaceState']) {
    const original = win.history[method]
    const patched = function (this: unknown, ...args: unknown[]) {
      const result = original.apply(this, args)
      hooks.navigated()
      return result
    }
    win.history[method] = patched
    history.push([method, original, patched])
  }

  return () => {
    if (win.console.error === patchedError) win.console.error = originalError
    win.removeEventListener('error', onError)
    win.removeEventListener('unhandledrejection', onRejection)
    win.removeEventListener('popstate', onNavigate)
    win.removeEventListener('hashchange', onNavigate)
    for (const [method, original, patched] of history)
      if (win.history[method] === patched) win.history[method] = original
  }
}
