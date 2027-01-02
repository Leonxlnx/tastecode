import { useState, type ReactNode } from 'react'
import type { ChatSummary } from '@yolren/contracts'
import { accountOf, logoFor, nameOf, planName, useAgents, useNow } from '../agents'
import { runningLook } from '../chats'
import { chatFolder } from '../chat/folder'
import { pickerModel } from '../chat/outgoing'
import { withTier } from '../chat/setupTier'
import '../chat/tierResolver'
import { sameSource } from '../engine/core/sources'
import { FolderChip } from '../features/editors/FolderChip'
import { COMMIT_HINT, PULL_REQUEST_HINT } from '../features/commit/hints'
import { useTint, wornBy } from '../features/agentset/tint'
import { useRepo } from '../features/git/where'
import { inFolder, openFileLink } from '../features/links/open'
import { LimitBars } from '../features/usage/LimitBar'
import { InfoAccount } from '../features/accounts/InfoAccount'
import { MemoryIcon } from '../features/memories/MemoryIcon'
import { ContextIcon } from '../features/folders/ContextIcon'
import { contextOf, contextsAround, showContextOf, useFolders } from '../features/folders/folders'
import { showMemoryOf, useHasMemory, useHeldIn } from '../features/memories/memories'
import { useLimitDisplay } from '../features/usage/limitDisplay'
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
import { TaskList } from '../chat/TaskList'
import { ExternalIcon, FailedIcon, RunningIcon, WaitingIcon } from '../icons'
import { effortName, modelById } from '../models'
import { SwapText } from '../pages/SwapText'
import { dayAndTime } from '../when'
import { PERMISSIONS } from '../places'
import { ProviderLogo } from '../ProviderLogo'
import type { PaneProps } from '../RightPanel'
import { GoSign } from '../settings/parts'
import { Fold, FoldEach } from '../Fold'
import { Empty } from './parts'
import { baseName, dirName, shortPath } from '../paths'
import '../styles/chat.css'
import '../styles/features/info.css'

/** As many of the changed files as show by themselves (chat/items.tsx, a turn's own card). */
const FIRST_FILES = 10

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1)

/** A part of the page: what it is about, then its rows. */
function Part({ title, end, children }: { title: string; end?: ReactNode; children: ReactNode }) {
  return (
    <section className="yl-info__group" aria-label={title}>
      <h3 className="yl-info__label">
        {title}
        {end}
      </h3>
      {children}
    </section>
  )
}

function Row({ name, title, children }: { name: string; title?: string; children: ReactNode }) {
  return (
    <div className="yl-info__row" title={title}>
      <span className="yl-info__key">{name}</span>
      <span className="yl-info__value">{children}</span>
    </div>
  )
}

/** How many sentences this chat's agent is told (features/memories), and the way to them. */
function MemoryRow({ project }: { project: string }) {
  const held = useHeldIn(project)
  return (
    <button
      type="button"
      className="yl-info__row yl-info__to yl-hov"
      onClick={() => showMemoryOf(project || undefined)}
    >
      <span className="yl-info__key">
        <MemoryIcon size={14} />
        Memory
      </span>
      <span className="yl-info__value">
        {held === null ? 'Off' : held || 'None yet'}
        <GoSign />
      </span>
    </button>
  )
}

/** What its agent knows about the project and the folders around it, and the way to it. */
function ContextRow({ project }: { project: string }) {
  const now = useFolders()
  const own = contextOf(now, { project })
  const around = contextsAround(now, { project }).map(({ folder }) => folder.name)
  const from = [...(own ? ['Its own'] : []), ...around]
  if (!now.known || !now.available) return null
  return (
    <button
      type="button"
      className="yl-info__row yl-info__to yl-hov"
      onClick={() => showContextOf({ project })}
    >
      <span className="yl-info__key">
        <ContextIcon size={14} />
        Project context
      </span>
      <span className="yl-info__value">
        {from.length === 0
          ? 'None yet'
          : from.length > 2
            ? `From ${from.length} places`
            : from.join(', ')}
        <GoSign />
      </span>
    </button>
  )
}

/** What the chat is at; at rest, since when. */
function State({
  chat,
  doing,
  now,
}: {
  chat: ChatSummary
  doing: string | undefined
  now: number
}) {
  if (chat.state === 'idle')
    return (
      <span>
        {chat.updated ? `Last active ${dayAndTime(chat.updated, now)}` : 'Nothing running'}
      </span>
    )
  if (chat.state === 'running')
    return (
      <>
        <RunningIcon {...runningLook(chat.id)} />
        <SwapText text={doing || 'Working'} />
      </>
    )
  if (chat.state === 'waiting')
    return (
      <>
        <WaitingIcon />
        <span>Waiting for you</span>
      </>
    )
  return (
    <>
      <FailedIcon />
      <span>Stopped on an error</span>
    </>
  )
}

/** Lines that came and went, in the colours of a diff. */
function Lines({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="yl-th__counts">
      {added > 0 && <span className="yl-plus">+{added.toLocaleString('en-US')}</span>}
      {removed > 0 && <span className="yl-minus">−{removed.toLocaleString('en-US')}</span>}
    </span>
  )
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
  const tint = useTint()
  const [all, setAll] = useState<string | null>(null)
  const memory = useHasMemory()
  const folder = chat ? chatFolder(chat) : null
  // A folder git doesn't know has nothing to commit to: the two ways are left out there.
  const repo = useRepo(info?.files.length ? folder : null, 0)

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
  // It goes to another agent with the next message: then its account is none of that one's.
  const leaving = !sameSource(info.setup.agent, chat.agent)
  const account =
    agent && accountOf(agent, (leaving ? info.nextAccount : info.account) ?? agent.active)
  const plan = account && planName(account.plan)
  // A chat that names no model runs on its agent's default.
  const model = modelNow(agents, info.setup, info.model)
  const key = pickerModel(info.setup.agent, info.setup.model)
  const mode = PERMISSIONS.find((one) => one.id === info.setup.mode)
  const effort = info.setup.effort && effortName(info.setup.effort)
  const full = info.context ? Math.round((info.context.used / info.context.max) * 100) : 0
  const busy = chat.state === 'running' || chat.state === 'waiting'
  const say = (text: string) => sendMessage(chat.id, [{ text }], withTier(info.setup))
  const added = info.files.reduce((sum, file) => sum + file.added, 0)
  const removed = info.files.reduce((sum, file) => sum + file.removed, 0)
  const tokens = usedTokens(info.tokens)
  const files = all === chat.id ? info.files : info.files.slice(0, FIRST_FILES)
  const done = info.tasks.filter((task) => task.state === 'done').length

  return (
    <div className="yl-pane__body">
      <div className="yl-info" key={chat.id} data-tint={wornBy(key ?? undefined, tint)}>
        <header className="yl-info__head">
          <h2 className="yl-info__title">{chat.title}</h2>
          <p className="yl-info__state">
            <State chat={chat} doing={info.doing} now={now} />
          </p>
        </header>

        <Part title="Runs on">
          <Row name="Agent">
            {agent && <ProviderLogo src={logoFor(agent)} />}
            {agent?.name ?? info.setup.agent}
          </Row>
          {agent && account && (
            <Row name="Account">
              <InfoAccount
                chat={chat.id}
                agent={agent}
                info={info}
                working={busy}
                on={leaving ? chat.agent : undefined}
              />
            </Row>
          )}
          {plan && <Row name="Plan">{plan}</Row>}
          <Row name="Model">{model || 'Its default'}</Row>
          {effort && <Row name="Effort">{effort}</Row>}
          <Row name="Mode">{mode?.label ?? info.setup.mode}</Row>
          {memory && <MemoryRow project={chat.cwd} />}
          {chat.cwd && <ContextRow project={chat.cwd} />}
        </Part>

        <Part title="Where">
          {folder ? (
            <div className="yl-info__row">
              <span className="yl-info__key">Folder</span>
              <span className="yl-info__value">
                <FolderChip name={baseName(folder)} folder={folder} />
              </span>
            </div>
          ) : (
            <Row name="Folder">None</Row>
          )}
          {folder && (
            <Row name="In" title={folder}>
              <span className="yl-info__path">{shortPath(dirName(folder))}</span>
            </Row>
          )}
          {chat.branch && <Row name="Branch">{chat.branch}</Row>}
          {chat.checkout && <Row name="Copy">Its own, apart from your folder</Row>}
          {info.pr && (
            <Row name="Pull request">
              <button className="yl-info__link" onClick={() => openLink(info.pr!.url)}>
                #{info.pr.number} <ExternalIcon size={12} />
              </button>
            </Row>
          )}
        </Part>

        <Fold>
          {info.context && (
            <Part title="Context">
              <span
                className="yl-limit__track yl-info__bar"
                role="progressbar"
                aria-label="Context"
                aria-valuenow={full}
                aria-valuemin={0}
                aria-valuemax={100}
                data-high={full >= 80 ? '' : undefined}
              >
                <span className="yl-limit__fill" style={{ width: `${Math.min(100, full)}%` }} />
              </span>
              <Row name={`${full}% full`}>
                {count(info.context.used)} of {count(info.context.max)} tokens
              </Row>
            </Part>
          )}
        </Fold>

        <Fold>
          {agent && account && account.limits.length > 0 && (
            <Part title="Your plan">
              <div className="yl-info__limits">
                <LimitBars
                  name={nameOf(agent, account)}
                  limits={account.limits}
                  display={display}
                  now={now}
                />
              </div>
            </Part>
          )}
        </Fold>

        <Part title="Used">
          <Row name="Started">{capital(dayAndTime(chat.created, now))}</Row>
          <Row name="Turns">{info.turns}</Row>
          <Row name="Worked">{info.worked ? took(info.worked) : '—'}</Row>
          <Row name="Tokens in">{tokens.in}</Row>
          {info.tokens.cached > 0 && <Row name="Of those, cached">{count(info.tokens.cached)}</Row>}
          <Row name="Tokens out">{tokens.out}</Row>
          {info.cost > 0 && (
            <Row
              name="At API prices"
              title="What the agent says this would cost billed by use. A plan pays nothing extra for it."
            >
              ${info.cost.toFixed(info.cost < 1 ? 3 : 2)}
            </Row>
          )}
        </Part>

        <Fold>
          {info.tasks.length > 0 && (
            <Part
              title="Tasks"
              end={
                <span className="yl-info__count">
                  {done} of {info.tasks.length} done
                </span>
              }
            >
              <TaskList key={chat.id} tasks={info.tasks} busy={busy} />
            </Part>
          )}
        </Fold>

        <Part
          title="Files changed"
          end={
            info.files.length > 0 && (
              <>
                <span className="yl-info__count">{info.files.length.toLocaleString('en-US')}</span>
                <Lines added={added} removed={removed} />
              </>
            )
          }
        >
          {info.files.length === 0 && <p className="yl-info__none">None yet</p>}
          <FoldEach items={files} keyOf={(file) => file.path}>
            {(file) => {
              const named = inFolder(folder, file.path)
              return (
                <button
                  className="yl-info__file yl-hov"
                  title={file.path}
                  disabled={!named}
                  onClick={(e) => named && openFileLink(named, e)}
                >
                  <span className="yl-files__name">{baseName(file.path)}</span>
                  <span className="yl-files__dir">{dirName(named?.path ?? file.path)}</span>
                  {file.created && <span className="yl-files__new">New</span>}
                  <span className="yl-thread__gap" />
                  <Lines added={file.added} removed={file.removed} />
                </button>
              )
            }}
          </FoldEach>
          {info.files.length > FIRST_FILES && (
            <button
              className="yl-info__more"
              onClick={() => setAll(all === chat.id ? null : chat.id)}
            >
              {all === chat.id
                ? 'Show fewer'
                : `Show all ${info.files.length.toLocaleString('en-US')} files`}
            </button>
          )}
          <Fold>
            {info.files.length > 0 && (
              <div className="yl-info__actions">
                <button className="yl-button yl-hov" onClick={() => open?.('changes')}>
                  Review changes
                </button>
                {(!repo || repo.repo || repo.failed) && (
                  <>
                    <button
                      className="yl-button yl-hov"
                      title={COMMIT_HINT}
                      disabled={busy}
                      onClick={() => say(COMMIT)}
                    >
                      Commit
                    </button>
                    {!info.pr && (
                      <button
                        className="yl-button yl-button--ink"
                        title={PULL_REQUEST_HINT}
                        disabled={busy}
                        onClick={() => say(PULL_REQUEST)}
                      >
                        Create PR
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </Fold>
        </Part>
      </div>
    </div>
  )
}
