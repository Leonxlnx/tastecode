/**
 * Waiting: one page for everything that waits for you across the window's chats (items.ts).
 * Each row says what is asked, in which chat and project, and since when; the row picked shows
 * the chat's own card under it (the ask's Allow and Deny, the question's choices, the plan's
 * Build it and Revise), answered the way the chat answers it, or opens the chat.
 *
 * Its look is the Pull requests page's (desktop.css, `.yl-prs`, `.yl-pr`), and the cards are
 * the chat's (chat.css): nothing of its own.
 *
 * Keys: ↑ ↓ or j k move, ↵ opens the chat, esc closes the page; a card's own buttons answer.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ago } from '../../chats'
import { Question, Steps } from '../../chat/items'
import { PlanCard } from '../../chat/PlanCard'
import { openChat, useChat, useChats } from '../../chat/store'
import { ChatIcon, ListIcon, QuestionIcon, WaitingIcon } from '../../icons'
import { baseName } from '../../paths'
import { rowOf, WAITING_WORDS, waitingOf, type WaitingEntry } from './items'
import '../../styles/chat.css'

const MINUTE = 60_000

function useNow() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), MINUTE)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && !!target.closest('input, textarea, [contenteditable]')

/** The chat's own card for the item picked, drawn from the chat as the chat draws it. */
function Card({ entry, onOpen }: { entry: WaitingEntry; onOpen: (chat: string) => void }) {
  const chat = entry.chat.id
  // The chat is read as when it's opened: its cards answer through it (chat/store.ts).
  useEffect(() => openChat(chat), [chat])
  const data = useChat(chat)
  const row = rowOf(data.items, entry)
  if (!row) return null
  if (row.kind === 'question') return <Question chat={chat} item={row} />
  if (row.kind === 'tool') return <Steps chat={chat} items={[row]} live={false} />
  return <PlanCard chat={chat} item={row} info={data.info} ready onRevise={() => onOpen(chat)} />
}

function Mark({ kind }: { kind: WaitingEntry['item']['kind'] }) {
  if (kind === 'question') return <QuestionIcon size={14} />
  if (kind === 'plan') return <ListIcon size={14} />
  return <WaitingIcon />
}

export function Waiting({
  active,
  onOpen,
  onClose,
}: {
  /** The page is the one up: it takes the keys. */
  active: boolean
  /** Opens a chat. */
  onOpen: (chat: string) => void
  /** Closes the page. */
  onClose: () => void
}) {
  const chats = useChats()
  const list = waitingOf(chats)
  const now = useNow()
  const [picked, setPicked] = useState<string | null>(null)
  const lastAt = useRef(0)
  const rows = useRef<HTMLDivElement>(null)

  // The one picked; when it's answered (or ends) elsewhere, the one now in its place.
  let at = list.findIndex((entry) => entry.key === picked)
  if (at < 0 && list.length > 0) at = Math.min(lastAt.current, list.length - 1)
  const on = at >= 0 ? list[at] : undefined
  lastAt.current = Math.max(0, at)

  useLayoutEffect(() => {
    if (!active) return
    const row = rows.current?.querySelector<HTMLElement>('[data-on] > .yl-pr')
    row?.scrollIntoView({ block: 'nearest' })
  }, [active, on?.key])

  useEffect(() => {
    if (!active) return
    const inside = rows.current?.contains(document.activeElement)
    if (inside) return
    rows.current?.querySelector<HTMLElement>('[data-on] > .yl-pr')?.focus({ preventScroll: true })
    // Once when the page comes up, and when it had nothing and now has something.
  }, [active, list.length > 0])

  const move = (step: number) => {
    if (list.length === 0) return
    const next = list[(Math.max(0, at) + step + list.length) % list.length]!
    setPicked(next.key)
    requestAnimationFrame(() => {
      const section = [...(rows.current?.querySelectorAll<HTMLElement>('[data-key]') ?? [])].find(
        (one) => one.dataset['key'] === next.key,
      )
      section?.querySelector<HTMLElement>(':scope > .yl-pr')?.focus({ preventScroll: true })
    })
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === 'Escape') {
      if (typing(e.target)) return
      e.preventDefault()
      onClose()
      return
    }
    if (typing(e.target)) return
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault()
      move(-1)
    } else if (e.key === 'Enter' && on && (e.target as HTMLElement).closest('[data-row]')) {
      e.preventDefault()
      onOpen(on.chat.id)
    }
  }

  return (
    <div className="yl-prs yl-waiting" onKeyDown={onKey}>
      <div className="yl-prs__side">
        <div className="yl-prs__top">
          <header className="yl-prs__head">
            <h1 className="yl-prs__title">{WAITING_WORDS.title}</h1>
          </header>
        </div>
        <div className="yl-prs__list">
          <div className="yl-edge" aria-hidden />
          <div className="yl-prs__rows" ref={rows} role="list">
            {list.length === 0 && (
              <div className="yl-prs__empty">
                <ChatIcon />
                <p>{WAITING_WORDS.empty}</p>
              </div>
            )}
            {list.map((entry) => {
              const here = entry.key === on?.key
              const { chat, item } = entry
              return (
                <section
                  key={entry.key}
                  className="yl-waiting__item"
                  role="listitem"
                  data-key={entry.key}
                  data-kind={item.kind}
                  data-on={here || undefined}
                >
                  <button
                    className="yl-pr yl-hov"
                    data-row=""
                    data-on={here || undefined}
                    aria-expanded={here}
                    onClick={() => (here ? onOpen(chat.id) : setPicked(entry.key))}
                  >
                    <span className="yl-pr__state">
                      <Mark kind={item.kind} />
                    </span>
                    <span className="yl-pr__title">{item.text || chat.title}</span>
                    <span className="yl-pr__word">{WAITING_WORDS[item.kind]}</span>
                    <span className="yl-pr__repo">
                      {chat.title}
                      {' · '}
                      <span>{chat.cwd ? baseName(chat.cwd) : WAITING_WORDS.noProject}</span>
                    </span>
                    <span className="yl-pr__time">{ago(item.since, now)}</span>
                  </button>
                  {here && (
                    <div className="yl-waiting__card">
                      <Card entry={entry} onOpen={onOpen} />
                      <div className="yl-waiting__open">
                        <button className="yl-set__btn" onClick={() => onOpen(chat.id)}>
                          {WAITING_WORDS.open}
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
