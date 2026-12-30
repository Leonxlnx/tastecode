/**
 * Settings › Agents, under the agents' sheets: what else sets the agents up, each group shown
 * only where TasteCode's server can do it.
 *
 * - Found on this computer: folders an agent's tool has signed in from that aren't accounts
 *   here yet (`accounts.detect`, the classic client's "Found on this computer"); Add makes one
 *   an account of its agent, used as it is (`accounts.create` with the folder).
 * - How they work: whether an agent may start a sub-agent on another agent you use when its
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
import { ChatIcon, ProfileIcon, RunningIcon } from '../icons'
import { AgainIcon, HandOnIcon } from './RowIcons'
import { ProviderLogo } from '../ProviderLogo'
import { PRODUCT_NAME } from '../product'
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
import { whenCut } from './cut'
import { Sign } from './parts'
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
  accounts,
  goOn,
}: {
  replyFirst: boolean | undefined
  helpers: boolean | undefined
  accounts: boolean | undefined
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
            {accounts !== undefined && (
              <Toggle
                icon={<ProfileIcon />}
                label="Hand work to your other accounts"
                info="Check first that the agent’s terms allow it"
                on={accounts}
                onChange={allowHelperAccounts}
              />
            )}
            {goOn !== undefined && (
              <Toggle
                icon={<AgainIcon />}
                label="Continue after a restart"
                info={`Work handed to other agents goes on when ${PRODUCT_NAME} opens again`}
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
  const { agents } = useAgents()
  if (!canSetUp() || !setup.known) return <ComputerUse />
  // Which account a sub-agent runs as matters only where an agent has more than one.
  const several = agents.some((agent) => agent.accounts.length > 1)
  return (
    <>
      {setup.found.length > 0 && <Found found={setup.found} />}
      <HowTheyWork
        replyFirst={setup.replyFirst}
        helpers={setup.helpers}
        accounts={several ? setup.helperAccounts : undefined}
        goOn={setup.helpersGoOn}
      />
      {setup.connections !== null && <ApiConnections connections={setup.connections} />}
      <ComputerUse />
    </>
  )
}
