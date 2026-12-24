/** Only a bounded PNG from the renderer. No path or URL crosses the clipboard bridge. */
export function clipboardImage(value: unknown): ArrayBuffer {
  if (
    !(value instanceof ArrayBuffer) ||
    value.byteLength < 33 ||
    value.byteLength > 64 * 1024 * 1024
  )
    throw new Error('Invalid clipboard image')
  const header = new DataView(value)
  const width = header.getUint32(16)
  const height = header.getUint32(20)
  if (
    header.getUint32(0) !== 0x89504e47 ||
    header.getUint32(4) !== 0x0d0a1a0a ||
    header.getUint32(8) !== 13 ||
    header.getUint32(12) !== 0x49484452 || // IHDR
    !width ||
    !height ||
    width * height > 32 * 1024 * 1024
  )
    throw new Error('Invalid clipboard image')
  return value
}
