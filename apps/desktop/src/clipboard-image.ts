/** A Simulator screenshot of the largest iPad is about 10 MB; this leaves room and bounds the IPC payload. */
export const MAX_CLIPBOARD_IMAGE_BYTES = 32 * 1024 * 1024

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** The renderer's PNG for the clipboard: bytes that start as a PNG and are not too large. */
export function clipboardPng(value: unknown): Uint8Array {
  if (
    !(value instanceof Uint8Array) ||
    value.byteLength <= PNG_SIGNATURE.length ||
    value.byteLength > MAX_CLIPBOARD_IMAGE_BYTES ||
    PNG_SIGNATURE.some((byte, at) => value[at] !== byte)
  ) {
    throw new Error('Invalid clipboard image')
  }
  return value
}
