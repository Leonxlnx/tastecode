/**
 * One subagent or workflow of a chat, opened from the Tasks tab: what it is and how far it got, then
 * its conversation, drawn as the side chat draws one (its steps, what it wrote, what it asks, which
 * can be answered here), kept current while it runs; one that ended opens on its result. A
 * subagent the app started runs in a chat of its own; an agent's own shows its saved conversation
 * where the agent keeps one, and otherwise what's known of it. A workflow shows its agents by
 * phase instead (Workflow.tsx), each of which opens the same way.
 *
 * The conversations are the engine's (features/subagents/store.ts); a tab that isn't up follows
 * none.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react'
import type { ChatHelper, ChatItem, ChatWorkflowAgent } from '@yolren/contracts'
import { useAgents } from '../agents'
import { Compacting } from '../chat/Compacting'
import { followEnd, type Follower } from '../chat/follow'
import { Notice, Question, StepMarks, Steps } from '../chat/items'
import { Markdown } from '../chat/Markdown'
import { askJump } from '../chat/navigator'
import { rowsOf } from '../chat/rows'
import { took, useChat, useSummary, wordsOf } from '../chat/store'
import { useThoughtsShown } from '../chat/thoughts'
import { nowWord } from '../chat/words'
import { PickedWords } from '../features/composer/pick-chip'
import { endOf } from '../features/subagents/asked'
import { Clock } from '../features/subagents/parts'
import { stopHelpers, useHelperTalk } from '../features/subagents/store'
import { askedIn } from '../features/waiting/items'
import { HelperMark, useAccountName } from '../features/work/parts'
import { useWayBack } from '../features/work/wayBack'
import {
  doingOf,
  failureOf,
  HELPER_ENDS,
  helperFacts,
  helperKind,
  helperTitle,
  isWorkflow,
  modelOf,
  NEEDS_YOU,
  nowOf,
  QUEUED,
  STOPPING,
  tokensOf,
} from '../features/work/words'
import { ArrowIcon, ChatIcon, RunningIcon, StopIcon, WaitingIcon } from '../icons'
import { askTab } from '../tabAsk'
import { clockWords } from '../when'
import { PaneHead, Tool } from './parts'
import { Report, Said, WorkflowAgents, type ByHand } from './Workflow'

/** Its state and its time, then what it is and its work; one that ended says when it began and
    ended. */
function Status({ helper, from }: { helper: ChatHelper; from?: string | undefined }) {
  const running = helper.state === 'running'
  const state =
    helper.state !== 'running'
      ? HELPER_ENDS[helper.state]
      : helper.queued
        ? QUEUED
        : helper.needs
          ? NEEDS_YOU
          : 'Running'
  const time = helper.queued ? null : running ? (
    <Clock since={helper.at} />
  ) : helper.ms !== undefined && helper.ms >= 1000 ? (
    `${took(helper.ms)}, ${clockWords(helper.at)} to ${clockWords(endOf(helper))}`
  ) : null
  const account = useAccountName(helper)
  const facts = [helperKind(helper), ...helperFacts(helper, account), tokensOf(helper)].filter(
    Boolean,
  )
  // Its model stands among the facts already, and its agent is the logo before its name.
  const { agents } = useAgents()
  const maker = agents.find((one) => one.id === (helper.agent ?? helper.source))?.name
  const where =
    !isWorkflow(helper) &&
    helper.on
      ?.split(' · ')
      .filter((part) => ![modelOf(helper), maker, 'Model not reported'].includes(part))
      .join(' · ')
  const places = [
    helper.branch && `On branch ${helper.branch}`,
    from && `For the chat “${from}”`,
  ].filter(Boolean)
  return (
    <div className="f-work__status">
      <p>
        <span className="f-work__state" data-end={helper.needs && running ? 'needs' : helper.state}>
          {state}
        </span>
        {time && <> · {time}</>}
      </p>
      <p>{facts.join(' · ')}</p>
      {where && <p>{where}</p>}
      {places.length > 0 && <p>{places.join(' · ')}</p>}
    </div>
  )
}

type PageProps = {
  /** What it is, by its mark and its name. */
  mark: ReactNode
  title: string
  /** Where the way back leads. */
  back: string
  onBack: () => void
  tools?: ReactNode
}

function Page({
  mark,
  title,
  back,
  onBack,
  tools,
  body,
  inner,
  children,
}: PageProps & {
  body?: Ref<HTMLDivElement>
  inner?: Ref<HTMLDivElement>
  children: ReactNode
}) {
  const crumb = useRef<HTMLSpanElement>(null)
  // The row that led here is gone, and the keyboard's place with it: that is the way back now.
  useEffect(() => {
    if (document.activeElement === document.body)
      crumb.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [])
  return (
    <>
      <PaneHead
        title={title}
        detail={
          <span className="yl-side__crumb" ref={crumb}>
            <Tool label={back} onClick={onBack}>
              <ArrowIcon />
            </Tool>
            {mark}
            <span className="f-subagents-crumb" title={title}>
              {title}
            </span>
          </span>
        }
      >
        {tools}
      </PaneHead>
      <div className="yl-pane__body" ref={body}>
        <div className="f-subagents-talk" ref={inner}>
          <StepMarks.Provider value={true}>{children}</StepMarks.Provider>
        </div>
      </div>
    </>
  )
}

export function HelperView({
  chat,
  from,
  helper,
  active,
  onBack,
}: {
  chat: string
  /** The chat's title, where it is not the open one. */
  from?: string | undefined
  helper: ChatHelper
  active: boolean
  onBack: () => void
}) {
  /** The agent of a workflow whose conversation is read. */
  const [opened, setOpened] = useState<string | null>(null)
  // Kept while that is read, as is where the page stood.
  const [hand, setHand] = useState<ByHand>(new Map())
  const maker = useSummary(chat)?.agent
  const agent = helper.workflow?.agents?.find((one) => one.id === opened)
  const body = useRef<HTMLDivElement>(null)
  const leaveFor = useWayBack(body, agent !== undefined)
  if (agent?.transcript)
    return (
      <AgentView
        key={agent.id}
        chat={chat}
        helper={helper}
        agent={agent}
        active={active}
        onBack={() => setOpened(null)}
      />
    )
  const page: PageProps = {
    mark: <HelperMark helper={helper} agent={maker} />,
    title: helperTitle(helper),
    back: 'All tasks',
    onBack,
    tools: (
      <>
        {helper.stops && (
          <Tool
            label={helper.stopping ? STOPPING : 'Stop'}
            disabled={helper.stopping}
            onClick={() => stopHelpers(chat, [helper])}
          >
            <StopIcon />
          </Tool>
        )}
        <Tool
          label="Show in chat"
          onClick={() => {
            askTab({ page: `chat:${chat}` })
            askJump(chat, helper.item)
          }}
        >
          <ChatIcon />
        </Tool>
      </>
    ),
  }
  const status = (
    <>
      <Status helper={helper} from={from} />
      {helper.problem && (
        <p className="f-subagents-note" role="alert">
          {helper.problem}
        </p>
      )}
    </>
  )
  if (helper.workflow)
    return (
      <Page {...page} body={body}>
        {status}
        <WorkflowAgents
          helper={helper}
          workflow={helper.workflow}
          hand={hand}
          onHand={setHand}
          onTalk={(id) => {
            leaveFor(id)
            setOpened(id)
          }}
        />
      </Page>
    )
  return (
    <TalkPage {...page} chat={chat} helper={helper} active={active}>
      {status}
    </TalkPage>
  )
}

/** Whether a conversation's last words are these already. */
function saidLast(items: readonly ChatItem[], words: string): boolean {
  const last = items.findLast((one) => one.kind === 'text')
  return last !== undefined && last.text.trim().startsWith(words)
}

/** A page with a conversation on it. `agent`: that of one agent of the workflow `helper` is. */
function TalkPage({
  chat,
  helper,
  agent,
  active,
  children,
  ...page
}: PageProps & {
  chat: string
  helper: ChatHelper
  agent?: string
  active: boolean
  children: ReactNode
}) {
  const as = useHelperTalk(chat, helper.item, active, helper.transcript, undefined, agent)
  const data = useChat(helper.transcript ? as : null)
  const running = helper.state === 'running'
  const talk = helper.transcript !== undefined && data.loaded && !data.missing
  const failure = failureOf(helper)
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
    <Page {...page} body={body} inner={inner}>
      {children}
      {/* Its saved conversation ends where it broke off: what it broke on stands in no row. */}
      {talk && helper.transcript === 'saved' && failure && !saidLast(data.items, failure.whole) && (
        <Report helper={helper} />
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
    </Page>
  )
}

/** One agent of a workflow, as any subagent. */
function agentHelper(helper: ChatHelper, agent: ChatWorkflowAgent): ChatHelper {
  const { id: _id, label, phase: _phase, state, at, transcript: _transcript, ...known } = agent
  return {
    ...known,
    item: helper.item,
    ...(label ? { task: label } : {}),
    at: at ?? helper.at,
    ...(state === 'queued' ? { state: 'running', queued: true } : { state }),
    ...(helper.agent ? { agent: helper.agent } : {}),
    transcript: 'saved',
  }
}

function AgentView({
  chat,
  helper,
  agent,
  active,
  onBack,
}: {
  chat: string
  helper: ChatHelper
  agent: ChatWorkflowAgent
  active: boolean
  onBack: () => void
}) {
  const maker = useSummary(chat)?.agent
  const one = agentHelper(helper, agent)
  const phase = agent.phase === undefined ? undefined : helper.workflow?.phases?.[agent.phase]
  return (
    <TalkPage
      mark={<HelperMark helper={one} agent={maker} />}
      title={helperTitle(one)}
      back={helperTitle(helper)}
      onBack={onBack}
      chat={chat}
      helper={one}
      agent={agent.transcript!}
      active={active}
    >
      <Status helper={one} />
      {phase && <p className="f-subagents-note">Phase: {phase}</p>}
    </TalkPage>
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
      <Said label="Asked" text={helper.task} />
      {/* While it works its report is the step it is at. */}
      {running ? <Said label="Now" text={doingOf(helper)} /> : <Report helper={helper} />}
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
          <span
            className="yl-msg__thinking"
            key={helper.needs ? 'waiting' : nowOf(helper.now ?? '') || word}
          >
            {helper.needs ? 'Waiting for you' : nowOf(helper.now ?? '') || word}
          </span>
        </div>
      )}
    </div>
  )
}
