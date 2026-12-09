/**
 * Side chat: quick questions on the side, out of the main chat's way. A thread and a small
 * box under it; Enter sends, Shift+Enter starts a new line. It's a real agent: a chat of
 * the host's of its own kind (`side`), which the sidebar, the tabs and search leave out,
 * working in the chat box's project. It runs on the agents' default model until you pick
 * another (`defaultModel` in models.ts), picked in the box (the model picker, kept in
 * `yolren.sidechat.model`) with a note on why beside it, at low effort, asking before it
 * changes anything. What it does shows as the chat's do (its steps, its questions, what
 * it asks to do), a size down.
 *
 * History slides in over the thread with every side chat by day (Today, Yesterday,
 * Previous 7 days, Earlier), newest first, a search at the top; pressing one opens it again,
 * its rows rising in one after another, and a row's bin deletes it, the rest closing up.
 * New starts a fresh one and the greeting comes back.
 *
 * Pop out moves the side chat, and what's typed in its box, into a small window of its own
 * (SideChatWindow.tsx, main's popOut) and closes its tab. There the header is the window's
 * top row, with Pin (above other apps' windows, `yolren.sidechat.pinned`) and Back to the
 * panel, which hands it back to the panel's side chat. The two windows pass which chat and
 * the draft by storage (`yolren.sidechat.out`, `yolren.sidechat.back`); the chats
 * themselves are the host's, which both windows hear.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import type { ChatSetup, ChatSummary } from '@yolren/contracts'
import { ago } from '../chats'
import { Markdown } from '../chat/Markdown'
import { Notice, Question, Steps } from '../chat/items'
import { runnableMode, runs } from '../chat/outgoing'
import { followEnd, type Follower } from '../chat/follow'
import { rowsOf } from '../chat/rows'
import { phaseOf, useThinkingWord } from '../chat/words'
import {
  deleteChat,
  folderOf,
  openChat,
  sendMessage,
  stopChat,
  useChat,
  useChatsKnown,
  useSideChats,
  useSummary,
  wordsOf,
} from '../chat/store'
import { play, QUICK_LEAVE, snapshot, type Snapshot } from '../flip'
import {
  ArrowIcon,
  ChangesIcon,
  HistoryIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  PopOutIcon,
  RightPanelIcon,
  RunningIcon,
  SearchIcon,
  SendIcon,
  SideChatIcon,
  StopIcon,
  TrashIcon,
  WaitingIcon,
} from '../icons'
import { ModelPicker } from '../ModelPicker'
import { defaultModel, modelById } from '../models'
import { useAgents } from '../agents'
import { ChevronIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { Empty, PaneHead, Tool, useFolder } from './parts'

const DAY = 24 * 60 * 60 * 1000

const MODEL_KEY = 'yolren.sidechat.model'

const STARTERS: { text: string; icon: ReactNode }[] = [
  { text: 'Explain what changed in this branch', icon: <ChangesIcon /> },
  { text: 'Where is the main entry point?', icon: <SearchIcon /> },
  { text: 'Write a commit message for my changes', icon: <PencilIcon /> },
]

/** A side chat moving between the panel and its own window: which one (null for a fresh one)
    and what was typed in its box, stamped so handing over the same one again is still heard. */
type Handoff = { thread: string | null; draft: string; at: number }
/** To the side chat's window, and back to the panel. */
const OUT = 'yolren.sidechat.out'
export const SIDE_BACK = 'yolren.sidechat.back'
const PINNED = 'yolren.sidechat.pinned'

function readHandoff(raw: string | null): Handoff | null {
  try {
    const kept = JSON.parse(raw ?? 'null') as Handoff | null
    return kept && typeof kept.draft === 'string' ? kept : null
  } catch {
    return null
  }
}

function handOff(key: string, thread: string | null, draft: string) {
  try {
    localStorage.setItem(key, JSON.stringify({ thread, draft, at: Date.now() }))
  } catch {
    // Not passed on.
  }
}

/** Handed back from the window, for the panel's side chat that's up or comes up next. */
const returned: { handoff: Handoff | null } = { handoff: null }
const returns = new EventTarget()

/** The main window heard the side chat's window hand its chat back (NewDesign.tsx, which
    then brings the side chat up). */
export function sideChatReturned(raw: string | null) {
  returned.handoff = readHandoff(raw)
  if (returned.handoff) returns.dispatchEvent(new Event('return'))
}

/** The model picked for side chats; else the default (one no agent lists falls back to it,
    models.ts: modelById). */
function loadModel() {
  return localStorage.getItem(MODEL_KEY) || defaultModel()
}

/** A side chat's day, for History's groups. */
function dayOf(at: number, now: number) {
  const today = new Date(now).setHours(0, 0, 0, 0)
  if (at >= today) return 'Today'
  if (at >= today - DAY) return 'Yesterday'
  if (at >= today - 7 * DAY) return 'Previous 7 days'
  return 'Earlier'
}

const busy = (chat: ChatSummary | null) => chat?.state === 'running' || chat?.state === 'waiting'

export function SideChatPane({
  active,
  close,
  windowed: windowedIn,
}: PaneProps & {
  /** In its own window (SideChatWindow.tsx): Pin and Back to the panel, no Pop out. */
  windowed?: boolean
}) {
  const windowed = windowedIn ?? false
  const threads = useSideChats()
  // The window starts on the side chat it was handed; the panel on a fresh one.
  const [handed] = useState(() => (windowed ? readHandoff(localStorage.getItem(OUT)) : null))
  const [current, setCurrent] = useState<string | null>(handed?.thread ?? null)
  // A side chat opened from History: its rows up to here rise in one after another.
  const [opened, setOpened] = useState<{ id: string; count: number } | null>(null)
  const [history, setHistory] = useState(false)
  // Each time History comes in, its rows rise in afresh.
  const [historyRun, setHistoryRun] = useState(0)
  const [query, setQuery] = useState('')
  // The greeting rises in when New brings it back (not the first time the tool comes up).
  const [greet, setGreet] = useState(0)
  const [text, setText] = useState(handed?.draft ?? '')
  const [model, setModel] = useState(loadModel)
  const [picker, setPicker] = useState<{ fromKeys: boolean } | null>(null)
  const [pinned, setPinned] = useState(() => windowed && localStorage.getItem(PINNED) === '1')
  // Bumped when the window hands a side chat back, so the one that's up takes it.
  const [returnRun, setReturnRun] = useState(0)
  const field = useRef<HTMLTextAreaElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const modelButton = useRef<HTMLButtonElement>(null)
  const flipFrom = useRef<Snapshot | null>(null)
  const { path, name, none } = useFolder()

  const known = useChatsKnown()
  const summary = useSummary(current)
  const data = useChat(current)
  const chat = current && summary ? summary : null
  const working = busy(chat)
  const { rows } = rowsOf(data.items)
  // The agents' models arrive from the agents service: read again when they change.
  useAgents()
  const entry = modelById(model)

  // A side chat that was deleted (here, or in the other window) is let go, once the host
  // has said which chats there are.
  useEffect(() => {
    if (known && current && !summary) setCurrent(null)
  }, [known, current, summary])

  useEffect(() => {
    if (current) openChat(current)
  }, [current])

  /** Shows a side chat handed over from the other window, as it was left there. */
  const adopt = (handoff: Handoff) => {
    setCurrent(handoff.thread)
    setOpened(null)
    setHistory(false)
    setQuery('')
    setText(handoff.draft)
  }

  // (In the window) a side chat popped out while it's open.
  useEffect(() => {
    if (!windowed) return
    const hear = (e: StorageEvent) => {
      if (e.key !== OUT) return
      const handoff = readHandoff(e.newValue)
      if (handoff) adopt(handoff)
    }
    window.addEventListener('storage', hear)
    return () => window.removeEventListener('storage', hear)
  })

  // Handed back from the window: the side chat that's up takes it.
  useEffect(() => {
    if (windowed) return
    const hear = () => setReturnRun((n) => n + 1)
    returns.addEventListener('return', hear)
    return () => returns.removeEventListener('return', hear)
  }, [windowed])
  useEffect(() => {
    if (!active || windowed || !returned.handoff) return
    const handoff = returned.handoff
    returned.handoff = null
    adopt(handoff)
  }, [active, windowed, returnRun])

  // The window's pin, kept for next time.
  useEffect(() => {
    if (!windowed) return
    window.yolren?.setPinned?.(pinned)
    const value = pinned ? '1' : '0'
    try {
      localStorage.setItem(PINNED, value)
    } catch {}
  }, [windowed, pinned])

  const popOut = () => {
    handOff(OUT, current, text)
    if (window.yolren?.popOut) window.yolren.popOut()
    else
      window.open(
        `${location.pathname}#side-chat`,
        'yolren-side-chat',
        'popup,width=400,height=620',
      )
    close?.()
  }

  const backToPanel = () => {
    handOff(SIDE_BACK, current, text)
    window.close()
  }

  // Coming up, the box takes the keys (or History's search, when it's in).
  useEffect(() => {
    if (!active) return
    if (history) search.current?.focus({ preventScroll: true })
    else field.current?.focus({ preventScroll: true })
  }, [active, history])

  // New rows, or more words: the thread keeps to its end, gliding after them as the chat's
  // column does (chat/follow.ts). Your own message brings the end back.
  const last = data.items.at(-1)
  const follower = useRef<Follower | null>(null)
  useEffect(() => {
    const box = thread.current
    // What the thread holds (past its top edge, which takes no room).
    const inner = box?.querySelector(':scope > :not(.yl-edge)')
    if (!box || !(inner instanceof HTMLElement)) return
    const following = followEnd(box, inner)
    follower.current = following
    return () => {
      following.stop()
      follower.current = null
    }
  }, [current, data.loaded])
  const lastUser = data.items.findLast((item) => item.kind === 'user')?.id
  useLayoutEffect(() => {
    if (lastUser) follower.current?.toEnd(true)
  }, [lastUser])
  // With nothing more exact to say about what it's doing, a word for it, the next one each
  // time the agent moves on.
  const word = useThinkingWord(current ?? 'side', phaseOf(data.items))

  // History's rows close up when one goes.
  useLayoutEffect(() => {
    const el = list.current
    const from = flipFrom.current
    if (!el || !from) return
    flipFrom.current = null
    play(el, from, QUICK_LEAVE)
  })

  const send = (what: string) => {
    const said = what.trim()
    const agent = runs(model)
    if (!said || working || !agent) return
    // Its model's lowest level of effort, asking first where the agent can (else its most
    // careful mode).
    const setup: ChatSetup = {
      agent: agent.agent,
      model: agent.model,
      effort: entry.efforts[0] ?? '',
      mode: runnableMode(agent.agent, 'ask'),
    }
    const id = current
      ? sendMessage(current, [{ text: said }], setup)
      : sendMessage(null, [{ text: said }], setup, path ?? '', undefined, 'side')
    if (!current) setCurrent(id)
    setOpened(null)
    setText('')
  }

  const startNew = () => {
    setCurrent(null)
    setOpened(null)
    setHistory(false)
    setGreet((n) => n + 1)
    field.current?.focus({ preventScroll: true })
  }

  const open = (one: ChatSummary) => {
    setCurrent(one.id)
    setOpened({ id: one.id, count: 1_000 })
    setHistory(false)
    setQuery('')
  }

  const remove = (id: string) => {
    if (list.current) flipFrom.current = snapshot(list.current)
    deleteChat(id)
    if (id === current) setCurrent(null)
  }

  // History: matching the search, by day.
  const now = Date.now()
  const words = query.trim().toLowerCase()
  const found = words ? threads.filter((one) => one.title.toLowerCase().includes(words)) : threads
  const sorted = [...found].sort((a, b) => b.updated - a.updated)
  // Each heading and row numbered in order, for the stagger as History comes in.
  const days: { day: string; at: number; threads: { one: ChatSummary; at: number }[] }[] = []
  sorted.forEach((one, i) => {
    const day = dayOf(one.updated, now)
    const group = days.at(-1)
    const at = i + days.length + (group?.day === day ? 0 : 1)
    if (group?.day === day) group.threads.push({ one, at })
    else days.push({ day, at: at - 1, threads: [{ one, at }] })
  })

  // Thinking: working, with no words coming in yet at the thread's end.
  const writing = last?.kind === 'text' && last.live
  const doing = data.info?.doing

  return (
    <>
      <PaneHead
        title="Side chat"
        detail={
          history ? (
            <span className="yl-side__crumb">
              <Tool label="Back to the chat" onClick={() => setHistory(false)}>
                <ArrowIcon />
              </Tool>
              History
            </span>
          ) : chat ? (
            <span className="yl-side__title" key={chat.id}>
              {chat.title}
            </span>
          ) : windowed ? (
            <span className="yl-side__name">Side chat</span>
          ) : undefined
        }
      >
        {!history && (
          <>
            <Tool
              label="History"
              onClick={() => {
                setHistory(true)
                setHistoryRun((n) => n + 1)
              }}
            >
              <HistoryIcon />
            </Tool>
            <Tool label="New side chat" disabled={!chat} onClick={startNew}>
              <PlusIcon />
            </Tool>
          </>
        )}
        {windowed ? (
          <>
            {window.yolren?.setPinned && (
              <Tool
                label={pinned ? 'Unpin' : 'Pin on top'}
                pressed={pinned}
                className="yl-side__pin"
                onClick={() => setPinned(!pinned)}
              >
                <PinIcon />
              </Tool>
            )}
            <Tool label="Back to the panel" onClick={backToPanel}>
              <RightPanelIcon />
            </Tool>
          </>
        ) : (
          !history && (
            <Tool label="Pop out" onClick={popOut}>
              <PopOutIcon />
            </Tool>
          )
        )}
      </PaneHead>
      <div className="yl-pane__body yl-side" data-history={history || undefined}>
        <div className="yl-side__main" inert={history}>
          <div className="yl-side__thread" ref={thread}>
            <div className="yl-edge" aria-hidden />
            {!chat ? (
              <div className="yl-side__start" key={greet} data-enter={greet > 0 || undefined}>
                <p className="yl-side__hello">Ask on the side</p>
                <p className="yl-side__sub">
                  {none || !path ? 'Quick questions' : `Quick questions about ${name}`}, kept out of
                  the main chat.
                </p>
                <div className="yl-side__starters">
                  {STARTERS.map(({ text: starter, icon }, i) => (
                    <button
                      key={starter}
                      className="yl-starter"
                      style={{ '--i': i } as CSSProperties}
                      onClick={() => send(starter)}
                    >
                      <span className="yl-starter__icon">{icon}</span>
                      {starter}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="yl-side__rows">
                {rows.map((row, i) => {
                  // Opened from History: each a little after the last. Otherwise at once.
                  const style = {
                    '--i': opened?.id === chat.id && i < opened.count ? Math.min(i, 8) : 0,
                  } as CSSProperties
                  if (row.kind === 'steps')
                    return (
                      <div key={row.id} className="yl-side__steps" style={style}>
                        <Steps
                          chat={chat.id}
                          items={row.items}
                          live={working && i === rows.length - 1}
                        />
                      </div>
                    )
                  const item = row.item
                  switch (item.kind) {
                    case 'user':
                      return (
                        <p key={item.id} className="yl-msg yl-msg--you" style={style}>
                          {wordsOf(item)}
                        </p>
                      )
                    case 'text':
                      return item.text.trim() ? (
                        <div
                          key={item.id}
                          className="yl-msg yl-msg--agent yl-side__say"
                          data-live={item.live || undefined}
                          style={style}
                        >
                          <Markdown text={item.text} />
                        </div>
                      ) : null
                    case 'question':
                      return (
                        <div key={item.id} className="yl-side__card" style={style}>
                          <Question chat={chat.id} item={item} />
                        </div>
                      )
                    case 'notice':
                      return <Notice key={item.id} item={item} />
                    case 'turn':
                      return item.state === 'failed' ? (
                        <p key={item.id} className="yl-side__failed" style={style}>
                          {item.error ?? 'The agent stopped on an error.'}
                        </p>
                      ) : item.state === 'stopped' ? (
                        <p key={item.id} className="yl-side__failed" style={style}>
                          Stopped
                        </p>
                      ) : null
                    default:
                      return null
                  }
                })}
                {working && !writing && (
                  <div className="yl-msg yl-msg--agent" data-thinking>
                    {chat.state === 'waiting' ? <WaitingIcon /> : <RunningIcon kind="chase" />}
                    <span
                      className="yl-msg__thinking"
                      key={chat.state === 'waiting' ? 'waiting' : doing || word}
                    >
                      {chat.state === 'waiting' ? 'Waiting for you' : doing || word}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
          <form
            className="yl-side__box"
            onSubmit={(e) => {
              e.preventDefault()
              send(text)
            }}
          >
            <textarea
              ref={field}
              className="yl-side__field"
              value={text}
              rows={1}
              placeholder={chat ? 'Ask a follow-up' : 'Ask a quick question'}
              aria-label="Side chat message"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  send(text)
                }
              }}
            />
            <div className="yl-side__tools">
              {/* What it runs on: a quicker model than the main chat's. */}
              <button
                ref={modelButton}
                type="button"
                className="yl-side__model yl-hov"
                aria-haspopup="dialog"
                aria-expanded={picker !== null}
                onClick={(e) => setPicker((was) => (was ? null : { fromKeys: e.detail === 0 }))}
              >
                {entry.name}
                <ChevronIcon size={12} />
              </button>
              <span className="yl-side__gap" />
              {working && !text.trim() ? (
                <button
                  type="button"
                  className="yl-side__send"
                  aria-label="Stop"
                  data-ready
                  onClick={() => current && stopChat(current)}
                >
                  <StopIcon />
                </button>
              ) : (
                <button
                  className="yl-side__send"
                  aria-label="Send"
                  disabled={!text.trim() || working}
                  data-ready={text.trim() && !working ? true : undefined}
                >
                  <SendIcon />
                </button>
              )}
            </div>
          </form>
          <ModelPicker
            open={picker !== null}
            fromKeys={picker?.fromKeys ?? false}
            anchor={modelButton}
            value={entry.id}
            onSelect={(id) => {
              setModel(id)
              try {
                localStorage.setItem(MODEL_KEY, id)
              } catch {
                // Not kept.
              }
            }}
            onClose={(returnFocus) => {
              setPicker(null)
              if (returnFocus) modelButton.current?.focus({ preventScroll: true })
            }}
          />
        </div>
        <section className="yl-side__history" aria-label="Side chat history" inert={!history}>
          {threads.length > 0 && (
            <label className="yl-side__search">
              <SearchIcon />
              <input
                ref={search}
                value={query}
                placeholder="Search side chats"
                spellCheck={false}
                aria-label="Search side chats"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return
                  e.preventDefault()
                  if (query) setQuery('')
                  else setHistory(false)
                }}
              />
            </label>
          )}
          <div className="yl-side__list" ref={list} key={historyRun}>
            {threads.length === 0 ? (
              <Empty
                title="No side chats yet"
                detail="What you ask on the side is kept here, so you can come back to it."
              />
            ) : sorted.length === 0 ? (
              <p className="yl-side__none">No side chats match “{query.trim()}”.</p>
            ) : (
              days.map(({ day, at: headAt, threads: some }) => (
                <div key={day} className="yl-side__day">
                  <h3
                    className="yl-side__group"
                    data-flip={`day:${day}`}
                    style={{ '--i': Math.min(headAt, 10) } as CSSProperties}
                  >
                    {day}
                  </h3>
                  {some.map(({ one, at }) => (
                    <div
                      key={one.id}
                      className="yl-hist"
                      data-flip={one.id}
                      data-current={one.id === current || undefined}
                      style={{ '--i': Math.min(at, 10) } as CSSProperties}
                    >
                      <button className="yl-hist__main" onClick={() => open(one)}>
                        <span className="yl-hist__icon">
                          {busy(one) ? <RunningIcon kind="chase" /> : <SideChatIcon />}
                        </span>
                        <span className="yl-hist__text">
                          <span className="yl-hist__title">{one.title}</span>
                          <span className="yl-hist__sub">
                            {folderOf(one.cwd)}
                            {one.state === 'waiting'
                              ? ' · needs you'
                              : one.state === 'running'
                                ? ' · working'
                                : one.state === 'failed'
                                  ? ' · stopped on an error'
                                  : ''}
                          </span>
                        </span>
                      </button>
                      <span className="yl-hist__time">{ago(one.updated, now)}</span>
                      <button
                        className="yl-hist__delete"
                        aria-label={`Delete “${one.title}”`}
                        onClick={() => remove(one.id)}
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  ))}
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </>
  )
}
