/**
 * Settings, General: when chats go to Archived by themselves. Only the ones you archive (the
 * server's classic sidebar), or every chat with nothing new in it for some days (its Inbox
 * mode, which settles them; `sidebar.settings`). Radio rows, as Notifications above it are.
 * Hidden where there's no server to keep it.
 */
import { Fold } from '../../Fold'
import { Heading } from '../../Settings'
import { setArchiveAfter, useArchiveAfter } from './store'

const CHOICES: { days: number | null; label: string; detail: string }[] = [
  { days: null, label: 'Only when you archive them', detail: 'Nothing goes there by itself' },
  { days: 3, label: 'After 3 days', detail: 'With nothing new in them for 3 days' },
  { days: 7, label: 'After a week', detail: 'With nothing new in them for 7 days' },
  { days: 30, label: 'After a month', detail: 'With nothing new in them for 30 days' },
]

export function ArchiveSetting() {
  const days = useArchiveAfter()
  // Known a moment after the page is up: what stands under it makes room.
  return <Fold>{days !== undefined && <Archive days={days} />}</Fold>
}

function Archive({ days }: { days: number | null }) {
  // A number of days set elsewhere (the classic client's scale) is shown as it is.
  const choices = CHOICES.some((one) => one.days === days)
    ? CHOICES
    : [
        ...CHOICES,
        {
          days,
          label: days === 1 ? 'After a day' : `After ${days} days`,
          detail: `With nothing new in them for ${days === 1 ? 'a day' : `${days} days`}`,
        },
      ]
  return (
    <>
      <Heading title="Archive" />
      <p className="yl-set__hint">
        Archived chats wait at the end of the chat list. Sending one a message brings it back.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card" role="radiogroup" aria-label="Archive chats">
          {choices.map((one) => (
            <button
              key={String(one.days)}
              className="yl-set__toggle"
              role="radio"
              aria-checked={days === one.days}
              onClick={() => setArchiveAfter(one.days)}
            >
              <span className="yl-set__words">
                <span className="yl-set__label">{one.label}</span>
                <span className="yl-set__about">{one.detail}</span>
              </span>
              <span className="yl-radio" data-on={days === one.days || undefined} aria-hidden />
            </button>
          ))}
        </div>
      </div>
    </>
  )
}
