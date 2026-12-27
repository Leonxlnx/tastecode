/** The menu bar's Chat menu for the chat that's up (chatRows.ts), drawn by the sidebar's list,
    which knows what each chat's row can do. It draws nothing itself. */
import type { Chat } from '../../chats'
import { marked } from '../../chats'
import { checkoutOf, discardCheckout, real } from '../git/where'
import { DISCARD_WORDS } from '../../chat/Discard'
import { stopChat, useChatReady } from '../../chat/store'
import { PRODUCT_NAME } from '../../product'
import { useMuted } from '../sidebar/muted'
import { snoozeTimes } from '../sidebar/snooze'
import { sayNotice } from '../sidebar/store'
import { askOnSheet, hasMenuBar, short, useMenuBar } from './bar'
import { chatRows, type ChatActs } from './chatRows'

type Props = {
  chat: Chat | undefined
  pinned: boolean
  places: { id: string; name: string }[]
  act: Omit<ChatActs, 'stop' | 'remove'>
  /** Deletes it, once the person has said yes. */
  onDelete: (id: string) => void
}

/** Asked on the window's own sheet: the row's menu, with its own question, isn't open. */
async function remove(chat: Chat, onDelete: Props['onDelete']) {
  // Looked at now: its agent may have changed files since the chat came up.
  const state = real() ? await checkoutOf(chat.id) : undefined
  const loses = state?.isolated === true && state.uncommitted
  const yes = await askOnSheet({
    message: `Delete “${short(chat.title || 'New chat')}”?`,
    detail: loses
      ? state.unchecked
        ? DISCARD_WORDS.unchecked
        : DISCARD_WORDS.detail
      : `Its messages go from ${PRODUCT_NAME}. The files it changed stay as they are.`,
    verb: DISCARD_WORDS.verb,
  })
  if (!yes) return
  if (loses) {
    const done = await discardCheckout(chat.id)
    if (!done.ok) return sayNotice(done.error ?? 'The chat’s own checkout couldn’t be removed.')
  }
  onDelete(chat.id)
}

export function ChatMenu(props: Props) {
  return hasMenuBar() ? <Rows {...props} /> : null
}

function Rows({ chat, pinned, places, act, onDelete }: Props) {
  const id = chat?.real ? chat.id : null
  const muted = useMuted(id)
  const ready = useChatReady(id)
  useMenuBar('chat', () => ({
    chat: chatRows(
      {
        chat,
        pinned,
        marks: chat && marked(chat),
        muted,
        ready,
        places,
        snoozes: snoozeTimes(Date.now()),
      },
      {
        ...act,
        stop: () => chat && stopChat(chat.id),
        remove: () => chat && void remove(chat, onDelete),
      },
    ),
  }))
  return null
}
