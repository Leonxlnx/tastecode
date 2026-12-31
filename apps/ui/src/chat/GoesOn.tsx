/**
 * What a chat's agent goes on with outside its turn, at the column's end while the chat rests: a card
 * that counts the subagents, workflows and commands that still run, each kind by its sign, and opens
 * to them by name, each of which leads to the panel's list. One alone goes by its name at once. Where
 * one of them waits for you the card says that instead and leads there. And a card for work that was
 * lost (the app closed, the agent's process ended), with Continue, as a turn cut off has.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ChatBackground, ChatItem, ChatSummary } from '@yolren/contracts'
import { runningLook } from '../chats'
import { askPanel } from '../features/links/open'
import { Clock } from '../features/subagents/parts'
import { WorkflowIcon } from '../features/work/icons'
import { runningByChat, type Work } from '../features/work/list'
import { HelperMark, Progress, TaskMark } from '../features/work/parts'
import { useWork } from '../features/work/store'
import { workTitle } from '../features/work/title'
import {
  helperFacts,
  helperKind,
  isWorkflow,
  modelOf,
  plural,
  QUEUED,
  taskKind,
} from '../features/work/words'
import { RunningIcon, TasksIcon, TerminalIcon, WaitingIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { AgentMark } from '../WorkingMark'
import { asksWords, goesOnWords, helpersAsking, lostNames, lostWords } from './background-words'
import { CONTINUE } from './resume'
import { took } from './store'
import '../styles/features/goes-on.css'

/** How long it has run; its own component, so its seconds draw nothing else. */
function Ran({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="f-goeson__time">{took(Math.max(0, now - since))}</span>
}

const openTasks = () => askPanel({ tool: 'tasks' })

/** What is worth knowing of one beside its name: a subagent's model, how far a workflow is. */
const aboutOf = ({ helper, task }: Work) =>
  helper
    ? isWorkflow(helper)
      ? (helperFacts(helper)[0] ?? helperKind(helper))
      : modelOf(helper) || helperKind(helper)
    : task
      ? taskKind(task)
      : ''

function Row({ work, chat }: { work: Work; chat: ChatSummary }) {
  const { helper, task } = work
  const title = workTitle(work, chat.cwd)
  return (
    <button className="f-goeson__row" onClick={openTasks}>
      {helper ? (
        <HelperMark helper={helper} agent={chat.agent} />
      ) : (
        task && <TaskMark task={task} />
      )}
      <span className="f-goeson__name" title={title}>
        {title}
      </span>
      {helper?.workflow && <Progress of={helper.workflow} />}
      <span className="f-goeson__about">{aboutOf(work)}</span>
      <span className="f-goeson__time">{helper?.queued ? QUEUED : <Clock since={work.at} />}</span>
    </button>
  )
}

function Part({ icon, children }: { icon: ReactNode; children: string }) {
  return (
    <span className="f-goeson__part">
      <span className="f-goeson__sign" aria-hidden>
        {icon}
      </span>
      {children}
    </span>
  )
}

function Running({ chat, background }: { chat: ChatSummary; background: ChatBackground }) {
  const [open, setOpen] = useState(false)
  const all = useWork(chat.id)
  const work = runningByChat(all, chat.id).find((one) => one.chat === chat.id)?.work ?? []
  const asking = helpersAsking(chat)
  const { agents, workflows = 0, commands } = background
  const helpers = agents - workflows
  // By its name, once the window has heard it.
  const lone = agents + commands === 1 && work.length === 1 ? work[0] : undefined
  const words = asking > 0 ? asksWords(asking) : goesOnWords(background)
  // The list you opened stays, also when only one is left of it, until you close it or nothing runs.
  const shown = open && work.length > 0
  const opens = asking === 0 && work.length > 0 && (!lone || open)
  const head = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const on = useRef(false)
  // The row the keyboard was on has ended: on to the line above, not out of the chat.
  useEffect(() => {
    if (on.current && !list.current?.contains(document.activeElement)) {
      on.current = false
      if (document.activeElement === document.body) head.current?.focus()
    }
  }, [work.length])
  return (
    <section className="f-goeson" aria-label="Still running">
      <button
        ref={head}
        className="f-goeson__head"
        aria-label={lone && asking === 0 ? `${workTitle(lone, chat.cwd)}, ${words}` : words}
        aria-expanded={opens ? open : undefined}
        onClick={() => (opens ? setOpen(!open) : openTasks())}
      >
        <span className="f-goeson__mark">
          {asking > 0 ? (
            <WaitingIcon />
          ) : background.busy ? (
            <RunningIcon {...runningLook(chat.id)} />
          ) : (
            <TasksIcon size={14} />
          )}
        </span>
        <span className="f-goeson__parts">
          {asking > 0 ? (
            <span className="f-goeson__part">{words}</span>
          ) : lone ? (
            <>
              <span className="f-goeson__name">{workTitle(lone, chat.cwd)}</span>
              <span className="f-goeson__about">{aboutOf(lone)}</span>
            </>
          ) : (
            <>
              {helpers > 0 && (
                <Part icon={<AgentMark agent={chat.agent} />}>{plural(helpers, 'subagent')}</Part>
              )}
              {workflows > 0 && (
                <Part icon={<WorkflowIcon size={14} />}>{plural(workflows, 'workflow')}</Part>
              )}
              {commands > 0 && (
                <Part icon={<TerminalIcon size={14} />}>{plural(commands, 'command')}</Part>
              )}
            </>
          )}
        </span>
        <Ran since={background.since} />
        <ChevronIcon size={14} className="f-goeson__chev" />
      </button>
      <div className="yl-acc" data-open={shown || undefined} inert={!shown}>
        <div className="yl-acc__inner">
          <div
            ref={list}
            className="f-goeson__list"
            onFocus={() => (on.current = true)}
            onBlur={(event) => {
              // A row that is taken away says so too, with nothing the focus goes to.
              if (event.relatedTarget) on.current = false
            }}
          >
            {work.map((one) => (
              <Row key={one.id} work={one} chat={chat} />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

export function GoesOn({
  chat,
  items,
  onSay,
}: {
  chat: ChatSummary
  items: ChatItem[]
  onSay: (text: string) => void
}) {
  if (chat.state === 'running' || chat.state === 'waiting' || chat.goesOnSoon) return null
  const { background, lost } = chat
  // A turn cut off with the app has a card with Continue of its own, and the agent is told of
  // the lost work with that too.
  const cut = lost && items.findLast((item) => item.kind === 'turn')?.cut
  return (
    <>
      {lost && !cut && (
        <section className="yl-wrap yl-resume" aria-label="Background work lost">
          <div className="yl-wrap__card yl-resume__card">
            <p className="yl-resume__title">{lostWords(lost.count)}</p>
            <p className="yl-resume__line">{lostNames(lost)}</p>
          </div>
          <div className="yl-wrap__tray">
            <span className="yl-wrap__ask yl-resume__ask">
              The agent can check what is missing and go on.
            </span>
            <button className="yl-set__btn" data-ink="" onClick={() => onSay(CONTINUE)}>
              Continue
            </button>
          </div>
        </section>
      )}
      {background && <Running chat={chat} background={background} />}
    </>
  )
}
