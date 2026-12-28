import { openChat, useChat } from './store'

/** What a chat's column says while there is no message in it: that the chat is still being read
    (an old chat from another app can take seconds), why it couldn't be read, or that it is empty. */
export function Nothing({ chat, data }: { chat: string; data: ReturnType<typeof useChat> }) {
  if (data.failed !== undefined)
    return (
      <div className="yl-empty" role="alert">
        <p className="yl-empty__title">This chat couldn’t be read</p>
        <p className="yl-empty__detail">{data.failed}</p>
        <button className="yl-button yl-hov" onClick={() => openChat(chat)}>
          Try again
        </button>
      </div>
    )
  if (data.missing) return null
  return (
    <p className="yl-note yl-note--wait" role="status">
      {data.loaded ? 'No messages in this chat' : 'Reading this chat…'}
    </p>
  )
}
