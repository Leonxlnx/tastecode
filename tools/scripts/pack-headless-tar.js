import { gzipSync } from 'node:zlib'

const BLOCK = 512
/** npm's own fixed date for packed files: 1985-10-26, 08:15 UTC. */
const PACKED_AT = 499162500

/**
 * A gzipped tar archive (ustar) of plain files, given as path → { body, mode }. It records no
 * owner and no real date, so nothing about the computer that packed it travels along.
 */
export function tarball(files) {
  const blocks = []
  for (const [name, { body, mode }] of files) {
    blocks.push(header(name, body.length, mode), body)
    const rest = body.length % BLOCK
    if (rest) blocks.push(Buffer.alloc(BLOCK - rest))
  }
  blocks.push(Buffer.alloc(BLOCK * 2))
  return gzipSync(Buffer.concat(blocks), { level: 9 })
}

function header(name, size, mode) {
  const block = Buffer.alloc(BLOCK)
  const octal = (value, at, length) =>
    block.write(`${value.toString(8).padStart(length - 1, '0')}\0`, at, 'latin1')
  const [prefix, base] = split(name)
  block.write(base, 0)
  octal(mode, 100, 8)
  octal(0, 108, 8)
  octal(0, 116, 8)
  octal(size, 124, 12)
  octal(PACKED_AT, 136, 12)
  // The checksum counts its own field as spaces.
  block.write(' '.repeat(8), 148, 'latin1')
  block.write('0', 156, 'latin1')
  block.write('ustar\x0000', 257, 'latin1')
  block.write(prefix, 345)
  const sum = block.reduce((total, byte) => total + byte, 0)
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1')
  return block
}

/** A path over 100 bytes goes into two fields, cut at a slash. */
function split(name) {
  const fits = (text, limit) => Buffer.byteLength(text) <= limit
  if (fits(name, 100)) return ['', name]
  for (let at = name.indexOf('/'); at !== -1; at = name.indexOf('/', at + 1)) {
    const parts = [name.slice(0, at), name.slice(at + 1)]
    if (fits(parts[0], 155) && fits(parts[1], 100)) return parts
  }
  throw new Error(`This path is too long for the package: ${name}`)
}
