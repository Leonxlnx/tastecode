/**
 * Settings › Connections: every agent's MCP servers as TasteCode's server keeps them, the
 * page's only list. Built from the page's own parts (a sheet: a white card on a grey tray;
 * rows that open downwards; a form that unfolds in the tray).
 *
 * One agent at a time, picked from the chip in the heading (Skills shows the same one): the
 * servers added here for its chats in this project, and the ones it loads from its own
 * settings, each tagged with where it comes from. What a row offers follows what the agent
 * says it can do: sign in on the server's page in the browser (again, or out), reconnect,
 * turn one of the agent's own off here or back on, remove. Answered by the engine's `mcp`
 * service (engine/mcp/service.ts), as the classic client's Settings › MCP servers did.
 */
import { Fold, FoldEach } from '../Fold'
import { Acts } from './Acts'
import { useEffect, useRef, useState } from 'react'
import type { AgentMcpAction, AgentMcpServer, AgentMcpState } from '@yolren/contracts'
import { AgentPicker } from '../features/mcp/AgentPicker'
import { SharedWith, useToolsOf } from '../features/mcp/ToolsOf'
import { fromText, removeText, setText } from '../features/mcp/origin'
import {
  addServer,
  type McpDone,
  keepAgent,
  keptAgent,
  openPage,
  refreshMcp,
  serverDo,
  unwatchMcp,
  useAgentMcp,
  watchMcp,
} from '../features/mcp/store'
import { connectionMark } from '../brands'
import { host } from '../host'
import { PRODUCT_NAME } from '../product'
import { ProviderLogo } from '../ProviderLogo'
import { FailedIcon, PlusIcon, RefreshIcon, RunningIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { Field, PageTop } from '../Settings'
import { Nothing, useInSight } from './parts'
import { Tip } from '../Tip'
import { useEscapeCloses } from './escape'
import { whenCut } from './cut'
import { Looking } from './Looking'
import '../styles/features/mcp.css'
import { possessive } from '../possessive'

const NONE: AgentMcpServer[] = []

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

/** Where it answers; nothing for one that runs on this computer. */
const addressOf = (server: AgentMcpServer) => (server.kind === 'http' ? server.detail : undefined)

function stateOf(server: AgentMcpServer, waiting: boolean): { text: string; high?: boolean } {
  if (waiting) return { text: 'Waiting for your browser' }
  if (!server.on) return { text: 'Off' }
  if (server.state === 'failed') return { text: 'Failed', high: true }
  if (server.auth === 'needed') return { text: server.can.signIn ? '' : 'Not signed in' }
  if (server.state === 'starting') return { text: 'Connecting' }
  if (server.tools.length) return { text: plural(server.tools.length, 'tool') }
  if (server.state === 'ready') return { text: 'Connected' }
  if (server.state === 'stopped') return { text: 'Starts with a chat' }
  return { text: '' }
}

/** When chats get a change: running ones once they finish, or the next ones. With `gone` the
    change takes the server away (removed, or off here), so they go without it. */
export const applies = (when: 'running' | 'new' | undefined, gone = false) =>
  gone
    ? when === 'running'
      ? 'Running chats stop using it once they finish what they’re on.'
      : 'New and resumed chats go without it.'
    : when === 'running'
      ? 'Running chats pick it up once they finish what they’re on.'
      : 'New and resumed chats get it.'

function ServerRow({
  server,
  state,
  agentName,
  onDone,
}: {
  server: AgentMcpServer
  state: AgentMcpState
  agentName: string
  onDone: (text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [again, setAgain] = useState(false)
  const [busy, setBusy] = useState<AgentMcpAction | null>(null)
  const [error, setError] = useState('')
  const [said, setSaid] = useState('')
  useEscapeCloses(removing, () => setRemoving(false))
  useEscapeCloses(again, () => setAgain(false))
  const signIn = state.signIn?.server === server.id ? state.signIn : undefined
  const waiting = signIn?.state === 'waiting'
  const end = stateOf(server, waiting)
  const ours = server.from === 'tastecode'

  const run = async (action: AgentMcpAction, after?: (done: McpDone) => string) => {
    setBusy(action)
    setError('')
    setSaid('')
    const done = await serverDo(state.agent, state.cwd, server.id, action)
    setBusy(null)
    setRemoving(false)
    setAgain(false)
    if (!done.ok) {
      setError(done.error ?? 'That didn’t work.')
      setOpen(true)
      return
    }
    if (done.url) openPage(done.url)
    const text = after?.(done) ?? ''
    if (action === 'remove' || action === 'turnOff' || action === 'turnOn') onDone(text)
    else setSaid(text)
  }

  const act = (label: string, action: AgentMcpAction, after?: (done: McpDone) => string) => (
    <button
      className="yl-set__btn"
      disabled={busy !== null || waiting}
      onClick={() => void run(action, after)}
    >
      {busy === action && <RunningIcon kind="chase" />}
      {label}
    </button>
  )

  return (
    <div className="yl-set__account" data-open={open || undefined} data-flip={server.id}>
      <div className="yl-set__line">
        <button
          className="yl-set__row"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setRemoving(false)
            setAgain(false)
          }}
        >
          <span
            className="yl-set__icon yl-set__status f-mcp-mark"
            data-off={!server.on || undefined}
          >
            {server.on && server.state === 'failed' ? (
              <FailedIcon />
            ) : waiting || (server.on && server.state === 'starting') ? (
              <RunningIcon kind="chase" />
            ) : (
              <ProviderLogo
                src={connectionMark({ name: server.name, address: addressOf(server) })}
              />
            )}
          </span>
          <span className="yl-set__name" {...whenCut(server.name)}>
            {server.name}
          </span>
          {server.detail && (
            <span className="yl-set__plan f-mcp-at" {...whenCut(server.detail)}>
              {server.detail}
            </span>
          )}
          <span className="yl-set__state" data-high={end.high || undefined}>
            {end.text}
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
        {waiting ? (
          // Always, also for an agent that cannot cancel on its side: without this a sign-in
          // left in the browser kept the row waiting with every button off. Cancel stops the
          // waiting here (and asks the agent to stop where it can).
          <button className="yl-set__btn" onClick={() => void run('cancelSignIn')}>
            Cancel
          </button>
        ) : (
          server.auth === 'needed' &&
          server.can.signIn && (
            <button
              className="yl-set__btn"
              disabled={busy !== null || state.signIn?.state === 'waiting'}
              onClick={() => void run('signIn')}
            >
              {busy === 'signIn' && <RunningIcon kind="chase" />}
              Sign in
            </button>
          )
        )}
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <Fold>
              {server.error && <p className="yl-set__note yl-set__note--error">{server.error}</p>}
            </Fold>
            <Fold>
              {signIn?.state === 'failed' && (
                <p className="yl-set__note yl-set__note--error">
                  The sign-in didn’t finish{signIn.error ? `: ${signIn.error}` : '.'}
                </p>
              )}
            </Fold>
            <Fold>{signIn?.state === 'done' && <p className="yl-set__note">Signed in.</p>}</Fold>
            <Fold>
              {waiting && (
                <p className="yl-set__note">
                  Its page opened in your browser. Sign in there, then come back.
                </p>
              )}
            </Fold>
            {server.signInElsewhere && (
              <p className="yl-set__note">
                It needs you to sign in, in {agentName} itself: {PRODUCT_NAME} can’t start this one.
              </p>
            )}
            {server.description && <p className="yl-set__note">{server.description}</p>}
            <p className="yl-set__note">
              {[
                server.kind === 'stdio'
                  ? `Runs ${server.detail ?? 'a command'} on this computer.`
                  : server.detail
                    ? `Calls ${server.detail}.`
                    : !ours && setText(server.origin),
                ours
                  ? `Added in ${PRODUCT_NAME} for ${agentName}, in this project only.`
                  : fromText(server.origin, agentName),
              ]
                .filter(Boolean)
                .join(' ')}
            </p>
            {open && server.tools.length > 0 && (
              <ul className="f-mcp-tools" aria-label={`${possessive(server.name)} tools`}>
                {server.tools.map((tool) => (
                  <li key={tool.name} className="f-mcp-tool">
                    <span className="f-mcp-tool__name">{tool.name}</span>
                    {tool.description && (
                      <span className="f-mcp-tool__about">{tool.description}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {(server.resources > 0 || server.templates > 0) && (
              <p className="yl-set__note">
                {[
                  server.resources > 0 && plural(server.resources, 'resource'),
                  server.templates > 0 && plural(server.templates, 'resource template'),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
            <Fold>{error && <p className="yl-set__note yl-set__note--error">{error}</p>}</Fold>
            <Fold>{said && <p className="yl-set__note">{said}</p>}</Fold>
            {removing ? (
              <Acts at="asks">
                <span>
                  {ours
                    ? `Remove ${server.name} from this project?`
                    : removeText(server.origin, server.name, agentName)}
                </span>
                <button
                  className="yl-set__btn"
                  disabled={busy !== null}
                  onClick={() => setRemoving(false)}
                >
                  Cancel
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  disabled={busy !== null}
                  onClick={() =>
                    void run(
                      'remove',
                      (done) => `Removed ${server.name}. ${applies(done.applies, true)}`,
                    )
                  }
                >
                  {busy === 'remove' && <RunningIcon kind="chase" />}
                  Remove
                </button>
              </Acts>
            ) : again && !waiting ? (
              <Acts at="again">
                <span>
                  Sign in to {server.name} again? The sign-in it has now may end, also if you
                  cancel.
                </span>
                <button
                  className="yl-set__btn"
                  disabled={busy !== null}
                  onClick={() => setAgain(false)}
                >
                  Keep it
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  disabled={busy !== null}
                  onClick={() => void run('signIn')}
                >
                  {busy === 'signIn' && <RunningIcon />}
                  Sign in again
                </button>
              </Acts>
            ) : (
              Object.keys(server.can).length > 0 && (
                <Acts at="acts">
                  {server.can.signIn && server.auth !== 'needed' && !waiting && (
                    <button
                      className="yl-set__btn"
                      disabled={busy !== null}
                      onClick={() => setAgain(true)}
                    >
                      Sign in again
                    </button>
                  )}
                  {server.can.reconnect && act('Reconnect', 'reconnect', () => 'Reconnected.')}
                  {server.can.signOut && act('Sign out', 'signOut', () => 'Signed out.')}
                  {server.can.turnOff &&
                    act(
                      'Turn off here',
                      'turnOff',
                      (done) =>
                        `${server.name} is off in this project. ${applies(done.applies, true)}`,
                    )}
                  {server.can.turnOn &&
                    act(
                      'Turn on here',
                      'turnOn',
                      (done) =>
                        `${server.name} is on in this project again. ${applies(done.applies)}`,
                    )}
                  {server.can.remove && (
                    <button
                      className="yl-set__btn"
                      disabled={busy !== null || waiting}
                      onClick={() => setRemoving(true)}
                    >
                      Remove
                    </button>
                  )}
                </Acts>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

/** A form in the tray that unfolds under its row: one field and a verb, or the add form. */
function AddServer({
  state,
  agentName,
  project,
  onDone,
}: {
  state: AgentMcpState
  agentName: string
  project: string | null
  onDone: (text: string) => void
}) {
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ name: '', target: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEscapeCloses(adding, () => setAdding(false))
  const box = useRef<HTMLFormElement>(null)
  useInSight(box, adding)
  const nameOk = /^[\w.-]{1,64}$/.test(form.name.trim())
  // "My tools" only left Add gray, and nothing said why.
  const wrong = nameOk
    ? ''
    : form.name.trim().length > 64
      ? 'This name is too long.'
      : form.name.trim()
        ? 'The name can’t have spaces or special characters. A dash works, like my-tools.'
        : ''
  // What looks like an address is one; anything else is a command on this computer.
  const target = form.target.trim()
  const kind = /^https?:\/\//i.test(target) ? 'http' : 'stdio'
  const targetOk = kind === 'http' ? /^https?:\/\/\S+$/i.test(target) : target !== ''
  const add = async () => {
    if (!nameOk || !targetOk || busy) return
    setBusy(true)
    setError('')
    const done = await addServer(state.agent, state.cwd, form.name.trim(), kind, form.target)
    setBusy(false)
    if (!done.ok) return setError(done.error ?? 'It couldn’t be added.')
    setAdding(false)
    onDone(`Added ${form.name.trim()}. ${applies(done.applies)}`)
    setForm({ name: '', target: '' })
  }
  return (
    <>
      <button
        className="yl-set__add"
        aria-expanded={adding}
        onClick={() => {
          setAdding(!adding)
          setError('')
        }}
      >
        <span className="yl-set__icon yl-set__plus" data-open={adding || undefined}>
          <PlusIcon />
        </span>
        Add a connection
      </button>
      <div className="yl-acc" data-open={adding || undefined} inert={!adding}>
        <div className="yl-acc__inner">
          <form
            ref={box}
            className="yl-set__form"
            aria-label={`Add a connection for ${agentName}`}
            onSubmit={(e) => {
              e.preventDefault()
              void add()
            }}
          >
            <Field
              label="Name"
              value={form.name}
              placeholder="For example: github"
              focus={adding}
              onChange={(value) => setForm({ ...form, name: value })}
            />
            <Field
              label="Address or command"
              value={form.target}
              mono
              placeholder="https://mcp.example.com/mcp"
              onChange={(value) => setForm({ ...form, target: value })}
            />
            <div className="yl-set__form-row yl-set__form-row--foot">
              <span className="f-mcp-for">
                For {agentName}
                {project ? `, in ${project}` : ''}
              </span>
              <button
                className="yl-set__btn yl-set__submit"
                data-ink=""
                type="submit"
                disabled={!nameOk || !targetOk || busy}
              >
                {busy && <RunningIcon kind="chase" />}
                Add
              </button>
            </div>
            <Fold>
              {(wrong || error) && (
                <p className="yl-set__note yl-set__note--error" role="alert">
                  {wrong || error}
                </p>
              )}
            </Fold>
          </form>
        </div>
      </div>
    </>
  )
}

/** Turns one of the agent's own servers off here by its name: for an agent that loads them
    but can't list them. */
function TurnOffByName({
  state,
  agentName,
  onDone,
}: {
  state: AgentMcpState
  agentName: string
  onDone: (text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEscapeCloses(open, () => setOpen(false))
  const box = useRef<HTMLFormElement>(null)
  useInSight(box, open)
  const ok = !!name.trim()
  const turnOff = async () => {
    if (!ok || busy) return
    setBusy(true)
    setError('')
    const done = await serverDo(state.agent, state.cwd, name.trim(), 'turnOff')
    setBusy(false)
    if (!done.ok) return setError(done.error ?? 'It couldn’t be turned off.')
    setOpen(false)
    onDone(
      `${name.trim()} is off in this project. ${possessive(agentName)} own settings stay as they are.`,
    )
    setName('')
  }
  return (
    <>
      <button
        className="yl-set__add f-mcp-add2"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
          setError('')
        }}
      >
        <span className="yl-set__icon yl-set__plus" data-open={open || undefined}>
          <PlusIcon />
        </span>
        Turn off one of {possessive(agentName)} own
      </button>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <form
            ref={box}
            className="yl-set__form"
            onSubmit={(e) => {
              e.preventDefault()
              void turnOff()
            }}
          >
            <Field
              label={`Its name in ${possessive(agentName)} settings`}
              value={name}
              placeholder="For example: github"
              focus={open}
              onChange={setName}
            />
            <div className="yl-set__form-row yl-set__form-row--foot">
              <span className="f-mcp-for">Only in this project</span>
              <button
                className="yl-set__btn yl-set__submit"
                data-ink=""
                type="submit"
                disabled={!ok || busy}
              >
                {busy && <RunningIcon kind="chase" />}
                Turn off
              </button>
            </div>
            <Fold>{error && <p className="yl-set__note yl-set__note--error">{error}</p>}</Fold>
          </form>
        </div>
      </div>
    </>
  )
}

export function McpServers({
  cwd,
  project,
  only,
}: {
  cwd: string
  project: string | null
  /** The agent whose page this is on: there is none to pick then. */
  only?: string
}) {
  const state = useAgentMcp()
  const [picked, setAgent] = useState(keptAgent)
  const agent = only ?? picked
  const [made, setMade] = useState('')
  const [more, setMore] = useState(false)
  const { name: agentName, others, none } = useToolsOf(state, only)

  useEffect(() => {
    if (host.engine) watchMcp(agent, cwd)
  }, [agent, cwd])
  useEffect(() => () => void (host.engine && unwatchMcp()), [])

  if (!host.engine || !state) return null
  const current = state.cwd === cwd ? state : null
  const pick = (id: string) => {
    keepAgent(id)
    setAgent(id)
    setMade('')
  }
  const loading = !!current && (current.loading || current.checking)
  const servers = current?.known ? current.servers : null
  // An agent that can neither list, add nor hide a server takes no MCP servers at all (Pi):
  // "No MCP servers yet" and "its own settings' servers load in its chats" were both untrue.
  const noMcp =
    !!current?.known && !current.listed && !current.can.add && !current.can.turnOffByName
  // An agent can bring a long list of services nobody signed in to: they wait behind one line,
  // so what works is what is seen. A few, or the only ones there are, stay in the list.
  const waits = (server: AgentMcpServer) =>
    server.on &&
    server.auth === 'needed' &&
    server.from !== 'tastecode' &&
    current?.signIn?.server !== server.id
  const all = servers ?? NONE
  const many = all.filter(waits).length > 3 && !all.every(waits)
  const inUse = many ? all.filter((server) => !waits(server)) : all
  const asleep = many ? all.filter(waits) : NONE
  const rowOf = (server: AgentMcpServer) => (
    <ServerRow
      key={server.id}
      server={server}
      state={current ?? state}
      agentName={agentName}
      onDone={setMade}
    />
  )

  return (
    <>
      <PageTop title="Connections">
        <span className="f-mcp-tools-head">
          {!only && <AgentPicker agents={state.agents} value={state.agent} onPick={pick} />}
          <button
            className="yl-tool yl-set__spin"
            aria-label="Check again"
            data-spinning={loading || undefined}
            disabled={!cwd || !state.agent}
            onClick={refreshMcp}
          >
            <RefreshIcon />
            <Tip label="Check again" end />
          </button>
        </span>
      </PageTop>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          {/* The rows open under the words that go, however late the list comes. */}
          <Fold>
            {!state.agentsKnown ? (
              <Looking className="yl-set__loading" running />
            ) : none ? (
              <Nothing
                of="connections"
                title={
                  none === 'missing'
                    ? `${agentName} isn’t installed`
                    : `${agentName} can’t use connections`
                }
              />
            ) : !state.agent ? (
              <Nothing
                of="connections"
                title="No agent is installed yet"
                about="Set one up under Agents."
              />
            ) : !cwd ? (
              <Nothing
                of="connections"
                title="Open a project first"
                about="Every project has its own connections."
              />
            ) : servers === null ? (
              current?.error ? (
                <p className="yl-set__loading">{current.error}</p>
              ) : (
                <p className="yl-set__loading">
                  <RunningIcon kind="chase" />
                  Asking {agentName}…
                </p>
              )
            ) : servers.length === 0 ? (
              current?.checking ? (
                <p className="yl-set__loading">
                  <RunningIcon kind="chase" />
                  {agentName} is still looking for its servers…
                </p>
              ) : (
                <Nothing
                  of="connections"
                  title={noMcp ? `${agentName} can’t use connections` : 'Nothing connected yet'}
                  about={
                    current?.error ||
                    (noMcp ? '' : `Give ${agentName} your tools, like Figma or Notion.`)
                  }
                />
              )
            ) : null}
          </Fold>
          <FoldEach key={state.agent} items={inUse} keyOf={(server) => server.id}>
            {rowOf}
          </FoldEach>
          {asleep.length > 0 && (
            <div className="yl-set__account" data-open={more || undefined}>
              <div className="yl-set__line">
                <button className="yl-set__row" aria-expanded={more} onClick={() => setMore(!more)}>
                  <span className="yl-set__icon yl-set__status" data-status="disabled">
                    <span className="yl-set__dot" />
                  </span>
                  <span className="yl-set__name">Not signed in</span>
                  <span className="yl-set__state">{asleep.length}</span>
                  <ChevronIcon className="yl-dd__chevron" />
                </button>
              </div>
              <div className="yl-acc" data-open={more || undefined} inert={!more}>
                <div className="yl-acc__inner f-mcp-asleep">{asleep.map(rowOf)}</div>
              </div>
            </div>
          )}
        </div>
        <Fold>
          {made && (
            <div className="yl-set__made" key={made}>
              <span>{made}</span>
            </div>
          )}
        </Fold>
        {current?.known && current.can.add && (
          <AddServer
            key={`add:${state.agent}`}
            state={current}
            agentName={agentName}
            project={project}
            onDone={setMade}
          />
        )}
        {current?.known && !current.listed && current.can.turnOffByName && (
          <TurnOffByName
            key={`off:${state.agent}`}
            state={current}
            agentName={agentName}
            onDone={setMade}
          />
        )}
      </div>
      {current?.error && servers && servers.length > 0 && (
        <p className="yl-set__hint yl-set__hint--after f-mcp-error">{current.error}</p>
      )}
      {current?.known && !noMcp && <SharedWith others={others} />}
      {current?.known && !current.listed && !noMcp && (
        <p className="yl-set__hint yl-set__hint--after">
          Connections from {possessive(agentName)} own settings work in its chats too, but can’t be
          shown here.
        </p>
      )}
    </>
  )
}
