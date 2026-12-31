/**
 * The bar at the foot of the chat list while several chats are chosen: how many, what can be done
 * with all of them, and the way out. Before anything is lost it asks here, once, in its own place.
 */
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Fold } from '../../Fold'
import { PinIcon, RunningIcon, TrashIcon, UnreadIcon } from '../../icons'
import { DotsIcon } from '../../pages/NavIcons'
import { Tip } from '../../Tip'
import { countWords, type ManyActs } from './choose'
import { ArchiveIcon, UnarchiveIcon } from './icons'
import '../../styles/features/choose.css'

export type Asking = {
  ids: string[]
  /** Not known yet whether something would be lost. */
  looking?: true
  title: string
  detail: string
  discard: string[]
}

export type ManyAct = 'pin' | 'read' | 'archive' | 'remove'

export function SelectBar({
  open,
  count,
  acts,
  asking,
  menuOpen,
  onAct,
  onAll,
  onMenu,
  onYes,
  onNo,
  onEnd,
  onKeyDown,
}: {
  open: boolean
  count: number
  acts: ManyActs
  asking: Asking | null
  menuOpen: boolean
  onAct: (act: ManyAct) => void
  onAll: () => void
  onMenu: (button: HTMLElement, fromKeys: boolean) => void
  onYes: () => void
  onNo: () => void
  onEnd: () => void
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void
}) {
  const yes = useRef<HTMLButtonElement>(null)
  const question = !!asking && !asking.looking
  useEffect(() => {
    if (question) yes.current?.focus({ preventScroll: true })
  }, [question])

  const act = (id: ManyAct, label: string, icon: ReactNode, can: boolean) => (
    <button
      type="button"
      className="yl-crow__act yl-tipped f-choose__act"
      aria-label={label}
      disabled={!count || !can || !!asking}
      onClick={() => onAct(id)}
    >
      {asking?.looking && id === 'remove' ? <RunningIcon kind="chase" /> : icon}
      <Tip label={label} above />
    </button>
  )

  return (
    <div className="f-choose-fold" inert={!open} onKeyDown={onKeyDown}>
      {/* Said by a region that was there before its words, as the sidebar's line is. */}
      <span className="yl-sr" role="status">
        {open ? countWords(count) : ''}
      </span>
      {/* Drawn only while there is something chosen. */}
      <Fold>
        {open && (
          <div className="f-choose" role="group" aria-label="Selected chats">
            <Fold>
              {asking && question && (
                <div className="f-choose__ask" role="alertdialog" aria-label={asking.title}>
                  <p className="f-choose__title">{asking.title}</p>
                  <p className="f-choose__detail">{asking.detail}</p>
                  <div className="f-choose__answers">
                    <button type="button" className="yl-cm__btn" onClick={onNo}>
                      Cancel
                    </button>
                    <button
                      ref={yes}
                      type="button"
                      className="yl-cm__btn yl-cm__btn--ink"
                      onClick={onYes}
                    >
                      <span className="yl-cm__btn-text">Delete</span>
                    </button>
                  </div>
                </div>
              )}
            </Fold>
            {/* The question takes their place: only it can be answered now. */}
            <Fold>
              {!question && (
                <div>
                  <div className="f-choose__head">
                    <span className="f-choose__count" aria-hidden>
                      {countWords(count)}
                    </span>
                    {count === 0 && (
                      <button type="button" className="f-choose__word" onClick={onAll}>
                        All
                      </button>
                    )}
                    <button
                      type="button"
                      className="f-choose__word yl-tipped"
                      aria-keyshortcuts="Escape"
                      onClick={onEnd}
                    >
                      Done
                      <Tip label="End selecting" keys="Esc" above />
                    </button>
                  </div>
                  <div className="f-choose__row">
                    {act(
                      'pin',
                      acts.pin.on ? 'Pin' : 'Unpin',
                      <PinIcon pinned={!acts.pin.on} />,
                      true,
                    )}
                    {act(
                      'archive',
                      acts.archive?.on === false ? 'Unarchive' : 'Archive',
                      acts.archive?.on === false ? <UnarchiveIcon /> : <ArchiveIcon />,
                      !!acts.archive,
                    )}
                    {act(
                      'read',
                      acts.read?.mark === 'unread' ? 'Mark as unread' : 'Mark as read',
                      <UnreadIcon />,
                      !!acts.read,
                    )}
                    {act('remove', 'Delete', <TrashIcon />, acts.remove.length > 0)}
                    <button
                      type="button"
                      className="yl-crow__act yl-tipped f-choose__act f-choose__more"
                      aria-label="More"
                      aria-haspopup="dialog"
                      aria-expanded={menuOpen}
                      disabled={!count || !!asking}
                      onClick={(e) => onMenu(e.currentTarget, e.detail === 0)}
                    >
                      <DotsIcon />
                      <Tip label="More" above />
                    </button>
                  </div>
                </div>
              )}
            </Fold>
          </div>
        )}
      </Fold>
    </div>
  )
}
