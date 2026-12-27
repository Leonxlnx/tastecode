/**
 * Once, on the first start of a profile: a card at the foot of the sidebar that says how many
 * chats Claude Code, Codex and the other agents saved on this computer, with "Import", which
 * opens Settings › Import chats (settings/ImportChats.tsx) to choose all or some folders, and
 * "Not now", which puts it away for good on this computer. Nothing is imported from the card.
 *
 * "First start" is judged once, when the window first knows its chats: a profile that already
 * has chats (an update, or a second window's storage) is not offered anything and finds the
 * page in Settings. The decision is kept, so the card comes back after a restart until it is
 * answered. It waits for the Welcome sheet (as NewLook does), never covers the chat box, and
 * only asks the server to scan when it is due.
 *
 * Drawn as the agents card is drawn (AgentsCard.tsx: its fold, card, type and buttons).
 * Styles: desktop.css (`.yl-agents*`), styles/features/upgrade.css (`.yl-newlook__acts`).
 */
import { useEffect, useState } from 'react'
import { connected, useAgents } from '../../agents'
import { useChats, useChatsKnown } from '../../chat/store'
import { host } from '../../host'
import { possessive } from '../../possessive'
import { askSettings } from '../../settingsAsk'
import { useWelcomeDone, useWelcomeUp } from '../../Welcome'
import { canSetUp } from '../agentset/store'
import { useOnboardKept } from '../onboard/state'
import { countsOf, offerOf, stillListing, t3Workspace, useImports } from './imports'
import '../../styles/features/upgrade.css'

/** `due` once judged a first start, `skip` for a profile that had chats, `done` once
    answered. A new version of the offer gets a new key. */
export const OFFER_KEY = 'yolren.imports.offer.1'

type Kept = 'due' | 'skip' | 'done' | null

function kept(): Kept {
  try {
    const value = localStorage.getItem(OFFER_KEY)
    return value === 'due' || value === 'skip' || value === 'done' ? value : null
  } catch {
    return 'skip'
  }
}

function keep(value: Exclude<Kept, null>) {
  try {
    localStorage.setItem(OFFER_KEY, value)
  } catch {
    // Not kept: judged again next time.
  }
}

/** Told when the offer was answered elsewhere, so a card already open goes too. */
const answered = new Set<() => void>()

/** Answered elsewhere (the first start's chats step, an import in Settings): the card never
    asks after that. */
export function answerImportOffer() {
  keep('done')
  for (const tell of answered) tell()
}
// Or in another window: the first start's steps may have one of their own.
if (typeof addEventListener === 'function')
  addEventListener('storage', (e) => {
    if (e.key === OFFER_KEY && e.newValue === 'done') for (const tell of answered) tell()
  })

export function ImportOffer() {
  const [decided, setDecided] = useState<Kept>(() => (host.engine ? kept() : 'skip'))
  const onboard = useOnboardKept()
  const chatsKnown = useChatsKnown()
  const chats = useChats()
  if (decided === null && chatsKnown) {
    const next = chats.length === 0 ? 'due' : 'skip'
    keep(next)
    setDecided(next)
  }
  useEffect(() => {
    const tell = () => setDecided('done')
    answered.add(tell)
    return () => void answered.delete(tell)
  }, [])
  if (decided !== 'due') return null
  if (onboard !== null && onboard !== 'done' && onboard !== 'skip') return null
  return <Card onAnswer={() => setDecided('done')} />
}

/** The accordion's length (desktop.css, .yl-acc). */
const CLOSE_MS = 220

function Card({ onAnswer }: { onAnswer: () => void }) {
  const [leaving, setLeaving] = useState(false)
  const imports = useImports()
  const agents = useAgents()
  const welcomeUp = useWelcomeUp()
  const welcomeDone = useWelcomeDone()
  const workspace = t3Workspace(imports)
  const offer = offerOf(
    workspace
      ? { ...imports, chats: imports.chats.filter((chat) => chat.source !== 't3-code') }
      : imports,
  )
  const available = !!workspace || offer.total > 0
  // The Welcome sheet comes up while no agent is signed in (Welcome.tsx): wait until it can't.
  const welcomeMay = canSetUp() && !welcomeDone && !connected(agents.agents)
  // Only once every source has listed: a large history still listing would be left out of the
  // counts, and of a Import all.
  const open =
    !leaving &&
    imports.known &&
    !stillListing(imports) &&
    available &&
    !imports.job?.workspace &&
    agents.known &&
    !welcomeUp &&
    !welcomeMay

  const answer = (bring: boolean) => {
    setLeaving(true)
    keep('done')
    // Once its room has closed.
    setTimeout(onAnswer, CLOSE_MS)
    if (bring) askSettings('import')
  }

  const projects = offer.folders.length
  const failed = imports.sources.filter((source) => source.state === 'failed')
  return (
    <div className="yl-acc yl-agents" data-open={open ? '' : undefined} inert={!open}>
      <div className="yl-acc__inner">
        {available && (
          <section className="yl-agents__card" aria-label="Chats on this computer">
            <div className="yl-agents__title">Chats on this computer</div>
            {workspace && (
              <div className="yl-agents__line">
                T3 Code · {workspace.projects.toLocaleString('en-US')}{' '}
                {workspace.projects === 1 ? 'project' : 'projects'} ·{' '}
                {workspace.chats.toLocaleString('en-US')} {workspace.chats === 1 ? 'chat' : 'chats'}
              </div>
            )}
            {offer.total > 0 && (
              <div className="yl-agents__line">
                Found {countsOf(offer.sources)} {offer.total === 1 ? 'chat' : 'chats'} in{' '}
                {projects.toLocaleString('en-US')} {projects === 1 ? 'project' : 'projects'}.
              </div>
            )}
            {/* A tool whose listing failed is not in the count: said, as Import chats says it,
                while the window keeps asking until it is read (engine/imports). */}
            {failed.map((source) => (
              <div key={source.id} className="yl-agents__line">
                {possessive(source.name)} chats could not be read.
              </div>
            ))}
            <div className="yl-newlook__acts">
              <button className="yl-agents__go" onClick={() => answer(true)}>
                Import
              </button>
              <button className="yl-agents__go" data-quiet="" onClick={() => answer(false)}>
                Not now
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
