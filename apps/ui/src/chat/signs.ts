/**
 * The signs text for the web writes by name (`&amp;`, `&nbsp;`, `&#39;`), which agents also use in
 * what they write here. The ones they do use; any other name stays as it was written.
 */
const SIGNS: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  copy: '©',
  hellip: '…',
  ndash: '–',
  mdash: '—',
  larr: '←',
  rarr: '→',
  times: '×',
  middot: '·',
  bull: '•',
  le: '≤',
  ge: '≥',
  ne: '≠',
}

/** What stands between the `&` and the `;`, as a regular expression's part. */
export const SIGN_NAME = String.raw`#\d{2,6}|#x[\da-fA-F]{2,5}|[a-z]{2,6}`

/** Whether a name may still become one of these, as far as it has come. */
export const signBegun = (name: string): boolean =>
  /^#(?:\d*|x[\da-fA-F]*)$/.test(name) || Object.keys(SIGNS).some((sign) => sign.startsWith(name))

/** The sign a name or a number stands for, else nothing. */
export function signOf(name: string): string | undefined {
  if (!name.startsWith('#')) return Object.hasOwn(SIGNS, name) ? SIGNS[name] : undefined
  const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
  const written = code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
  return written ? String.fromCodePoint(code) : undefined
}
