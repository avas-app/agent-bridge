import { createReadStream } from 'node:fs'
import { type FileHandle, open } from 'node:fs/promises'
import { type InflateRaw as Inflate, createInflateRaw } from 'node:zlib'

export type ZipEntry = {
  name: string
  /** The entry's bytes, inflated, a chunk at a time. */
  chunks: () => AsyncIterable<Buffer>
}

async function bytes(handle: FileHandle, at: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await handle.read(buffer, 0, length, at)
  if (bytesRead !== length) throw new Error('truncated zip')
  return buffer
}

const u64 = (b: Buffer, at: number) => Number(b.readBigUInt64LE(at))

/** The central directory's place and entry count, ZIP64 included. */
async function directory(handle: FileHandle) {
  const { size } = await handle.stat()
  const length = Math.min(size, 22 + 0xffff)
  const tail = await bytes(handle, size - length, length)
  const end = tail.lastIndexOf('PK\x05\x06')
  if (end < 0) throw new Error('not a zip file')
  let count = tail.readUInt16LE(end + 10)
  let cdSize = tail.readUInt32LE(end + 12)
  let cdAt = tail.readUInt32LE(end + 16)
  if (count === 0xffff || cdSize === 0xffffffff || cdAt === 0xffffffff) {
    const locator = await bytes(handle, size - length + end - 20, 20)
    const record = await bytes(handle, u64(locator, 8), 56)
    if (record.readUInt32LE(0) !== 0x06064b50) throw new Error('bad ZIP64 record')
    count = u64(record, 32)
    cdSize = u64(record, 40)
    cdAt = u64(record, 48)
  }
  // Both come from the file; check before allocating.
  if (cdAt + cdSize > size) throw new Error('bad zip directory: larger than the file')
  return { count, cd: await bytes(handle, cdAt, cdSize) }
}

/** The files in a zip (APK, AAB, IPA). Throws on anything it can't read in full. */
export async function zipEntries(path: string): Promise<ZipEntry[]> {
  const handle = await open(path)
  try {
    const { count, cd } = await directory(handle)
    const entries: ZipEntry[] = []
    let at = 0
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(at) !== 0x02014b50) throw new Error('bad zip directory')
      const encrypted = cd.readUInt16LE(at + 8) & 1
      const method = cd.readUInt16LE(at + 10)
      let packed = cd.readUInt32LE(at + 20)
      let size = cd.readUInt32LE(at + 24)
      const nameLength = cd.readUInt16LE(at + 28)
      const extraLength = cd.readUInt16LE(at + 30)
      const next = at + 46 + nameLength + extraLength + cd.readUInt16LE(at + 32)
      let local = cd.readUInt32LE(at + 42)
      const name = cd.toString('utf8', at + 46, at + 46 + nameLength)
      // ZIP64 extra field: only the values that overflowed, in this order.
      for (let e = at + 46 + nameLength; e < at + 46 + nameLength + extraLength; ) {
        const length = cd.readUInt16LE(e + 2)
        if (cd.readUInt16LE(e) === 1) {
          let v = e + 4
          const take = () => u64(cd, (v += 8) - 8)
          if (size === 0xffffffff) size = take()
          if (packed === 0xffffffff) packed = take()
          if (local === 0xffffffff) local = take()
        }
        e += 4 + length
      }
      at = next
      if (name.endsWith('/')) continue
      if (encrypted || (method !== 0 && method !== 8))
        throw new Error(`can't read ${name}: encrypted or unsupported compression`)
      const header = await bytes(handle, local, 30)
      const start = local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
      entries.push({ name, chunks: () => read(path, start, packed, size, method === 8) })
    }
    return entries
  } finally {
    await handle.close()
  }
}

async function* read(path: string, start: number, packed: number, size: number, deflated: boolean) {
  let total = 0
  if (packed) {
    const raw = createReadStream(path, { start, end: start + packed - 1 })
    let stream: NodeJS.ReadableStream & AsyncIterable<Buffer> = raw
    if (deflated) {
      const inflate = createInflateRaw()
      raw.on('error', (error) => inflate.destroy(error))
      stream = raw.pipe(inflate)
    }
    try {
      for await (const chunk of stream) {
        total += (chunk as Buffer).length
        yield chunk as Buffer
      }
    } finally {
      raw.destroy()
      if (stream !== raw) (stream as Inflate).destroy()
    }
  }
  if (total !== size) throw new Error('truncated zip entry')
}
