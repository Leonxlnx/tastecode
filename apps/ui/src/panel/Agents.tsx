/**
 * Subagents: the agents the chat on the card has its agent start for part of the work.
 * Those at work stand on top, the newest first, and stay in sight: each with what it does now,
 * its steps, its model and its time. Under them those that ended, by the message of yours they
 * were started for, the newest message and the newest end first; only the newest message's are
 * open. Many at work scroll in their own part, so what ended is never pushed out of reach.
 *
 * Each can be stopped by itself (Stop all: every one) where its agent can do that, and leads to
 * its row in the chat. Pressing one opens it: what it was asked and its conversation, drawn as
 * the side chat draws one (its steps, what it wrote, what it asks, which can be answered here),
 * kept current while it runs; one that ended opens on its result. A helper TasteCode started runs
 * in a chat of its own; an agent's own helper shows its saved conversation where the agent keeps
 * one, and otherwise what's known of it (its task, the tool it's on, what it reported).
 *
 * The list and the conversations are the engine's (features/subagents/store.ts); a tab that
 * isn't up neither watches nor follows.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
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
import { askJump } from '../chat/navigator'
import { rowsOf } from '../chat/rows'
import { took, useChat, useCurrentChat, wordsOf } from '../chat/store'
import { useThoughtsShown } from '../chat/thoughts'
import { nowWord } from '../chat/words'
import { ArrowIcon, ChatIcon, FailedIcon, RunningIcon, StopIcon, WaitingIcon } from '../icons'
import { CheckIcon, ChevronIcon } from '../pages/NavIcons'
import { AgentMark } from '../WorkingMark'
import type { PaneProps } from '../RightPanel'
import { Flipping } from '../Flipping'
import { Fold } from '../Fold'
import { Empty, PaneHead, Tool } from './parts'
import { stopHelpers, useHelpers, useHelperTalk } from '../features/subagents/store'
import { askedIn } from '../features/waiting/items'
import {
  endKnown,
  endOf,
  groupsOf,
  useAsks,
  whenAsked,
  type AskGroup,
} from '../features/subagents/asked'
import {
  Clock,
  doingNow,
  failureOf,
  Joined,
  nameOf,
  QUEUED,
  STATE_WORDS,
  stepsOf,
  titleOf,
  workOf,
} from '../features/subagents/parts'
import { clockWords } from '../when'

/** Of a message's helpers that ended, how many show before Show more. */
const FIRST = 10

/** Those that wait for you first, then those at work, the newest first; last those that wait for
    room, which do nothing yet. */
const rank = (helper: ChatHelper) => (helper.needs ? 0 : helper.queued ? 2 : 1)
const atWork = (helpers: readonly ChatHelper[]) =>
  helpers
    .filter((helper) => helper.state === 'running')
    .sort((a, b) => rank(a) - rank(b) || b.at - a.at)

export function HelpersPane({ active }: PaneProps) {
  const current = useCurrentChat()
  const helpers = useHelpers(current, active)
  const [opened, setOpened] = useState<{ chat: string; item: string } | null>(null)
  // What was opened, closed or shown whole by hand; the rest goes by its place (`isOpen`).
  const [hand, setHand] = useState<ReadonlyMap<string, boolean>>(new Map())
  const asks = useAsks(current, helpers, active)
  const working = useMemo(() => atWork(helpers ?? []), [helpers])
  const groups = useMemo(
    () =>
      groupsOf(
        (helpers ?? []).filter((helper) => helper.state !== 'running'),
        asks,
      ),
    [helpers, asks],
  )

  const shown =
    opened && opened.chat === current
      ? helpers?.find((helper) => helper.item === opened.item)
      : undefined
  if (current && shown)
    return (
      <HelperView chat={current} helper={shown} active={active} onBack={() => setOpened(null)} />
    )

  const open = (item: string) => {
    if (current) setOpened({ chat: current, item })
  }
  const by = (key: string, on: boolean) => setHand((was) => new Map(was).set(key, on))
  // Those of messages that aren't loaded have no id of their own: the chat's tells them apart.
  const openKey = (group: AskGroup) => `${current} ${group.id}`
  const wholeKey = (group: AskGroup) => `all ${openKey(group)}`
  const isOpen = (group: AskGroup, at: number) => hand.get(openKey(group)) ?? at === 0
  const rowsIn = (group: AskGroup) =>
    hand.get(wholeKey(group)) || group.helpers.length <= FIRST + 2
      ? group.helpers
      : group.helpers.slice(0, FIRST)

  const waiting = working.filter((helper) => helper.queued).length
  const busy = working.length - waiting
  const head = [busy > 0 && `${busy} working`, waiting > 0 && `${waiting} waiting`]
    .filter(Boolean)
    .join(' · ')
  const canStop = working.filter((helper) => helper.stops)
  const ending = canStop.every((helper) => helper.stopping)
  const now = Date.now()

  return (
    <>
      <Fold>
        {working.length > 0 && (
          <PaneHead title="Subagents" detail={head}>
            {canStop.length > 1 && canStop.length === working.length && (
              <button
                className="yl-textbtn yl-arrive"
                disabled={ending}
                onClick={() => stopHelpers(current!, canStop)}
              >
                {ending ? 'Stopping…' : 'Stop all'}
              </button>
            )}
          </PaneHead>
        )}
      </Fold>
      {!current ? (
        <div className="yl-pane__body">
          <Empty title="No chat open" detail="Open a chat to see its subagents." />
        </div>
      ) : helpers === null ? (
        <div className="yl-pane__body" />
      ) : helpers.length === 0 ? (
        <div className="yl-pane__body">
          <Empty
            title="No subagents yet"
            detail="When the agent starts a subagent, you can follow its work here."
          />
        </div>
      ) : (
        <Flipping
          key={current}
          className="f-subagents-pane"
          of={[
            ...working.map((helper) => helper.item),
            ...groups.flatMap((group, at) => [
              `|${group.id}`,
              ...(isOpen(group, at) ? rowsIn(group).map((helper) => helper.item) : []),
            ]),
          ].join(' ')}
        >
          {working.length > 0 && (
            <div
              className="yl-pane__body f-subagents-list f-subagents-now"
              role="list"
              aria-label="Working now"
              data-alone={groups.length === 0 || undefined}
            >
              {working.map((helper) => (
                <WorkingRow key={helper.item} chat={current} helper={helper} onOpen={open} />
              ))}
            </div>
          )}
          {groups.length > 0 && (
            <div className="yl-pane__body f-subagents-list">
              {groups.map((group, at) => (
                <section key={group.id} className="f-subagents-ask" aria-label={askOf(group)}>
                  <GroupHead
                    group={group}
                    now={now}
                    open={isOpen(group, at)}
                    onFlip={(on) => by(openKey(group), on)}
                  />
                  {isOpen(group, at) && (
                    <div className="f-subagents-ask" role="list" aria-label="Finished">
                      {rowsIn(group).map((helper) => (
                        <EndedRow key={helper.item} chat={current} helper={helper} onOpen={open} />
                      ))}
                    </div>
                  )}
                  {isOpen(group, at) && rowsIn(group).length < group.helpers.length && (
                    <button
                      className="yl-textbtn f-subagents-more"
                      onClick={() => by(wholeKey(group), true)}
                    >
                      Show {group.helpers.length - rowsIn(group).length} more
                    </button>
                  )}
                </section>
              ))}
            </div>
          )}
        </Flipping>
      )}
    </>
  )
}

const askOf = (group: AskGroup) => group.text || 'Earlier messages'

/** One of your messages over the helpers it started: when, its first words, how many ended and
    how many of those failed. */
function GroupHead({
  group,
  now,
  open,
  onFlip,
}: {
  group: AskGroup
  now: number
  open: boolean
  onFlip: (open: boolean) => void
}) {
  return (
    <h3 className="f-subagents-group" data-flip={`group ${group.id}`}>
      <button
        className="f-subagents-fold yl-hov"
        aria-expanded={open}
        title={askOf(group)}
        onClick={() => onFlip(!open)}
      >
        <span className="f-subagents-mark">
          <ChevronIcon className="f-subagents-chev" size={14} />
        </span>
        <span className="f-subagents-at">{whenAsked(group.at, now)}</span>
        <span className="f-subagents-asked">{askOf(group)}</span>
        {group.failed > 0 && <span className="f-subagents-count">{group.failed} failed</span>}
        <span className="f-subagents-count">{group.helpers.length}</span>
      </button>
    </h3>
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

/** What can be done with a row, in the place of its time while it is pointed at. */
function RowTools({ chat, helper }: { chat: string; helper: ChatHelper }) {
  const what = titleOf(helper)
  return (
    <span className="f-subagents-tools">
      {helper.stops && !helper.stopping && (
        <button
          className="f-subagents-tool yl-hov"
          aria-label={`Stop ${what}`}
          title="Stop"
          onClick={() => stopHelpers(chat, [helper])}
        >
          <StopIcon size={14} />
        </button>
      )}
      <button
        className="f-subagents-tool yl-hov"
        aria-label={`Show ${what} in the chat`}
        title="Show in the chat"
        onClick={() => askJump(chat, helper.item)}
      >
        <ChatIcon size={14} />
      </button>
    </span>
  )
}

type RowProps = { chat: string; helper: ChatHelper; onOpen: (item: string) => void }

/** One at work: what it is for and its time, then what it does now, its steps and its model. */
function WorkingRow({ chat, helper, onOpen }: RowProps) {
  const waits = helper.stopping
    ? 'Stopping…'
    : helper.needs
      ? 'Needs you'
      : helper.queued
        ? QUEUED
        : undefined
  const doing = waits ?? doingNow(helper)
  const facts = [stepsOf(helper), helper.modelName].filter(Boolean).join(' · ')
  return (
    <div className="f-subagents-item" role="listitem" data-flip={helper.item} data-state="running">
      <button
        className="f-subagents-row yl-hov"
        title={titleOf(helper)}
        onClick={() => onOpen(helper.item)}
      >
        <span className="f-subagents-mark">
          <Mark helper={helper} />
        </span>
        <span className="f-subagents-text">
          <span className="f-subagents-head">
            <span className="f-subagents-name">{titleOf(helper)}</span>
            {!helper.queued && (
              <span className="f-subagents-when">
                <Clock since={helper.at} />
              </span>
            )}
          </span>
          <span className="f-subagents-line">
            <span
              key={doing}
              className="f-subagents-doing"
              data-high={(helper.needs && !helper.stopping) || undefined}
            >
              {doing}
            </span>
            {facts && <span className="f-subagents-facts">{facts}</span>}
          </span>
          {helper.problem && (
            <span className="f-subagents-line f-subagents-why" role="alert" title={helper.problem}>
              {helper.problem}
            </span>
          )}
        </span>
      </button>
      <RowTools chat={chat} helper={helper} />
    </div>
  )
}

/** One that ended: what it was for, how long it took (or how it ended) and when. A failed one
    says the first line of why under that; the whole of it on hover. */
function EndedRow({ chat, helper, onOpen }: RowProps) {
  const failure = failureOf(helper)
  const how =
    helper.state === 'done'
      ? helper.ms !== undefined && helper.ms >= 1000 && took(helper.ms)
      : STATE_WORDS[helper.state]
  return (
    <div
      className="f-subagents-item"
      role="listitem"
      data-flip={helper.item}
      data-state={helper.state}
    >
      <button
        className="f-subagents-row yl-hov"
        title={failure ? failure.whole : titleOf(helper)}
        onClick={() => onOpen(helper.item)}
      >
        <span className="f-subagents-mark">
          <Mark helper={helper} />
        </span>
        <span className="f-subagents-text">
          <span className="f-subagents-head">
            <span className="f-subagents-name">{titleOf(helper)}</span>
            <span className="f-subagents-when">
              {[how, endKnown(helper) && clockWords(endOf(helper))].filter(Boolean).join(' · ')}
            </span>
          </span>
          {failure && <span className="f-subagents-line f-subagents-why">{failure.line}</span>}
        </span>
      </button>
      <RowTools chat={chat} helper={helper} />
    </div>
  )
}

/* ---------- One helper ---------- */

/** Its state and work in a line: "Running · 3 steps · 5.2k tokens · 41s"; one that ended says
    when it began and ended. */
function Status({ helper }: { helper: ChatHelper }) {
  const running = helper.state === 'running'
  const time = helper.queued ? null : running ? (
    <Clock key="time" since={helper.at} />
  ) : helper.ms !== undefined && helper.ms >= 1000 ? (
    `Took ${took(helper.ms)}, ${clockWords(helper.at)} to ${clockWords(endOf(helper))}`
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
  // Opened once it has ended, it stands on its result, from that one's first line: at its end a
  // long result would show its last lines only.
  const [ended] = useState(!running)
  useLayoutEffect(() => {
    if (!talk) return
    const box = body.current
    const result = ended && [...(box?.querySelectorAll('.yl-side__say') ?? [])].at(-1)
    if (!box || !result) return follower.current?.toEnd(true)
    follower.current?.hold()
    box.scrollTop += result.getBoundingClientRect().top - box.getBoundingClientRect().top - 12
  }, [talk, ended])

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
        {helper.stops && (
          <Tool
            label={helper.stopping ? 'Stopping…' : 'Stop'}
            disabled={helper.stopping}
            onClick={() => stopHelpers(chat, [helper])}
          >
            <StopIcon />
          </Tool>
        )}
        <Tool label="Show in the chat" onClick={() => askJump(chat, helper.item)}>
          <ChatIcon />
        </Tool>
      </PaneHead>
      <div className="yl-pane__body" ref={body}>
        <div className="f-subagents-talk" ref={inner}>
          <Status helper={helper} />
          {helper.problem && (
            <p className="f-subagents-note" role="alert">
              {helper.problem}
            </p>
          )}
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
