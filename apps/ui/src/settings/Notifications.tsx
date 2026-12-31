/**
 * Settings › General › Notifications: what you are told about, with a sound or without, and one to
 * try. While the system holds them back (Do not disturb, or notifications switched off there) a
 * line over it all says so, and leads to the system's own page.
 */
import type { NotificationState } from '@yolren/contracts'
import { setNotifyAbout, useNotifyAbout } from '../features/notify/choices'
import { useHeldBack } from '../features/notify/held'
import { setNotifySound, useNotifySound } from '../features/notify/sound'
import {
  canOpenNotificationSettings,
  openNotificationSettings,
  type Tried,
} from '../features/notify/system'
import { Fold } from '../Fold'
import { PRODUCT_NAME } from '../product'
import { Toggle } from '../Settings'
import { WINDOWS } from '../system'
import { Heading, SettingRow } from './parts'
import { AsksIcon, BellOffIcon, DoneIcon, ErrorIcon, SoundIcon, TryIcon } from './RowIcons'

const MAC = navigator.userAgent.includes('Mac')
const SYSTEM = !canOpenNotificationSettings()
  ? 'Your browser'
  : WINDOWS
    ? 'Windows'
    : MAC
      ? 'macOS'
      : 'The system'

/** What holds them back, and what that means; nothing where nothing does, or nobody can say. */
export function heldWords(
  state: NotificationState,
  system = SYSTEM,
): { label: string; info: string } | null {
  switch (state) {
    case 'quiet':
      return {
        label: 'Do not disturb is on',
        info: `${system} puts notifications in its list, without a sound`,
      }
    case 'list-only':
      return {
        label: `${system} keeps notifications off the screen`,
        info: 'They only show in its list',
      }
    case 'app-off':
      return {
        label: `${system} blocks notifications from ${PRODUCT_NAME}`,
        info: 'Allow them there to see any',
      }
    case 'all-off':
      return {
        label: `${system} has all notifications switched off`,
        info: 'Switch them on there to see any',
      }
    case 'unasked':
      return {
        label: `${system} hasn’t allowed notifications yet`,
        info: 'Send a test, then choose Allow',
      }
    default:
      return null
  }
}

/** What came of the test. */
export function triedWords({ sent, state }: Tried, system = SYSTEM, mac = MAC): string {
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
