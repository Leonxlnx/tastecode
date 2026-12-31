/**
 * What else sets the agents up, under the sheets of two pages; each group is shown only where
 * TasteCode's server can do it.
 *
 * Settings › Agents (`AgentGroups`):
 * - How they work: whether an agent may start a sub-agent on another agent you use when its
 *   model fits a task better (`subagents.updateSettings`); off, they run on the chat's own
 *   agent unless your message names another (the classic client's Settings › Models). Whether
 *   they go on after the app was closed.
 * - Replies: whether agents first answer in a sentence or two what they understood and will
 *   do, then work (`agentNotes.updateSettings`; sessions started after the change).
 * - Computer use (ComputerUse.tsx), where the server can do it.
 *
 * Settings › Accounts (`AccountGroups`):
 * - Found on this computer: folders an agent's tool has signed in from that aren't accounts
 *   here yet (`accounts.detect`, the classic client's "Found on this computer"); Add makes one
 *   an account of its agent, used as it is (`accounts.create` with the folder).
 * - API connections (ApiConnection.tsx): what is signed in to with a key.
 * - Whether sub-agents may move between an agent's accounts (off until turned on: some agents'
 *   terms forbid it).
 */
import { Fold } from '../Fold'
import { useState } from 'react'
import type { FoundAccount } from '@yolren/contracts'
import { logoFor, useAgents } from '../agents'
import { ChatIcon, ProfileIcon, RunningIcon } from '../icons'
import { AgainIcon, HandOnIcon } from './RowIcons'
import { ProviderLogo } from '../ProviderLogo'
import { Heading, Toggle } from '../Settings'
import {
  adoptAccount,
  allowHelperAccounts,
  allowHelpers,
  canSetUp,
  letHelpersGoOn,
  setReplyFirst,
  useSetup,
} from '../features/agentset/store'
import { ago } from '../when'
import { ApiConnections } from './ApiConnection'
import { ComputerUse } from './ComputerUse'
import { whenCut } from './cut'
import { Sign } from './parts'
import '../styles/features/agentset.css'

/** When a folder was last used. */
const usedAgo = (at: number | undefined, now: number) =>
  at === undefined ? '' : ` · used ${ago(at, now)}`

function FoundRow({ found, agentName }: { found: FoundAccount; agentName: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const agents = useAgents()
  const agent = agents.agents.find((one) => one.id === found.agent)
  const about = `Found in ${found.home}${usedAgo(found.usedAt, Date.now())}`
  return (
    <>
      <div className="f-set__row f-agentset-found" data-big="">
        <Sign>
          <ProviderLogo src={logoFor(agent ?? { id: found.agent })} />
        </Sign>
        <span className="yl-set__words">
          <span className="yl-set__label">
            {agentName} · {found.name}
          </span>
          <span className="yl-set__about" {...whenCut(about)}>
            {about}
          </span>
        </span>
        <button
          className="yl-set__btn"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            setError('')
            void adoptAccount(found.agent, found.home, found.name).then((failed) => {
              setBusy(false)
              if (failed !== undefined) setError(failed || 'It couldn’t be added.')
            })
          }}
        >
          {busy && <RunningIcon kind="chase" />}
          Add
        </button>
      </div>
      <Fold>
        {error && (
          <p className="yl-set__note yl-set__note--error f-agentset-found__error">{error}</p>
        )}
      </Fold>
    </>
  )
}

function Found({ found }: { found: FoundAccount[] }) {
  const agents = useAgents()
  return (
    <>
      <Heading title="More sign-ins on this computer" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          {found.map((one) => (
            <FoundRow
              key={`${one.agent}:${one.home}`}
              found={one}
              agentName={agents.agents.find((agent) => agent.id === one.agent)?.name ?? one.agent}
            />
          ))}
        </div>
      </div>
    </>
  )
}

/** What every agent does in its chats, and what one may do with the others. */
function HowTheyWork({
  replyFirst,
  helpers,
  goOn,
}: {
  replyFirst: boolean | undefined
  helpers: boolean | undefined
  goOn: boolean | undefined
}) {
  if (replyFirst === undefined && helpers === undefined) return null
  return (
    <>
      <Heading title="How they work" />
      <div className="yl-set__sheet">
        {replyFirst !== undefined && (
          <Toggle
            icon={<ChatIcon />}
            label="Say what they’ll do first"
            info="A sentence or two before they start working"
            on={replyFirst}
            onChange={setReplyFirst}
          />
        )}
        {helpers !== undefined && (
          <>
            <Toggle
              icon={<HandOnIcon />}
              label="Hand work to your other agents"
              info="An agent can give a part of its task to another one"
              on={helpers}
              onChange={allowHelpers}
            />
            {goOn !== undefined && (
              <Toggle
                icon={<AgainIcon />}
                label="Continue after a restart"
                info="Chats go on after a crash or an update, subagents after any restart"
                on={goOn}
                onChange={letHelpersGoOn}
              />
            )}
          </>
        )}
      </div>
    </>
  )
}

export function AgentGroups() {
  const setup = useSetup()
  return (
    <>
      {canSetUp() && setup.known && (
        <HowTheyWork
          replyFirst={setup.replyFirst}
          helpers={setup.helpers}
          goOn={setup.helpersGoOn}
        />
      )}
      <ComputerUse />
    </>
  )
}

export function AccountGroups() {
  const setup = useSetup()
  const { agents } = useAgents()
  if (!canSetUp() || !setup.known) return null
  // Which account a sub-agent runs as matters only where an agent has more than one.
  const several = agents.some((agent) => agent.accounts.length > 1)
  return (
    <>
      {setup.found.length > 0 && <Found found={setup.found} />}
      {setup.connections !== null && <ApiConnections connections={setup.connections} />}
      {several && setup.helpers !== undefined && setup.helperAccounts !== undefined && (
        <>
          <Heading title="Subagents" />
          <div className="yl-set__sheet">
            <Toggle
              icon={<ProfileIcon />}
              label="Hand work to your other accounts"
              info="Check first that the agent’s terms allow it"
              on={setup.helperAccounts}
              onChange={allowHelperAccounts}
            />
          </div>
        </>
      )}
    </>
  )
}
