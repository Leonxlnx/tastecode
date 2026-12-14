/**
 * Once, on an install that ran the classic interface (0.5.1 and before): a card at the foot of
 * the sidebar that says the app looks different now and what did not come along, with the
 * release notes (Help's "What's new") and Close. Close puts it away for good on this computer.
 *
 * "Ran the classic interface" is the same storage test as classic-settings.ts: the classic
 * client kept its settings under `harness.*` keys in the same window storage, and this interface
 * writes none. Fresh installs never see the card (they get the Welcome sheet), and it never
 * shows while that sheet is up or may still come up.
 *
 * Drawn as the agents card is drawn (AgentsCard.tsx: its fold, card, type and buttons), above
 * it when both are due. Styles: desktop.css (`.yl-agents*`), styles/features/upgrade.css.
 */
import { useState } from 'react'
import { connected, useAgents } from '../../agents'
import { openLink } from '../../chat/store'
import { HELP_LINKS } from '../../help'
import { PRODUCT_NAME } from '../../product'
import { useWelcomeDone, useWelcomeUp } from '../../Welcome'
import { canSetUp } from '../agentset/store'
import '../../styles/features/upgrade.css'

/** Set once the card is closed. A new version of the card gets a new key. */
export const CLOSED_KEY = 'yolren.upgrade.newLook.1'

const WHATS_NEW = HELP_LINKS.find((link) => link.label === 'What’s new')!.url

/** Whether this window's storage holds the classic interface's settings. */
export function ranClassic(storage: Storage = localStorage): boolean {
  try {
    for (let at = 0; at < storage.length; at++)
      if (storage.key(at)?.startsWith('harness.')) return true
  } catch {
    // Storage refused: nothing to tell.
  }
  return false
}

function closedBefore(storage: Storage = localStorage): boolean {
  try {
    return storage.getItem(CLOSED_KEY) !== null
  } catch {
    return false
  }
}

/** Whether the card is for this install at all: once, after the classic interface. */
const due = () => ranClassic() && !closedBefore()

export function NewLook() {
  const [mine] = useState(due)
  const [closed, setClosed] = useState(false)
  const agents = useAgents()
  const welcomeUp = useWelcomeUp()
  const welcomeDone = useWelcomeDone()
  if (!mine) return null

  // The Welcome sheet comes up while no agent is signed in (Welcome.tsx): wait until it can't.
  const welcomeMay = canSetUp() && !welcomeDone && !connected(agents.agents)
  const open = !closed && agents.known && !welcomeUp && !welcomeMay

  const close = () => {
    setClosed(true)
    try {
      localStorage.setItem(CLOSED_KEY, String(Date.now()))
    } catch {
      // Not kept: it shows again next time.
    }
  }

  return (
    <div className="yl-acc yl-agents" data-open={open ? '' : undefined} inert={!open}>
      <div className="yl-acc__inner">
        <section className="yl-agents__card" aria-label="What’s new">
          <div className="yl-agents__title">{PRODUCT_NAME} has a new look</div>
          <div className="yl-agents__line">Your chats, projects and accounts are all here.</div>
          <div className="yl-agents__line">
            It is light only for now. Dark mode comes back in a later update.
          </div>
          <div className="yl-agents__line">Font, colours and shortcuts start fresh.</div>
          <div className="yl-newlook__acts">
            <button className="yl-agents__go" onClick={() => openLink(WHATS_NEW)}>
              What’s new
            </button>
            <button className="yl-agents__go" data-quiet="" onClick={close}>
              Close
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
