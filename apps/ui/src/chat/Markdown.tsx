/**
 * What an agent writes, drawn: Markdown, read by hand into React elements (nothing is ever
 * set as HTML, so nothing an agent writes can run). Written for text that's still arriving:
 * a code block not yet closed is drawn as one, and a block that hasn't changed isn't drawn
 * again as more text comes in under it.
 *
 * It reads what agents actually write: paragraphs (a line break stays a line break),
 * headings, lists (nested, numbered, task boxes), fenced code with a Copy button, quotes,
 * tables, rules; and in a line: code, bold, italic, strikethrough and links. A web link
 * opens in the app's browser (Ctrl/⌘+click: your own); a file the chat's folder has, named
 * in code, a link or the text, opens in the panel's Files once the reply has settled
 * (features/links). It never takes the window anywhere. Styles: chat.css.
 */
import { memo, useContext, type ReactNode } from 'react'
import {
  FileLink,
  FilesRoot,
  proseFiles,
  useSettledReply,
  WebLink,
} from '../features/links/ChatLinks'
import { parseFileRef, webLinkKind } from '../features/links/refs'
import { CodeBlock } from './CodeBlock'
import { PictureChat, ReplyPictures } from './ReplyPicture'
import { parseVisual, Visual } from './Visual'

type Item = { blocks: Block[]; task: boolean | null }

type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; level: number; text: string }
  | { kind: 'code'; lang: string; text: string; closed: boolean }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'list'; ordered: boolean; start: number; items: Item[] }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'hr' }

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/
const BULLET = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const TASK = /^\[([ xX])\]\s+/
const DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll('\\|', '|'))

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
    const fence = FENCE.exec(line)
    if (fence) {
      const [, indent = '', mark = '', lang = ''] = fence
      const body: string[] = []
      at++
      while (
        at < lines.length &&
        !new RegExp(`^\\s*${mark[0]}{${mark.length},}\\s*$`).test(lines[at]!)
      )
        body.push(lines[at++]!.replace(new RegExp(`^\\s{0,${indent.length}}`), ''))
      const closed = at < lines.length
      at++
      blocks.push({ kind: 'code', lang, text: body.join('\n'), closed })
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
    if (/^\s{0,3}>/.test(line)) {
      const body: string[] = []
      while (at < lines.length && /^\s{0,3}>/.test(lines[at]!))
        body.push(lines[at++]!.replace(/^\s{0,3}>\s?/, ''))
      blocks.push({ kind: 'quote', blocks: parse(body.join('\n')) })
      continue
    }
    if (line.includes('|') && DIVIDER.test(lines[at + 1] ?? '')) {
      const head = cells(line)
      const rows: string[][] = []
      at += 2
      while (at < lines.length && lines[at]!.includes('|') && lines[at]!.trim())
        rows.push(cells(lines[at++]!))
      blocks.push({ kind: 'table', head, rows })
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
      blocks.push({ kind: 'list', ordered, start: parseInt(bullet[2]!, 10) || 1, items })
      continue
    }
    const body = [line]
    at++
    while (at < lines.length) {
      const next = lines[at]!
      if (!next.trim() || FENCE.test(next) || HEADING.test(next) || RULE.test(next)) break
      if (/^\s{0,3}>/.test(next) || BULLET.test(next)) break
      body.push(next)
      at++
    }
    blocks.push({ kind: 'p', text: body.join('\n') })
  }
  return blocks
}

const INLINE =
  /(`+)([\s\S]+?)\1|\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(https?:\/\/[^\s<>]+)|\*\*(\S[\s\S]*?)\*\*|__(\S[\s\S]*?)__|~~(\S[\s\S]*?)~~|\*([^\s*][\s\S]*?)\*|(?<!\w)_([^\s_][\s\S]*?)_(?!\w)|\\([\\`*_{}[\]()#+\-.!~|>])/g

/** `root`: the chat's folder, once the text has settled: files it names become links. */
function inline(text: string, key = '', root: string | null = null): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  const words = (piece: string, at: number) =>
    root ? out.push(...proseFiles(piece, root, `${key}${at}`)) : out.push(piece)
  for (const match of text.matchAll(INLINE)) {
    const at = match.index
    if (at > last) words(text.slice(last, at), last)
    const [whole, , code, label, url, bare, bold, bold2, strike, em, em2, escaped] = match
    const k = `${key}${at}`
    if (code !== undefined) {
      const shown = code.trim() || code
      const file = root ? parseFileRef(shown) : null
      out.push(
        root && file ? (
          <FileLink key={k} root={root} file={file}>
            <code>{shown}</code>
          </FileLink>
        ) : (
          <code key={k}>{shown}</code>
        ),
      )
    } else if (label !== undefined && url !== undefined) {
      const file = root && !webLinkKind(url) ? parseFileRef(url, true) : null
      out.push(
        root && file ? (
          <FileLink key={k} root={root} file={file}>
            {inline(label, `${k}.`)}
          </FileLink>
        ) : (
          <WebLink key={k} url={url}>
            {inline(label, `${k}.`)}
          </WebLink>
        ),
      )
    } else if (bare !== undefined) {
      // An address ends before the punctuation that follows it.
      const address = bare.replace(/[.,;:!?)\]}'"]+$/, '')
      out.push(
        <WebLink key={k} url={address}>
          {address}
        </WebLink>,
      )
      if (address.length < bare.length) out.push(bare.slice(address.length))
    } else if (bold !== undefined || bold2 !== undefined)
      out.push(<strong key={k}>{inline(bold ?? bold2!, `${k}.`, root)}</strong>)
    else if (strike !== undefined) out.push(<s key={k}>{inline(strike, `${k}.`, root)}</s>)
    else if (em !== undefined || em2 !== undefined)
      out.push(<em key={k}>{inline(em ?? em2!, `${k}.`, root)}</em>)
    else if (escaped !== undefined) out.push(escaped)
    last = at + whole.length
  }
  if (last < text.length) words(text.slice(last), last)
  return out
}

function BlockView({ block }: { block: Block }): ReactNode {
  const root = useContext(FilesRoot)
  switch (block.kind) {
    case 'p':
      return (
        <ReplyPictures text={block.text}>
          <p>{inline(block.text, '', root)}</p>
        </ReplyPictures>
      )
    case 'h': {
      const Tag = `h${Math.min(block.level + 1, 6)}` as 'h2'
      return <Tag data-level={block.level}>{inline(block.text, '', root)}</Tag>
    }
    case 'code':
      if (block.lang === 'visual' && (!block.closed || parseVisual(block.text)))
        return <Visual source={block.text} open={!block.closed} />
      return <CodeBlock lang={block.lang} text={block.text} closed={block.closed} />
    case 'quote':
      return (
        <blockquote>
          <Blocks blocks={block.blocks} />
        </blockquote>
      )
    case 'hr':
      return <hr />
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul'
      return (
        <Tag {...(block.ordered && block.start !== 1 ? { start: block.start } : {})}>
          {block.items.map((item, i) => (
            <li key={i} data-task={item.task === null ? undefined : item.task ? 'done' : 'open'}>
              {item.task !== null && <span className="yl-md__box" aria-hidden />}
              <Blocks blocks={item.blocks} />
            </li>
          ))}
        </Tag>
      )
    }
    case 'table':
      return (
        <div className="yl-md__table">
          <table>
            <thead>
              <tr>
                {block.head.map((cell, i) => (
                  <th key={i}>{inline(cell, '', root)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {block.head.map((_, c) => (
                    <td key={c}>{inline(row[c] ?? '', '', root)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
  }
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return blocks.map((block, i) => <BlockView key={i} block={block} />)
}

// A chunk whose text is the same as last time is not read again (memo compares the strings):
// while an answer streams, only its last chunk changes.
const Chunk = memo(function Chunk({ source }: { source: string }) {
  return <Blocks blocks={parse(source)} />
})

function chunks(text: string): string[] {
  const out: string[] = []
  let piece: string[] = []
  let fence: string | null = null
  let blank = false
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  for (const line of lines) {
    const mark = FENCE.exec(line)?.[2]
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null
    } else if (mark) fence = mark
    else if (!line.trim()) {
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
  return (
    <PictureChat value={chat}>
      <FilesRoot value={live ? null : folder}>
        <div className="yl-md">
          {chunks(text).map((source, i) => (
            <Chunk key={i} source={source} />
          ))}
        </div>
      </FilesRoot>
    </PictureChat>
  )
}
