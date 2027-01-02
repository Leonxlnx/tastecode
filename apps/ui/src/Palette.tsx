import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { SearchIcon } from './icons'
import { light } from './menu'
import { glideHeight } from './glide'
import { usePhoneActions } from './features/phone/palette'

export type PaletteItem = {
  id: string
  group: 'Chats' | 'Messages' | 'Projects' | 'Actions'
  label: string
  detail?: string
  keys?: string
  icon: ReactNode
  /** Found by searching only: not in the list before you type. */
  quiet?: boolean
  run: () => void
}

const GROUPS = ['Chats', 'Messages', 'Projects', 'Actions'] as const
const MESSAGES_AFTER = 160
const LATEST = 6
const SHOWN = 12
const RESIZE = { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }

function scoreOf(item: PaletteItem, query: string, terms: string[]) {
  const label = item.label.toLowerCase()
  const all = `${label} ${item.detail?.toLowerCase() ?? ''}`
  if (!terms.every((term) => all.includes(term))) return null
  let points = 0
  if (label.startsWith(query)) points += 100
  else if (label.split(/[\s/._:-]+/).some((word) => word.startsWith(terms[0]!))) points += 50
  else if (label.includes(terms[0]!)) points += 20
  return points - label.length * 0.1
}

function Marked({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>
  const lower = text.toLowerCase()
  const lit = Array.from({ length: text.length }, () => false)
  for (const term of terms) {
    const at = lower.indexOf(term)
    if (at >= 0) lit.fill(true, at, at + term.length)
  }
  const out: ReactNode[] = []
  let from = 0
  for (let i = 1; i <= text.length; i++) {
    if (i < text.length && lit[i] === lit[from]) continue
    const part = text.slice(from, i)
    out.push(
      lit[from] ? (
        <span key={from} className="yl-mp__match">
          {part}
        </span>
      ) : (
        part
      ),
    )
    from = i
  }
  return <>{out}</>
}

export function Palette({
  itemsOf,
  findMessages,
  closing,
  onClose,
}: {
  itemsOf: () => PaletteItem[]
  findMessages?: (query: string) => Promise<PaletteItem[]>
  closing: boolean
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  // In the places they had when it opened: a chat that ends its turn meanwhile would push the row
  // that is about to be picked aside. One that came since is last.
  const [stood] = useState(() => new Map(itemsOf().map((item, at) => [item.id, at])))
  const placeOf = (item: PaletteItem) => stood.get(item.id) ?? stood.size
  const items = [...itemsOf().toSorted((a, b) => placeOf(a) - placeOf(b)), ...usePhoneActions()]
  const [messages, setMessages] = useState<{ query: string; items: PaletteItem[] }>({
    query: '',
    items: [],
  })
  const [lit, setLit] = useState(0)
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const viewHeight = useRef(0)
  const highlight = useRef<HTMLSpanElement>(null)
  const [before] = useState(() => document.activeElement as HTMLElement | null)

  useEffect(() => {
    field.current?.focus()
  }, [])

  const q = query.trim().toLowerCase()
  const terms = q.split(/\s+/).filter(Boolean)

  useEffect(() => {
    if (!findMessages || q.length < 2) return
    let live = true
    const timer = setTimeout(() => {
      void findMessages(q)
        .catch(() => [])
        .then((found) => live && setMessages({ query: q, items: found }))
    }, MESSAGES_AFTER)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [q])
  const said = messages.query && q.startsWith(messages.query) ? messages.items : []
  // The messages are still being looked through: nothing is said to match nothing yet. Words that
  // only grew find no more than the shorter ones did, so none found stays none.
  const looking =
    !!findMessages &&
    q.length >= 2 &&
    messages.query !== q &&
    !(messages.query && q.startsWith(messages.query) && !messages.items.length)
  const shown: PaletteItem[] = q
    ? GROUPS.flatMap((group) =>
        group === 'Messages'
          ? (messages.query === q
              ? said
              : said.filter((item) =>
                  terms.every((term) => item.label.toLowerCase().includes(term)),
                )
            ).slice(0, SHOWN)
          : items
              .filter((item) => item.group === group)
              .map((item) => ({ item, score: scoreOf(item, q, terms) }))
              .filter((one): one is { item: PaletteItem; score: number } => one.score !== null)
              .sort((a, b) => b.score - a.score)
              .slice(0, SHOWN)
              .map((one) => one.item),
      )
    : [
        ...items.filter((item) => item.group === 'Chats' && !item.quiet).slice(0, LATEST),
        ...items.filter((item) => item.group === 'Actions' && !item.quiet),
      ]
  const current = Math.min(lit, Math.max(0, shown.length - 1))

  const found = shown.map((item) => item.id).join(' ')
  useLayoutEffect(() => {
    const box = view.current
    if (!box) return
    viewHeight.current = glideHeight(box, viewHeight.current, RESIZE)
  }, [found])

  useLayoutEffect(() => {
    const row = list.current?.querySelectorAll<HTMLElement>('[data-row]')[current]
    light(highlight.current, row)
    row?.scrollIntoView({ block: 'nearest' })
  })

  const pick = (at: number) => {
    const item = shown[at]
    if (!item) return
    onClose()
    item.run()
  }
  const leave = () => {
    onClose()
    before?.focus({ preventScroll: true })
  }

  return (
    <>
      <div
        className="yl-pal__scrim"
        data-closing={closing || undefined}
        aria-hidden
        onMouseDown={(e) => {
          e.preventDefault()
          leave()
        }}
      />
      <div
        className="yl-dd yl-pal"
        data-closing={closing || undefined}
        role="dialog"
        aria-label="Search"
        onBlur={(e) => {
          if (closing || !document.hasFocus()) return
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClose()
        }}
      >
        <div className="yl-dd__card">
          <label className="yl-mp__search">
            <span className="yl-dd__icon">
              <SearchIcon size={14} />
            </span>
            <input
              ref={field}
              className="yl-mp__input"
              value={query}
              placeholder="Search chats, messages, projects and actions"
              role="combobox"
              aria-expanded
              aria-controls="yl-pal-list"
              aria-activedescendant={shown.length ? `yl-pal-${current}` : undefined}
              spellCheck={false}
              onChange={(e) => {
                setQuery(e.target.value)
                setLit(0)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  const step = e.key === 'ArrowDown' ? 1 : -1
                  setLit((current + step + shown.length) % Math.max(1, shown.length))
                } else if (e.key === 'Enter') {
                  e.preventDefault()
                  pick(current)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  leave()
                } else if (e.key === 'Tab') {
                  e.preventDefault()
                  leave()
                }
              }}
            />
          </label>
          <div ref={view} className="yl-mp__view yl-pal__view">
            <div ref={list} id="yl-pal-list" role="listbox" className="yl-mp__list">
              <span ref={highlight} className="yl-dd__hl" aria-hidden />
              {shown.map((item, i) => (
                <Fragment key={item.id}>
                  {item.group !== shown[i - 1]?.group && (
                    <div className="yl-dd__heading">
                      {!q && item.group === 'Chats' ? 'Latest chats' : item.group}
                    </div>
                  )}
                  <div
                    id={`yl-pal-${i}`}
                    role="option"
                    aria-selected={i === current}
                    className="yl-dd__item yl-pal__row"
                    data-row
                    data-group={item.group}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => i !== current && setLit(i)}
                    onClick={() => pick(i)}
                  >
                    <span className="yl-dd__icon">{item.icon}</span>
                    <span className="yl-pal__label">
                      <Marked text={item.label} terms={terms} />
                    </span>
                    {item.detail && <span className="yl-pal__detail">{item.detail}</span>}
                    {item.keys && <span className="yl-pal__keys">{item.keys}</span>}
                  </div>
                </Fragment>
              ))}
              {!shown.length && (
                <div className="yl-mp__empty">
                  {looking ? 'Searching…' : `Nothing matches “${query.trim()}”`}
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="yl-slash__keys">
          {shown.length > 0 && (
            <>
              <span className="yl-slash__key">
                <kbd className="yl-dd__key">↑</kbd>
                <kbd className="yl-dd__key">↓</kbd> Move
              </span>
              <span className="yl-slash__key">
                <kbd className="yl-dd__key">↵</kbd> Open
              </span>
            </>
          )}
          <span className="yl-slash__key">
            <kbd className="yl-dd__key">esc</kbd> Close
          </span>
        </div>
      </div>
    </>
  )
}
