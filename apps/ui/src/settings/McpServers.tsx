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
import { useEffect, useState } from 'react'
import type { AgentMcpAction, AgentMcpServer, AgentMcpState } from '@yolren/contracts'
import { AgentPicker } from '../features/mcp/AgentPicker'
import { loads, SharedWith, useToolsOf } from '../features/mcp/ToolsOf'
import { fromText, removeText, setText } from '../features/mcp/origin'
import { KnownOnes, knownLeft } from '../features/mcp/known'
import {
  addressIn,
  HAS_FAILED,
  idFor,
  IS_OFF,
  NOT_SIGNED_IN,
  SIGN_IN_FAILED,
} from '../engine/mcp/words'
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
import { FailedIcon, RefreshIcon, RunningIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { PageTop } from '../Settings'
import { takeAdd } from '../settingsAsk'
import { AddRow, Form, Line, Title } from './Form'
import { Nothing } from './parts'
import { Tip } from '../Tip'
import { useEscapeCloses } from './escape'
import { whenCut } from './cut'
import { Looking } from './Looking'
import '../styles/features/mcp.css'
import { possessive } from '../possessive'

const NONE: AgentMcpServer[] = []
/** As many of a server's tools as its row lists at first. */
const TOOLS = 8

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

/** Where it answers; nothing for one that runs on this computer. */
const addressOf = (server: AgentMcpServer) => (server.kind === 'http' ? server.detail : undefined)

function stateOf(
  server: AgentMcpServer,
  signIn?: 'waiting' | 'done' | 'failed',
): { text: string; high?: boolean } {
  if (signIn === 'waiting') return { text: 'Waiting for your browser' }
  if (!server.on) return { text: IS_OFF }
  if (server.state === 'failed') return { text: HAS_FAILED, high: true }
  if (server.auth === 'needed')
    return signIn === 'failed'
      ? { text: SIGN_IN_FAILED, high: true }
      : { text: server.can.signIn ? '' : NOT_SIGNED_IN }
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

/** One that was just added, by the name it was given. */
type Added = { name: string; applies: 'running' | 'new' | undefined }

/** What is said under the list after adding one: what comes next, which the list knows only a
    moment later. `server`: as it has it by now; for an agent that lists none there is no more. */
function addedWords(
  { name, applies: when }: Added,
  server: AgentMcpServer | undefined,
  { listed = false, checking = false }: Partial<AgentMcpState>,
) {
  const added = `Added ${name}`
  // One the agent has not come to yet is told as stopped.
  const open =
    server?.state === 'starting' ||
    (checking && (server?.state === 'unknown' || server?.state === 'stopped'))
  if (server ? open : listed) return `${added}.`
  if (server?.state === 'failed') return `${added}, but it doesn’t work yet. Open it to see why.`
  if (server?.auth === 'needed') return `${added}. Sign in to use it.`
  return `${added}. ${applies(when)}`
}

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
  const [allTools, setAllTools] = useState(false)
  const [busy, setBusy] = useState<AgentMcpAction | null>(null)
  const [error, setError] = useState('')
  const [said, setSaid] = useState('')
  useEscapeCloses(removing, () => setRemoving(false))
  useEscapeCloses(again, () => setAgain(false))
  const signIn = state.signIn?.server === server.id ? state.signIn : undefined
  const waiting = signIn?.state === 'waiting'
  const end = stateOf(server, signIn?.state)
  const ours = server.from === 'tastecode'
  // One line for a single tool would only hide it.
  const whole = allTools || server.tools.length <= TOOLS + 1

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
                {(whole ? server.tools : server.tools.slice(0, TOOLS)).map((tool) => (
                  <li key={tool.name} className="f-mcp-tool">
                    <span className="f-mcp-tool__name">{tool.name}</span>
                    {tool.description && (
                      <span className="f-mcp-tool__about">{tool.description}</span>
                    )}
                  </li>
                ))}
                {!whole && (
                  <li>
                    <button className="f-mcp-more" onClick={() => setAllTools(true)}>
                      {plural(server.tools.length - TOOLS, 'more tool')}
                    </button>
                  </li>
                )}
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
  adding,
  onAdding,
  onDone,
}: {
  state: AgentMcpState
  agentName: string
  project: string | null
  adding: boolean
  onAdding: (adding: boolean) => void
  onDone: (added: Added) => void
}) {
  const [form, setForm] = useState({ name: '', target: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEscapeCloses(adding, () => onAdding(false))
  const name = form.name.trim()
  const nameOk = /[\p{L}\p{N}]/u.test(name) && name.length <= 64
  // Add only stayed gray, and nothing said why.
  const wrong =
    !name || nameOk
      ? ''
      : name.length > 64
        ? 'This name is too long.'
        : 'The name needs a letter or a number.'
  // What looks like an address is one; anything else is a command on this computer.
  const target = form.target.trim()
  const kind = addressIn(target) ? 'http' : 'stdio'
  const targetOk = kind === 'http' ? !/\s/.test(target) : target !== ''
  const known = knownLeft(state.servers)
  const add = async () => {
    setBusy(true)
    setError('')
    const done = await addServer(state.agent, state.cwd, name, kind, form.target)
    setBusy(false)
    if (!done.ok) return setError(done.error ?? 'It couldn’t be added.')
    onAdding(false)
    onDone({ name, applies: done.applies })
    setForm({ name: '', target: '' })
  }
  return (
    <AddRow
      label="Add a connection"
      open={adding}
      onOpen={() => {
        onAdding(true)
        setError('')
      }}
    >
      <Form
        name={`Add a connection for ${agentName}`}
        verb="Add"
        ok={nameOk && targetOk}
        busy={busy}
        error={error}
        note={`For ${agentName}${project ? `, in ${project}` : ''}`}
        onSubmit={() => void add()}
        onCancel={() => onAdding(false)}
      >
        <Title
          value={form.name}
          placeholder="Name, like Notion"
          need
          focus
          error={wrong}
          onChange={(value) => setForm({ ...form, name: value })}
        />
        <Line
          label="Address or command"
          value={form.target}
          mono
          placeholder="https://mcp.example.com/mcp"
          onChange={(value) => setForm({ ...form, target: value })}
        />
        <Fold>
          {known.length > 0 && !name && !target && (
            <KnownOnes of={known} onPick={(one) => setForm(one)} />
          )}
        </Fold>
      </Form>
    </AddRow>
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
  const ok = !!name.trim()
  const turnOff = async () => {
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
    <AddRow
      label={`Turn off one of ${possessive(agentName)} own`}
      open={open}
      onOpen={() => {
        setOpen(true)
        setError('')
      }}
    >
      <Form
        name={`Turn off one of ${possessive(agentName)} own`}
        verb="Turn off"
        ok={ok}
        busy={busy}
        error={error}
        note="Only in this project"
        onSubmit={() => void turnOff()}
        onCancel={() => setOpen(false)}
      >
        <Line
          label={`Its name in ${possessive(agentName)} settings`}
          value={name}
          placeholder="github"
          focus
          onChange={setName}
        />
      </Form>
    </AddRow>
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
  const [made, setMade] = useState<string | Added>('')
  /** The agent whose Add form is open; '': whichever the page shows. */
  const [adding, setAdding] = useState<string | null>(null)
  const [more, setMore] = useState(false)
  const { name: agentName, others, none } = useToolsOf(state, only)

  useEffect(() => {
    if (host.engine) watchMcp(agent, cwd)
  }, [agent, cwd])
  useEffect(() => () => void (host.engine && unwatchMcp()), [])
  // "Add" was pressed in the chat box: not once more here. The page takes it, not the form: that one
  // waits for its own agent's list, and some agents have none.
  useEffect(() => {
    if (takeAdd()) setAdding(agent ?? '')
  }, [agent])

  if (!host.engine || !state) return null
  const current = state.cwd === cwd ? state : null
  const pick = (id: string) => {
    keepAgent(id)
    setAgent(id)
    setMade('')
    setAdding(null)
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
  const said =
    typeof made === 'string'
      ? made
      : addedWords(
          made,
          all.find((server) => server.from === 'tastecode' && server.id === idFor(made.name)),
          current ?? {},
        )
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
                  <span className="yl-set__name">{NOT_SIGNED_IN}</span>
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
            <div className="yl-set__made" key={typeof made === 'string' ? made : made.name}>
              <span>{said}</span>
            </div>
          )}
        </Fold>
        {current?.known && current.can.add && (
          <AddServer
            key={`add:${state.agent}`}
            state={current}
            agentName={agentName}
            project={project}
            adding={adding === '' || (adding !== null && loads(adding, state.agent))}
            onAdding={(open) => setAdding(open ? state.agent : null)}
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
