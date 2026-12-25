/**
 * The words of a draft as the classic client (0.5.1) would have sent them. It wrote a picked
 * skill, server or command into its box as the name between characters nobody sees, and its sign
 * ("$", "@", "/") stood only in which character that was. Drafts from before that kept what was
 * picked beside the words (`resources`).
 */
const SIGNS: Record<string, string> = {
  '\u2061': '$',
  '\u2062': '@',
  '\u2063': '/',
  '\u2064': '/',
}
const CHIP = /\u2003\u2060([\u2061-\u2064])([^\s\u2060-\u2064]+)\u2060/g
/** What an edit through one left behind. */
const FRAGMENT = /\u2003\u2060|[\u2060-\u2064]/g

export function classicWords(text: string, resources: unknown): string {
  const words = text
    .replace(CHIP, (chip: string, mark: string, name: string, at: number) => {
      const before = text[at - 1]
      const rest = text.slice(at + chip.length)
      // Right against a word it is still its own.
      const apart = before !== undefined && !/[\s([{"']/.test(before) ? ' ' : ''
      // Punctuation may follow, unless it goes on as a name does (".md", "-x").
      const ends = !rest || (/^[\s.,;:!?)\]}"']/.test(rest) && !/^[\w.:-]*\w/.test(rest))
      return `${apart}${SIGNS[mark]}${name}${ends ? '' : ' '}`
    })
    .replace(FRAGMENT, '')
  const picked = (Array.isArray(resources) ? resources : []).flatMap((one: unknown) => {
    const { token } = (one ?? {}) as { token?: unknown }
    return typeof token === 'string' && token ? [token] : []
  })
  return picked.length > 0 ? `${picked.join(' ')} ${words}` : words
}
