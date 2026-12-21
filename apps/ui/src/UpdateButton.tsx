/**
 * TasteCode's update, offered in the sidebar's top bar beside Search, as the classic client
 * offered it beside the profile name (apps/web/src/ui/AppUpdateNotice.tsx). There only while
 * there's news: downloading (with how far), getting ready, ready to install, or failed. What a
 * press does, and the question while chats run, are UpdateOffer.tsx's.
 */
import { useRef } from 'react'
import { LaterIcon, UpdateIcon } from './features/shell/icons'
import { RefreshIcon, RunningIcon } from './icons'
import { Tip } from './Tip'
import { UpdateQuestion, useUpdateOffer } from './UpdateOffer'
import './styles/features/shell.css'

export function UpdateButton() {
  const offer = useUpdateOffer()
  const button = useRef<HTMLButtonElement>(null)
  if (!offer) return null
  const { busy, retry, waiting, asking, percent, running } = offer

  return (
    <>
      <button
        ref={button}
        className="nd-top__icon f-shell-update"
        data-state={offer.state}
        data-wide={percent !== null || waiting || undefined}
        aria-label={offer.label}
        aria-busy={busy}
        aria-haspopup={asking ? 'dialog' : undefined}
        aria-expanded={asking ? offer.menuOpen : undefined}
        disabled={busy && !asking}
        onClick={(e) => void offer.press(e.detail === 0)}
      >
        {busy && !waiting ? (
          <RunningIcon kind="chase" />
        ) : retry ? (
          <RefreshIcon />
        ) : waiting ? (
          <LaterIcon />
        ) : (
          <UpdateIcon />
        )}
        {percent !== null && <span className="f-shell-update__count">{percent}</span>}
        {waiting && <span className="f-shell-update__count">{running}</span>}
        {/* Not over its own menu. */}
        {!offer.menuOpen && <Tip label={offer.text} />}
      </button>
      <UpdateQuestion offer={offer} anchor={button} />
    </>
  )
}
