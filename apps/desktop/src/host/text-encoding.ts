/**
 * Text files as Files opens and saves them: UTF-8, or else Windows-1252, the encoding older
 * files are in on Windows and one that names every byte. A file in yet another encoding reads
 * oddly that way, but each of its bytes comes back as it was when it is saved.
 */
import { isUtf8 } from 'node:buffer'

export type OldEncoding = 'windows-1252'

/** What the bytes 0x80 to 0x9F stand for; every other byte is its own code point. */
const HIGH =
  '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f' +
  '\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178'
const BYTES = new Map([...HIGH].map((letter, i) => [letter, 0x80 + i]))

/** Up to three bytes of a letter whose rest lies behind the cut. */
function withoutCutLetter(bytes: Buffer): Buffer {
  for (let back = 1; back <= Math.min(3, bytes.length); back++) {
    const byte = bytes[bytes.length - back]!
    if (byte < 0x80) break
    if (byte < 0xc0) continue
    const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2
    return length > back ? bytes.subarray(0, bytes.length - back) : bytes
  }
  return bytes
}

/** `cut`: these are only a file's first bytes. */
export function decodeText(bytes: Buffer, cut = false): { text: string; encoding?: OldEncoding } {
  const whole = cut ? withoutCutLetter(bytes) : bytes
  if (isUtf8(whole)) return { text: whole.toString('utf8') }
  const text = bytes.toString('latin1')
  return {
    text: text.replace(/[\u0080-\u009f]/g, (letter) => HIGH[letter.charCodeAt(0) - 0x80]!),
    encoding: 'windows-1252',
  }
}

/** The bytes of a text; null when it holds a letter the encoding has no byte for. */
export function encodeText(text: string, encoding?: OldEncoding): Buffer | null {
  if (!encoding) return Buffer.from(text, 'utf8')
  const bytes = Buffer.alloc(text.length)
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    const byte = code < 0x80 || (code >= 0xa0 && code <= 0xff) ? code : BYTES.get(text[i]!)
    if (byte === undefined) return null
    bytes[i] = byte
  }
  return bytes
}
