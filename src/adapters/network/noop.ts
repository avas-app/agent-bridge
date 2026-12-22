// Release build: nothing is intercepted and app mocks do nothing.
export const installNetwork = (): void => {}
export const wrapFetch = <T>(fetch: T): T => fetch
export const mock = () => ({ id: '', remove: () => false })
export const mockRequests = () => () => {}
export const networkTools = () => ({})
export const mockApi = () => () => {}
export const strictNetwork = () => () => {}
