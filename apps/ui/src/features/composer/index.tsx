/**
 * The chat box's extras, for Composer.tsx to mount: the `$` menu of skills and MCP servers
 * (ResourceMenu.tsx) and its start from the + menu, and the microphone (Voice.tsx: voice
 * messages where the model hears, and dictation). Each listens to the box itself where it needs
 * to (its text, keys, sending), so the box only places them.
 */
import { useState, type RefObject } from 'react'
import type { ChatCommand } from '@yolren/contracts'
import '../../styles/features/composer.css'
import { useResourceMenu } from '../../ResourceMenu'
import { Voice } from '../../Voice'
import { useVoiceMessages } from '../voice/setting'
import { CarryNote } from '../carry/CarryNote'
import { carriedChat, startFresh, useCarried } from '../carry/carry'

export function useComposerExtras({
  field,
  form,
  chat,
  cwd,
  agent,
  account,
  busy,
  place,
  hears,
  attach,
  commands,
}: {
  /** The box's text. */
  field: RefObject<HTMLDivElement | null>
  /** The box. */
  form: RefObject<HTMLFormElement | null>
  /** The chat it's the box of; null on New chat. */
  chat: string | null
  /** The folder it works in; null: none that can be used. */
  cwd: string | null
  /** The agent the message goes to (its source id); null: none can take it. */
  agent: string | null
  /** The agent's account the message goes to: the chat's own, or the one picked on New chat;
      '': the one its new chats start on. Its skills and servers are that account's. */
  account: string
  /** The agent is working. */
  busy: boolean
  /** Where you were last typing in the box. */
  place: () => Range
  /** The model the message goes to hears audio. */
  hears: boolean
  /** Sets files in the box where you were typing. */
  attach: (files: Iterable<File>) => void
  /** The agent's commands. */
  commands: readonly ChatCommand[]
}) {
  const resources = useResourceMenu({
    field,
    form,
    cwd,
    agent: agent ?? '',
    account,
    commands,
    place,
  })
  const carried = useCarried()
  const voiceMessages = useVoiceMessages()
  const [recording, setRecording] = useState(false)
  const [voiceError, setVoiceError] = useState<string | null>(null)
  return {
    /** Over New chat's box when nothing else is said there: the chat it carries on. */
    carry:
      chat === null && carried !== null ? (
        <CarryNote chat={carried} onDone={() => field.current?.focus()} />
      ) : null,
    /** The chat a new one carries on, given with its first message. */
    from: () => (chat === null ? (carriedChat() ?? undefined) : undefined),
    /** Mounted beside the slash menu. */
    menu: resources.menu,
    /** The + menu's row for it: a `$` where you were typing. */
    start: resources.start,
    /** In the row, between its two ends: it takes the room there, the microphone at its end. */
    voice: (
      <Voice
        agent={agent}
        busy={busy}
        field={field}
        form={form}
        place={place}
        hears={hears && voiceMessages}
        attach={attach}
        onRecording={setRecording}
        error={voiceError}
        onError={setVoiceError}
      />
    ),
    /** What went wrong with a recording, among the box's notes. */
    voiceNote: voiceError && (
      <p className="yl-chat__note f-composer-note" role="alert">
        {voiceError}
      </p>
    ),
    /** What is being recorded can be sent: Send stands ready with nothing written. */
    recording,
    /** New chat started a chat: the next one starts fresh. */
    started: startFresh,
  }
}
