/**
 * The marks within a line of an answer, as one regular expression: Markdown.tsx draws what it
 * finds, Copy table (table.ts) and the line that is still arriving (steady.ts) read the same.
 */
import { INLINE_MATH } from './math'
import { SIGN_NAME, signOf } from './signs'

/** What stands between two marks of emphasis: anything, code whole (a star in it closes nothing).
    `but`: how a star may stand in it, where not any way. */
const within = (but = '') => String.raw`(?:\x60[^\x60]*\x60|${but}[^\x60]|\x60(?![^\x60]*\x60))+?`
const WITHIN = within()
/** Words in italics may hold bold ones, but no star of their own: that one is another's. */
const NO_STAR = within(String.raw`\*\*|(?!\*)`)
const NO_STARS = within(String.raw`(?!\*\*)`)
/** Words in bold end at the next two stars, though words in italics may close right before them. */
const NO_BOLD = within(String.raw`(?!\*\*(?!\*))`)
const NO_LINES = within('(?!__)')

/**
 * Stars and lines that agents write as they are, in patterns and names (`*.ts, *.tsx`, `__dirname`),
 * were taken for emphasis: the stars were gone and the words between two patterns slanted. So a
 * mark closes only right against its words, not before the rest of a name (`END`), and none opens
 * inside a path or a sum (`2*3*4`). Two stars after a space or an opening bracket
 * close nothing (`f(**kwargs), g(**kwargs)`), only after a colon a space slips in before a close.
 */
const END = String.raw`(?![*\w/]|\.\w)`
const BOLD = [
  String.raw`\*\*\*(?=[^\s*])(?<both>${NO_STAR})(?<!\s)\*\*\*(?!\*)`,
  // What starts like a path or a dotted name (`**/api/users**`, `**.env**`): here two patterns
  // (`src/**` + `/*.ts, **` + `/*.css`) would be bold between them, so its end is looked at too.
  String.raw`(?<![*/\\])\*\*(?=[/.])(?<path>${NO_STARS})(?<!\s)\*\*${END}`,
  String.raw`(?!(?<=[\w)])\*\*\d)\*\*(?=[^\s/.,;:)])(?<bold>${NO_BOLD})(?<![([{]|(?<!:)\s)\*\*(?!\*)(?<!/\*\*(?=/))`,
  // Not a name with lines around it (`__init__`, `__tests__`).
  String.raw`(?<![\w/\\])__(?![a-z\d_]+__)(?=\S)(?<lines>${NO_LINES})(?<!\s)__(?!\w)`,
].join('|')
const ITALICS = [
  String.raw`(?<![\w*/\\)\]])\*(?=[^\s*/,;:)])(?<em>${NO_STAR})(?<!\s)\*${END}`,
  String.raw`(?<!\w)_(?=[^\s_])(?<line>${WITHIN})_(?!\w)`,
].join('|')

/** A link, or a picture among words. Its words may hold brackets (`app/[slug]/page.tsx`), its
    address spaces where it stands between `<` and `>`. Then an address by itself, as it is or
    between those. */
const LINKS = [
  /!?\[(?<label>(?:[^[\]\n]|\[[^[\]\n]*\])*)\]\((?:<(?<spaced>[^<>\n]+)>|(?<url>(?:[^()\s<]|\([^()\s]*\))(?:[^()\s]|\([^()\s]*\))*))(?:\s+"[^"]*")?\)/
    .source,
  /<(?<angled>https?:\/\/[^\s<>]+)>|(?<bare>https?:\/\/[^\s<>]+)/.source,
].join('|')

/** What Markdown lets HTML say within a line and agents use: a break (a table's cell knows no
    other), keys, small letters above and below, signs by their names. Anything else that looks
    like a tag shows as it was written. */
const HTML = String.raw`(?<br><br\s*\/?>\n?)|<(?<tag>kbd|sub|sup)>(?<inner>[^<\n]+)<\/\k<tag>>|&(?<sign>${SIGN_NAME});`

/** Code spans first (no formula starts inside one), then formulas (math.ts: four groups without
    a name), links, emphasis, what HTML says and escapes (`\$` is a dollar). */
export const INLINE = new RegExp(
  [
    /(`+)([\s\S]+?)\1/.source,
    INLINE_MATH,
    LINKS,
    BOLD,
    String.raw`~~(?=\S)(?<struck>${WITHIN})~~`,
    ITALICS,
    HTML,
    /\\(?<escaped>[\\`*_{}[\]()#+\-.!~|>$<&])/.source,
  ].join('|'),
  'g',
)

/** Whether a text can hold a mark at all: most cells of a table are a figure or a word. */
const MARKED = /[*_~`[\\<&$]/

/** A text's words as the answer shows them, without the marks around them. */
export function plain(text: string): string {
  if (!MARKED.test(text)) return text
  return text.replace(INLINE, (whole: string, ...found: unknown[]) => {
    const [, code] = found as (string | undefined)[]
    if (code !== undefined) return code
    const { label, spaced, url, angled, inner, sign, escaped, ...marked } = found.at(-1) as Record<
      string,
      string | undefined
    >
    if (label !== undefined) return label.trim() ? plain(label) : (spaced ?? url!)
    if (sign !== undefined) return signOf(sign) ?? whole
    if (whole.startsWith('<br')) return ' '
    const { both, bold, path, lines, struck, em, line } = marked
    const words = both ?? bold ?? path ?? lines ?? struck ?? em ?? line
    return words !== undefined ? plain(words) : (angled ?? inner ?? escaped ?? whole)
  })
}
