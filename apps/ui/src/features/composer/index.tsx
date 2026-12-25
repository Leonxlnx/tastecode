/**
 * The chat box's extras, for Composer.tsx to mount: the `$` skills and `@` MCP servers menu
 * (ResourceMenu.tsx) and its start from the + menu, the Creatify switch (CreatifyButton.tsx)
 * and the marker it puts on a message, and dictation (Voice.tsx). Each listens to the box
 * itself where it needs to (its text, keys, sending), so the box only places them.
 */
import type { RefObject } from 'react'
import type { ChatPart } from '@yolren/contracts'
import '../../styles/features/composer.css'
import { useResourceMenu } from '../../ResourceMenu'
import { Voice } from '../../Voice'
import { DICTATION_IN_BUILD } from './voice'
import { CreatifyButton } from './CreatifyButton'
import { CarryNote } from '../carry/CarryNote'
import { carriedChat, startFresh, useCarried } from '../carry/carry'
import { creatifyStarted, isCreatify, withCreatify } from './creatify'

export function useComposerExtras({
  field,
  form,
  chat,
  cwd,
  agent,
  account,
  busy,
  place,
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
}) {
  const resources = useResourceMenu({ field, form, cwd, agent: agent ?? '', account, place })
  const carried = useCarried()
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
    /** The + menu's Skills (`$`) and MCP servers (`@`) rows. */
    start: resources.start,
    /** The @ at the caret is the MCP servers row's, so the box lists no files for it. */
    serving: resources.serving,
    /** In the row, after the permissions. */
    creatify: <CreatifyButton chat={chat} />,
    /** In the row, between its two ends: it takes the room there, the microphone at its end. */
    voice: DICTATION_IN_BUILD ? (
      <Voice agent={agent} busy={busy} field={field} form={form} place={place} />
    ) : (
      // Not offered in this build: the empty room the slot keeps when no agent can dictate.
      <div className="f-composer-voice" />
    ),
    /** The message as it goes: with Creatify's marker while Creatify is on. */
    outgoing: (parts: ChatPart[]) => (isCreatify(chat) ? withCreatify(parts) : parts),
    /** New chat started a chat: it keeps Creatify, and the next one starts fresh. */
    started: (id: string) => {
      creatifyStarted(id)
      startFresh()
    },
  }
}
