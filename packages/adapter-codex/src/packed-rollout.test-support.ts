import { readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { constants, zstdCompressSync } from 'node:zlib'

export type PackOptions = {
  /** In how many frames, one after the other. */
  frames?: number
  checksum?: boolean
  /** Whether each frame says how much it holds, as those of Codex do. */
  sized?: boolean
  /** Leaves the plain file where it is. */
  beside?: boolean
}

/** What Codex makes of a rollout nobody wrote to for a week, with the time of its last change. */
export async function pack(
  file: string,
  { frames = 1, checksum = false, sized = true, beside = false }: PackOptions = {},
): Promise<string> {
  const [plain, { atime, mtime }] = await Promise.all([readFile(file), stat(file)])
  const length = Math.ceil(plain.length / frames)
  const packed = Array.from({ length: frames }, (_, at) => {
    const part = plain.subarray(at * length, (at + 1) * length)
    return zstdCompressSync(part, {
      params: {
        [constants.ZSTD_c_checksumFlag]: checksum ? 1 : 0,
        [constants.ZSTD_c_contentSizeFlag]: sized ? 1 : 0,
      },
    })
  })
  await writeFile(`${file}.zst`, Buffer.concat(packed))
  await utimes(`${file}.zst`, atime, mtime)
  if (!beside) await rm(file)
  return `${file}.zst`
}
