/**
 * How a picked skill or MCP server stands in a message's words: `$name` for a skill, `@id` for a
 * server, `@id:tool` for one of its tools, and `$"my skill"` or `@"Google Drive"` where a name
 * holds a space or the like. The server reads the same words (apps/server `picked.ts`) and tells
 * the agent what each one is, so a draft, a copy, an edit and a waiting message all keep a pick
 * by keeping its words.
 */
const WORD = '[\\p{L}\\p{N}_][\\p{L}\\p{N}_.:-]*'
const BARE = new RegExp(`^${WORD}$`, 'u')
const TOKENS = new RegExp(
  `(?<=^|[\\s([{])[$@](?:"[^"\\n]{1,200}"|${WORD})(?![\\p{L}\\p{N}_\\\\/])`,
  'gu',
)

/** A name as it goes in the words. One that ends a sentence by itself ("a.b.") goes in quotes. */
export function tokenFor(marker: '$' | '@', name: string): string {
  const own = name.startsWith(marker) ? name.slice(1) : name
  return BARE.test(own) && !/[.:-]$/.test(own) ? `${marker}${own}` : `${marker}"${own}"`
}

/** Where tokens may stand in a text, each as the longest it can be read. */
export function tokensIn(text: string): { token: string; at: number }[] {
  // Every message drawn and every key typed comes through here; nearly none has one.
  if (!text.includes('$') && !text.includes('@')) return []
  return [...text.matchAll(TOKENS)].map((found) => ({ token: found[0], at: found.index }))
}

/** A token as it is, and without the punctuation a sentence puts behind it ("use @linear."). */
export const spellings = (token: string): string[] => {
  const bare = token.replace(/[.:-]+$/, '')
  return bare === token || bare.length < 2 ? [token] : [token, bare]
}
