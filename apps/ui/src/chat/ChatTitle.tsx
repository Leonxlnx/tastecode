import { useRef, useState } from 'react'
import { NameField } from '../NameField'
import { Tip } from '../Tip'
import { renameChat } from './store'

/** The chat's name at its top. A press on it (Enter or F2 with the keyboard) renames it there. */
export function ChatTitle({ chat, title }: { chat: string; title: string }) {
  const [naming, setNaming] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <h1 className="yl-thread__title" data-naming={naming || undefined}>
      <button
        ref={button}
        className="yl-thread__named yl-tipped"
        aria-description="Press to rename"
        aria-keyshortcuts="F2"
        tabIndex={naming ? -1 : undefined}
        onClick={() => setNaming(true)}
        onKeyDown={(e) => {
          if (e.key !== 'F2') return
          e.preventDefault()
          setNaming(true)
        }}
      >
        <span className="yl-thread__words">{title}</span>
        <Tip label="Rename" keys="F2" />
      </button>
      {naming && (
        <NameField
          className="yl-thread__field"
          label="Chat name"
          name={title}
          onEnd={(name, { keys }) => {
            setNaming(false)
            if (name) renameChat(chat, name)
            if (keys) button.current?.focus()
          }}
        />
      )}
    </h1>
  )
}
