/**
 * Subagents: the agents the chat on the card has its agent start for part of the work.
 * Running ones first, then the rest, newest first in each: each a row with its mark, its name
 * and what it was asked to do, the logo, name and model of the agent it runs on, its work, and how it stands at the end (its time while it runs, "Needs you" while it waits
 * for you, "Waiting its turn" while others have to finish first, how it ended and when).
 *
 * Pressing one opens it: what it was asked and its conversation, drawn as the side chat
 * draws one (its steps, what it wrote, what it asks, which can be answered here), kept
 * current while it runs. A helper TasteCode started runs in a chat of its own, which Stop
 * ends; an agent's own helper shows its saved conversation where the agent keeps one, and
 * otherwise what's known of it (its task, the tool it's on, what it reported).
 *
 * The list and the conversations are the engine's (features/subagents/store.ts); a tab that
 * isn't up neither watches nor follows.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import type { ChatHelper } from '@yolren/contracts'
import { runningLook } from '../chats'
import { Markdown } from '../chat/Markdown'
import { Compacting } from '../chat/Compacting'
import { followEnd, type Follower } from '../chat/follow'
import { Notice, Question, Steps } from '../chat/items'
import { rowsOf } from '../chat/rows'
import { stopChat, took, useChat, useCurrentChat, wordsOf } from '../chat/store'
import { useThoughtsShown } from '../chat/thoughts'
import { nowWord } from '../chat/words'
import { ArrowIcon, FailedIcon, RunningIcon, StopIcon, WaitingIcon } from '../icons'
import { CheckIcon } from '../pages/NavIcons'
import { AgentMark } from '../WorkingMark'
import type { PaneProps } from '../RightPanel'
import { Flipping } from '../Flipping'
import { Empty, PaneHead, Tool } from './parts'
import { useHelpers, useHelperTalk } from '../features/subagents/store'
import { askedIn } from '../features/waiting/items'
import {
  ago,
  Clock,
  failureOf,
  Joined,
  nameOf,
  QUEUED,
  STATE_WORDS,
  workOf,
} from '../features/subagents/parts'

export function HelpersPane({ active }: PaneProps) {
  const current = useCurrentChat()
  const helpers = useHelpers(current, active)
  const [opened, setOpened] = useState<{ chat: string; item: string } | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // "3m ago" keeps up while it's up.
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])

  const shown =
    opened && opened.chat === current
      ? helpers?.find((helper) => helper.item === opened.item)
      : undefined
  if (current && shown)
    return (
      <HelperView chat={current} helper={shown} active={active} onBack={() => setOpened(null)} />
    )

  // The groups count themselves; a header that said it again would say nothing more.
  const running = helpers?.filter((helper) => helper.state === 'running') ?? []
  const ended = helpers?.filter((helper) => helper.state !== 'running') ?? []
  const open = (item: string) => {
    if (current) setOpened({ chat: current, item })
  }

  return (
    <>
      <div className="yl-pane__body">
        {!current ? (
          <Empty title="No chat open" detail="Open a chat to see its subagents." />
        ) : helpers === null ? null : helpers.length === 0 ? (
          <Empty
            title="No subagents yet"
            detail="When the agent starts a subagent, you can follow its work here."
          />
        ) : (
          <Flipping
            className="f-subagents-list"
            of={[...running, null, ...ended].map((helper) => helper?.item ?? '|').join(' ')}
          >
            <Group label="Running" helpers={running} now={now} onOpen={open} />
            <Group label="Done" helpers={ended} now={now} onOpen={open} />
          </Flipping>
        )}
      </div>
    </>
  )
}

function Group({
  label,
  helpers,
  now,
  onOpen,
}: {
  label: string
  helpers: ChatHelper[]
  now: number
  onOpen: (item: string) => void
}) {
  if (helpers.length === 0) return null
  return (
    <>
      <h3 className="f-subagents-group" data-flip={`group ${label}`}>
        {label}
        <span className="f-subagents-count">{helpers.length}</span>
      </h3>
      {helpers.map((helper) => (
        <HelperRow key={helper.item} helper={helper} now={now} onOpen={onOpen} />
      ))}
    </>
  )
}

function Mark({ helper }: { helper: ChatHelper }) {
  if (helper.state === 'running')
    return helper.needs || helper.queued ? (
      <WaitingIcon />
    ) : (
      <RunningIcon {...runningLook(`helper:${helper.item}`)} />
    )
  if (helper.state === 'failed') return <FailedIcon />
  if (helper.state === 'stopped') return <StopIcon size={14} />
  return <CheckIcon size={14} />
}

/** How it stands, at a row's end: its time while it runs, how it ended and when after. */
function When({ helper, now }: { helper: ChatHelper; now: number }) {
  if (helper.state === 'running')
    return helper.needs ? (
      <span className="f-subagents-when" data-high="">
        Needs you
      </span>
    ) : helper.queued ? (
      <span className="f-subagents-when">{QUEUED}</span>
    ) : (
      <span className="f-subagents-when">{took(now - helper.at)}</span>
    )
  const since = ago(now - (helper.at + (helper.ms ?? 0)))
  const words =
    helper.state === 'failed'
      ? `Failed · ${since}`
      : helper.state === 'stopped'
        ? `Stopped · ${since}`
        : helper.ms !== undefined && helper.ms >= 1000
          ? `Took ${took(helper.ms)} · ${since}`
          : since
  return <span className="f-subagents-when">{words}</span>
}

function HelperRow({
  helper,
  now,
  onOpen,
}: {
  helper: ChatHelper
  now: number
  onOpen: (item: string) => void
}) {
  const about = [helper.on, ...workOf(helper)].filter(Boolean).join(' · ')
  // A failed one's row says the first line of why under its task; the whole of it on hover.
  const failure = failureOf(helper)
  return (
    <button
      className="f-subagents-row yl-hov"
      data-flip={helper.item}
      data-state={helper.state}
      {...(failure ? { title: failure.whole } : {})}
      onClick={() => onOpen(helper.item)}
    >
      <span className="f-subagents-mark">
        <Mark helper={helper} />
      </span>
      <span className="f-subagents-text">
        <span className="f-subagents-head">
          <span className="f-subagents-name">{nameOf(helper)}</span>
          <span className="f-subagents-task">{helper.task}</span>
          <When helper={helper} now={now} />
        </span>
        {about && (
          <span className="f-subagents-line f-subagents-source">
            {helper.agent && <AgentMark agent={helper.agent} />}
            <span className="f-subagents-about">{about}</span>
          </span>
        )}
        {failure && <span className="f-subagents-line f-subagents-why">{failure.line}</span>}
      </span>
    </button>
  )
}

/* ---------- One helper ---------- */

/** Its state and work in a line: "Running · 3 tools · 5.2k tokens · 41s". */
function Status({ helper }: { helper: ChatHelper }) {
  const running = helper.state === 'running'
  const time = helper.queued ? null : running ? (
    <Clock key="time" since={helper.at} />
  ) : helper.ms !== undefined && helper.ms >= 1000 ? (
    `Took ${took(helper.ms)}`
  ) : null
  const state = helper.queued ? QUEUED : STATE_WORDS[helper.state]
  const branch = helper.branch && `On branch ${helper.branch}`
  const parts = [helper.on, state, ...workOf(helper), time, branch].filter(
    (part) => part !== undefined && part !== null && part !== '',
  )
  return (
    <p className="f-subagents-status">
      {helper.agent && <AgentMark agent={helper.agent} />}
      {helper.background && <span className="yl-set__tag">Background</span>}
      {running && helper.needs && <span className="f-subagents-needs">Needs you</span>}
      <span>
        <Joined parts={parts} />
      </span>
    </p>
  )
}

function HelperView({
  chat,
  helper,
  active,
  onBack,
}: {
  chat: string
  helper: ChatHelper
  active: boolean
  onBack: () => void
}) {
  const as = useHelperTalk(chat, helper.item, active, helper.transcript)
  const data = useChat(helper.transcript ? as : null)
  const running = helper.state === 'running'
  const talk = helper.transcript !== undefined && data.loaded && !data.missing
  const body = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const follower = useRef<Follower | null>(null)

  // Its conversation keeps to its end as it grows, as the side chat's does.
  useEffect(() => {
    if (!talk || !body.current || !inner.current) return
    const following = followEnd(body.current, inner.current)
    follower.current = following
    return () => {
      following.stop()
      follower.current = null
    }
  }, [talk, as])
  useLayoutEffect(() => {
    if (talk) follower.current?.toEnd(true)
  }, [talk])

  return (
    <>
      <PaneHead
        title="Subagents"
        detail={
          <span className="yl-side__crumb">
            <Tool label="All subagents" onClick={onBack}>
              <ArrowIcon />
            </Tool>
            <span className="f-subagents-crumb">{nameOf(helper)}</span>
          </span>
        }
      >
        {running && helper.transcript === 'live' && (
          <Tool label="Stop" onClick={() => stopChat(as)}>
            <StopIcon />
          </Tool>
        )}
      </PaneHead>
      <div className="yl-pane__body" ref={body}>
        <div className="f-subagents-talk" ref={inner}>
          <Status helper={helper} />
          {talk ? (
            <Talk as={as} items={data.items} running={running} helper={helper}>
              {active && helper.asking && (
                <AskedBelow key={helper.asking} chat={chat} helper={helper} />
              )}
            </Talk>
          ) : helper.transcript && !data.loaded ? null : (
            <Known helper={helper} missing={data.missing === true} />
          )}
        </div>
      </div>
    </>
  )
}

/** What's known of a helper whose conversation can't be read (or isn't there yet). */
function Known({ helper, missing }: { helper: ChatHelper; missing: boolean }) {
  const running = helper.state === 'running'
  const note =
    helper.source !== undefined
      ? running && !helper.transcript
        ? 'Its conversation shows here once it starts.'
        : null
      : helper.transcript === 'saved' || missing
        ? running
          ? null
          : 'Its conversation wasn’t saved.'
        : 'This agent doesn’t save subagent conversations.'
  return (
    <>
      {helper.task && (
        <section className="f-subagents-section">
          <h4 className="f-subagents-label">Task</h4>
          <p className="f-subagents-words">{helper.task}</p>
        </section>
      )}
      {running && helper.now && (
        <section className="f-subagents-section">
          <h4 className="f-subagents-label">Now</h4>
          <p className="f-subagents-words">{helper.now}</p>
        </section>
      )}
      {helper.report && (
        <section className="f-subagents-section">
          <h4 className="f-subagents-label">Report</h4>
          <div className="yl-msg yl-msg--agent yl-side__say">
            <Markdown text={helper.report} />
          </div>
        </section>
      )}
      {note && <p className="f-subagents-note">{note}</p>}
    </>
  )
}

/** What a helper of this one asks, answered here as its own asks are: it is in a conversation
    that nothing here opens. */
function AskedBelow({ chat, helper }: { chat: string; helper: ChatHelper }) {
  const as = useHelperTalk(chat, helper.item, true, helper.transcript, helper.asking)
  const row = askedIn(useChat(as).items)
  if (!row) return null
  const style = { '--i': 0 } as CSSProperties
  return row.kind === 'question' ? (
    <div className="yl-side__card" style={style}>
      <Question chat={as} item={row} />
    </div>
  ) : (
    <div className="yl-side__steps" style={style}>
      <Steps chat={as} items={[row]} live={false} />
    </div>
  )
}

/** A helper's conversation, drawn as the side chat draws one. `children`: after its rows. */
function Talk({
  as,
  items,
  running,
  helper,
  children,
}: {
  as: string
  items: Parameters<typeof rowsOf>[0]
  running: boolean
  helper: ChatHelper
  children?: ReactNode
}) {
  const { rows } = rowsOf(items, running)
  const last = items.at(-1)
  const writing = last?.kind === 'text' && last.live
  const thoughts = useThoughtsShown()
  const word = nowWord(items, thoughts)
  return (
    <div className="yl-side__rows">
      {rows.map((row, i) => {
        const style = { '--i': 0 } as CSSProperties
        if (row.kind === 'steps')
          return (
            <div key={row.id} className="yl-side__steps" style={style}>
              <Steps chat={as} items={row.items} live={running && i === rows.length - 1} />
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
                <Question chat={as} item={item} />
              </div>
            )
          case 'notice':
            return <Notice key={item.id} item={item} />
          case 'compact':
            return (
              <Compacting
                key={item.id}
                chat={as}
                item={item}
                live={running && item.state === 'running'}
              />
            )
          case 'turn': {
            // The chat's error is the line just above already: it isn't said twice.
            const above = rows[i - 1]
            const said = above?.kind === 'item' && above.item.kind === 'notice' && above.item.text
            if (item.state === 'failed' && item.error && item.error === said) return null
            return item.state === 'failed' ? (
              <p key={item.id} className="yl-side__failed">
                {item.error ?? 'The agent stopped on an error.'}
              </p>
            ) : item.state === 'stopped' ? (
              <p key={item.id} className="yl-side__failed">
                Stopped
              </p>
            ) : null
          }
          default:
            return null
        }
      })}
      {children}
      {running && !writing && (
        <div className="yl-msg yl-msg--agent" data-thinking>
          {helper.needs ? <WaitingIcon /> : <RunningIcon kind="chase" />}
          <span className="yl-msg__thinking" key={helper.needs ? 'waiting' : helper.now || word}>
            {helper.needs ? 'Waiting for you' : helper.now || word}
          </span>
        </div>
      )}
    </div>
  )
}
