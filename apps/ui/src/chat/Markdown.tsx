/**
 * What an agent writes, drawn: Markdown, read by hand into React elements (nothing an agent
 * writes is set as HTML, so nothing it writes can run; a formula is KaTeX's own markup, with
 * trust off: MathFormula.tsx). Written for text that's still arriving:
 * a code block not yet closed is drawn as one, and a block that hasn't changed isn't drawn
 * again as more text comes in under it.
 *
 * It reads what agents actually write: paragraphs (a line break stays a line break),
 * headings, lists (nested, numbered, task boxes), fenced code with a Copy button, quotes and
 * GitHub's notes (`> [!WARNING]`), tables, rules, formulas (`$$…$$`, `\[…\]`); and in a line: code, bold, italic,
 * strikethrough, links and formulas (`\(…\)`, `$…$`; math.ts says what counts). A web link
 * opens in the app's browser (Ctrl/⌘+click: your own); a file the chat's folder has, named
 * in code, a link or the text, opens in the panel's Files once the reply has settled
 * (features/links). It never takes the window anywhere. Styles: chat.css.
 */
import { useContext, useEffect, type ReactNode } from 'react'
import {
  FileLink,
  FilesRoot,
  proseFiles,
  useSettledReply,
  WebLink,
} from '../features/links/ChatLinks'
import { parseFileRef, parseFolderRef, webLinkKind } from '../features/links/refs'
import { CodeBlock } from './CodeBlock'
import { directionOf, type Direction } from './direction'
import { closesFence, fenceAt } from './fence'
import { Glide } from './glide'
import { MarkdownNote } from './MarkdownNote'
import { MarkdownTable } from './MarkdownTable'
import { MermaidBlock } from './Mermaid'
import {
  displayMathAt,
  DISPLAY_OPEN,
  INLINE_MATH,
  isBracketFormula,
  isDollarFormula,
  holdOpenFormula,
  mayHaveMath,
  openDisplay,
} from './math'
import { loadMath, MathFormula } from './MathFormula'
import { holdOpenNote, noteIn, type NoteKind } from './note'
import { PictureChat, ReplyPictures } from './ReplyPicture'
import { SIGN_NAME, signOf } from './signs'
import { steadyEnd } from './steady'
import { alignsOf, type Align } from './table'
import { Visual } from './Visual'

type Item = { blocks: Block[]; task: boolean | null }

type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; level: number; text: string }
  | { kind: 'code'; lang: string; text: string; closed: boolean }
  | { kind: 'quote'; blocks: Block[]; note?: NoteKind }
  | { kind: 'list'; ordered: boolean; start: number; items: Item[] }
  | { kind: 'table'; head: string[]; rows: string[][]; align: Align[] }
  | { kind: 'hr' }
  | { kind: 'math'; tex: string; source: string }

const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/
const BULLET = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const TASK = /^\[([ xX])\]\s+/
/** A part that folds in HTML, as agents write one for a pull request: its tags on lines of their
    own. Here its words stand open, under what it is called. */
const FOLDING =
  /^\s*(?:<\/details>|<details(?:\s[^<>]*)?>\s*(?:<summary>(.*)<\/summary>)?|<summary>(.*)<\/summary>)\s*$/i

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll('\\|', '|'))

/** Whether a table starts at `lines[at]`: a line of cells over a divider with as many of them
    (`|---|:-:|`, one dash is enough). */
function tableAt(lines: readonly string[], at: number): boolean {
  const divider = lines[at + 1]
  if (!divider?.includes('-') || !lines[at]!.includes('|')) return false
  const marks = cells(divider)
  return (
    marks.every((mark) => /^:?-+:?$/.test(mark)) &&
    marks.length === cells(lines[at]!).length &&
    (marks.length > 1 || divider.includes('|'))
  )
}

function parse(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let at = 0
  while (at < lines.length) {
    const line = lines[at]!
    if (!line.trim()) {
      at++
      continue
    }
    const fence = fenceAt(line)
    if (fence) {
      const { mark, lang } = fence
      const inset = new RegExp(`^\\s{0,${fence.indent}}`)
      const body: string[] = []
      at++
      while (at < lines.length && !closesFence(lines[at]!, mark))
        body.push(lines[at++]!.replace(inset, ''))
      const closed = at < lines.length
      at++
      blocks.push({ kind: 'code', lang, text: body.join('\n'), closed })
      continue
    }
    const math = displayMathAt(lines, at)
    if (math) {
      blocks.push({ kind: 'math', tex: math.tex, source: math.source })
      at = math.end
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({ kind: 'h', level: heading[1]!.length, text: heading[2]! })
      at++
      continue
    }
    if (RULE.test(line)) {
      blocks.push({ kind: 'hr' })
      at++
      continue
    }
    const folding = FOLDING.exec(line)
    if (folding) {
      const name = (folding[1] ?? folding[2])?.replace(/<\/?(?:b|strong)>/gi, '').trim()
      if (name) blocks.push({ kind: 'p', text: name.includes('**') ? name : `**${name}**` })
      at++
      continue
    }
    if (/^\s{0,3}>/.test(line)) {
      const body: string[] = []
      while (at < lines.length && /^\s{0,3}>/.test(lines[at]!))
        body.push(lines[at++]!.replace(/^\s{0,3}>\s?/, ''))
      const note = noteIn(body)
      blocks.push({
        kind: 'quote',
        blocks: parse((note?.body ?? body).join('\n')),
        ...(note && { note: note.note }),
      })
      continue
    }
    if (tableAt(lines, at)) {
      const head = cells(line)
      const rows: string[][] = []
      const marks = cells(lines[at + 1]!)
      at += 2
      while (at < lines.length && lines[at]!.includes('|') && lines[at]!.trim())
        rows.push(cells(lines[at++]!))
      // A row still being written says nothing yet about how its columns are set.
      const open = at === lines.length && !lines[at - 1]!.trimEnd().endsWith('|')
      const align = alignsOf(marks, open ? rows.slice(0, -1) : rows)
      blocks.push({ kind: 'table', head, rows, align })
      continue
    }
    const bullet = BULLET.exec(line)
    if (bullet) {
      const indent = bullet[1]!.length
      const ordered = /\d/.test(bullet[2]!)
      const items: Item[] = []
      while (at < lines.length) {
        const first = BULLET.exec(lines[at]!)
        if (!first || first[1]!.length !== indent || /\d/.test(first[2]!) !== ordered) break
        const inset = indent + first[2]!.length + 1
        let words = first[3]!
        const task = TASK.exec(words)
        if (task) words = words.slice(task[0].length)
        const body = [words]
        at++
        while (at < lines.length) {
          const next = lines[at]!
          const blank = !next.trim()
          const deeper = next.search(/\S/) > indent
          if (blank) {
            const after = lines.slice(at + 1).find((one) => one.trim())
            if (after === undefined || after.search(/\S/) <= indent) break
          } else if (!deeper) break
          body.push(next.slice(Math.min(inset, Math.max(0, next.search(/\S/)))))
          at++
        }
        items.push({ blocks: parse(body.join('\n')), task: task ? task[1] !== ' ' : null })
      }
      // Every step written as "1." (Markdown counts them itself), each after a blank line: a list
      // of its own here, which goes on counting where the one before it ended.
      const before = blocks.at(-1)
      const written = parseInt(bullet[2]!, 10) || 1
      const counted =
        ordered && written === 1 && before?.kind === 'list' && before.ordered
          ? before.start + before.items.length
          : written
      blocks.push({ kind: 'list', ordered, start: counted, items })
      continue
    }
    const body = [line]
    at++
    while (at < lines.length) {
      const next = lines[at]!
      if (!next.trim() || fenceAt(next) || HEADING.test(next) || RULE.test(next)) break
      if (FOLDING.test(next)) break
      if (/^\s{0,3}>/.test(next) || BULLET.test(next)) break
      if (DISPLAY_OPEN.test(next) && displayMathAt(lines, at)) break
      if (tableAt(lines, at)) break
      body.push(next)
      at++
    }
    blocks.push({ kind: 'p', text: body.join('\n') })
  }
  return blocks
}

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
const INLINE = new RegExp(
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

/** An address in the text, without the punctuation that follows it: a closing bracket is part
    of it only when it opens there too (`…/wiki/Foo_(bar)`). */
function addressIn(text: string): string {
  let end = text.length
  for (; end > 0; end--) {
    const last = text[end - 1]!
    if (last === ')') {
      const inside = text.slice(0, end)
      if (inside.split(')').length <= inside.split('(').length) break
    } else if (!'.,;:!?]}\'"'.includes(last)) break
  }
  return text.slice(0, end)
}

/** Punctuation that sits close against a code span before it. */
const TIGHT_AFTER = /^[,.:;!?)\]]$/

/** `root`: the chat's folder, once the text has settled: files it names become links. */
function inline(text: string, key = '', root: string | null = null): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  const words = (piece: string, at: number) =>
    root ? out.push(...proseFiles(piece, root, `${key}${at}`)) : out.push(piece)
  for (const match of text.matchAll(INLINE)) {
    const at = match.index
    if (at > last) words(text.slice(last, at), last)
    const [whole, , code, twin, bracket, paren, dollar] = match
    const { label, spaced, url, angled, bare, both, tag, inner, sign, escaped, struck } =
      match.groups!
    const bold = match.groups!['bold'] ?? match.groups!['path'] ?? match.groups!['lines']
    const em = match.groups!['em'] ?? match.groups!['line']
    const k = `${key}${at}`
    if (twin !== undefined || paren !== undefined)
      out.push(<MathFormula key={k} tex={(twin ?? paren)!.trim()} source={whole} display={false} />)
    else if (bracket !== undefined) {
      if (isBracketFormula(bracket))
        out.push(<MathFormula key={k} tex={bracket.trim()} source={whole} display />)
      else out.push('[', ...inline(bracket, `${k}.`, root), ']')
    } else if (dollar !== undefined) {
      if (isDollarFormula(dollar))
        out.push(<MathFormula key={k} tex={dollar} source={whole} display={false} />)
      else words(whole, at)
    } else if (code !== undefined) {
      const shown = code.trim() || code
      const file = root ? (parseFileRef(shown) ?? parseFolderRef(shown)) : null
      // Right before a comma, a colon or a full stop the pill's own padding read as a space.
      const tight = TIGHT_AFTER.test(text.charAt(at + whole.length)) || undefined
      out.push(
        root && file ? (
          <FileLink key={k} root={root} file={file}>
            <code data-tight={tight}>{shown}</code>
          </FileLink>
        ) : (
          <code key={k} data-tight={tight}>
            {shown}
          </code>
        ),
      )
    } else if (label !== undefined) {
      // Spaces as an address says them, which is also how a file's name is read from one.
      const target = spaced?.replaceAll(' ', '%20') ?? url!
      const name = label.trim() || (spaced ?? target)
      const file =
        root && !webLinkKind(target)
          ? (parseFileRef(target, true) ?? parseFolderRef(target, true))
          : null
      out.push(
        root && file ? (
          <FileLink key={k} root={root} file={file}>
            {inline(name, `${k}.`)}
          </FileLink>
        ) : (
          <WebLink key={k} url={target}>
            {inline(name, `${k}.`)}
          </WebLink>
        ),
      )
    } else if (angled !== undefined)
      out.push(
        <WebLink key={k} url={angled}>
          {angled}
        </WebLink>,
      )
    else if (bare !== undefined) {
      const address = addressIn(bare)
      out.push(
        <WebLink key={k} url={address}>
          {address}
        </WebLink>,
      )
      if (address.length < bare.length) out.push(bare.slice(address.length))
    } else if (both !== undefined)
      out.push(
        <strong key={k}>
          <em>{inline(both, `${k}.`, root)}</em>
        </strong>,
      )
    else if (bold !== undefined) out.push(<strong key={k}>{inline(bold, `${k}.`, root)}</strong>)
    else if (struck !== undefined) out.push(<s key={k}>{inline(struck, `${k}.`, root)}</s>)
    else if (em !== undefined) out.push(<em key={k}>{inline(em, `${k}.`, root)}</em>)
    else if (whole.startsWith('<br')) out.push(<br key={k} />)
    else if (tag !== undefined) {
      const Tag = tag as 'kbd' | 'sub' | 'sup'
      out.push(<Tag key={k}>{inner}</Tag>)
    } else if (sign !== undefined) out.push(signOf(sign) ?? whole)
    else if (escaped !== undefined) out.push(escaped)
    last = at + whole.length
  }
  if (last < text.length) words(text.slice(last), last)
  return out
}

/** The words a block starts with, which say the way it reads (direction.ts). */
function wordsIn(block: Block | undefined): string {
  switch (block?.kind) {
    case 'p':
    case 'h':
      return block.text
    case 'quote':
      return wordsIn(block.blocks[0])
    case 'list':
      return block.items.map((item) => wordsIn(item.blocks[0])).join('\n')
    case 'table':
      return [block.head, ...block.rows].map((row) => row.join('\n')).join('\n')
    default:
      return ''
  }
}

/** `around`: the way what it stands in reads. */
function BlockView({ block, around }: { block: Block; around: Direction }): ReactNode {
  const root = useContext(FilesRoot)
  const dir = directionOf(wordsIn(block), around)
  const inside = dir ?? around
  switch (block.kind) {
    case 'p':
      return (
        <ReplyPictures text={block.text}>
          <p dir={dir}>{inline(block.text, '', root)}</p>
        </ReplyPictures>
      )
    case 'h': {
      const Tag = `h${Math.min(block.level + 1, 6)}` as 'h2'
      return (
        <Tag data-level={block.level} dir={dir}>
          {inline(block.text, '', root)}
        </Tag>
      )
    }
    case 'code':
      // The two blocks that can change height all at once while the answer streams.
      if (block.lang === 'visual')
        return (
          <Glide of="visual">
            <Visual source={block.text} open={!block.closed} />
          </Glide>
        )
      if (block.lang.toLowerCase() === 'mermaid')
        return (
          <Glide of="code">
            <MermaidBlock text={block.text} closed={block.closed} />
          </Glide>
        )
      return <CodeBlock lang={block.lang} text={block.text} closed={block.closed} />
    case 'quote':
      return block.note ? (
        <MarkdownNote kind={block.note}>
          <Blocks blocks={block.blocks} around={around} />
        </MarkdownNote>
      ) : (
        <blockquote dir={dir}>
          <Blocks blocks={block.blocks} around={inside} />
        </blockquote>
      )
    case 'hr':
      return <hr />
    case 'math':
      return (
        <div className="yl-md__math">
          <MathFormula tex={block.tex} source={block.source} display />
        </div>
      )
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul'
      return (
        <Tag dir={dir} {...(block.ordered && block.start !== 1 ? { start: block.start } : {})}>
          {block.items.map((item, i) => (
            <li key={i} data-task={item.task === null ? undefined : item.task ? 'done' : 'open'}>
              {item.task !== null && <span className="yl-md__box" aria-hidden />}
              <Blocks blocks={item.blocks} around={inside} />
            </li>
          ))}
        </Tag>
      )
    }
    case 'table':
      return (
        <MarkdownTable
          head={block.head}
          rows={block.rows}
          align={block.align}
          dir={dir}
          draw={(text) => inline(text, '', root)}
        />
      )
  }
}

function Blocks({ blocks, around = 'ltr' }: { blocks: Block[]; around?: Direction }) {
  return blocks.map((block, i) => <BlockView key={i} block={block} around={around} />)
}

function Chunk({ source }: { source: string }) {
  // KaTeX starts loading as soon as a formula may be coming, so it has usually arrived by the
  // time the formula closes and draws once.
  const math = mayHaveMath(source)
  useEffect(() => {
    if (math) void loadMath()
  }, [math])
  return <Blocks blocks={parse(source)} />
}

function chunks(text: string): string[] {
  const out: string[] = []
  let piece: string[] = []
  let fence: string | null = null
  /** The close of a display formula still open: it stays one chunk across blank lines. */
  let math: string | null = null
  let blank = false
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  for (const line of lines) {
    const mark: string | undefined = fence ? undefined : fenceAt(line)?.mark
    if (fence) {
      if (closesFence(line, fence)) fence = null
    } else if (math) {
      if (mark) {
        math = null
        fence = mark
      } else if (line.includes(math)) math = null
    } else if (mark) fence = mark
    else if ((math = openDisplay(line))) {
      if (blank && !/^\s/.test(line)) {
        out.push(piece.join('\n'))
        piece = []
      }
    } else if (!line.trim()) {
      blank = piece.length > 0
      if (blank) piece.push(line)
      continue
    } else if (blank && !/^\s/.test(line) && !BULLET.test(line) && !/^\s{0,3}>/.test(line)) {
      out.push(piece.join('\n'))
      piece = []
    }
    blank = false
    piece.push(line)
  }
  if (piece.length) out.push(piece.join('\n'))
  return out
}

/** `chat`: the chat it's in, where its pictures are read from (ReplyPicture.tsx). `live`:
    still streaming, so the files it names aren't looked at yet. */
export function Markdown({ text, chat, live }: { text: string; chat?: string; live?: boolean }) {
  const folder = useContext(FilesRoot)
  useSettledReply(!!live, folder)
  const parts = chunks(live ? holdOpenNote(text) : text)
  // While the reply arrives, a formula that has opened but not closed stays out of sight (math.ts).
  const last = live ? parts.pop() : undefined
  const held = last === undefined ? null : holdOpenFormula(last)
  if (last !== undefined) {
    const arrived = held ? held.shown : last
    // What its last line has begun and not closed is shown as it will read (steady.ts).
    const shown = held?.placeholder ? arrived : steadyEnd(arrived)
    if (shown.trim()) parts.push(shown)
  }
  return (
    <PictureChat value={chat}>
      <FilesRoot value={live ? null : folder}>
        <div className="yl-md">
          {parts.map((source, i) => (
            <Chunk key={i} source={source} />
          ))}
          {held?.placeholder && <div className="yl-md__math yl-math--pending" aria-hidden="true" />}
        </div>
      </FilesRoot>
    </PictureChat>
  )
}
