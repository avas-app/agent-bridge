import { type FileHandle, open } from 'node:fs/promises'

// Thin Mach-O magics as they sit on disk: header length and byte order.
const THIN: Record<string, { header: number; le: boolean }> = {
  feedface: { header: 28, le: false },
  feedfacf: { header: 32, le: false },
  cefaedfe: { header: 28, le: true },
  cffaedfe: { header: 32, le: true },
}

const LC_ENCRYPTION_INFO = 0x21
const LC_ENCRYPTION_INFO_64 = 0x2c

export function isMachO(head: Buffer): boolean {
  if (head.length < 8) return false
  const magic = head.toString('hex', 0, 4)
  if (magic in THIN) return true
  // Java class files share cafebabe; their version word is 45 or more, far above any slice count.
  return (magic === 'cafebabe' || magic === 'cafebabf') && head.readUInt32BE(4) < 45
}

async function bytes(handle: FileHandle, at: number, length: number): Promise<Buffer> {
  const { size } = await handle.stat()
  if (at + length > size) throw new Error('truncated Mach-O')
  const buffer = Buffer.alloc(length)
  await handle.read(buffer, 0, length, at)
  return buffer
}

async function sliceEncrypted(handle: FileHandle, at: number): Promise<boolean> {
  const thin = THIN[(await bytes(handle, at, 4)).toString('hex')]
  // A fat static library's slices are `ar` archives, which are never encrypted.
  if (!thin) return false
  const header = await bytes(handle, at, thin.header)
  const u32 = (b: Buffer, o: number) => (thin.le ? b.readUInt32LE(o) : b.readUInt32BE(o))
  const commands = await bytes(handle, at + thin.header, u32(header, 20))
  for (let i = 0, o = 0; i < u32(header, 16); i++) {
    const command = u32(commands, o)
    const size = u32(commands, o + 4)
    if (size < 8) throw new Error('bad Mach-O load command')
    if ((command === LC_ENCRYPTION_INFO || command === LC_ENCRYPTION_INFO_64) && u32(commands, o + 16)) return true
    o += size
  }
  return false
}

/** Whether any slice of a thin or fat Mach-O file is encrypted (FairPlay). */
export async function isEncrypted(path: string): Promise<boolean> {
  const handle = await open(path)
  try {
    const head = await bytes(handle, 0, 8)
    const magic = head.toString('hex', 0, 4)
    if (magic in THIN) return await sliceEncrypted(handle, 0)
    const wide = magic === 'cafebabf'
    const arch = wide ? 32 : 20
    const table = await bytes(handle, 8, head.readUInt32BE(4) * arch)
    for (let a = 0; a < table.length; a += arch) {
      const offset = wide ? Number(table.readBigUInt64BE(a + 8)) : table.readUInt32BE(a + 8)
      if (await sliceEncrypted(handle, offset)) return true
    }
    return false
  } finally {
    await handle.close()
  }
}
