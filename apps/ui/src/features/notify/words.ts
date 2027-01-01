/**
 * What the system does with the app's notifications, in words: over the switches in Settings, and
 * in the window once one that matters was held back (tell.ts).
 */
import type { NotificationState } from '@yolren/contracts'
import { PRODUCT_NAME } from '../../product'
import { WINDOWS } from '../../system'
import { canOpenNotificationSettings } from './system'

export const MAC_NOTES = navigator.userAgent.includes('Mac')
export const SYSTEM = !canOpenNotificationSettings()
  ? 'Your browser'
  : WINDOWS
    ? 'Windows'
    : MAC_NOTES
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
    case 'urgent-only':
      return {
        label: 'Do not disturb is on',
        info: `${system} shows what needs you and lists the rest`,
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
