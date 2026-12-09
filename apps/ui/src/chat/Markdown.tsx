/**
 * What an agent writes, drawn: Markdown, read by hand into React elements (nothing is ever
 * set as HTML, so nothing an agent writes can run). Written for text that's still arriving:
 * a code block not yet closed is drawn as one, and a block that hasn't changed isn't drawn
 * again as more text comes in under it.
 *
 * It reads what agents actually write: paragraphs (a line break stays a line break),
 * headings, lists (nested, numbered, task boxes), fenced code with a Copy button, quotes,
 * tables, rules; and in a line: code, bold, italic, strikethrough and links. A link opens
 * in your browser (https only); it never takes the window anywhere. Styles: chat.css.
 */
import { useState, type ReactNode } from 'react'
import { isWebLink } from '../links'
import { openLink } from './store'

type Item = { blocks: Block[]; task: boolean | null }

type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; level: number; text: string }
  | { kind: 'code'; lang: string; text: string }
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

/** Text into blocks. */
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
      // Up to its closing fence, or (still being written) to the end.
      const [, indent = '', mark = '', lang = ''] = fence
      const body: string[] = []
      at++
      while (
        at < lines.length &&
        !new RegExp(`^\\s*${mark[0]}{${mark.length},}\\s*$`).test(lines[at]!)
      )
        body.push(lines[at++]!.replace(new RegExp(`^\\s{0,${indent.length}}`), ''))
      at++
      blocks.push({ kind: 'code', lang, text: body.join('\n') })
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
        // The item: its line, and what's set in under it (blank lines between included).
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
    // A paragraph: up to a blank line or something that starts another block.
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

/** A line's marks, in the order they're looked for: code, a link, a bare address, bold,
    strikethrough, italic, an escaped character. */
const INLINE =
  /(`+)([\s\S]+?)\1|\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(https?:\/\/[^\s<>]+)|\*\*(\S[\s\S]*?)\*\*|__(\S[\s\S]*?)__|~~(\S[\s\S]*?)~~|\*([^\s*][\s\S]*?)\*|(?<!\w)_([^\s_][\s\S]*?)_(?!\w)|\\([\\`*_{}[\]()#+\-.!~|>])/g

const BARE = /https?:\/\/[^\s<>]+/g
const TRAILING = /[.,;:!?)\]}'"`]+$/

function Link({ url, children }: { url: string; children: ReactNode }) {
  if (!isWebLink(url)) return <>{children}</>
  return (
    <a
      className="yl-md__link"
      href={url}
      title={url}
      data-link={url}
      onClick={(e) => {
        e.preventDefault()
        openLink(url)
      }}
    >
      {children}
    </a>
  )
}

export function linked(text: string, key = ''): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(BARE)) {
    const at = match.index
    const address = match[0].replace(TRAILING, '')
    if (at > last) out.push(text.slice(last, at))
    out.push(
      <Link key={`${key}${at}`} url={address}>
        {address}
      </Link>,
    )
    last = at + address.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function inline(text: string, key = ''): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(INLINE)) {
    const at = match.index
    if (at > last) out.push(text.slice(last, at))
    const [whole, , code, label, url, bare, bold, bold2, strike, em, em2, escaped] = match
    const k = `${key}${at}`
    if (code !== undefined) {
      const words = code.trim() || code
      out.push(
        isWebLink(words) ? (
          <Link key={k} url={words}>
            <code>{words}</code>
          </Link>
        ) : (
          <code key={k}>{words}</code>
        ),
      )
    } else if (label !== undefined && url !== undefined)
      out.push(
        <Link key={k} url={url}>
          {inline(label, `${k}.`)}
        </Link>,
      )
    else if (bare !== undefined) {
      const address = bare.replace(TRAILING, '')
      out.push(
        <Link key={k} url={address}>
          {address}
        </Link>,
      )
      if (address.length < bare.length) out.push(bare.slice(address.length))
    } else if (bold !== undefined || bold2 !== undefined)
      out.push(<strong key={k}>{inline(bold ?? bold2!, `${k}.`)}</strong>)
    else if (strike !== undefined) out.push(<s key={k}>{inline(strike, `${k}.`)}</s>)
    else if (em !== undefined || em2 !== undefined)
      out.push(<em key={k}>{inline(em ?? em2!, `${k}.`)}</em>)
    else if (escaped !== undefined) out.push(escaped)
    last = at + whole.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function Code({ lang, text }: { lang: string; text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="yl-md__code">
      <pre>
        <code>{text}</code>
      </pre>
      <button
        className="yl-md__copy"
        aria-label={lang ? `Copy ${lang} code` : 'Copy code'}
        onClick={() => {
          void navigator.clipboard?.writeText(text)
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1400)
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}

function BlockView({ block }: { block: Block }): ReactNode {
  switch (block.kind) {
    case 'p':
      return <p>{inline(block.text)}</p>
    case 'h': {
      const Tag = `h${Math.min(block.level + 1, 6)}` as 'h2'
      return <Tag data-level={block.level}>{inline(block.text)}</Tag>
    }
    case 'code':
      return <Code lang={block.lang} text={block.text} />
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
                  <th key={i}>{inline(cell)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {block.head.map((_, c) => (
                    <td key={c}>{inline(row[c] ?? '')}</td>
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

/** One block of the text, by its source: drawn again only when its own text changes. */
function Chunk({ source }: { source: string }) {
  return <Blocks blocks={parse(source)} />
}

/**
 * The text split where one top-level block ends and the next begins (a blank line outside
 * a code fence), so each piece can be read on its own. Lists and quotes with blank lines
 * inside stay whole: a piece that starts set in, or as a list item, joins the one before.
 */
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

export function Markdown({ text }: { text: string }) {
  return (
    <div className="yl-md">
      {chunks(text).map((source, i) => (
        <Chunk key={i} source={source} />
      ))}
    </div>
  )
}
