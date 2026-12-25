import type { ReactNode } from 'react'
import type { ChatSummary } from '@yolren/contracts'
import { accountOf, nameOf, resets, tightest, useAgents, useNow } from '../agents'
import { runningLook } from '../chats'
import { pickerModel } from '../chat/outgoing'
import { withTier } from '../chat/setupTier'
import '../chat/tierResolver'
import { sameSource } from '../engine/core/sources'
import { COMMIT_HINT, PULL_REQUEST_HINT } from '../features/commit/hints'
import { useRepo } from '../features/git/where'
import { inFolder, openFileLink } from '../features/links/open'
import { showLimit, useLimitDisplay } from '../features/usage/limitDisplay'
import {
  COMMIT,
  count,
  openLink,
  PULL_REQUEST,
  sendMessage,
  took,
  useChatInfo,
  useCurrentChat,
  useSummary,
} from '../chat/store'
import {
  ExternalIcon,
  FailedIcon,
  RunningIcon,
  TaskDoneIcon,
  TaskOpenIcon,
  WaitingIcon,
} from '../icons'
import { effortName, modelById } from '../models'
import { PERMISSIONS } from '../places'
import type { PaneProps } from '../RightPanel'
import { Fold } from '../Fold'
import { Empty } from './parts'
import { baseName, dirName, shortPath } from '../paths'
import '../styles/chat.css'

const EFFORTS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
}

const short = shortPath

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="yl-info__row">
      <span className="yl-info__key">{name}</span>
      <span className="yl-info__value">{children}</span>
    </div>
  )
}

function State({ chat, doing }: { chat: ChatSummary; doing: string | undefined }) {
  if (chat.state === 'running')
    return (
      <>
        <RunningIcon {...runningLook(chat.id)} />
        {doing || 'Working'}
      </>
    )
  if (chat.state === 'waiting')
    return (
      <>
        <WaitingIcon />
        Waiting for you
      </>
    )
  if (chat.state === 'failed')
    return (
      <>
        <FailedIcon />
        Stopped on an error
      </>
    )
  return <>Nothing running</>
}

/**
 * The chat's tokens as Used shows them. No count yet (a stopped or steered turn reports its cost
 * without one, D3 of the first real-agent run): a dash, as for Worked, not a 0 beside a cost.
 */
export function usedTokens(tokens: { in: number; out: number; cached: number }): {
  in: string
  out: string
} {
  if (tokens.in + tokens.cached + tokens.out === 0) return { in: '—', out: '—' }
  return { in: count(tokens.in + tokens.cached), out: count(tokens.out) }
}

/**
 * The model Chat info names: the chat's own pick, else the model the agent says it runs on
 * (`info.model`, while a turn runs), else the agent's default.
 */
export function modelShown(
  setup: { agent: string; model: string },
  reported: string | undefined,
  pick: (agent: string, model: string) => string | null = pickerModel,
  name: (key: string) => string = (key) => modelById(key).name,
): string {
  const picked = setup.model ? pick(setup.agent, setup.model) : null
  if (picked) return name(picked)
  // The agent names its model by its id: by the name its list gives it, as at rest.
  const said = reported ? pick(setup.agent, reported) : null
  if (said) return name(said)
  if (reported !== undefined) return reported
  if (setup.model) return setup.model
  const fallback = pick(setup.agent, '')
  return fallback ? name(fallback) : ''
}

/** The name as the agents stand now. They are an argument so that it is read again when their
    list comes in: the compiler keeps a call's result for as long as its arguments. */
const modelNow = (_agents: unknown, setup: { agent: string; model: string }, said?: string) =>
  modelShown(setup, said)

export function InfoPane({ open }: PaneProps) {
  const id = useCurrentChat()
  const chat = useSummary(id)
  const info = useChatInfo(id)
  const { agents } = useAgents()
  const display = useLimitDisplay()
  const now = useNow()
  // A folder git doesn't know has nothing to commit to: the two ways are left out there.
  const repo = useRepo(info?.files.length ? (chat?.cwd ?? null) : null, 0)
  const git = !repo || repo.repo || !!repo.failed

  if (!chat || !info) {
    return (
      <div className="yl-pane__body">
        <Empty
          title="No chat open"
          detail="Open a chat, or start one, to see what it runs on, what it has used and the files it changed."
        />
      </div>
    )
  }

  const agent = agents.find(
    (one) => one.id === info.setup.agent || sameSource(one.id, info.setup.agent),
  )
  const account = agent && accountOf(agent, info.account ?? agent.active)
  const limit = account && tightest(account)
  // A chat that names no model runs on its agent's default.
  const model = modelNow(agents, info.setup, info.model)
  const mode = PERMISSIONS.find((one) => one.id === info.setup.mode)
  const full = info.context ? Math.round((info.context.used / info.context.max) * 100) : 0
  const busy = chat.state === 'running' || chat.state === 'waiting'
  const say = (text: string) => sendMessage(chat.id, [{ text }], withTier(info.setup))
  const added = info.files.reduce((sum, file) => sum + file.added, 0)
  const removed = info.files.reduce((sum, file) => sum + file.removed, 0)
  const tokens = usedTokens(info.tokens)

  return (
    <div className="yl-pane__body">
      <div className="yl-info" key={chat.id}>
        <div>
          <h2 className="yl-info__title">{chat.title}</h2>
          <p className="yl-info__state">
            <State chat={chat} doing={info.doing} />
          </p>
        </div>

        <section className="yl-info__group" aria-label="What runs it">
          <h3 className="yl-info__label">Runs on</h3>
          <Row name="Agent">{agent?.name ?? info.setup.agent}</Row>
          {agent && account && <Row name="Account">{nameOf(agent, account)}</Row>}
          {limit && (
            <Row name={limit.label}>
              {showLimit(limit, display).text}
              {limit.resetsAt ? ` · ${resets(limit.resetsAt, now, true).replace(/^R/, 'r')}` : ''}
            </Row>
          )}
          <Row name="Model">{model}</Row>
          <Row name="Effort">{EFFORTS[info.setup.effort] ?? effortName(info.setup.effort)}</Row>
          <Row name="Mode">{mode?.label ?? info.setup.mode}</Row>
        </section>

        <section className="yl-info__group" aria-label="Where it runs">
          <h3 className="yl-info__label">Where</h3>
          <Row name="Folder">
            {chat.cwd ? <span title={chat.cwd}>{short(chat.cwd)}</span> : 'No folder'}
          </Row>
          {chat.branch && <Row name="Branch">{chat.branch}</Row>}
          {info.pr && (
            <Row name="Pull request">
              <button className="yl-md__link" onClick={() => openLink(info.pr!.url)}>
                #{info.pr.number} <ExternalIcon size={12} />
              </button>
            </Row>
          )}
        </section>

        <Fold>
          {info.context && (
            <section className="yl-info__group" aria-label="Context">
              <h3 className="yl-info__label">Context</h3>
              <div className="yl-info__bar" data-high={full >= 80 || undefined}>
                <div className="yl-info__fill" style={{ scale: `${Math.min(1, full / 100)} 1` }} />
              </div>
              <Row name={`${full}% full`}>
                {count(info.context.used)} of {count(info.context.max)} tokens
              </Row>
            </section>
          )}
        </Fold>

        <section className="yl-info__group" aria-label="What it has used">
          <h3 className="yl-info__label">Used</h3>
          <Row name="Turns">{info.turns}</Row>
          <Row name="Worked">{info.worked ? took(info.worked) : '—'}</Row>
          <Row name="Tokens in">{tokens.in}</Row>
          <Row name="Tokens out">{tokens.out}</Row>
          {info.cost > 0 && (
            <Row name="At API prices">
              <span title="What the agent says this would cost billed by use. A plan pays nothing extra for it.">
                ${info.cost.toFixed(info.cost < 1 ? 3 : 2)}
              </span>
            </Row>
          )}
        </section>

        <Fold>
          {info.tasks.length > 0 && (
            <section className="yl-info__group" aria-label="Tasks">
              <h3 className="yl-info__label">
                Tasks · {info.tasks.filter((task) => task.state === 'done').length} of{' '}
                {info.tasks.length}
              </h3>
              <ol className="yl-plan__list">
                {info.tasks.map((task, i) => (
                  <li key={i} className="yl-plan__task" data-state={task.state}>
                    <span className="yl-plan__mark">
                      {task.state === 'done' ? (
                        <TaskDoneIcon />
                      ) : task.state === 'running' && busy ? (
                        <RunningIcon kind="chase" />
                      ) : (
                        <TaskOpenIcon />
                      )}
                    </span>
                    <span className="yl-plan__text">{task.text}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </Fold>

        <section className="yl-info__group" aria-label="Files changed">
          <h3 className="yl-info__label">
            {info.files.length === 0
              ? 'Files changed'
              : `${info.files.length} ${info.files.length === 1 ? 'file' : 'files'} changed`}
            {info.files.length > 0 && (
              <span className="yl-th__counts" style={{ marginLeft: 8 }}>
                {added > 0 && <span className="yl-plus">+{added.toLocaleString('en-US')}</span>}
                {removed > 0 && (
                  <span className="yl-minus">−{removed.toLocaleString('en-US')}</span>
                )}
              </span>
            )}
          </h3>
          {info.files.length === 0 ? (
            <p className="yl-info__state" style={{ margin: 0 }}>
              None yet
            </p>
          ) : (
            <>
              {info.files.map((file) => {
                const named = inFolder(chat.checkout || chat.cwd, file.path)
                return (
                  <button
                    key={file.path}
                    className="yl-info__file yl-hov"
                    title={file.path}
                    disabled={!named}
                    onClick={(e) => named && openFileLink(named, e)}
                  >
                    <span className="yl-files__name">{baseName(file.path)}</span>
                    <span className="yl-files__dir">{dirName(named?.path ?? file.path)}</span>
                    {file.created && <span className="yl-files__new">New</span>}
                    <span className="yl-thread__gap" />
                    <span className="yl-th__counts">
                      {file.added > 0 && (
                        <span className="yl-plus">+{file.added.toLocaleString('en-US')}</span>
                      )}
                      {file.removed > 0 && (
                        <span className="yl-minus">−{file.removed.toLocaleString('en-US')}</span>
                      )}
                    </span>
                  </button>
                )
              })}
              <div className="yl-info__actions">
                <button className="yl-button" onClick={() => open?.('changes')}>
                  Review changes
                </button>
                {git && (
                  <button
                    className="yl-button"
                    title={COMMIT_HINT}
                    disabled={busy}
                    onClick={() => say(COMMIT)}
                  >
                    Commit
                  </button>
                )}
                {git && !info.pr && (
                  <button
                    className="yl-button yl-button--ink"
                    title={PULL_REQUEST_HINT}
                    disabled={busy}
                    onClick={() => say(PULL_REQUEST)}
                  >
                    Create PR
                  </button>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
