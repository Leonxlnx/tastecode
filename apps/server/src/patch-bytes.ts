import { isUtf8 } from 'node:buffer'

/**
 * A patch as text that still holds every byte of the files it is about. Git prints a file's own
 * bytes, and a file need not be UTF-8: read as UTF-8, an umlaut in Windows-1252 becomes U+FFFD,
 * and the patch applied in reverse writes that into the file. Here each byte that is no UTF-8
 * stands as one of the code units U+DC80 to U+DCFF, which no text holds by themselves (as
 * Python's `surrogateescape` does), and goes back as that byte.
 */
export function decodePatch(bytes: Buffer): string {
  if (isUtf8(bytes)) return bytes.toString('utf8')
  let text = ''
  let start = 0
  while (start < bytes.length) {
    const newline = bytes.indexOf(10, start)
    const end = newline < 0 ? bytes.length : newline + 1
    const line = bytes.subarray(start, end)
    text += isUtf8(line) ? line.toString('utf8') : decodeLine(line)
    start = end
  }
  return text
}

function decodeLine(line: Buffer): string {
  let text = ''
  for (let at = 0; at < line.length;) {
    const byte = line[at]!
    const length = byte < 0x80 ? 1 : byte < 0xc2 ? 0 : byte < 0xe0 ? 2 : byte < 0xf0 ? 3 : 4
    const letter = line.subarray(at, at + length)
    if (length > 0 && letter.length === length && isUtf8(letter)) {
      text += letter.toString('utf8')
      at += length
    } else {
      text += String.fromCharCode(0xdc00 + byte)
      at += 1
    }
  }
  return text
}

const BYTE = /(?<![\ud800-\udbff])[\udc80-\udcff]/g

export function encodePatch(text: string): Buffer {
  const parts: Buffer[] = []
  let start = 0
  for (const match of text.matchAll(BYTE)) {
    parts.push(
      Buffer.from(text.slice(start, match.index), 'utf8'),
      Buffer.from([match[0].charCodeAt(0) - 0xdc00]),
    )
    start = match.index + 1
  }
  return parts.length === 0
    ? Buffer.from(text, 'utf8')
    : Buffer.concat([...parts, Buffer.from(text.slice(start), 'utf8')])
}

/** The same text to show, as reading the bytes as UTF-8 gives it. */
export const shownPatch = (text: string): string =>
  text.search(BYTE) < 0 ? text : encodePatch(text).toString('utf8')
