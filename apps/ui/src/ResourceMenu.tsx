/**
 * Skills from `$` and MCP servers from `@`: typing either at a word's start in the chat box
 * lists the agent's skills or MCP servers for the folder, narrowing as you type the name
 * (the name first, then its words, then anywhere, then what it does). It's the slash menu's
 * sheet and card (SlashMenu.tsx), each row named with its marker; the card's tray says where
 * the skill or server comes from (Project, Personal). The keys stay in the box: ↑ ↓ move,
 * Enter or Tab puts the pick in the message in place of what's typed (`$name` or `@server`,
 * then a space, as typing would, so undo takes it back), Escape closes it for what's typed.
 * A skill that's switched off, or a server that needs a sign-in or didn't start, is listed
 * with why, and can't be picked; one already in the message isn't listed again.
 *
 * The behaviour is the classic client's (apps/web `ComposerResourcePicker.tsx` and its
 * trigger in `Composer.tsx`); the lists come from TasteCode's server through the engine
 * (features/composer/resources.ts). The + menu's Skills and MCP servers rows start the same
 * way: a `$` or `@` where you were typing. A typed `@` lists the project's files instead
 * (Yolren's mentions, MentionMenu.tsx); only the + menu's MCP servers row lists servers.
 *
 * It listens to the box itself (its input, keys and blur), so the box only mounts it.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { ChatCommand, ResourceItem } from '@yolren/contracts'
import { SlashMenu, type MenuKind } from './SlashMenu'
import { askResources, useResources } from './features/composer/resources'
import {
  KINDS,
  noneText,
  ranked,
  textBeside,
  tokensIn,
  triggerAt,
  type Marker,
} from './features/composer/match'
import { caretAt, selectionIn } from './message'

/**
 * The menu for a chat box: `field` is its text, `form` the box it stands over; `cwd` the
 * folder (null: none), `agent` the agent the message goes to (empty: the folder's), `account`
 * its account (empty: the one its new chats start on). `menu` is what the box mounts; `start`
 * puts a marker in where you were typing (`place`).
 */
export function useResourceMenu({
  field,
  form,
  cwd,
  agent,
  account = '',
  place,
}: {
  field: RefObject<HTMLDivElement | null>
  form: RefObject<HTMLFormElement | null>
  cwd: string | null
  agent: string
  account?: string
  place: () => Range
}) {
  const [typing, setTyping] = useState<{
    marker: Marker
    query: string
    taken: ReadonlySet<string>
  } | null>(null)
  // The last marker typed, so a closing sheet keeps its words.
  const [marker, setMarker] = useState<Marker>('$')
  const [lit, setLit] = useState<string | null>(null)
  // A typed @ lists the project's files (MentionMenu.tsx); servers are listed for the @ the
  // + menu's MCP servers row puts in, until that @ is gone.
  const servers = useRef(false)
  const [shut, setShut] = useState<string | null>(null)
  const list = useResources(KINDS[marker], cwd ?? '', agent, account)
  // The skills that come with the app are listed with no folder too; servers are a project's.
  const items =
    typing && (cwd || typing.marker === '$')
      ? ranked(list?.items ?? [], typing.query, typing.taken)
      : []
  const open = typing !== null && shut !== `${typing.marker}${typing.query}`
  const first = items.findIndex((item) => !item.off)
  const litAt = items.findIndex((item) => item.token === lit)
  // The pointer may light one that can't be used (its card says why); the keys skip it.
  const active = litAt >= 0 ? litAt : Math.max(0, first)
  const byName = new Map(items.map((item) => [item.token.slice(1), item]))
  const rows: ChatCommand[] = items.map((item) => ({
    name: item.token.slice(1),
    description: item.description,
    ...(item.off ? { hint: item.off } : {}),
  }))
  const kind: MenuKind = {
    marker,
    label: marker === '$' ? 'Skills' : 'MCP servers',
    none: noneText(marker, typing?.query ?? '', cwd, list),
    does: (row) => (byName.get(row.name)?.off ? 'Can’t be used now' : 'Puts it in the box'),
    whose: (row) => byName.get(row.name)?.scope ?? '',
    off: (row) => Boolean(byName.get(row.name)?.off),
  }

  /** Reads what's being typed at the caret: a trigger opens (or narrows) the menu. */
  const read = () => {
    const box = field.current
    const range = box && selectionIn(box)
    const at = range?.collapsed ? triggerAt(range.startContainer, range.startOffset) : null
    const found = at?.marker === '@' && !servers.current ? null : at
    if (!found || !box) {
      servers.current = false
      setTyping(null)
      setShut(null)
      return
    }
    if (found.marker !== marker) setMarker(found.marker)
    if (typing?.marker !== found.marker || typing.query !== found.query) {
      // What's in the message already, but for what's being typed.
      const taken = tokensIn(textBeside(box, found))
      setTyping({ marker: found.marker, query: found.query, taken })
      setLit(null)
    }
    if (cwd || found.marker === '$') askResources(KINDS[found.marker], cwd ?? '', agent, account)
  }

  /** Puts a pick in the message in place of what's typed, a space after it. */
  const pick = (item: ResourceItem | undefined) => {
    const box = field.current
    const range = box && selectionIn(box)
    const found = range ? triggerAt(range.startContainer, range.startOffset) : null
    if (!box || !found || !item || item.off) return
    const span = document.createRange()
    span.setStart(found.node, found.start)
    span.setEnd(found.node, found.end)
    box.focus({ preventScroll: true })
    caretAt(span)
    const after = found.node.data.slice(found.end)
    document.execCommand('insertText', false, `${item.token}${/^\s/.test(after) ? '' : ' '}`)
    servers.current = false
    setTyping(null)
  }

  // The box's own events: what's typed, the keys while the menu is up, leaving the box.
  useEffect(() => {
    const box = field.current
    if (!box) return
    const onKey = (e: KeyboardEvent) => {
      if (!open || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
      const step = (by: number) => {
        const usable = items.flatMap((item, at) => (item.off ? [] : [at]))
        if (usable.length === 0) return
        const now = usable.indexOf(active)
        const next = now < 0 ? 0 : (now + by + usable.length) % usable.length
        setLit(items[usable[next]!]!.token)
      }
      let handled = true
      if (e.key === 'ArrowDown') step(1)
      else if (e.key === 'ArrowUp') step(-1)
      else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        // Nothing to put in: Enter goes on to send, as it would.
        if (first < 0) handled = false
        else pick(items[active])
      } else if (e.key === 'Escape' && typing) setShut(`${typing.marker}${typing.query}`)
      else handled = false
      if (!handled) return
      // The box's own keys (send, the slash menu) don't see it.
      e.preventDefault()
      e.stopPropagation()
    }
    const onSelection = () => {
      if (typing) read()
    }
    const onBlur = () => setTyping(null)
    box.addEventListener('input', read)
    box.addEventListener('keydown', onKey)
    box.addEventListener('blur', onBlur)
    document.addEventListener('selectionchange', onSelection)
    return () => {
      box.removeEventListener('input', read)
      box.removeEventListener('keydown', onKey)
      box.removeEventListener('blur', onBlur)
      document.removeEventListener('selectionchange', onSelection)
    }
  })

  /** The + menu's rows: a `$` or `@` where you were typing, a space before it after a word. */
  const start = (to: Marker) => {
    const box = field.current
    if (!box) return
    box.focus({ preventScroll: true })
    servers.current = to === '@'
    const at = place()
    caretAt(at)
    const before =
      at.startContainer.nodeType === Node.TEXT_NODE
        ? (at.startContainer.textContent ?? '').slice(0, at.startOffset)
        : ''
    document.execCommand('insertText', false, /\S$/.test(before) ? ` ${to}` : to)
  }

  const menu = (
    <SlashMenu
      open={open}
      anchor={form}
      commands={rows}
      active={active}
      onActive={(at) => setLit(items[at]?.token ?? null)}
      onPick={(row) => pick(byName.get(row.name))}
      kind={kind}
    />
  )
  return {
    menu,
    start,
    /** The @ at the caret lists MCP servers (put in by the + menu), not files. */
    serving: () => servers.current,
  }
}
