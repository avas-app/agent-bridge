// A tool value may carry a data-URL image: `{ image: 'data:image/png;base64,...', ...rest }`.
// Shared by the MCP server and the CLI so both agree on what counts.

/** base64 prefixes of the image types we accept, matched against the declared mime type. */
export const IMAGE_MAGIC: Array<[string, string]> = [
  ['iVBORw0KGgo', 'image/png'],
  ['/9j/', 'image/jpeg'],
  ['UklGR', 'image/webp'],
  ['R0lGOD', 'image/gif'],
]

const ACCEPTED_MIME = new Set(IMAGE_MAGIC.map(([, mime]) => mime))

export type ParsedImage = { mimeType: string; base64: string }

/** A `data:image/<png|jpeg|webp|gif>;base64,` URL as its mime type and base64, or null. The bytes must look like the declared type. */
export function parseImageDataUrl(value: unknown): ParsedImage | null {
  if (typeof value !== 'string') return null
  // Parameters such as `;charset=utf-8` may come before `;base64`.
  const match = /^data:([^;,]+)(?:;(?!base64,)[^;,]*)*;base64,/i.exec(value)
  if (!match) return null
  const declared = (match[1] as string).toLowerCase()
  const mimeType = declared === 'image/jpg' ? 'image/jpeg' : declared
  const magic = IMAGE_MAGIC.find(([, mime]) => mime === mimeType)?.[0]
  if (!magic) return null
  const base64 = value.slice(match[0].length)
  if (!base64.startsWith(magic)) return null
  return { mimeType, base64 }
}

export type ImageValue = { image: ParsedImage; rest: Record<string, unknown> }

/** An object value whose `image` is an accepted data URL, split into the image and the remaining keys. */
export function imageValue(value: unknown): ImageValue | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { image, ...rest } = value as { image?: unknown }
  const parsed = parseImageDataUrl(image)
  return parsed ? { image: parsed, rest } : null
}
