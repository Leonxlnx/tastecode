/**
 * Settings › Agents, under the agents' sheets: what else sets the agents up, each group shown
 * only where TasteCode's server can do it.
 *
 * - Found on this computer: folders an agent's tool has signed in from that aren't accounts
 *   here yet (`accounts.detect`, the classic client's "Found on this computer"); Add makes one
 *   an account of its agent, used as it is (`accounts.create` with the folder).
 * - Sub-agents: whether an agent may start a sub-agent on another agent you use when its
 *   model fits a task better (`subagents.updateSettings`); off, they run on the chat's own
 *   agent unless your message names another (the classic client's Settings › Models). Whether
 *   they may move between an agent's accounts (off until turned on: some agents' terms forbid
 *   it), and whether they go on after the app was closed.
 * - Replies: whether agents first answer in a sentence or two what they understood and will
 *   do, then work (`agentNotes.updateSettings`; sessions started after the change).
 * - API connections (ApiConnection.tsx), where the server keeps them.
 * - Computer use (ComputerUse.tsx), where the server can do it.
 */
import { Fold } from '../Fold'
import { useState } from 'react'
import type { FoundAccount } from '@yolren/contracts'
import { logoFor, useAgents } from '../agents'
import { RunningIcon } from '../icons'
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
import { ApiConnections } from './ApiConnection'
import { ComputerUse } from './ComputerUse'
import '../styles/features/agentset.css'

/** When a folder was last used, as "used 3 days ago" (in the interface's own words, not the
    system's language). */
function usedAgo(at: number | undefined, now: number) {
  if (at === undefined) return ''
  const ago = Math.max(0, Math.floor((now - at) / 86_400_000))
  return ` · used ${ago === 0 ? 'today' : ago === 1 ? 'yesterday' : `${ago} days ago`}`
}

function FoundRow({ found, agentName }: { found: FoundAccount; agentName: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const agents = useAgents()
  const agent = agents.agents.find((one) => one.id === found.agent)
  return (
    <>
      <div className="f-agentset-found">
        <span className="yl-set__icon">
          <ProviderLogo src={logoFor(agent ?? { id: found.agent })} />
        </span>
        <span className="yl-set__words">
          <span className="yl-set__label">
            {agentName} · {found.name}
          </span>
          <span className="yl-set__about">
            Found in {found.home}
            {usedAgo(found.usedAt, Date.now())}
          </span>
        </span>
        <button
          className="yl-set__btn"
          data-ink=""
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
      <Heading title="Found on this computer" />
      <p className="yl-set__hint">
        Sign-ins kept in folders of their own, by you or another tool. Add one to use it here as a
        separate account.
      </p>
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

function Replies({ on }: { on: boolean }) {
  return (
    <>
      <Heading title="Replies" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Toggle
            label="Reply before working"
            detail="A sentence or two on what the agent understood and will do, then it works"
            on={on}
            onChange={setReplyFirst}
          />
        </div>
      </div>
    </>
  )
}

function Helpers({
  on,
  accounts,
  goOn,
}: {
  on: boolean
  accounts: boolean | undefined
  goOn: boolean | undefined
}) {
  return (
    <>
      <Heading title="Sub-agents" />
      <p className="yl-set__hint">
        An agent can hand part of a task to a sub-agent. With this on, it may pick another agent you
        use when that one’s model fits the task better.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Toggle
            label="Sub-agents on other agents"
            detail="Off: they run on the chat’s agent unless you name another"
            on={on}
            onChange={allowHelpers}
          />
          {accounts !== undefined && (
            <Toggle
              label="Sub-agents on other accounts"
              detail="Moves them to an account with room; check that the agent’s terms allow it. Off: they run on the chat’s account"
              on={accounts}
              onChange={allowHelperAccounts}
            />
          )}
          {goOn !== undefined && (
            <Toggle
              label="Go on after a restart"
              detail="Sub-agents that were working when the app closed continue when it opens again"
              on={goOn}
              onChange={letHelpersGoOn}
            />
          )}
        </div>
      </div>
    </>
  )
}

export function AgentGroups() {
  const setup = useSetup()
  const { agents } = useAgents()
  if (!canSetUp() || !setup.known) return <ComputerUse />
  // Which account a sub-agent runs as matters only where an agent has more than one.
  const several = agents.some((agent) => agent.accounts.length > 1)
  return (
    <>
      {setup.found.length > 0 && <Found found={setup.found} />}
      {setup.replyFirst !== undefined && <Replies on={setup.replyFirst} />}
      {setup.helpers !== undefined && (
        <Helpers
          on={setup.helpers}
          accounts={several ? setup.helperAccounts : undefined}
          goOn={setup.helpersGoOn}
        />
      )}
      {setup.connections !== null && <ApiConnections connections={setup.connections} />}
      <ComputerUse />
    </>
  )
}
