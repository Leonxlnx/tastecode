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
import { Markdown } from '../chat/Markdown'
import { Notice, Question, StepMarks, Steps } from '../chat/items'
import { Compacting } from '../chat/Compacting'
import { AGENTS_LOADING } from '../chat/composerNote'
import { Nothing } from '../chat/Nothing'
import { runnableMode, runs } from '../chat/outgoing'
import { followEnd, type Follower } from '../chat/follow'
import { rowsOf } from '../chat/rows'
import { useThoughtsShown } from '../chat/thoughts'
import { nowWord } from '../chat/words'
import {
  isBlank,
  openChat,
  sendMessage,
  stopChat,
  useChat,
  useChatsKnown,
  useSideChats,
  useSummary,
  wordsOf,
} from '../chat/store'
import {
  after,
  NEW_SIDE_CHAT,
  onHandedBack,
  takeAll,
  whenTaken,
  withoutLast,
  wordsIn,
} from '../features/answers/drafts'
import { NO_AGENT } from '../engine/agents/words'
import { PickedWords } from '../features/composer/pick-chip'
import { keepDraft, keptDraft } from '../features/drafts/kept'
import { deleteLater, openedAgain, undoDelete, useGoing } from '../features/sidechat/later'
import { showsInPanel, showsInWindow } from '../features/sidechat/shown'
import { dropSideUp, keepSideUp, sideUp, upKey } from '../features/sidechat/up'
import { play, QUICK_LEAVE, snapshot, type Snapshot } from '../flip'
import { Fold } from '../Fold'
import { useLinger } from '../linger'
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
import { defaultModel, modelById, usable } from '../models'
import { useAgents } from '../agents'
import { ChevronIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { signInPage } from '../settings/signInPage'
import { Empty, PaneHead, Tool, useFolder } from './parts'
import { placeName } from '../workspace'
import { isGoing, latestChats, listed } from '../chats'
import { ageInDay, spanOf } from '../when'

const NONE: string[] = []
/** --dur-page-out. */
const START_GONE_MS = 120

const MODEL_KEY = 'yolren.sidechat.model'

const STARTERS: { text: string; icon: ReactNode }[] = [
  { text: 'Explain what changed in this branch', icon: <ChangesIcon /> },
  { text: 'Where is the main entry point?', icon: <SearchIcon /> },
  { text: 'Write a commit message for my changes', icon: <PencilIcon /> },
]

/** `draft`: none where only the chat changes, and the box keeps what is in it. */
type Handoff = { thread: string | null; draft?: string; at: number }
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
  } catch {}
}

const returned: { handoff: Handoff | null } = { handoff: null }
const returns = new EventTarget()

/** This side chat comes up in the panel, for a note of it that was pressed. */
export function bringSideChat(thread: string) {
  returned.handoff = { thread, at: Date.now() }
  returns.dispatchEvent(new Event('return'))
}

export function sideChatReturned(raw: string | null) {
  returned.handoff = readHandoff(raw)
  if (returned.handoff) returns.dispatchEvent(new Event('return'))
}

/** The model picked for side chats; '' when none was (then the agents' default, read afresh
    as the agents change; one no agent lists falls back to it, models.ts: modelById). */
function loadPicked() {
  return localStorage.getItem(MODEL_KEY) ?? ''
}

const busy = (chat: ChatSummary | null) => chat?.state === 'running' || chat?.state === 'waiting'

export function SideChatPane({
  active,
  chat: chatBeside,
  chosen = true,
  close,
  place,
  windowed: windowedIn,
}: PaneProps & {
  windowed?: boolean
}) {
  const windowed = windowedIn ?? false
  const all = useSideChats()
  const going = useGoing()
  const threads = all.filter((one) => one.id !== going?.id)
  // The chat it stands beside: it isn't told while another tab is in front.
  const [beside, setBeside] = useState(chatBeside ?? null)
  if (chatBeside !== undefined && chatBeside !== beside) setBeside(chatBeside)
  const upAs = upKey(beside, place)
  // Out of the panel, or what was up here as the app closed.
  const [handed] = useState(() =>
    windowed ? readHandoff(localStorage.getItem(OUT)) : (sideUp(upAs) ?? null),
  )
  const [current, setCurrent] = useState<string | null>(handed?.thread ?? null)
  const [opened, setOpened] = useState<{ id: string; count: number } | null>(null)
  const [history, setHistory] = useState(false)
  const [historyRun, setHistoryRun] = useState(0)
  const [query, setQuery] = useState('')
  const [greet, setGreet] = useState(0)
  const [text, setText] = useState(handed?.draft ?? '')
  const [picked, setPicked] = useState(loadPicked)
  const [picker, setPicker] = useState<{ fromKeys: boolean } | null>(null)
  const [pinned, setPinned] = useState(() => windowed && localStorage.getItem(PINNED) === '1')
  const [returnRun, setReturnRun] = useState(0)
  // Why a new side chat didn't start, until the next one: it has no thread to say it in.
  const [why, setWhy] = useState('')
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
  // The greeting: once a chat is up it fades where it was. Not for the moment until the chats are
  // known, when one is to come up.
  const coming = !!current && !known
  const start = useLinger(chat || coming ? NONE : ['start'], String, START_GONE_MS)[0]
  const working = busy(chat)
  const { rows } = rowsOf(data.items, working)
  // The agents' models arrive from the agents service: read again when they change.
  const roster = useAgents()
  // With none picked, the default of now: one kept from when the pane opened can belong to an
  // agent since signed out, and a side chat opened later (popped out) would show another.
  const model = picked || defaultModel()
  const entry = modelById(model)

  useEffect(() => {
    if (known && current && !summary) setCurrent(null)
  }, [known, current, summary])

  useEffect(() => {
    if (current) openChat(current)
  }, [current])

  const [pane] = useState(() => ({}))
  useEffect(() => {
    if (windowed) return
    return () => dropSideUp(upAs, pane)
  }, [windowed, upAs, pane])
  useEffect(() => {
    if (!windowed) keepSideUp(upAs, pane, current, text)
  }, [windowed, upAs, pane, current, text])

  // What the person sees here isn't told as news.
  const inSight = active && !history ? current : null
  useEffect(
    () => (windowed ? showsInWindow(inSight) : showsInPanel(pane, inSight)),
    [windowed, pane, inSight],
  )

  // A question that wasn't sent comes back to the box, after what was typed there since: this
  // chat's, and that of a new one that didn't start, which leaves nothing else behind.
  useEffect(() => {
    const put = (words: string) => setText((typed) => after(typed.trim() ? typed : '', words))
    const take = () => {
      const own = current ? takeAll(current) : []
      // Its words are kept too: from before a restart, when no box had taken them.
      const kept = current ? keptDraft(current) : ''
      if (current) keepDraft(current, '')
      if (kept && own.length === 0) put(kept)
      for (const back of [...takeAll(NEW_SIDE_CHAT), ...own]) {
        const words = wordsIn(back.parts)
        put(words)
        if (back.gone) setWhy(back.why)
        if (back.item) whenTaken(back.item, () => setText((typed) => withoutLast(typed, words)))
      }
    }
    take()
    return onHandedBack(take)
  }, [current])

  const adopt = (handoff: Handoff) => {
    setCurrent(handoff.thread)
    setOpened(null)
    setHistory(false)
    setQuery('')
    if (handoff.draft !== undefined) setText(handoff.draft)
  }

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

  // The typing goes to it where the person brought it up, or turns to its history and back. Where it
  // came along with the tab it stands beside, that tab's own box has the typing: what was typed
  // after Ctrl+Tab would else be asked here.
  const wasHistory = useRef(history)
  useEffect(() => {
    const turned = wasHistory.current !== history
    wasHistory.current = history
    if (!active || (!chosen && !turned)) return
    if (history) search.current?.focus({ preventScroll: true })
    else field.current?.focus({ preventScroll: true })
  }, [active, chosen, history])

  const last = data.items.at(-1)
  const follower = useRef<Follower | null>(null)
  useEffect(() => {
    const box = thread.current
    // Its rows, not the greeting that is still on its way out beside them.
    const inner =
      box?.querySelector(':scope > .yl-side__rows') ?? box?.querySelector(':scope > :not(.yl-edge)')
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
  const thoughts = useThoughtsShown()
  const word = nowWord(data.items, thoughts)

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
    if (!said || working) return
    if (!agent) {
      setText(said)
      setWhy(
        !roster.complete
          ? AGENTS_LOADING
          : usable(roster.agents, true).length === 0
            ? signInPage(roster.agents) === 'accounts'
              ? `${NO_AGENT} Sign in to one in Settings › Accounts.`
              : `${NO_AGENT} Add one in Settings › Agents.`
            : `${entry.name || 'This model'} can’t run now. Pick another model to send.`,
      )
      return
    }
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
    setWhy('')
  }

  const startNew = () => {
    setCurrent(null)
    setOpened(null)
    setHistory(false)
    setGreet((n) => n + 1)
    field.current?.focus({ preventScroll: true })
  }

  const open = (one: ChatSummary) => {
    openedAgain(one.id)
    setCurrent(one.id)
    setOpened({ id: one.id, count: 1_000 })
    setHistory(false)
    setQuery('')
  }

  const remove = (one: ChatSummary) => {
    if (list.current) flipFrom.current = snapshot(list.current)
    // One whose agent still starts is made all the same, so that Undo has it to bring back.
    if (busy(one)) stopChat(one.id, true)
    deleteLater(one)
    if (one.id === current) setCurrent(null)
  }
  const bringBack = () => {
    if (list.current) flipFrom.current = snapshot(list.current)
    undoDelete()
  }

  const now = Date.now()
  const words = query.trim().toLowerCase()
  const found = words ? threads.filter((one) => one.title.toLowerCase().includes(words)) : threads
  const sorted = latestChats(found)
  const days: {
    day: string
    at: number
    threads: { one: ChatSummary; at: number; going: boolean }[]
  }[] = []
  sorted.forEach((one, i) => {
    // One that works now is today's, whenever it began.
    const going = isGoing(listed(one))
    const day = going ? 'Today' : spanOf(one.updated, now)
    const group = days.at(-1)
    const at = i + days.length + (group?.day === day ? 0 : 1)
    if (group?.day === day) group.threads.push({ one, at, going })
    else days.push({ day, at: at - 1, threads: [{ one, at, going }] })
  })

  const writing = last?.kind === 'text' && last.live
  // It has a line of its own, which says so.
  const newest = rows.at(-1)
  const compacting =
    newest?.kind === 'item' && newest.item.kind === 'compact' && newest.item.state === 'running'
  const doing = data.info?.doing
  // Nothing to show yet, and why: it is being read, it couldn't be, or it is empty.
  const blank = isBlank(data) && (data.failed !== undefined || !working)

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
            {start && (
              <div
                className="yl-side__start"
                key={greet}
                data-enter={greet > 0 || undefined}
                data-gone={start.gone || undefined}
                inert={start.gone}
              >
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
            )}
            {chat && (
              <div className="yl-side__rows">
                {blank && <Nothing chat={chat.id} data={data} />}
                {(blank ? [] : rows).map((row, i) => {
                  const style = {
                    '--i': opened?.id === chat.id && i < opened.count ? Math.min(i, 8) : 0,
                  } as CSSProperties
                  if (row.kind === 'steps')
                    return (
                      <div key={row.id} className="yl-side__steps" style={style}>
                        <StepMarks.Provider value={true}>
                          <Steps
                            chat={chat.id}
                            items={row.items}
                            live={working && i === rows.length - 1}
                          />
                        </StepMarks.Provider>
                      </div>
                    )
                  const item = row.item
                  switch (item.kind) {
                    case 'user':
                      return (
                        <p key={item.id} className="yl-msg yl-msg--you" style={style}>
                          <PickedWords text={wordsOf(item)} />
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
                      return <Notice key={item.id} item={item} chat={chat.id} />
                    case 'compact':
                      return (
                        <Compacting
                          key={item.id}
                          chat={chat.id}
                          item={item}
                          live={working && item.state === 'running'}
                        />
                      )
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
                {working && !writing && !compacting && (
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
          <Fold>
            {why && (
              <p className="yl-side__failed" role="status">
                {why}
              </p>
            )}
          </Fold>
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
              {working ? (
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
                  disabled={!text.trim()}
                  data-ready={text.trim() ? true : undefined}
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
              setPicked(id)
              setWhy('')
              try {
                localStorage.setItem(MODEL_KEY, id)
              } catch {}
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
                  if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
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
                  {some.map(({ one, at, going }) => (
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
                            {placeName(one.cwd)}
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
                      <span className="yl-hist__time">
                        {going ? 'now' : ageInDay(one.updated, now)}
                      </span>
                      <button
                        className="yl-hist__delete"
                        aria-label={`Delete “${one.title}”`}
                        onClick={() => remove(one)}
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  ))}
                </div>
              ))
            )}
          </div>
          {going && (
            <div className="yl-side__gone" role="status">
              <span>Deleted “{going.title}”</span>
              <button className="yl-textbtn" onClick={bringBack}>
                Undo
              </button>
            </div>
          )}
        </section>
      </div>
    </>
  )
}
