import { mkdir, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { imageValue } from '../../shared/image'

/** Bigger results print as a summary unless --full or --out is given. */
export const OUTPUT_LIMIT_BYTES = 32 * 1024

/** `--out` paths with one of these ends take the image bytes themselves. */
const IMAGE_OUT = /\.(png|jpe?g|webp|gif)$/i

const IMAGE_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

/**
 * Writes a value's data-URL image to `out` when that names an image, beside `out`
 * (`shot.json` -> `shot.png`) for a single call, else to a new file in the OS temp dir, and returns the value with `image` replaced by
 * `{ path, mimeType, bytes }`. Null when the value carries no image.
 */
/** `out` with its extension changed when it names another image type, so a JPEG never lands in `shot.png`. */
function withImageExt(out: string, mimeType: string): string {
  const named = /\.(jpe?g)$/i.test(out) ? 'image/jpeg' : `image/${out.slice(out.lastIndexOf('.') + 1).toLowerCase()}`
  return named === mimeType ? out : out.replace(IMAGE_OUT, `.${IMAGE_EXT[mimeType]}`)
}

async function saveImage(value: unknown, out?: string, tool?: string, outKind?: 'file' | 'dir'): Promise<unknown | null> {
  const carried = imageValue(value)
  if (!carried) return null
  const { mimeType, base64 } = carried.image
  const bytes = Buffer.from(base64, 'base64')
  const ext = IMAGE_EXT[mimeType]
  const path =
    out && IMAGE_OUT.test(out)
      ? withImageExt(out, mimeType)
      : out && outKind !== 'file'
        ? out.replace(/\.json$/, '') + `.${ext}`
        : join(
            tmpdir(),
            'agent-bridge',
            `${(tool ?? 'image').replace(/[^\w.-]/g, '_')}-${Date.now()}-${randomBytes(3).toString('hex')}.${ext}`,
          )
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes)
  return { ...carried.rest, image: { path, mimeType, bytes: bytes.length } }
}

const isImageOut = (out: string | undefined): boolean => !!out && IMAGE_OUT.test(out)

const kb = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${(bytes / 1024).toFixed(1)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`

/** What a value is, one level deep: `array(120)`, or each key of an object with its own type. */
export function shapeOf(value: unknown): unknown {
  const kind = (v: unknown): string =>
    Array.isArray(v)
      ? `array(${v.length})`
      : v === null
        ? 'null'
        : typeof v === 'object'
          ? `object(${Object.keys(v).length} keys)`
          : typeof v === 'string'
            ? `string(${v.length})`
            : typeof v
  if (Array.isArray(value)) {
    const first = value.length ? kind(value[0]) : undefined
    return { type: kind(value), ...(first && { first }) }
  }
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, kind(v)]),
    )
  return { type: kind(value) }
}

export type RenderOptions = {
  out?: string
  full?: boolean
  limit?: number
  /** What `--out` names in the hint of a summary. */
  outKind?: 'file' | 'dir'
  /** The tool that made the value, for the temp name an image is saved under. */
  tool?: string
}

const fileSummary = (file: string, bytes: number, value: unknown) => ({
  file,
  bytes,
  size: kb(bytes),
  shape: shapeOf(value),
})

const tooLarge = (
  bytes: number,
  value: unknown,
  outKind: 'file' | 'dir' = 'file',
) => ({
  resultTooLarge: true,
  bytes,
  size: kb(bytes),
  shape: shapeOf(value),
  hint: `Not printed: the result is ${kb(bytes)}. Re-run with --out <${outKind === 'dir' ? 'dir' : 'file'}> to write it to a ${outKind === 'dir' ? 'file in that directory' : 'file'}, or --full to print it, or narrow the call (a path, a filter, a smaller page).`,
})

/** What `call` prints for a value, before formatting: the value itself, or, when it is big or goes to a file, a summary. */
export async function shapedResult(
  value: unknown,
  options: RenderOptions = {},
): Promise<unknown> {
  const replaced = await saveImage(value, options.out, options.tool, options.outKind)
  if (replaced !== null) {
    // The bytes are in the image file; only a non-image --out keeps writing the value.
    if (!options.out || isImageOut(options.out)) return replaced
    const json = JSON.stringify(replaced, null, 2) ?? 'null'
    await writeFile(options.out, `${json}\n`)
    return fileSummary(options.out, Buffer.byteLength(json), replaced)
  }
  const json = JSON.stringify(value, null, 2) ?? 'null'
  const bytes = Buffer.byteLength(json)
  if (options.out) {
    await writeFile(options.out, `${json}\n`)
    return fileSummary(options.out, bytes, value)
  }
  if (options.full || bytes <= (options.limit ?? OUTPUT_LIMIT_BYTES))
    return value === undefined ? null : value
  return tooLarge(bytes, value, options.outKind)
}

/** The text `call` prints for a value: the JSON itself, or, when it is big, a summary that is JSON too. */
export async function renderResult(
  value: unknown,
  options: RenderOptions = {},
): Promise<string> {
  const replaced = await saveImage(value, options.out, options.tool, options.outKind)
  if (replaced !== null) {
    const json = JSON.stringify(replaced, null, 2) ?? 'null'
    if (!options.out || isImageOut(options.out)) return json
    await writeFile(options.out, `${json}\n`)
    return JSON.stringify(fileSummary(options.out, Buffer.byteLength(json), replaced), null, 2)
  }
  const json = JSON.stringify(value, null, 2) ?? 'null'
  const bytes = Buffer.byteLength(json)
  if (options.out) {
    await writeFile(options.out, `${json}\n`)
    return JSON.stringify(fileSummary(options.out, bytes, value), null, 2)
  }
  if (options.full || bytes <= (options.limit ?? OUTPUT_LIMIT_BYTES))
    return json
  return JSON.stringify(tooLarge(bytes, value), null, 2)
}

/** A text result (a compact snapshot): printed as it is, or written to `out`, or a summary when over the limit. */
export async function renderText(text: string, options: RenderOptions = {}): Promise<string> {
  const bytes = Buffer.byteLength(text)
  if (options.out) {
    await writeFile(options.out, `${text}\n`)
    return JSON.stringify(fileSummary(options.out, bytes, text), null, 2)
  }
  if (options.full || bytes <= (options.limit ?? OUTPUT_LIMIT_BYTES)) return text
  return JSON.stringify(tooLarge(bytes, text), null, 2)
}
