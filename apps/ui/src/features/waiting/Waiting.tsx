/**
 * Waiting: one page for everything that waits for you across the window's chats (items.ts).
 * Each row says what is asked, in which chat and project, and since when; the row picked shows
 * the chat's own card under it (the ask's Allow and Deny, the question's choices, the plan's
 * Build it and Revise), answered the way the chat answers it, or opens the chat.
 *
 * Under them, what waits between devices (features/fleet): steps with their own Allow and Deny,
 * which none of the page's keys answer.
 *
 * Its look is the Pull requests page's (desktop.css, `.yl-prs`, `.yl-pr`), and the cards are
 * the chat's (chat.css): nothing of its own.
 *
 * Keys: ↑ ↓ or j k move, ↵ opens the chat, esc closes the page. The card shown is answered by its
 * own buttons, or: A allows, ⇧A always allows, D denies; 1 to 9 pick a question's answer, A goes on
 * to the next question or sends what was picked, S skips it (keys.ts names them for Settings). A
 * plan is read first: its card's buttons answer it. The keys come to what has the focus, so the
 * page keeps it as rows come and go.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { ago } from '../../chats'
import { Flipping } from '../../Flipping'
import { Gliding } from '../../Gliding'
import { Question, Steps, type QuestionKeys } from '../../chat/items'
import { PlanCard } from '../../chat/PlanCard'
import { answerAsk, openChat, useChat, useChats } from '../../chat/store'
import { ListIcon, QuestionIcon, WaitingIcon } from '../../icons'
import { baseName } from '../../paths'
import { FleetJobs } from '../fleet/FleetJobs'
import { useFleet } from '../fleet/store'
import { useHelpers, useHelperTalk } from '../subagents/store'
import { askedIn, fleetAsks, rowOf, WAITING_WORDS, waitingOf, type WaitingEntry } from './items'
import '../../styles/chat.css'

const MINUTE = 60_000
/** A key answers a card once it has been up this long: the one that takes an answered card's
    place is never answered by the second half of a double press. */
const SEEN_MS = 400
/** Pointer clicks on a card that automatically took another's place are ignored this long so a
    double click or a click landing just as an ask ends elsewhere never approves the next ask. */
const REPLACE_GUARD_MS = 500
/** A digit can answer a question for good. The A that was meant to send it comes too late then:
    for this long after the next card took its place, the first one is not that card's Allow. */
const LATE_MS = 3000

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

/** The list, and in it the row picked: never the fading picture of one that was answered. */
const rowsIn = (page: HTMLElement | null) =>
  page?.querySelector<HTMLElement>('.yl-prs__rows') ?? null
const PICKED = '[data-on]:not([inert]) > .yl-pr'

/** In a step between devices, which answers for itself. */
const inFleet = (target: EventTarget | null) =>
  target instanceof Element && !!target.closest('.f-fleet')

type Answers = (key: string, shift: boolean) => boolean

type CardProps = {
  entry: WaitingEntry
  /** Takes the card's keys while it's shown: whether a press answered (or picked) something. */
  answers: RefObject<Answers | null>
  onOpen: (chat: string) => void
}

/** The card for the item picked: a helper's in its own conversation, any other in the chat. */
function Card(props: CardProps) {
  const { helper } = props.entry.item
  return helper === undefined ? <ChatCard {...props} /> : <HelperCard {...props} item={helper} />
}

/** The chat's own card for an item, drawn from the chat as the chat draws it. */
function ChatCard({ entry, answers, onOpen }: CardProps) {
  const chat = entry.chat.id
  // The chat is read as when it's opened: its cards answer through it (chat/store.ts).
  useEffect(() => openChat(chat), [chat])
  const data = useChat(chat)
  return (
    <Asked
      chat={chat}
      row={rowOf(data.items, entry)}
      info={data.info}
      answers={answers}
      onRevise={() => onOpen(chat)}
    />
  )
}

/** What a helper asks, answered in its conversation as the Helpers tool shows it, or in that of
    a helper of its own that asks. */
function HelperCard({ entry, answers, onOpen, item }: CardProps & { item: string }) {
  const chat = entry.chat.id
  const helper = useHelpers(chat, true)?.find((one) => one.item === item)
  const talk = useHelperTalk(chat, item, true, helper?.transcript, helper?.asking)
  const data = useChat(helper?.transcript ? talk : null)
  return (
    <Asked
      chat={talk}
      row={askedIn(data.items)}
      info={data.info}
      answers={answers}
      onRevise={() => onOpen(chat)}
    />
  )
}

function Asked({
  chat,
  row,
  info,
  answers,
  onRevise,
}: {
  /** The conversation the row is in, which it is answered through. */
  chat: string
  row: ReturnType<typeof rowOf>
  info: ComponentProps<typeof PlanCard>['info']
  answers: CardProps['answers']
  onRevise: () => void
}) {
  const question = useRef<QuestionKeys | null>(null)
  const shown = row?.id
  const since = useRef(0)
  useLayoutEffect(() => {
    since.current = performance.now()
  }, [chat, shown])
  useLayoutEffect(() => {
    answers.current = (key, shift) => {
      if (!row || performance.now() - since.current < SEEN_MS) return false
      if (row.kind === 'question') {
        const card = question.current
        if (!card) return false
        // Some keyboards (French) type the digits with Shift: what was typed counts.
        if (/^[1-9]$/.test(key)) card.pick(Number(key) - 1)
        else if (shift) return false
        else if (key === 'a') card.send()
        else if (key === 's') card.skip()
        else return false
        return true
      }
      if (row.kind !== 'tool') return false
      if (key === 'a' && !shift) answerAsk(chat, row.id, true)
      else if (key === 'a' && row.always) answerAsk(chat, row.id, true, { always: true })
      else if (key === 'd' && !shift) answerAsk(chat, row.id, false)
      else return false
      return true
    }
    return () => {
      answers.current = null
    }
  })
  // A chat not read yet has its card a moment later: what stands under it makes room, not way.
  return (
    <Gliding of={shown ?? ''}>
      {row && (
        <div key={row.id} className="yl-arrive">
          {row.kind === 'question' ? (
            <Question chat={chat} item={row} keys={question} />
          ) : row.kind === 'tool' ? (
            <Steps chat={chat} items={[row]} live={false} />
          ) : (
            <PlanCard chat={chat} item={row} info={info} ready onRevise={onRevise} />
          )}
        </div>
      )}
    </Gliding>
  )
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
  const asks = fleetAsks(useFleet()).length
  const now = useNow()
  const [picked, setPicked] = useState<string | null>(null)
  const lastAt = useRef(0)
  const page = useRef<HTMLDivElement>(null)
  const answers = useRef<Answers | null>(null)
  /** The card a digit picked on last, with nothing pressed since. */
  const digit = useRef<string | null>(null)
  const lateUntil = useRef(0)

  // The one picked; when it's answered (or ends) elsewhere, the one now in its place.
  let at = list.findIndex((entry) => entry.key === picked)
  if (at < 0 && list.length > 0) at = Math.min(lastAt.current, list.length - 1)
  const on = at >= 0 ? list[at] : undefined
  lastAt.current = Math.max(0, at)

  const shown = useRef<string | undefined>(undefined)
  /** The key the user explicitly navigated to (`pick`): not an automatic replacement. */
  const manualPick = useRef<string | null>(null)
  /** Pointer clicks inside a newly auto-replaced card are ignored until this timestamp. */
  const replacedUntil = useRef(0)
  /** Last pointer/mouse down inside the card, cleared on keydown so keyboard clicks stay allowed. */
  const pointerAt = useRef(0)
  useLayoutEffect(() => {
    const prev = shown.current
    const next = on?.key
    const replaced =
      prev !== undefined && next !== undefined && prev !== next && manualPick.current !== next
    const answered = prev !== undefined && digit.current === prev
    lateUntil.current = answered ? performance.now() + LATE_MS : 0
    replacedUntil.current = replaced ? performance.now() + REPLACE_GUARD_MS : 0
    manualPick.current = null
    digit.current = null
    shown.current = next
  }, [on?.key])

  // A change of the list brings its row into view before the rows glide (Flipping's onSettle).
  const bring = () => {
    if (!active) return
    rowsIn(page.current)?.querySelector<HTMLElement>(PICKED)?.scrollIntoView({ block: 'nearest' })
  }
  useLayoutEffect(bring, [active])
  useLayoutEffect(() => {
    if (!active) return
    const rows = rowsIn(page.current)
    const row = rows?.querySelector<HTMLElement>(PICKED)
    // The focus goes with the row picked. One that was answered took it along: it is on the page's
    // body then, where no key reaches the list. Words being typed, or another pane, keep it.
    const held = document.activeElement
    const lost = !held || held === document.body
    if (lost || (rows?.contains(held) && !typing(held)))
      (row ?? rows)?.focus({ preventScroll: true })
  }, [active, on?.key])

  // A step between devices that was answered took the focus along: back to the page, for its keys.
  useLayoutEffect(() => {
    if (!active || (document.activeElement && document.activeElement !== document.body)) return
    const rows = rowsIn(page.current)
    const row = rows?.querySelector<HTMLElement>(PICKED)
    ;(row ?? rows)?.focus({ preventScroll: true })
  }, [active, asks])

  // The steps between devices stand under the chats' rows and move as those come and go: a click
  // that lands just then was meant for what stood there.
  const movedUntil = useRef(0)
  const above = useRef(`${list.length}:${on?.key}`)
  useLayoutEffect(() => {
    const next = `${list.length}:${on?.key}`
    if (above.current !== next) movedUntil.current = performance.now() + REPLACE_GUARD_MS
    above.current = next
  }, [list.length, on?.key])

  useEffect(() => {
    if (!active) return
    const rows = rowsIn(page.current)
    const held = document.activeElement
    if (rows?.contains(held) || inFleet(held)) return
    rows?.querySelector<HTMLElement>(PICKED)?.focus({ preventScroll: true })
    // Once when the page comes up, and when it had nothing and now has something.
  }, [active, list.length > 0])

  /** Goes to a card oneself: a key or click on it is meant for it. */
  const pick = (key: string) => {
    digit.current = null
    manualPick.current = key
    setPicked(key)
  }

  const move = (step: number) => {
    if (list.length === 0) return
    const next = list[(Math.max(0, at) + step + list.length) % list.length]!
    pick(next.key)
    requestAnimationFrame(() => {
      const section = [
        ...(rowsIn(page.current)?.querySelectorAll<HTMLElement>('[data-key]') ?? []),
      ].find((one) => one.dataset['key'] === next.key)
      section?.querySelector<HTMLElement>(':scope > .yl-pr')?.focus({ preventScroll: true })
    })
  }

  /** Whether a key answered the card shown, or was an answer that came too late for the last one. */
  const answer = (key: string, shift: boolean) => {
    if (key === 'a' && performance.now() < lateUntil.current) {
      lateUntil.current = 0
      return true
    }
    if (!answers.current?.(key, shift)) return false
    digit.current = /^[1-9]$/.test(key) ? (on?.key ?? null) : null
    return true
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === 'Escape') {
      if (typing(e.target)) return
      e.preventDefault()
      onClose()
      return
    }
    if (typing(e.target) || inFleet(e.target) || e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault()
      move(-1)
    } else if (e.key === 'Enter' && on && (e.target as HTMLElement).closest('[data-row]')) {
      e.preventDefault()
      onOpen(on.chat.id)
    } else if (!e.repeat && answer(e.key.toLowerCase(), e.shiftKey)) {
      e.preventDefault()
    }
  }

  return (
    <div className="yl-prs yl-waiting" ref={page} onKeyDown={onKey}>
      <div className="yl-prs__side">
        <div className="yl-prs__top">
          <header className="yl-prs__head">
            <h1 className="yl-prs__title">{WAITING_WORDS.title}</h1>
          </header>
        </div>
        <div className="yl-prs__list">
          <div className="yl-edge" aria-hidden />
          <Flipping
            of={`${list.map((entry) => entry.key).join(' ')} ${on?.key ?? ''}`}
            onSettle={bring}
            className="yl-prs__rows"
            role="list"
            tabIndex={-1}
          >
            {list.length === 0 && asks === 0 && (
              <div className="yl-prs__empty">
                <WaitingIcon size={16} />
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
                  data-flip={entry.key}
                  data-kind={item.kind}
                  data-on={here || undefined}
                >
                  <button
                    className="yl-pr yl-hov"
                    data-row=""
                    data-on={here || undefined}
                    aria-expanded={here}
                    onClick={() => (here ? onOpen(chat.id) : pick(entry.key))}
                  >
                    <span className="yl-pr__state">
                      <Mark kind={item.kind} />
                    </span>
                    <span className="yl-pr__title">{item.text || chat.title}</span>
                    <span className="yl-pr__word">{WAITING_WORDS[item.kind]}</span>
                    <span className="yl-pr__repo">
                      {chat.title}
                      <span>
                        {' · '}
                        {chat.cwd ? baseName(chat.cwd) : WAITING_WORDS.noProject}
                      </span>
                    </span>
                    <span className="yl-pr__time">{ago(item.since, now)}</span>
                  </button>
                  {here && (
                    <div
                      className="yl-waiting__card yl-arrive"
                      onPointerDownCapture={(e) => {
                        if (!(e.target instanceof Element && e.target.closest('.yl-waiting__open')))
                          pointerAt.current = performance.now()
                      }}
                      onMouseDownCapture={(e) => {
                        if (!(e.target instanceof Element && e.target.closest('.yl-waiting__open')))
                          pointerAt.current = performance.now()
                      }}
                      onKeyDownCapture={() => {
                        pointerAt.current = 0
                      }}
                      onClickCapture={(e) => {
                        if (e.target instanceof Element && e.target.closest('.yl-waiting__open'))
                          return
                        const nowAt = performance.now()
                        const fromPointer =
                          e.detail > 0 ||
                          (pointerAt.current > 0 && nowAt - pointerAt.current < 1000)
                        pointerAt.current = 0
                        if (fromPointer && nowAt < replacedUntil.current) {
                          e.preventDefault()
                          e.stopPropagation()
                        }
                      }}
                    >
                      <Card entry={entry} answers={answers} onOpen={onOpen} />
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
          </Flipping>
          {asks > 0 && (
            <div
              className="f-fleet-waiting"
              onClickCapture={(e) => {
                if (e.detail === 0 || performance.now() >= movedUntil.current) return
                e.preventDefault()
                e.stopPropagation()
              }}
            >
              <FleetJobs approvalsOnly />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
