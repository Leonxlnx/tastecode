/**
 * Settings › General › Notifications: what you are told about, with a sound or without, and one to
 * try. While the system holds them back (Do not disturb, or notifications switched off there) a
 * line over it all says so, and leads to the system's own page.
 */
import { setNotifyAbout, useNotifyAbout } from '../features/notify/choices'
import { useHeldBack } from '../features/notify/held'
import { setNotifySound, useNotifySound } from '../features/notify/sound'
import {
  canOpenNotificationSettings,
  openNotificationSettings,
  type SentNote,
} from '../features/notify/system'
import { heldWords, MAC_NOTES, SYSTEM } from '../features/notify/words'
import { Fold } from '../Fold'
import { Toggle } from '../Settings'
import { Heading, SettingRow } from './parts'
import { AsksIcon, BellOffIcon, DoneIcon, ErrorIcon, SoundIcon, TryIcon } from './RowIcons'

/** What came of the test. */
export function triedWords(
  { sent, state, waits }: SentNote,
  system = SYSTEM,
  mac = MAC_NOTES,
): string {
  if (waits) return 'It shows once no agent uses the computer.'
  if (state === 'app-off' || state === 'all-off') return `Not shown: ${system} blocks it.`
  if (state === 'unasked') return `Choose Allow when ${system} asks, then send it again.`
  if (!sent) return 'It could not be sent.'
  if (state === 'quiet') return 'Sent, quietly: look in the list of notifications.'
  if (state === 'list-only') return 'Sent: look in the list of notifications.'
  // Windows shows them at the bottom right.
  const where = `Sent, at the ${system === 'Windows' ? 'bottom' : 'top'} right of your screen.`
  // Whether a Focus is on, macOS tells no app.
  return mac && system === 'macOS' ? 'Sent. Not there? A Focus may hold it back.' : where
}

export function Notifications() {
  const about = useNotifyAbout()
  const sound = useNotifySound()
  const { state, tried, send, forget } = useHeldBack()
  const any = about.done || about.needs || about.failed
  const held = any && heldWords(state)
  const choose = (change: Partial<typeof about>) => {
    setNotifyAbout({ ...about, ...change })
    forget()
  }
  return (
    <>
      <Heading title="Notifications" />
      <div className="yl-set__sheet">
        <Fold>
          {held && (
            <SettingRow icon={<BellOffIcon />} label={held.label} info={held.info}>
              {canOpenNotificationSettings() && state !== 'unasked' && (
                <button
                  className="yl-set__btn"
                  aria-label={`Open the notification settings of ${SYSTEM}`}
                  onClick={openNotificationSettings}
                >
                  Open
                </button>
              )}
            </SettingRow>
          )}
        </Fold>
        <Toggle
          icon={<DoneIcon />}
          label="When a chat is done"
          info="With the first line of its answer"
          on={about.done}
          onChange={(done) => choose({ done })}
        />
        <Toggle
          icon={<AsksIcon />}
          label="When a chat needs you"
          info="A question, or a step to allow"
          on={about.needs}
          onChange={(needs) => choose({ needs })}
        />
        <Toggle
          icon={<ErrorIcon />}
          label="When a chat hits an error"
          info="Or an account reaches its limit"
          on={about.failed}
          onChange={(failed) => choose({ failed })}
        />
        <Fold>
          {any && (
            <Toggle
              icon={<SoundIcon />}
              label="Play a sound"
              info="With each notification"
              on={sound}
              onChange={setNotifySound}
            />
          )}
        </Fold>
        <Fold>
          {any && (
            <SettingRow
              icon={<TryIcon />}
              label="Try a notification"
              info="See what one looks like"
              detail={
                tried && (
                  <span className="yl-arrive" key={triedWords(tried)} role="status">
                    {triedWords(tried)}
                  </span>
                )
              }
            >
              <button className="yl-set__btn" onClick={() => void send()}>
                Send a test
              </button>
            </SettingRow>
          )}
        </Fold>
      </div>
    </>
  )
}
