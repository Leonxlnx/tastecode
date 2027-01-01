/**
 * How a picked skill or MCP server stands in a message's words: `$name` for a skill, `@id` for a
 * server, `@id:tool` for one of its tools, and `$"my skill"` or `@"Google Drive"` where a name
 * holds a space or the like. The server reads the same words (apps/server `picked.ts`) and tells
 * the agent what each one is, so a draft, a copy, an edit and a waiting message all keep a pick
 * by keeping its words.
 */
const WORD = '[\\p{L}\\p{N}_][\\p{L}\\p{N}_.:-]*'
const BARE = new RegExp(`^${WORD}$`, 'u')
/** A bare name is all of the word it stands in: `@linear-app/x.ts` is a file, not `@linear`. */
const TOKENS = new RegExp(
  `(?<=^|[\\s([{])[$@](?:"[^"\\n]{1,200}"(?![\\p{L}\\p{N}_\\\\/])|${WORD}(?![\\p{L}\\p{N}_.:\\-\\\\/]))`,
  'gu',
)

/** Code between backticks; a block that is still open goes to the end. */
const CODE = /```[^]*?(?:```|$)|`[^`\n]+`/g
/** What follows a `$name` that is a variable: `->`, `[`, `(`, or a value it is given. */
const AS_VARIABLE = /^(?:\??->|[[(]|[ \t]*(?:[-+*/.%]|\?\?)?=(?!>))/

type Found = { token: string; at: number }

/**
 * What was found in a text, without what stands in code, where `$pdf` is a variable: between
 * backticks, or pasted as it is. There one use as a variable (`$pdf->Output()`) tells it, for
 * every line from the first such use to the last and for others that end as code does.
 * The server tells the agent by the same rule (`picked.ts`).
 */
function outsideCode(text: string, found: Found[]): Found[] {
  if (found.length === 0) return found
  const nameOf = (token: string) => token.replace(/[.:-]+$/, '')
  const variables = new Map<string, { first: number; last: number }>()
  for (const { token, at } of found) {
    const name = nameOf(token)
    const behind = at + name.length
    if (token[0] !== '$' || !AS_VARIABLE.test(text.slice(behind, behind + 20))) continue
    variables.set(name, { first: variables.get(name)?.first ?? at, last: at })
  }
  const blocks = text.includes('`') ? [...text.matchAll(CODE)] : []
  let block = 0
  return found.filter(({ token, at }) => {
    while (block < blocks.length && blocks[block]!.index + blocks[block]![0].length <= at)
      block += 1
    if (block < blocks.length && blocks[block]!.index < at) return false
    const used = variables.get(nameOf(token))
    if (!used) return true
    if (at >= used.first && at <= used.last) return false
    const end = text.indexOf('\n', at)
    return !/[;{}]$/.test(text.slice(at, end === -1 ? undefined : end).trimEnd())
  })
}

/** A name as it goes in the words. One that ends a sentence by itself ("a.b.") goes in quotes. */
export function tokenFor(marker: '$' | '@', name: string): string {
  const own = name.startsWith(marker) ? name.slice(1) : name
  return BARE.test(own) && !/[.:-]$/.test(own) ? `${marker}${own}` : `${marker}"${own}"`
}

/** Where tokens may stand in a text, each as the longest it can be read. */
export function tokensIn(text: string): Found[] {
  // Every message drawn and every key typed comes through here; nearly none has one.
  if (!text.includes('$') && !text.includes('@')) return []
  return outsideCode(
    text,
    [...text.matchAll(TOKENS)].map((found) => ({ token: found[0], at: found.index })),
  )
}

/** A token as it is, and without the punctuation a sentence puts behind it ("use @linear."). */
export const spellings = (token: string): string[] => {
  const bare = token.replace(/[.:-]+$/, '')
  return bare === token || bare.length < 2 ? [token] : [token, bare]
}
