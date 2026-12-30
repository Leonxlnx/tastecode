/**
 * The marks within a line of an answer, as one regular expression: Markdown.tsx draws what it
 * finds.
 */
import { INLINE_MATH } from './math'
import { SIGN_NAME } from './signs'

/** What stands between two marks of emphasis: anything, code whole (a star in it closes nothing).
    `but`: how a star may stand in it, where not any way. */
const within = (but = '') => String.raw`(?:\x60[^\x60]*\x60|${but}[^\x60]|\x60(?![^\x60]*\x60))+?`
const WITHIN = within()
/** Words in italics may hold bold ones, but no star of their own: that one is another's. */
const NO_STAR = within(String.raw`\*\*|(?!\*)`)
const NO_STARS = within(String.raw`(?!\*\*)`)
const NO_LINES = within('(?!__)')

/**
 * Stars and lines that agents write as they are, in patterns and names (`*.ts, *.tsx`, `__dirname`),
 * were taken for emphasis: the stars were gone and the words between two patterns slanted. So a
 * mark closes only right against its words, not before the rest of a name (`END`), and none opens
 * inside a path or a sum (`2*3*4`).
 */
const END = String.raw`(?![*\w/]|\.\w)`
const BOLD = [
  String.raw`\*\*\*(?=[^\s*])(?<both>${NO_STAR})(?<!\s)\*\*\*(?!\*)`,
  // What starts like a path or a dotted name (`**/api/users**`, `**.env**`): here two patterns
  // (`src/**` + `/*.ts, **` + `/*.css`) would be bold between them, so its end is looked at too.
  String.raw`(?<![*/\\])\*\*(?=[/.])(?<path>${NO_STARS})(?<!\s)\*\*${END}`,
  String.raw`(?!(?<=[\w)])\*\*\d)\*\*(?=[^\s/.,;:)])(?<bold>${WITHIN})\*\*(?!\*)`,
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
