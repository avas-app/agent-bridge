// Just what the NitroUI entry uses; the packages are only installed in NitroUI apps.
declare module 'nitro-ui-core' {
  export const Platform: { OS: 'ios' | 'android' }
}

declare module 'nitro-ui-dev' {
  export const DevBundles: {
    getServerURL(): string
    openAfterRestart(serverURL: string, useSavedBundle: boolean): void
  }
}

declare module 'nitro-ui-renderer/hybrids' {
  export const Application: { reloadRuntime(): void }
}

declare module 'nitro-networking' {
  export class WebSocket {
    constructor(url: string)
    send(data: string): Promise<void>
    close(): void
    addOnOpenedListener(listener: () => void): unknown
    addOnMessageReceivedListener(listener: (data: string | ArrayBuffer) => void): unknown
    addOnClosedListener(listener: () => void): unknown
    addOnErrorListener(listener: (error: Error) => void): unknown
  }
}
