/**
 * A chat, on the dashboard card: its title over a column of what was said and done (your
 * messages, the agent's steps and answers, the files a turn changed, the end-of-turn box:
 * items.tsx), and at the foot what's going on now (the step under way and how long it's
 * been, the agent's task list) over the chat box, which replies.
 *
 * The column follows what's new while you're at its end; scrolled away it keeps still, and
 * a button brings the latest back. Escape stops the agent. The state is the chat store's
 * (store.ts), which the host keeps current. Styles: chat.css.
 *
 * What's opened in it (a step, a folded run, a changed file) is kept here (`Folds`), and
 * once a few are open the header offers Collapse all, the Files tool's button.
 *
 * After the title, where it runs: its folder and its branch, a chip each with its icon
 * (pressed, the folder shows in Finder and the branch opens the panel's Changes), or
 * No folder.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChatItem, ChatTask } from '@yolren/contracts'
import { Composer } from '../Composer'
import { host, revealEntry } from '../host'
import {
  BranchIcon,
  CollapseIcon,
  InfoIcon,
  NoFolderIcon,
  RunningIcon,
  SearchIcon,
  TaskDoneIcon,
  TaskOpenIcon,
  WaitingIcon,
  HistoryIcon,
} from '../icons'
import { ChevronIcon, FolderIcon } from '../pages/NavIcons'
import { SwapText } from '../pages/SwapText'
import { Tool as HeadTool, ToolFold } from '../panel/parts'
import { runningLook } from '../chats'
import { Tip } from '../Tip'
import { FindBar } from './FindBar'
import { followEnd, type Follower } from './follow'
import { Markdown } from './Markdown'
import { Folds, imageNumber, Notice, Question, Steps, Turn, UserMessage, WrapBox } from './items'
import {
  folderOf,
  doneFind,
  forkChat,
  olderChat,
  rewindable,
  sendMessage,
  sendQueuedNow,
  stopChat,
  took,
  useChat,
  useChatsKnown,
  useFindAsk,
  useSummary,
} from './store'
import '../styles/chat.css'
import { rowsOf } from './rows'
import { phaseOf, useThinkingWord } from './words'
import { REVEAL } from '../system'

/** How long it's been, counting. */
function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="yl-now__time">{took(Math.max(0, now - since))}</span>
}

const TASKS_KEY = 'yolren.chat.tasks'
const MAC = navigator.userAgent.includes('Mac')
/** Info's and Changes' shortcuts (RightPanel.tsx), as the keyboard shows them. */
const INFO_KEYS = MAC ? '⌘I' : 'Ctrl I'
const CHANGES_KEYS = MAC ? '⇧⌘D' : 'Ctrl Shift D'
const FIND_KEYS = MAC ? '⌘F' : 'Ctrl F'
/** How near a long chat's top (in px) its earlier turns are asked for. */
const OLDER_NEAR = 600

/** The agent's task list, over the chat box while it works: how far along it is, and each
    task with its mark. It folds to its heading, which then names the task under way. */
function Tasks({ tasks }: { tasks: ChatTask[] }) {
  const [open, setOpen] = useState(() => localStorage.getItem(TASKS_KEY) !== 'folded')
  const done = tasks.filter((task) => task.state === 'done').length
  const current = tasks.find((task) => task.state === 'running')
  return (
    <section className="yl-plan" aria-label="Tasks">
      <button
        className="yl-plan__head yl-hov"
        aria-expanded={open}
        onClick={() => {
          localStorage.setItem(TASKS_KEY, open ? 'folded' : 'open')
          setOpen(!open)
        }}
      >
        <span className="yl-plan__title">Tasks</span>
        <span className="yl-plan__count">
          {done} of {tasks.length}
        </span>
        <span className="yl-plan__current" data-shown={(!open && current) || undefined}>
          {current?.text}
        </span>
        <ChevronIcon className="yl-tl__chev" size={14} />
      </button>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <ol className="yl-plan__list">
            {tasks.map((task, i) => (
              <li key={i} className="yl-plan__task" data-state={task.state}>
                <span className="yl-plan__mark">
                  <span key={task.state} className="yl-plan__pop">
                    {task.state === 'done' ? (
                      <TaskDoneIcon />
                    ) : task.state === 'running' ? (
                      <RunningIcon kind="chase" />
                    ) : (
                      <TaskOpenIcon />
                    )}
                  </span>
                </span>
                <span className="yl-plan__text">{task.text}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  )
}

export function ChatView({
  id,
  onInfo,
  onChanges,
  onNew,
  onFork,
}: {
  id: string
  /** Opens the right panel's Info on this chat. */
  onInfo: () => void
  /** Opens the right panel's Changes. */
  onChanges: () => void
  /** Goes to New chat (from a chat that isn't there). */
  onNew: () => void
  /** A fork of this chat was made: shows it (in a tab of its own). */
  onFork: (fork: string) => void
}) {
  const known = useChatsKnown()
  const summary = useSummary(id)
  const data = useChat(id)
  const info = data.info
  const working = summary?.state === 'running' || summary?.state === 'waiting'
  const { rows, patches, said } = rowsOf(
    data.items.filter((item) => !(item.kind === 'user' && item.queued)),
  )
  const queued = data.items.filter((item) => item.kind === 'user' && item.queued)
  const lastTurn = data.items.findLast((item) => item.kind === 'turn')?.id
  const lastUser = data.items.findLast((item) => item.kind === 'user')?.id
  const lastUserAt = data.items.findLastIndex((item) => item.kind === 'user')
  const look = runningLook(id)
  const tasks = info?.tasks ?? []
  // The task list over the box is this turn's: a list left from the turn before doesn't
  // come back as the next one starts (the user saw the old list every time they sent). As
  // the turn ends it stays a moment, so its last check is seen, then folds away. "This
  // turn's" is whether the agent changed the list since the turn began, and stays so: told
  // by comparing with the list as the turn began, the card went away whenever the agent's
  // list passed through that same state again (a plan taken up again after a stop).
  const tasksKey = JSON.stringify(tasks)
  const [turnTasks, setTurnTasks] = useState({ working, key: tasksKey, touched: false })
  if (turnTasks.working !== working || turnTasks.key !== tasksKey)
    setTurnTasks({
      working,
      key: tasksKey,
      touched: !working
        ? turnTasks.touched
        : turnTasks.working
          ? turnTasks.touched || turnTasks.key !== tasksKey
          : turnTasks.key !== tasksKey,
    })
  const fresh = tasks.length > 0 && turnTasks.touched
  const [lingering, setLingering] = useState(false)
  const [planShown, setPlanShown] = useState(working && fresh)
  if (planShown !== (working && fresh)) {
    setPlanShown(working && fresh)
    setLingering(!working && fresh)
  }
  useEffect(() => {
    if (!lingering) return
    const timer = setTimeout(() => setLingering(false), 1600)
    return () => clearTimeout(timer)
  }, [lingering])
  const plan = (working && fresh) || lingering
  // With nothing more exact to say about what it's doing, a word for it, the next one each
  // time the agent moves on.
  const word = useThinkingWord(id, phaseOf(data.items))

  // What's opened in the column (items.tsx: Folds). Cut back (a message sent again in other
  // words), it starts over: what was open may be gone.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const [length, setLength] = useState(data.items.length)
  if (length !== data.items.length) {
    setLength(data.items.length)
    if (data.items.length < length && opened.size) setOpened(new Set())
  }
  const folds = {
    opened,
    set: (key: string, open: boolean) =>
      setOpened((was) => {
        if (was.has(key) === open) return was
        const next = new Set(was)
        if (open) next.add(key)
        else next.delete(key)
        return next
      }),
  }

  // The column keeps to its end while you're there (`stuck`), and lets go when you scroll
  // away; `away` shows the way back.
  const scroller = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const [away, setAway] = useState(false)
  // It follows its end as things arrive, gliding after them (follow.ts).
  const follower = useRef<Follower | null>(null)
  useEffect(() => {
    const box = scroller.current
    const inner = column.current
    if (!box || !inner) return
    const following = followEnd(box, inner, (far) => setAway(far > 280))
    follower.current = following
    return () => {
      following.stop()
      follower.current = null
    }
  }, [id, data.loaded])
  // Your own message always brings the end back.
  useLayoutEffect(() => {
    if (lastUser) follower.current?.toEnd(true)
  }, [lastUser])
  // A long chat comes with its newest turns only (TasteCode's chats can be very long, and
  // every item here is drawn): the earlier ones are asked for as you near its top. They go in
  // above, so what you were reading is put back where it was.
  const more = info?.older === true
  const count = data.items.length
  useEffect(() => {
    const box = scroller.current
    if (!box || !more) return
    const near = () => {
      if (box.scrollTop < OLDER_NEAR) olderChat(id)
    }
    box.addEventListener('scroll', near, { passive: true })
    // A chat too short to scroll has no top to near: more comes at once.
    near()
    return () => box.removeEventListener('scroll', near)
  }, [id, more, count])
  const first = data.items[0]?.id
  const top = useRef({ chat: id, first, height: 0 })
  useLayoutEffect(() => {
    const box = scroller.current
    if (!box) return
    const was = top.current
    if (was.chat === id && was.first && was.first !== first && box.scrollHeight > was.height)
      box.scrollTop += box.scrollHeight - was.height
    top.current = { chat: id, first, height: box.scrollHeight }
  })
  // Find in the chat (FindBar.tsx): ⌘F while this chat is the page that's up and nothing
  // else (the right panel, an editor) has the keys.
  const [finding, setFinding] = useState(false)
  // Opened from search's messages: the find bar comes up on its words, at that message.
  const findAsk = useFindAsk(id)
  const [askSeen, setAskSeen] = useState(0)
  if (findAsk && findAsk.run !== askSeen) {
    setAskSeen(findAsk.run)
    setFinding(true)
  }
  // Taken once the find bar has it, so coming back to the chat later doesn't open it again.
  useEffect(() => {
    if (findAsk) doneFind(findAsk.run)
  }, [findAsk])
  // Find looks through what's in the column: with the bar up, all of a long chat is there.
  useEffect(() => {
    if (finding && more) olderChat(id, true)
  }, [finding, more, id])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.shiftKey) return
      if (!(MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey) || e.key.toLowerCase() !== 'f') return
      const box = scroller.current
      if (!box?.closest('.yl-page[data-on]') || box.closest('[inert]')) return
      const focus = document.activeElement
      if (focus && focus !== document.body && !focus.closest('.nd-main')) return
      e.preventDefault()
      setFinding(true)
      // Already open: its field again, its words selected.
      box.closest('.yl-thread')?.querySelector<HTMLInputElement>('.yl-find__field')?.select()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const toLatest = () => {
    const box = scroller.current
    if (box) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' })
  }

  if (!summary) {
    if (!known) return null
    return (
      <div className="yl-thread" data-empty="">
        <div className="yl-empty">
          <p className="yl-empty__title">{!host.demo ? 'This chat is gone' : 'An example chat'}</p>
          <p className="yl-empty__detail">
            {!host.demo
              ? 'It was deleted, here or in another window.'
              : 'It’s here to show how the list looks. Start a new chat to work with an agent.'}
          </p>
          <button className="yl-button" onClick={onNew}>
            New chat
          </button>
        </div>
      </div>
    )
  }

  const say = (text: string) => {
    if (info) sendMessage(id, [{ text }], info.setup)
  }
  const fork = (at: { before: string } | { after: string }) => {
    const made = forkChat(id, at)
    if (made) onFork(made)
  }
  const placeOf = (item: ChatItem) => data.items.indexOf(item)
  /** A turn can be forked from where the agent can go back to its end (it ended well and
      says where), or, for the newest with nothing under way, as the chat stands. */
  const forkable = (turn: Extract<ChatItem, { kind: 'turn' }>) =>
    (turn.state === 'done' && Boolean(turn.point)) ||
    (turn.id === lastTurn &&
      !working &&
      Boolean(info?.session) &&
      data.items
        .slice(placeOf(turn) + 1)
        .every((one) => one.kind === 'notice' || one.kind === 'wrap'))
  const waiting = summary.state === 'waiting'
  // The run of steps the agent is in now: the last thing it did, with nothing written
  // after it (your own queued message or a notice under it doesn't end it).
  const lastWork = rows.findLast(
    (row) => row.kind === 'steps' || row.item.kind === 'text' || row.item.kind === 'turn',
  )

  return (
    <div
      className="yl-thread"
      onKeyDown={(e) => {
        // Escape stops the agent, unless something open (a menu, a field) took it.
        if (e.key !== 'Escape' || e.defaultPrevented || !working) return
        if (document.querySelector('.yl-dd, .nd-menu')) return
        e.preventDefault()
        stopChat(id)
      }}
    >
      <header className="yl-thread__head">
        <h1 className="yl-thread__title">{summary.title}</h1>
        {/* Where it runs: its folder, and the branch that folder is on. */}
        <div className="yl-thread__where">
          {!summary.cwd ? (
            <span className="yl-thread__chip">
              <NoFolderIcon size={14} />
              <span className="yl-thread__name">No folder</span>
            </span>
          ) : host.available ? (
            <button
              className="yl-thread__chip yl-hov"
              aria-label={`Folder: ${folderOf(summary.cwd)}`}
              onClick={() => revealEntry(summary.cwd)}
            >
              <FolderIcon size={14} />
              <span className="yl-thread__name">{folderOf(summary.cwd)}</span>
              <Tip label={REVEAL} />
            </button>
          ) : (
            <span className="yl-thread__chip">
              <FolderIcon size={14} />
              <span className="yl-thread__name">{folderOf(summary.cwd)}</span>
            </span>
          )}
          {summary.branch && (
            <button
              className="yl-thread__chip yl-hov"
              aria-label={`Branch: ${summary.branch}`}
              onClick={onChanges}
            >
              <BranchIcon size={14} />
              <span className="yl-thread__name">{summary.branch}</span>
              <Tip label="Changes" keys={CHANGES_KEYS} />
            </button>
          )}
        </div>
        <span className="yl-thread__gap" />
        {/* A few things open: one button folds them all away (the Files tool's). */}
        <ToolFold shown={opened.size > 1}>
          <HeadTool label="Collapse all" onClick={() => setOpened(new Set())}>
            <CollapseIcon />
          </HeadTool>
        </ToolFold>
        {!finding && (
          <HeadTool label="Find in chat" keys={FIND_KEYS} onClick={() => setFinding(true)}>
            <SearchIcon />
          </HeadTool>
        )}
        {finding && (
          <FindBar
            column={column}
            scroller={scroller}
            version={data.items}
            ask={findAsk}
            onClose={() => {
              setFinding(false)
              scroller.current
                ?.closest('.yl-thread')
                ?.querySelector<HTMLElement>('.yl-chat__field')
                ?.focus({ preventScroll: true })
            }}
          />
        )}
        <HeadTool label="Chat info" keys={INFO_KEYS} onClick={onInfo}>
          <InfoIcon />
        </HeadTool>
      </header>

      <div className="yl-thread__scroll" ref={scroller}>
        <div className="yl-edge" aria-hidden />
        <div className="yl-thread__col" ref={column}>
          <Folds value={folds}>
            {rows.map((row) => {
              if (row.kind === 'steps')
                return (
                  <Steps
                    key={row.id}
                    chat={id}
                    items={row.items}
                    live={working && row === lastWork}
                  />
                )
              const item = row.item
              switch (item.kind) {
                case 'user': {
                  // Where the agent can go back to before it: sent again in other words (not
                  // while it works), or forked from.
                  const back = !item.queued && rewindable(data.items, placeOf(item))
                  return (
                    <UserMessage
                      key={item.id}
                      item={item}
                      canEdit={back && !working && Boolean(info) && info?.can?.edit !== false}
                      canFork={back && info?.can?.fork !== false}
                      onEdit={(text) => {
                        if (info) sendMessage(id, [{ text }], info.setup, undefined, item.id)
                      }}
                      onFork={() => fork({ before: item.id })}
                    />
                  )
                }
                case 'text':
                  return (
                    <div
                      key={item.id}
                      className="yl-say"
                      data-item={item.id}
                      data-live={item.live || undefined}
                    >
                      <Markdown text={item.text} />
                    </div>
                  )
                case 'question':
                  return <Question key={item.id} chat={id} item={item} />
                case 'notice':
                  return <Notice key={item.id} item={item} />
                case 'turn':
                  return (
                    <Turn
                      key={item.id}
                      item={item}
                      patches={patches.get(item.id) ?? new Map()}
                      last={item.id === lastTurn}
                      busy={working}
                      pr={info?.pr}
                      said={said.get(item.id) ?? ''}
                      onFork={forkable(item) ? () => fork({ after: item.id }) : null}
                      onChanges={onChanges}
                      onSay={say}
                    />
                  )
                case 'wrap':
                  // The newest one only, until it's put away or you've said something since.
                  return item.closed || working || data.items.indexOf(item) < lastUserAt ? null : (
                    <WrapBox key={item.id} chat={id} item={item} onSay={say} />
                  )
              }
            })}
          </Folds>
        </div>
      </div>

      <div className="yl-thread__dock">
        <button
          className="yl-thread__jump"
          data-shown={away || undefined}
          inert={!away}
          onClick={toLatest}
        >
          <ChevronIcon size={14} />
          Latest
        </button>
        {/* What's going on now: the step under way and how long the turn has run. */}
        <div className="yl-acc yl-thread__now" data-open={working || undefined} inert={!working}>
          <div className="yl-acc__inner">
            <div className="yl-now" role="status">
              <span className="yl-now__mark">
                {waiting ? <WaitingIcon /> : <RunningIcon {...look} />}
              </span>
              <span className="yl-now__doing">
                {waiting ? 'Waiting for you' : info?.doing ? info.doing : <SwapText text={word} />}
              </span>
              {info?.since ? <Clock since={info.since} /> : null}
              <span className="yl-thread__gap" />
              <button className="yl-now__stop yl-hov" onClick={() => stopChat(id)}>
                <kbd>esc</kbd> to stop
              </button>
            </div>
          </div>
        </div>
        <div className="yl-acc yl-thread__plan" data-open={plan || undefined} inert={!plan}>
          <div className="yl-acc__inner">
            <Tasks tasks={tasks} />
          </div>
        </div>
        <div
          className="yl-acc yl-thread__queue"
          data-open={queued.length > 0 || undefined}
          inert={queued.length === 0}
        >
          <div className="yl-acc__inner">
            <div className="yl-queue">
              <div className="yl-queue__card">
                {queued.map((item, index) =>
                  item.kind === 'user' ? (
                    <div key={item.id} className="yl-queue__row">
                      <span className="yl-queue__mark">
                        <HistoryIcon size={14} />
                      </span>
                      <span className="yl-queue__words">
                        {(() => {
                          return item.parts.map((part, i) =>
                            'text' in part ? (
                              <span key={i}>{part.text}</span>
                            ) : 'image' in part ? (
                              <span
                                key={i}
                                className="yl-msg__chip"
                                title={part.image}
                                data-peek={part.thumb}
                              >
                                {part.thumb && <img src={part.thumb} alt="" />}
                                Image {imageNumber(item.parts, i)}
                              </span>
                            ) : (
                              <span key={i} className="yl-msg__chip" title={part.file}>
                                {part.file}
                              </span>
                            ),
                          )
                        })()}
                      </span>
                      {index > 0 && (
                        <button
                          className="yl-queue__one yl-hov"
                          onClick={() => sendQueuedNow(id, item.id)}
                        >
                          Send now
                        </button>
                      )}
                    </div>
                  ) : null,
                )}
              </div>
              <div className="yl-queue__tray">
                <span className="yl-queue__note">
                  {working
                    ? `${queued.length > 1 ? `${queued.length} messages send` : 'Sends'} when the agent finishes`
                    : `${queued.length > 1 ? `${queued.length} messages wait` : 'Waits'} until you send again`}
                </span>
                <button
                  className="yl-np__btn yl-queue__now"
                  onClick={() => queued[0] && sendQueuedNow(id, queued[0].id)}
                >
                  {queued.length > 1 ? 'Send next now' : 'Send now'}
                </button>
              </div>
            </div>
          </div>
        </div>
        <Composer
          chat={summary}
          info={info}
          onCommand={(name) => {
            if (name === 'clear') return onNew()
            // Fork: from the end of the newest turn, where that can be done.
            const turn = data.items.findLast((item) => item.kind === 'turn')
            if (turn?.kind === 'turn' && forkable(turn)) fork({ after: turn.id })
          }}
        />
      </div>
    </div>
  )
}
