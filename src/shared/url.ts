export const URL_PARTS = /^(?:[a-z][a-z0-9+.-]*:)?(?:\/\/([^/?#]*))?([^?#]*)/i

export const hostOf = (url: string) => URL_PARTS.exec(url)?.[1] ?? ''
