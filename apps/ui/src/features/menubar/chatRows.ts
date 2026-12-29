/** What can be done with the chat that's up, for the menu bar's Chat menu (bar.ts): what its row
    in the sidebar offers. The rows stay where they are with no chat up, grey. */
import type { Chat } from '../../chats'
import { archivable } from '../../desktopMenu'
import type { Row } from './bar'

export type ChatNow = {
  chat: Chat | undefined
  pinned: boolean
  marks: 'read' | 'unread' | undefined
  muted: boolean
  /** Its messages are open here, so they can be copied. */
  ready: boolean
  /** The projects it can go on in. */
  places: { id: string; name: string }[]
  snoozes: { id: string; label: string; end: string }[]
}

export type ChatActs = {
  stop: () => void
  rename: () => void
  pin: () => void
  read: () => void
  mute: () => void
  snooze: (time: string) => void
  wake: () => void
  copy: () => void
  carry: (project: string) => void
  archive: () => void
  remove: () => void
}

const MOST_PLACES = 15

export function chatRows(now: ChatNow, act: ChatActs): Row[] {
  const { chat } = now
  const at = chat && (chat.state ?? chat.status)
  const working = at === 'running' || at === 'waiting'
  // Its helpers can go on after its turn, and Stop ends them.
  const helping = chat?.helping === true
  const real = chat?.real === true
  const away = archivable(chat, now.pinned)
  const kept = chat?.archived !== undefined
  return [
    ...(chat ? [{ title: chat.title || 'New chat' }] : []),
    {
      id: 'stop',
      label: 'Stop',
      icon: 'stop.circle',
      keys: '⌘.',
      off: !(working || helping) || !real,
      run: act.stop,
    },
    'line',
    { id: 'rename', label: 'Rename…', icon: 'pencil', off: !chat, run: act.rename },
    {
      id: 'pin',
      label: now.pinned ? 'Unpin' : 'Pin',
      icon: now.pinned ? 'pin.slash' : 'pin',
      off: !chat,
      run: act.pin,
    },
    {
      id: 'read',
      label: now.marks === 'read' ? 'Mark as Read' : 'Mark as Unread',
      icon: now.marks === 'read' ? 'envelope.open' : 'envelope.badge',
      off: !now.marks,
      run: act.read,
    },
    {
      id: 'mute',
      label: now.muted ? 'Unmute' : 'Mute',
      icon: now.muted ? 'bell' : 'bell.slash',
      off: !real,
      run: act.mute,
    },
    'line',
    {
      label: 'Continue in Project',
      icon: 'arrow.triangle.branch',
      off: !real || now.places.length === 0,
      rows: now.places.slice(0, MOST_PLACES).map(({ id, name }) => ({
        id: `carry:${id}`,
        label: name,
        icon: 'folder',
        run: () => act.carry(id),
      })),
    },
    {
      id: 'copy-chat',
      label: 'Copy as Markdown',
      icon: 'doc.on.doc',
      off: !now.ready,
      run: act.copy,
    },
    'line',
    chat?.snoozed === undefined
      ? {
          label: 'Snooze',
          icon: 'moon.zzz',
          off: !away,
          rows: now.snoozes.map((one) => ({
            id: `snooze:${one.id}`,
            label: `${one.label}, ${one.end}`,
            run: () => act.snooze(one.id),
          })),
        }
      : { id: 'wake', label: 'Wake Now', icon: 'sun.max', run: act.wake },
    {
      id: 'archive',
      label: chat?.archived ? 'Unarchive' : 'Archive',
      icon: chat?.archived ? 'tray.and.arrow.up' : 'archivebox',
      off: !kept || (!chat?.archived && !away),
      run: act.archive,
    },
    { id: 'delete', label: 'Delete Chat…', icon: 'trash', off: !real, run: act.remove },
  ]
}
