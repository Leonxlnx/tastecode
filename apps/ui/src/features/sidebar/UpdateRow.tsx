/**
 * TasteCode's update as one row at the sidebar's foot, directly over Settings: the state in
 * words and the new version at the right, there only while there's news (downloading, getting
 * ready, ready, failed). It is the designer's nav row, like Settings under it; ready, waiting
 * or failed it stands on a quiet ground, the one row that carries news. A press does what
 * UpdateOffer.tsx says: installs at once when no chat runs, asks in a menu hung from the row
 * while chats run, retries after a failure, whose reason stands over the row as the sidebar's
 * other lines do. It replaced the top bar's icon: the top bar and this foot are in the same
 * sidebar, shown and hidden together.
 */
import { useRef } from 'react'
import { LaterIcon, UpdateIcon } from '../shell/icons'
import { RefreshIcon, RunningIcon } from '../../icons'
import { Fold } from '../../Fold'
import { UpdateQuestion, useUpdateOffer } from '../../UpdateOffer'
import { chatCount } from '../../updates'
import '../../styles/features/sidebar.css'

export function UpdateRow() {
  const offer = useUpdateOffer()
  return <Fold>{offer && <Update offer={offer} />}</Fold>
}

function Update({ offer }: { offer: NonNullable<ReturnType<typeof useUpdateOffer>> }) {
  const row = useRef<HTMLButtonElement>(null)
  const { busy, retry, waiting, asking, state } = offer
  // At the right: the new version once it is ready, or how far the download is. The sentence
  // the menu and Settings use while it waits ("Installs when 2 chats finish") does not fit the
  // sidebar's width; the row says it the short way and its label says it whole.
  const aside = offer.percent ?? (state === 'ready' ? offer.version : undefined)
  const text = waiting
    ? `Waits for ${chatCount(offer.running)}`
    : offer.percent !== null
      ? 'Downloading update'
      : offer.text

  // Its icon and words come in as the state turns, not with each percent.
  const turn = `${state}${busy ? ' busy' : ''}${waiting ? ' waits' : ''}`

  return (
    <>
      <Fold>
        {offer.problem && (
          <p className="f-sidebar-line" data-tone={retry ? 'error' : 'high'} role="alert">
            <span className="f-sidebar-line__mark" aria-hidden />
            <span className="f-sidebar-line__text">{offer.problem}</span>
          </p>
        )}
      </Fold>
      <button
        ref={row}
        className="nd-nav__item yl-foot__update"
        data-state={state}
        aria-label={offer.label}
        aria-busy={busy}
        aria-haspopup={asking ? 'dialog' : undefined}
        aria-expanded={asking ? offer.menuOpen : undefined}
        disabled={busy && !asking}
        onClick={(e) => void offer.press(e.detail === 0)}
      >
        <span className="nd-nav__content">
          <span key={`icon ${turn}`} className="yl-foot__icon yl-arrive" aria-hidden>
            {busy && !waiting ? (
              <RunningIcon kind="chase" />
            ) : retry ? (
              <RefreshIcon />
            ) : waiting ? (
              <LaterIcon />
            ) : (
              <UpdateIcon />
            )}
          </span>
          <span key={turn} className="nd-nav__label yl-foot__text yl-arrive">
            {text}
          </span>
        </span>
        {aside && (
          <span key={`aside ${turn}`} className="yl-foot__version yl-arrive" aria-hidden>
            {aside}
          </span>
        )}
      </button>
      <UpdateQuestion offer={offer} anchor={row} />
    </>
  )
}
