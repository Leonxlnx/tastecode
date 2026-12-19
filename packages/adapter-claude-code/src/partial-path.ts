/**
 * The file an edit tool works on, read from its input while that input still streams.
 *
 * Claude streams a tool's input as pieces of JSON (`input_json_delta`, captured in
 * fixtures/subagent-claude-2.1.296.jsonl). A Write carries the whole file after its path, so
 * its row said only "Edit" for as long as the file took to write (39 s in the owner's run of
 * 18 Dec). The path comes first and is complete long before the rest: read it as soon as its
 * closing quote has arrived, then stop reading.
 */

const PATH_KEY = /"(?:file_path|notebook_path)"\s*:\s*"((?:[^"\\]|\\.)*)"/

/** How much input is read for a path before giving up: a path is never this far in. */
export const PATH_SCAN_LIMIT = 4_096

/** The path in a tool input's JSON so far, once it is whole; otherwise undefined. */
export function pathSoFar(json: string): string | undefined {
  const match = PATH_KEY.exec(json)
  if (!match) return undefined
  try {
    const path: unknown = JSON.parse(`"${match[1]}"`)
    return typeof path === 'string' && path ? path : undefined
  } catch {
    return undefined
  }
}

/**
 * Follows one streamed edit call: `add` takes each piece and answers the path the first time
 * it is whole. After that, or past PATH_SCAN_LIMIT, it keeps nothing and does nothing, so the
 * rest of a long file costs one comparison per piece.
 */
export class PartialPath {
  #json = ''
  #done = false

  add(piece: string): string | undefined {
    if (this.#done) return undefined
    this.#json += piece
    const path = pathSoFar(this.#json)
    if (path !== undefined || this.#json.length > PATH_SCAN_LIMIT) {
      this.#done = true
      this.#json = ''
    }
    return path
  }
}
