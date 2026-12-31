/**
 * Having another agent check what a turn changed (the engine's `chat.check`): beside a turn's
 * Copy and Fork, a menu of the agents that can be held to looking at the changes, and under
 * the turn what each found, as the designer's files card, with the files it changed all the
 * same. It runs beside the chat with a Stop of its own, and the chat's agent hears of it only
 * through Send to the agent.
 *
 * Which agents are offered comes from what each declares: it asks before it writes (Ask
 * first), or it can plan. Styles: styles/features/check.css.
 */
import { useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import type { Agent, ChatCheck, ChatItem } from '@yolren/contracts'
import { logoFor, useAgents, useAgentsSay, type Agents } from '../agents'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import { sameSource } from '../engine/core/sources'
import { Clock } from '../features/subagents/parts'
import { QUEUED } from '../features/work/words'
import { host, request } from '../host'
import { FailedIcon, ReviewIcon, RunningIcon, WaitingIcon } from '../icons'
import { agentOf, usable } from '../models'
import { ProviderLogo } from '../ProviderLogo'
import { Act } from './items'
import { Markdown } from './Markdown'
import { took } from './store'
import '../styles/features/check.css'

// Holds what the host said outside React: a hot update would start it over empty.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

type Ended = Extract<ChatItem, { kind: 'turn' }>

/** Whether an agent can be held to looking: it asks before it writes, or it can plan. */
const onlyLooks = (agent: Agent | undefined) =>
  !!agent && (!agent.modes || agent.modes.includes('ask') || agent.can?.plan === true)

/** The agents that can check changes now, another than the chat's own first. */
export function checkers({ agents, known }: Agents, own: string | undefined) {
  const able = usable(agents, known).filter((one) => onlyLooks(agentOf(one.id)))
  const mine = (id: string) => own !== undefined && sameSource(id, own)
  return [...able.filter((one) => !mine(one.id)), ...able.filter((one) => mine(one.id))]
}

/** Why a check of a turn could not start, until the next try. */
const problems = new Map<string, string>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function say(turn: string, problem: string | undefined) {
  if (problems.get(turn) === problem) return
  if (problem) problems.set(turn, problem)
  else problems.delete(turn)
  for (const listener of listeners) listener()
}

async function check(
  chat: string,
  turn: string,
  agent: string,
  model?: string,
  effort?: string,
): Promise<void> {
  say(turn, undefined)
  const answer = await request(
    (id) => ({
      type: 'chat.check',
      id,
      chat,
      turn,
      agent,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    }),
    'chat.checkStarted',
  )
  if (!answer.ok) say(turn, answer.error || 'No reason was given.')
}

/** On a turn's line: a menu of who checks its changes. */
export function CheckAct({
  chat,
  turn,
  own,
  hints,
}: {
  chat: string
  turn: Ended
  /** The chat's own agent. */
  own: string | undefined
  hints: boolean
}) {
  const [open, setOpen] = useState<{ fromKeys: boolean } | null>(null)
  // The menu, and the agents' list it reads, come with its first opening.
  const [met, setMet] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const any = useAgentsSay((agents) => checkers(agents, own).length > 0)
  if (!any) return null
  return (
    <>
      <Act
        label="Have the changes checked"
        hints={hints && !open}
        menu={{ anchor: button, open: open !== null }}
        onClick={(e) => {
          setMet(true)
          setOpen(open ? null : { fromKeys: e.detail === 0 })
        }}
      >
        <ReviewIcon size={14} />
      </Act>
      {met && (
        <CheckMenu
          open={open}
          anchor={button}
          own={own}
          onPick={(agent, model, effort) => void check(chat, turn.id, agent, model, effort)}
          onClose={(returnFocus) => {
            setOpen(null)
            if (returnFocus) button.current?.focus()
          }}
        />
      )}
    </>
  )
}

function CheckMenu({
  open,
  anchor,
  own,
  onPick,
  onClose,
}: {
  open: { fromKeys: boolean } | null
  anchor: RefObject<HTMLButtonElement | null>
  own: string | undefined
  onPick: (agent: string, model: string, effort: string | undefined) => void
  onClose: (returnFocus: boolean) => void
}) {
  const offered = checkers(useAgents(), own).map((agent) => ({
    agent,
    model: agent.models.find((one) => one.default) ?? agent.models[0]!,
  }))
  const choices: Choice[] = offered.map(({ agent, model }) => ({
    id: agent.id,
    label: agent.name,
    detail: model.name,
    icon: <ProviderLogo src={agent.logo} />,
  }))
  return (
    <ChoiceMenu
      open={open !== null}
      fromKeys={open?.fromKeys ?? false}
      anchor={anchor}
      label="Who checks the changes"
      heading="Check with"
      width={232}
      choices={choices}
      value=""
      twoLine
      onPick={(id) => {
        onClose(false)
        const picked = offered.find((one) => one.agent.id === id)
        if (picked) onPick(id, picked.model.model, picked.model.effort)
      }}
      onClose={onClose}
    />
  )
}

/** A check that found nothing says exactly this (the server asks it to). */
const CLEAN = /^\W*no problems found\W*$/i

/** What the chat's agent is sent of a check. */
export const findings = (name: string, report: string) =>
  `${name} checked your changes and found this. Look into each point and fix the ones that hold.\n\n${report}`

/** The files a check changed, where nothing kept its agent from it: the first few by name. */
const changedLine = (files: string[]) =>
  `It also changed ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}.`

/** Each agent's newest check of the turn: asked again, the earlier answer is out of date. */
const newest = (checks: ChatCheck[]) =>
  checks.filter((one, i) => !checks.slice(i + 1).some((later) => later.agent === one.agent))

/** Under a turn's line: what each agent asked to check its changes found, or is doing. */
export function CheckCards({
  chat,
  turn,
  busy,
  onSay,
}: {
  chat: string
  turn: Ended
  busy: boolean
  onSay: (text: string) => void
}) {
  const problem = useSyncExternalStore(subscribe, () => problems.get(turn.id))
  return (
    <>
      {newest(turn.checks ?? []).map((one) => (
        <CheckCard
          key={one.id}
          check={one}
          busy={busy}
          onSay={onSay}
          onStop={() => host.send({ type: 'chat.stopCheck', chat, check: one.id })}
          onAgain={() => void check(chat, turn.id, one.agent, one.model)}
        />
      ))}
      {problem && (
        <p className="yl-turn f-check-problem" role="alert">
          The check could not start: {problem}
        </p>
      )}
    </>
  )
}

function CheckCard({
  check: { agent: id, model, state, queued, at, ms, report = '', changed },
  busy,
  onSay,
  onStop,
  onAgain,
}: {
  check: ChatCheck
  busy: boolean
  onSay: (text: string) => void
  onStop: () => void
  onAgain: () => void
}) {
  const agent = useAgents().agents.find((one) => sameSource(one.id, id))
  const [sent, setSent] = useState(false)
  const name = agent?.name ?? id
  const clean = state === 'done' && CLEAN.test(report)
  const found = state === 'done' && !clean && report !== ''
  const title =
    state === 'running'
      ? `${name} ${queued ? 'will check' : 'is checking'} the changes`
      : state === 'stopped'
        ? `${name} was stopped checking the changes`
        : clean
          ? `${name} found no problems`
          : found
            ? `${name} checked the changes`
            : `${name} could not finish the check`
  const facts = [
    agent?.models?.find((one) => one.id === model)?.name ?? model,
    state !== 'running' && ms !== undefined && ms >= 1000 ? took(ms) : '',
  ].filter(Boolean)
  const failed = state === 'failed' || (state === 'done' && !report)
  return (
    <section className="yl-files f-check" aria-label="Check">
      <div className="yl-files__card">
        <div className="yl-files__head" role="status">
          {state === 'running' ? (
            queued ? (
              <WaitingIcon />
            ) : (
              <RunningIcon kind="chase" />
            )
          ) : failed ? (
            <FailedIcon />
          ) : (
            <ProviderLogo src={logoFor(agent)} />
          )}
          <span className="yl-files__title">{title}</span>
          <span className="f-check__facts">
            {facts.join(' · ')}
            {state === 'running' && (
              <>
                {facts.length > 0 && ' · '}
                {queued ? QUEUED : <Clock since={at} />}
              </>
            )}
          </span>
        </div>
        {found && (
          <div className="f-check__report">
            <Markdown text={report} />
          </div>
        )}
        {failed && <p className="f-check__report f-check__why">{report || 'It gave no answer.'}</p>}
        {changed && <p className="f-check__report f-check__why">{changedLine(changed)}</p>}
      </div>
      {(state === 'running' || found || failed) && (
        <div className="yl-files__tray">
          {state === 'running' ? (
            <button className="yl-set__btn" onClick={onStop}>
              Stop
            </button>
          ) : failed ? (
            <button className="yl-set__btn" disabled={busy} onClick={onAgain}>
              Check again
            </button>
          ) : (
            <button
              className="yl-set__btn"
              data-ink=""
              disabled={busy || sent}
              onClick={() => {
                setSent(true)
                onSay(findings(name, report))
              }}
            >
              {sent ? 'Sent to the agent' : 'Send to the agent'}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
