import { object } from './history-values.js'

type JsonObject = Record<string, unknown>

/** Smaller records are kept as they are: looking through every one costs more than it saves. */
const LARGE_RECORD_BYTES = 64 * 1024
/** The most of one changed file a chat keeps, and of all its changed files together. */
const FILE_CHARACTERS = 1_000_000
const TOTAL_FILE_CHARACTERS = 32_000_000
const INLINE_DATA = /^data:[\w.+-]+\/[\w.+-]+(?:;[\w.+-]+=[^;,]*)*;base64,/

/** What a change says in place of contents that were left out. */
export type OmittedContents = { characters: number; added: number; removed: number }

/**
 * Drops what the transcript never shows from a decoded record, before the next one is read.
 * A rollout saves the whole contents of every created or deleted file and every tool
 * screenshot: one task that rewrote encoded files saved 5.4 GB of them, and reading it
 * ran the server out of memory. Prompts keep their pictures.
 */
export function recordTrimmer(): (record: JsonObject, bytes: number) => void {
  let left = TOTAL_FILE_CHARACTERS
  return (record, bytes) => {
    if (bytes < LARGE_RECORD_BYTES) return
    const payload = object(record.payload)
    if (record.type === 'response_item') {
      if (String(payload.type).endsWith('_output')) dropInlineData(payload.output)
      else if (payload.type === 'image_generation_call') delete payload.result
      return
    }
    const item = object(payload.item)
    const type = String(item.type).toLowerCase()
    if (type === 'filechange') {
      const changes = Array.isArray(item.changes)
        ? item.changes
        : Object.values(object(item.changes))
      for (const change of changes)
        left -= omitContents(object(change), Math.min(FILE_CHARACTERS, left))
    } else if (type === 'imagegeneration') delete item.result
    else if (type !== 'usermessage') dropInlineData(item)
  }
}

/** Resolves how many characters the change keeps. */
function omitContents(change: JsonObject, most: number): number {
  const contents = [change.unified_diff, change.diff, change.content].filter(
    (value) => typeof value === 'string',
  )
  const characters = contents.reduce((total, value) => total + value.length, 0)
  if (characters <= most) return characters
  const kind = String(change.type ?? object(change.kind).type ?? change.kind).toLowerCase()
  const whole = typeof change.content === 'string' ? lineCount(change.content) : 0
  const omitted: OmittedContents = {
    characters,
    added: kind === 'add' ? whole : 0,
    removed: kind === 'delete' ? whole : 0,
  }
  delete change.unified_diff
  delete change.diff
  delete change.content
  change.omitted = omitted
  return 0
}

function lineCount(text: string): number {
  let lines = text.endsWith('\n') || !text ? 0 : 1
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lines += 1
  return lines
}

/** Cuts inline pictures and sound to their headers, by which they are still told apart. */
function dropInlineData(value: unknown): void {
  if (value === null || typeof value !== 'object') return
  const part = value as JsonObject
  for (const [key, nested] of Object.entries(part)) {
    if (typeof nested !== 'string') dropInlineData(nested)
    else if (key === 'blob' || (key === 'data' && typeof part.mimeType === 'string')) part[key] = ''
    else {
      const header = nested.length > 1_000 ? INLINE_DATA.exec(nested.slice(0, 200))?.[0] : undefined
      if (header) part[key] = Buffer.from(header).toString()
    }
  }
}
